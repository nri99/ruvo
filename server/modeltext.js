// Cleaning up what models write before Ruvo acts on it: tool-call parameters leaked into a string, HTML "&amp;"
// in links, tool calls written as text instead of through the tool channel, long old tool results cut to their facts,
// and a final reply that only announces a next step. Moved out of agent.js (2026-11-26); agent.js re-exports all of it.

// Qwen's XML tool calls sometimes reach us with the next parameters still inside a string value:
// ask_user's question ended in "...?</parameter>\n<parameter=options>\n[...]" (l1-tip, 2026-10-18).
// Those leaked parameters are split back out (JSON-looking values parsed); others are left alone.
export function splitLeakedParams(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = { ...args };
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== 'string' || !value.includes('</parameter>')) continue;
    const parts = value.split(/<\/parameter>\s*/);
    out[key] = parts[0].trim();
    for (const part of parts.slice(1)) {
      const m = part.match(/^<parameter=([\w.-]+)>\s*([\s\S]*?)\s*$/);
      if (!m || m[1] in args) continue;
      let v = m[2].replace(/<\/function>[\s\S]*$/, '').trim();
      if (/^(-?\d+(\.\d+)?|true|false|null|\{[\s\S]*\}|\[[\s\S]*\])$/.test(v)) { try { v = JSON.parse(v); } catch { /* keep the text */ } }
      out[m[1]] = v;
    }
  }
  return out;
}

// Links copied out of a page's HTML keep its "&amp;": a Booking.com link opened that way lost its
// dates (the user's ABQ trip, 2026-10-17). Any URL argument gets plain "&" back.
const decodeAmp = (u) => u.replace(/&amp;/gi, '&');
export function cleanUrlArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = { ...args };
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string' && /^\s*https?:\/\//i.test(value) && /&amp;/i.test(value)) out[key] = decodeAmp(value);
  }
  return out;
}
export const cleanAnswerLinks = (text) => String(text).replace(/https?:\/\/[^\s)\]>"']+/g, decodeAmp);

// Small models sometimes write a tool call as text instead of using the tool-call channel.
// The fact check's sources at the start of a new request in the same chat: the newest of what was read before.
export const carryEvidence = (evidence, keep = 150) => (Array.isArray(evidence) ? evidence.slice(-keep) : []);

// A long tool result cut to its start plus the lines that carry facts (see shrinkOldToolResults). General: any tool.
export function shortenToolResult(text, { head = 1200, facts = 1800 } = {}) {
  if (text.length <= head + facts) return text;
  const FACT = /[$€£¥]\s?\d|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b|https?:\/\/|\b(?:COUNTS|SCOPE|TOTAL|ERROR|NOTE)\b|\b\d+(?:\.\d+)?\s?(?:%|stars?|reviews?|nights?|miles?|mi|km|GB|MB)\b/i;
  // Stale numbered browser element refs ("[12] a \"Sign in\" -> ...") are invalid on later steps and bloat old tool results.
  const STALE_REF = /^\[\d+\]\s+(?:a|button|input\[[^\]]*\]|textarea|select|link|tab|menuitem|checkbox|radio|option|switch|combobox|searchbox)\s+"/;
  const kept = [];
  const seen = new Set();
  let n = 0;
  for (const line of text.slice(head).split('\n')) {
    const t = line.trim();
    if (!t || STALE_REF.test(t) || !FACT.test(t)) continue;
    const l = t.slice(0, 300);
    if (seen.has(l)) continue;
    seen.add(l);
    if (n + l.length > facts) break;
    kept.push(l);
    n += l.length + 1;
  }
  return `${text.slice(0, head)}\n…\n${kept.join('\n')}\n[Shortened by Ruvo to save space: the full result was ${text.length.toLocaleString('en-US')} characters. Run the tool again to read all of it.]`;
}

