// Facts checked earlier: small, sourced, dated statements that rarely change (a rental company's
// under-25 fee, whether a site's prices include it, a bank's joint-account rule). A car-rental run
// spent ~6 of its 12 minutes re-confirming fees that an earlier run had already found. Agents get the
// facts relevant to a task with their source and date, and re-check anything older than STALE_DAYS.
// Facts are written only from pages the agent actually read: after each task the agent proposes
// facts with a source URL, and a fact is kept only if that page was read during the task and contains
// the fact's numbers (see learnFacts in agent.js). Stored in data/facts.json.
import fs from 'node:fs';
import { writeFileAtomic } from './savefile.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tests set AGENT_STUDIO_DATA to a scratch folder, never the user's facts.
const file = () => path.join(process.env.AGENT_STUDIO_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'facts.json');
const STALE_DAYS = 30;
const KEEP = 3;
const age = (f) => Math.round((Date.now() - new Date(f.checked).getTime()) / 86400000);
// 2026-11-10: section anchors are one page, not three independent confirmations that evict other facts.
const pageKey=source=>{try{const u=new URL(source);u.hash='';return u.href;}catch{return source;}};
const STOP = new Set('the a an and or of to for in on at by with from is are was be it its this that as per day fee fees'.split(' '));

export function loadFacts() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return []; }
}
function saveFacts(facts) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  writeFileAtomic(file(), JSON.stringify(facts, null, 1));
}

const words = (s) => String(s).toLowerCase().match(/[a-z0-9$][a-z0-9$.']*/g)?.filter((w) => (w.length > 2 || /^\d+$/.test(w)) && !STOP.has(w)) || [];

// True when the source is the subject's own website (e.g. help.turo.com for Turo).
function official(f) {
  const name = String(f.subject).toLowerCase().replace(/[^a-z0-9]/g, '');
  let host = '';
  try { host = new URL(f.source).hostname.toLowerCase().replace(/[^a-z0-9]/g, ''); } catch { return false; }
  return name.length >= 3 && host.includes(name);
}

// { subject, topic, fact, source, checked } -> replaces the older fact with the same subject, topic and
// source page. A fact from another page is kept beside it, newest first (up to KEEP, stale ones dropped):
// 2026-11-10 "USAA members aged 18-24 receive a waiver for the young renter fee" was overwritten an hour
// later by a vaguer sentence from another Hertz page, and the car search lost who the waiver is for.
export function addFacts(list) {
  const facts = loadFacts();
  const added = [];
  for (const f of list) {
    const subject = String(f.subject || '').trim().slice(0, 60);
    const topic = String(f.topic || '').trim().toLowerCase().slice(0, 60);
    const fact = String(f.fact || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!subject || !topic || !fact || !/^https?:\/\//.test(f.source || '')) continue;
    const same = (x) => x.subject.toLowerCase() === subject.toLowerCase() && x.topic === topic;
    const i = facts.findIndex(same);
    const entry = { subject, topic, fact, source: f.source, checked: f.checked || new Date().toISOString().slice(0, 10) };
    // A fact from the company's own site isn't replaced by one from somewhere else (a Turo help-center
    // fact was once overwritten by a misattributed one from a travel guide).
    if (i >= 0 && official(facts[i]) && !official(entry)) continue;
    if (i >= 0) {
      const others = facts.filter((x) => same(x) && pageKey(x.source) !== pageKey(entry.source) && age(x) <= STALE_DAYS).slice(0, KEEP - 1);
      const before = facts.slice(0, i).filter((x) => !same(x));
      const after = facts.slice(i).filter((x) => !same(x));
      facts.length = 0;
      facts.push(...before, entry, ...others, ...after);
    } else facts.push(entry);
    added.push(entry);
  }
  if (added.length) saveFacts(facts);
  return added;
}

// Every kept fact (newest first), and the newest one, for a subject and topic.
export function factsAbout(subject, topic) {
  const s = String(subject).toLowerCase();
  return loadFacts().filter((f) => f.subject.toLowerCase() === s && f.topic === topic);
}
export const factFor = (subject, topic) => factsAbout(subject, topic)[0] || null;
export const describeFact = (f) => `- ${f.fact.toLowerCase().includes(f.subject.toLowerCase()) ? '' : `${f.subject}: `}${f.fact} (source: ${f.source}, checked ${f.checked}${age(f) > STALE_DAYS ? `, ${age(f)} days ago: re-check before relying on it` : ''})`;

// Facts whose subject or topic words appear in the task, best matches first. `extra` (what Ruvo
// knows about the user) adds to a fact's score but can't bring one in alone: matched on the task and the
// user's memory together, an IMDb search got CompTIA, Springfield Lighthouse and ABQ bus facts, ~680 tokens
// on every task (2026-11-07). A fact needs its whole subject in the task ("Springfield Lighthouse", not just
// "Springfield"), or two of its topic's words ("car rental under-25 fee" for a rental car).
export function factsFor(text, max = 12, extra = '', list = loadFacts()) {
  const task = new Set(words(text));
  if (!task.size) return '';
  const want = new Set([...task, ...words(extra)]);
  const scored = list.map((f) => {
    const subj = words(f.subject);
    const all = words(`${f.subject} ${f.topic} ${f.fact}`);
    const own = (subj.length > 0 && subj.every((w) => task.has(w))) || new Set(words(f.topic).filter((w) => task.has(w))).size >= 2;
    const hits = all.filter((w) => want.has(w)).length;
    return { f, own, score: hits + (subj.some((w) => want.has(w)) ? 3 : 0) };
  }).filter((x) => x.own && x.score >= 2).sort((a, b) => b.score - a.score).slice(0, max);
  return scored.map(({ f }) => describeFact(f)).join('\n');
}

export function deleteFact(subject, topic) {
  const facts = loadFacts();
  const kept = facts.filter((f) => !(f.subject === subject && f.topic === topic));
  if (kept.length !== facts.length) saveFacts(kept);
}
