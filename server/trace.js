// One trace file per task (2026-11-20, the owner: make bugs easier to spot). Reading a run used to mean digging through
// data/agents.json (71 MB, 26,000 events). The server's broadcast hub sees every agent's status change; when an agent
// starts running a trace opens, when it is idle or failed again the task's events are written to
// data/traces/<date>/<time>-<agent>-<id>.json: the request, every step with its inputs, result size, how long it
// took, failures, notices (expert review, checks) and the answer. Read with the task_trace tool. Traces older than
// 30 days are pruned (they are copies: the agent's own history stays in agents.json).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tests point traces at a scratch folder (AGENT_STUDIO_TRACE_DIR), never the owner's.
export const TRACE_DIR = process.env.AGENT_STUDIO_TRACE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'traces');
const KEEP_DAYS = 30;
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// The trace of one task from the agent's events since it started running.
export function buildTrace({ agent, events, startedAt, endedAt, ended = new Map(), status }) {
  const steps = [];
  let request = '', answer = '', failed = 0;
  for (const e of events) {
    const t = Math.round((e.ts - startedAt) / 100) / 10;
    if (e.type === 'user' && !request) request = String(e.content || '');
    if (e.type === 'assistant' && e.content) answer = String(e.content);
    const end = ended.get(e.id);
    const step = { t, type: e.type };
    if (e.type === 'tool') {
      const result = String(e.result ?? e.output ?? '');
      Object.assign(step, { name: e.name, status: e.status || '', args: clip(JSON.stringify(e.args ?? {}), 600), result: clip(result, 800), resultChars: result.length });
      if (end) step.secs = Math.round((end - e.ts) / 100) / 10;
      if (/^(error|denied)$/.test(e.status || '')) failed++;
    } else if (e.type === 'user' || e.type === 'assistant') {
      step.content = clip(e.content, 6000);
      if (e.type === 'assistant' && e.stats?.wallSeconds != null) step.secs = e.stats.wallSeconds; // a model step: loading, reading, writing
      // Its tokens, for cost (cost.js): est when the provider sent no counts.
      if (e.type === 'assistant' && e.stats && (e.stats.promptTokens != null || e.stats.outputTokens != null)) step.tokens = { in: e.stats.promptTokens || 0, cached: e.stats.cachedTokens || 0, out: e.stats.outputTokens || 0, est: !!e.stats.estimated, ...(e.stats.model ? { model: e.stats.model } : {}), ...(e.stats.reasoningTokens != null ? { reasoning: e.stats.reasoningTokens } : {}), ...(e.stats.effort ? { effort: e.stats.effort } : {}) };
    } else {
      step.content = clip(e.content ?? e.message ?? '', 400);
      if (e.details) step.details = clip(e.details, 1500);
      if (e.timing) step.timing = e.timing;
    }
    steps.push(step);
  }
  return {
    agentId: agent.id, name: agent.name, model: agent.model, role: agent.role, status,
    startedAt: new Date(startedAt).toISOString(), endedAt: new Date(endedAt).toISOString(),
    seconds: Math.round((endedAt - startedAt) / 1000), steps: steps.length, toolCalls: steps.filter((s) => s.type === 'tool').length, failed,
    request: clip(request, 3000), answer: clip(answer, 8000), events: steps,
  };
}

// The trace as text a person or an agent can read in one go.
export function formatTrace(tr, { full = false } = {}) {
  const out = [`Task trace ${tr.id || ''}: ${tr.name} (${tr.model}, ${tr.role}): ${tr.status} after ${tr.seconds}s, ${tr.toolCalls} tool call${tr.toolCalls === 1 ? '' : 's'}, ${tr.failed} failed. Started ${tr.startedAt}.`, `Request: ${clip(tr.request, full ? 3000 : 400)}`, ''];
  for (const s of tr.events) {
    const at = `+${s.t.toFixed(1)}s`.padEnd(8);
    if (s.type === 'tool') out.push(`${at} tool ${s.name} ${s.status}${s.secs != null ? ` ${s.secs}s` : ''} ${s.args} → ${s.resultChars} chars: ${clip(String(s.result).replace(/\s+/g, ' '), full ? 800 : 160)}`);
    else if (s.type === 'notice') out.push(`${at} notice ${clip(String(s.content).replace(/\s+/g, ' '), 240)}${s.details && full ? `\n         ${clip(s.details.replace(/\s+/g, ' '), 1500)}` : ''}`);
    else if (s.type !== 'user' && s.type !== 'assistant') out.push(`${at} ${s.type} ${clip(String(s.content || '').replace(/\s+/g, ' '), 160)}`);
  }
  const slow = tr.events.filter((s) => s.secs != null).sort((a, b) => b.secs - a.secs).slice(0, 3);
  if (slow.length) out.push('', `Slowest steps: ${slow.map((s) => `${s.name} ${s.secs}s`).join(', ')}`);
  out.push('', `Answer (${tr.answer.length} chars): ${clip(tr.answer, full ? 8000 : 1200)}`);
  return out.join('\n');
}