export function parseTextToolCalls(content, toolNames, schemas = {}) {
  const calls = [];
  const candidates = [];
  for (const m of content.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) candidates.push(m[1]);
  if (!candidates.length) for (const m of content.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)) candidates.push(m[1]);
  if (!candidates.length && /^\s*\{[\s\S]*\}\s*$/.test(content)) candidates.push(content);
  for (const c of candidates) {
    try {
      const j = JSON.parse(c);
      const name = j.name || j.function?.name || j.tool;
      const args = j.arguments ?? j.parameters ?? j.args ?? j.function?.arguments ?? {};
      if (toolNames.includes(name)) calls.push({ function: { name, arguments: typeof args === 'string' ? JSON.parse(args) : args } });
    } catch { /* not a tool call */ }
  }
  // Qwen's XML form, written as text: <function=NAME><parameter=KEY>VALUE</parameter></function>.
  // l9-verify-total ended with one as its "answer" (2026-10-17). JSON-looking values are parsed.
  if (!calls.length) {
    for (const m of content.matchAll(/<function=([\w.-]+)>([\s\S]*?)<\/function>/g)) {
      if (!toolNames.includes(m[1])) continue;
      const args = {};
      for (const p of m[2].matchAll(/<parameter=([\w.-]+)>\s*([\s\S]*?)\s*<\/parameter>/g)) {
        let v = p[2];
        if (/^(-?\d+(\.\d+)?|true|false|null|\{[\s\S]*\}|\[[\s\S]*\])$/.test(v)) { try { v = JSON.parse(v); } catch { /* keep the text */ } }
        args[p[1]] = v;
      }
      calls.push({ function: { name: m[1], arguments: args } });
    }
  }
  // A short note followed by bare arguments, no tool name (2026-11-23, a cloud model: 'Search Sacramento hotels Sep
  // 22-25.{"kind":"hotel","where":"Sacramento, CA",...}' ended the turn as its answer). Named only when exactly one
  // tool takes all those arguments and gets every argument it requires; otherwise it stays text.
  if (!calls.length && content.length < 800) {
    const m = content.match(/(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})\s*$/);
    let j = null;
    try { j = m && JSON.parse(m[1]); } catch { /* not JSON */ }
    if (j && typeof j === 'object' && !Array.isArray(j) && !('name' in j) && Object.keys(j).length) {
      const keys = Object.keys(j);
      const fits = toolNames.filter((n) => {
        const p = schemas[n];
        return p?.properties && keys.every((k) => k in p.properties) && (p.required || []).every((r) => r in j);
      });
      if (fits.length === 1) calls.push({ function: { name: fits[0], arguments: j }, bareArgs: m[1] });
    }
  }
  return calls;
}

