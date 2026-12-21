// Heat warnings for Ruvo's agents (owner, 2026-12-19, after the motherboard beeped: "always warn all running
// agents when the cpu/gpu temp is too high"). heatwatch, a small separate watcher, writes the PC's heat level to
// %LOCALAPPDATA%\heatwatch\state.json every 5-10 s: {"level":"ok"|"hot"|"critical","detail":"CPU 91 °C (critical
// from 90 °C)","at":<unix seconds>,...}. Claude Code, Codex and agy hear it through hooks; Ruvo reads the file
// here. Read-only: a missing, unreadable or old file means "no warning", never an error.
import fs from 'node:fs';
import path from 'node:path';

export const STALE_MS = 120000; // older than this: the watcher isn't running, so say nothing
export const REPEAT_MS = 120000; // while still hot, remind the agent this often
export const MAX_PAUSE_MS = 5 * 60000; // a critical spell holds a local-model agent at most this long per step

export function heatFile(env = process.env) {
  const dir = env.HEATWATCH_DIR || (env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'heatwatch') : '');
  return dir ? path.join(dir, 'state.json') : '';
}

// The current heat level, or null when there's no fresh reading.
export function readHeat(file = heatFile(), now = Date.now()) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    const at = Number(s.at) * 1000;
    if (!['ok', 'hot', 'critical'].includes(s.level) || !(at > now - STALE_MS) || at > now + 60000) return null;
    return { level: s.level, detail: String(s.detail || ''), at };
  } catch { return null; }
}

const RANK = { ok: 0, hot: 1, critical: 2 };

// What the agent loop does this step. seen = { level, at } of the last warning given to this agent (or null).
// Returns { note, event, seen, pause }: note goes to the agent, event to the user's chat, pause asks the loop to
// wait for the PC to cool before calling a local model again.
export function heatStep(seen, heat, now = Date.now(), { localModel = true } = {}) {
  if (!heat) return { note: null, event: null, seen, pause: false };
  if (RANK[heat.level] >= 1) {
    const due = !seen || seen.level !== heat.level || now - seen.at >= REPEAT_MS;
    const pause = heat.level === 'critical' && localModel;
    if (!due) return { note: null, event: null, seen, pause };
    const note = heat.level === 'critical'
      ? `[Ruvo] Warning: this PC is overheating (${heat.detail}). Don't start builds, test suites, benchmarks or other long heavy commands, and stop any you started. Keep to light steps and mention it in your answer.`
      : `[Ruvo] This PC is running hot (${heat.detail}). Avoid starting heavy commands (builds, test suites, benchmarks) until it cools down.`;
    const event = heat.level === 'critical'
      ? `The PC is overheating: ${heat.detail}.${pause ? ' The agent waits for it to cool before its next step.' : ''}`
      : `The PC is running hot: ${heat.detail}.`;
    return { note, event, seen: { level: heat.level, at: now }, pause };
  }
  if (seen) return { note: '[Ruvo] Temperatures are back to normal; heavy commands are fine again.', event: 'Temperatures are back to normal.', seen: null, pause: false };
  return { note: null, event: null, seen: null, pause: false };
}

// Waits while the PC stays critical (checked every 10 s), up to MAX_PAUSE_MS. Resolves early on abort.
export async function waitForCooling(signal, { read = () => readHeat(), every = 10000, max = MAX_PAUSE_MS } = {}) {
  const until = Date.now() + max;
  while (!signal?.aborted && Date.now() < until && read()?.level === 'critical') {
    await new Promise((r) => {
      const t = setTimeout(r, every);
      signal?.addEventListener?.('abort', () => { clearTimeout(t); r(); }, { once: true });
    });
  }
}