// Where a task's time went (the "Details" view under an answer, 2026-11-20): the model's own steps, each tool, the
// expert's checks, and what's left (waiting for approvals, loading, Ruvo's own work). Seconds; parts that took
// time, biggest first.
export function timeBreakdown(tr) {
  const total = Number(tr?.seconds) || 0;
  const byTool = {};
  let model = 0, expert = 0;
  const experts = [];
  for (const s of tr?.events || []) {
    if (s.type === 'tool' && s.secs) byTool[s.name] = (byTool[s.name] || 0) + s.secs;
    else if (s.type === 'assistant' && s.secs) model += s.secs;
    else if (s.type === 'notice' && s.timing?.seconds) { expert += s.timing.seconds; experts.push({ kind: s.timing.kind, model: s.timing.model, secs: s.timing.seconds, loading: s.timing.otherSeconds || 0 }); }
  }
  const tools = Object.values(byTool).reduce((a, b) => a + b, 0);
  const r = (n) => Math.round(n * 10) / 10;
  const parts = [
    { label: 'The model thinking and writing', secs: r(model) },
    ...Object.entries(byTool).map(([name, secs]) => ({ label: `Tool: ${name}`, secs: r(secs) })),
    ...(expert ? [{ label: 'Expert checks (another model)', secs: r(expert) }] : []),
    { label: 'Waiting, loading and the rest', secs: r(Math.max(0, total - model - tools - expert)) },
  ].filter((p) => p.secs >= 0.5).sort((a, b) => b.secs - a.secs);
  return { total, model: r(model), tools: r(tools), expert: r(expert), parts, experts };
}

// The trace of the task an event (an answer) belongs to: same agent, started before it, ended after it (or the agent's
// latest trace that started before it).
export function traceFor(agentId, ts, { dir = TRACE_DIR } = {}) {
  const rows = listTraces({ dir, limit: 200 }).filter((r) => r.id.endsWith(`-${String(agentId).replace(/[^\w-]+/g, '').slice(0, 12)}`));
  const at = Number(ts) || Date.now();
  for (const r of rows) {
    const tr = readTrace(r.id, { dir });
    if (tr && Date.parse(tr.startedAt) <= at + 1000 && Date.parse(tr.endedAt) >= at - 1000) return tr;
  }
  for (const r of rows) { const tr = readTrace(r.id, { dir }); if (tr && Date.parse(tr.startedAt) <= at) return tr; }
  return null;
}

// How long each tool usually takes (the live progress strip's "usually about"): the median over the last `days` of traces,
// from at least 3 calls. { tool: seconds }.
export function toolTypical({ dir = TRACE_DIR, days = 30, now = Date.now() } = {}) {
  const since = now - days * 86400000;
  const secs = {};
  for (const r of listTraces({ dir, limit: 2000 })) {
    if (Date.parse(r.startedAt) < since) continue;
    const tr = readTrace(r.id, { dir });
    for (const s of tr?.events || []) if (s.type === 'tool' && s.secs > 0) (secs[s.name] ||= []).push(s.secs);
  }
  const out = {};
  for (const [name, list] of Object.entries(secs)) {
    if (list.length < 3) continue;
    const v = [...list].sort((a, b) => a - b);
    out[name] = Math.round(v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2);
  }
  return out;
}
export function listTraces({ dir = TRACE_DIR, limit = 10, agent = '' } = {}) {
  let days = [];
  try { days = fs.readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse(); } catch { return []; }
  const rows = [];
  for (const d of days) {
    for (const f of fs.readdirSync(path.join(dir, d)).filter((f) => f.endsWith('.json')).sort().reverse()) {
      let tr;
      try { tr = JSON.parse(fs.readFileSync(path.join(dir, d, f), 'utf8')); } catch { continue; }
      if (agent && !`${tr.name} ${tr.agentId}`.toLowerCase().includes(String(agent).toLowerCase())) continue;
      rows.push({ id: `${d}/${f.replace(/\.json$/, '')}`, name: tr.name, model: tr.model, status: tr.status, seconds: tr.seconds, toolCalls: tr.toolCalls, failed: tr.failed, startedAt: tr.startedAt, request: clip(tr.request, 100) });
      if (rows.length >= limit) return rows;
    }
  }
  return rows;
}