// A final reply that only announces what it will do next, anywhere in its last sentence (wrap-up path; see above).
export const finalAnnounces = (text) => { const t = String(text || '').trim(); if (!t || t.length >= 600) return false; const last = t.split(/(?<=[.!?:…])\s+|\n+/).filter(Boolean).pop() || ''; const l = last.trim(); /* a finished answer waiting on the user, or a sentence inside a drafted message (ends in ** or a quote): not a next step (11 of 5,208 saved passing answers) */ if (/[*"”]$/.test(l) || /\b(wait for|your (response|reply|ok|okay|approval|confirmation|go-ahead)|before (proceeding|i (book|buy|send|submit|pay)))\b/i.test(l)) return false; return /^(now\s+|first,?\s+|next,?\s+)?(let me(?! know)|let's|i'll|i will|i need to|i should|i'm going to|i am going to|next,? i)\b/i.test(l); };

// Compresses long command/python outputs: strips ANSI escapes, folds 4+ identical lines, keeps head/tail & errors.
export function compactCommandOutput(text, maxChars = 6000) {
  const clean = String(text || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  const collapsed = [];
  const rawLines = clean.split('\n');
  for (let i = 0; i < rawLines.length;) {
    let j = i + 1;
    while (j < rawLines.length && rawLines[j] === rawLines[i]) j++;
    collapsed.push(rawLines[i]);
    if (j - i >= 4) collapsed.push(`... (repeated ${j - i - 1} more times) ...`);
    else for (let k = i + 1; k < j; k++) collapsed.push(rawLines[k]);
    i = j;
  }
  const s = collapsed.join('\n');
  if (s.length <= maxChars) return s;
  const trimMid = (str) => {
    if (str.length <= maxChars) return str;
    const keep = Math.max(100, Math.floor((maxChars - 80) / 2));
    return `${str.slice(0, keep)}\n... [${str.length - keep * 2} chars omitted] ...\n${str.slice(-keep)}`;
  };
  const lines = s.split('\n');
  if (lines.length >= 40) {
    const head = lines.slice(0, 10);
    const tail = lines.slice(-25);
    const mid = lines.slice(10, -25);
    const BAD = /\b(?:FAIL|ERROR|AssertionError|TypeError|SyntaxError|ReferenceError|RangeError|Exception|Traceback|not ok)\b|[✗×]/i;
    const bad = mid.filter((l) => BAD.test(l)).slice(0, 40);
    const omitted = mid.length - bad.length;
    if (omitted > 0) {
      const joined = [
        ...head,
        ...(bad.length ? ['... (passing/log lines folded) ...', ...bad] : []),
        `... (${omitted} lines folded) ...`,
        ...tail,
      ].join('\n');
      return trimMid(joined);
    }
  }
  return trimMid(s);
}

const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();

// Observation masking: finds older tool results (outside the newest `keep`) whose file/page target
// was later re-read or edited, returning Map<toolMessage, stubText> without mutating messages.
export function maskSupersededTools(messages = [], { keep = 6 } = {}) {
  const out = new Map();
  const calls = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role !== 'tool') continue;
    let tc = null;
    for (let j = i - 1; j >= 0; j--) {
      if (messages[j]?.role !== 'assistant') continue;
      const list = messages[j].tool_calls || [];
      tc = (m.tool_call_id && list.find((c) => c.id === m.tool_call_id)) || list.find((c) => c.function?.name === m.tool_name) || list[0];
      break;
    }
    const name = String(m.tool_name || tc?.function?.name || '');
    let args = tc?.function?.arguments || {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* unparsed args */ args = {}; } }
    let key = null;
    let target = '';
    if ((name === 'read_file' || name === 'edit_file' || name === 'write_file') && (args.path || args.file)) {
      target = normPath(args.path || args.file);
      key = `file:${target}`;
    } else if (name === 'list_dir') {
      target = normPath(args.path || '.');
      key = `dir:${target}`;
    } else if (name === 'browser_open' && args.url) {
      target = String(args.url).trim();
      key = `url:${target}`;
    } else if (name === 'browser_read') {
      const url = (String(m.content || '').match(/^URL:\s*(\S+)/m) || [])[1] || '';
      const find = String(args.find || '').trim();
      target = [url, find].filter(Boolean).join(' ');
      key = url ? `browser_read:${url}|${find}` : null;
    }
    calls.push({ msg: m, name, key, target });
  }
  const latestByKey = new Map();
  for (let idx = 0; idx < calls.length; idx++) if (calls[idx].key) latestByKey.set(calls[idx].key, idx);
  const cutoff = Math.max(0, calls.length - keep);
  for (let idx = 0; idx < cutoff; idx++) {
    const c = calls[idx];
    if (!c.key || !['read_file', 'list_dir', 'browser_open', 'browser_read'].includes(c.name)) continue;
    if (latestByKey.get(c.key) <= idx) continue;
    const len = String(c.msg.content || '').length;
    if (len <= 300) continue;
    out.set(c.msg, `[Superseded ${c.name}${c.target ? ` (${c.target})` : ''}: ${len.toLocaleString('en-US')} chars — newer read or edit exists later.]`);
  }
  return out;
}

// Observation masking for compaction: shrinks a bulky old tool result to a short header keeping
// tool name, target (path/url/command/query), exit status, and first short line so context is
// reclaimed before resorting to LLM summarization or dropping whole turns.
export function maskOldObservation(toolName, content, args = {}) {
  const text = String(content ?? '');
  if (text.length <= 240) return text;
  const parsed = typeof args === 'string' ? (() => { try { return JSON.parse(args); } catch { return {}; } })() : (args && typeof args === 'object' ? args : {});
  const name = String(toolName || 'tool');
  const urlLine = (text.match(/^URL:\s*(\S+)/m) || [])[1] || '';
  const target = String(parsed.path || parsed.file || parsed.url || urlLine || parsed.command || parsed.query || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const exitLine = (text.match(/^\[(exit code \d+|killed[^\]]*|stopped[^\]]*)\]/im) || [])[0] || '';
  const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l && l !== exitLine && !/^URL:\s/i.test(l)) || '';
  const head = [
    `[${name}${target ? `: ${target}` : ''}]${exitLine ? ` ${exitLine}` : ''}`,
    firstLine ? firstLine.slice(0, 100) : '',
    `[... ${text.length.toLocaleString('en-US')} chars masked; re-run ${name} if needed]`,
  ].filter(Boolean).join('\n');
  return head.length < text.length ? head : text;
}