export function readTrace(id, { dir = TRACE_DIR } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}\/[\w.-]+$/.test(String(id || ''))) return null;
  try { return { id, ...JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8')) }; } catch { return null; }
}

// Watches the hub's messages; getAgent(id) gives the live agent (its events) when a task ends.
export function createTracer({ dir = TRACE_DIR, getAgent, now = Date.now, log = null } = {}) {
  const open = new Map();
  const eventNum = (id) => Number(String(id || '').replace(/^\D+/, '')) || 0;
  const finish = (summary, t) => {
    try {
      const agent = getAgent?.(summary.id);
      if (!agent) return null;
      const endedAt = now();
      const base = (agent.events || []).filter((e) => e.ts >= t.startedAt - 1000);
      const seen = new Set(base.map((e) => e.id));
      // Silent tool-calling assistant steps are removed from agent.events so the UI shows no blank bubbles,
      // but keep their modelSteps snapshot so trace token counts, timing, and effort stay complete.
      const events = [...base, ...[...(t.modelSteps?.values() || [])].filter((e) => !seen.has(e.id) && e.ts >= t.startedAt - 1000)]
        .sort((a, b) => (a.ts - b.ts) || (eventNum(a.id) - eventNum(b.id)));
      if (!events.some((e) => e.type === 'user' || e.type === 'tool' || e.type === 'assistant')) return null;
      const tr = buildTrace({ agent: summary, events, startedAt: t.startedAt, endedAt, ended: t.ended, status: summary.status });
      const d = new Date(t.startedAt);
      const day = localDay(d);
      const file = path.join(dir, day, `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}-${String(summary.name || 'agent').replace(/[^\w-]+/g, '_').slice(0, 40)}-${String(summary.id).replace(/[^\w-]+/g, '').slice(0, 12)}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(tr, null, 1));
      // With the reason (2026-12-07): the log said only "ended with an error after 188s" for 30+ cloud task failures,
      // so finding out why meant opening each trace by hand.
      const reason = [...events].reverse().find((e) => e.type === 'error')?.content;
      if (summary.status === 'error') log?.warn('task', `${summary.name} (${summary.model}) ended with an error after ${tr.seconds}s${reason ? `: ${clip(reason, 200)}` : ''}`, { trace: `${day}/${path.basename(file, '.json')}` });
      prune(dir, endedAt);
      return file;
    } catch (e) {
      log?.error('trace', `Could not write a task trace: ${e.message}`);
      return null;
    }
  };
  return {
    observe(msg) {
      if (msg?.type === 'agent_summary' && msg.agent?.id) {
        const a = msg.agent, t = open.get(a.id);
        if (a.status === 'running' && !t) open.set(a.id, { startedAt: now(), ended: new Map(), modelSteps: new Map() });
        else if (t && (a.status === 'idle' || a.status === 'error')) { open.delete(a.id); return finish(a, t); }
      } else if (msg?.type === 'event_update' && open.has(msg.agentId)) {
        const t = open.get(msg.agentId);
        if (/^(done|error|denied)$/.test(msg.event?.status || '') && !t.ended.has(msg.event.id)) {
          t.ended.set(msg.event.id, now());
        }
        if (msg.event?.type === 'assistant' && !msg.event.streaming && msg.event.stats) {
          t.modelSteps.set(msg.event.id, { ...msg.event, stats: { ...msg.event.stats } });
        }
      }
      return null;
    },
    openCount: () => open.size,
  };
}

function prune(dir, nowMs) {
  const cutoff = localDay(new Date(nowMs - KEEP_DAYS * 86400000));
  let days = [];
  try { days = fs.readdirSync(dir); } catch { return; }
  for (const d of days) if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff) { try { fs.rmSync(path.join(dir, d), { recursive: true, force: true }); } catch { /* next time */ } }
}

// The thinking a task used (2026-11-23, owner: prove the picked level is honored): the level sent on each step and the
// reasoning tokens the provider reported for it. reasoning is null when the provider reported none, so "not reported"
// isn't shown as zero.
export function thinkingSummary(tr) {
  const levels = {};
  let reasoning = null, reported = 0, steps = 0;
  for (const s of tr?.events || []) {
    if (!s.tokens) continue;
    steps++;
    const lv = s.tokens.effort || 'default';
    levels[lv] = levels[lv] || { steps: 0, reasoning: null };
    levels[lv].steps++;
    if (s.tokens.reasoning != null) {
      reported++;
      reasoning = (reasoning || 0) + s.tokens.reasoning;
      levels[lv].reasoning = (levels[lv].reasoning || 0) + s.tokens.reasoning;
    }
  }
  return { steps, reported, reasoning, levels };
}
