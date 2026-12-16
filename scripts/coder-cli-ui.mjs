// Terminal UX, formatting, state, and persistence helpers for Ruvo's Coder CLI (scripts/coder-cli.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { billingTag, billingWhy } from '../public/modellist.js';
import { BUILTIN_COMMAND_DOCS, loadCustomCommands } from '../server/coderworkspace.js';
import { stripToolStatusComments } from '../server/toolstatus.js';

export function makeStyle(color = true) {
  const wrap = (code) => (s) => (color ? `\x1b[${code}m${String(s)}\x1b[0m` : String(s));
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    italic: wrap('3'),
    red: wrap('31'),
    green: wrap('32'),
    yellow: wrap('33'),
    blue: wrap('34'),
    magenta: wrap('35'),
    // Ruvo's palette: Claude Code's layout, nudged colors. "cyan" (prompt ❯, menus, selections) is a
    // periwinkle close to Ruvo's violet brand (#5546ee); the warm accent (✻, spinner, banner) is coral.
    cyan: wrap('38;5;105'),
    gray: wrap('90'),
    white: wrap('97'),
    accent: (s) => (color ? `\x1b[38;5;210m${String(s)}\x1b[0m` : String(s)),
    bgAdd: (s) => (color ? `\x1b[48;5;22m\x1b[97m${String(s)}\x1b[0m` : String(s)),
    bgDel: (s) => (color ? `\x1b[48;5;52m\x1b[97m${String(s)}\x1b[0m` : String(s)),
  };
}

/** What an approval is for, as display lines: the command, the code, or the path/URL. Never hides
 *  what will run: long previews keep their first lines and say how many more there are. */
export function approvalPreviewLines(ev = {}, { maxLines = 8 } = {}) {
  const a = ev.args && typeof ev.args === 'object' ? ev.args : {};
  let lines;
  if (a.command) lines = String(a.command).replace(/\s+$/, '').split(/\r?\n/).map((l, i) => (i ? `  ${l}` : `$ ${l}`));
  else if (typeof a.code === 'string' && a.code.trim()) lines = a.code.replace(/\s+$/, '').split(/\r?\n/);
  else if (a.path || a.url) lines = [String(a.path || a.url)];
  else {
    const j = JSON.stringify(a);
    lines = j && j !== '{}' ? [j] : [];
  }
  lines = lines.map((l) => l.replace(/\t/g, '  '));
  const max = Math.max(2, maxLines);
  if (lines.length > max) lines = [...lines.slice(0, max - 1), `… +${lines.length - (max - 1)} more lines`];
  return lines;
}

/** Light markdown for answers in the terminal: **bold**, `code`, # headings and ``` fences. Display only:
 *  the text the model wrote (and the fact check reads) is unchanged. Unclosed markers stay as typed, so a
 *  half-streamed "**bo" never swallows the rest of the line. */
export function renderMarkdownLite(text, color = true) {
  const c = makeStyle(color);
  let inFence = false;
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) { out.push(`  ${c.cyan(line)}`); continue; }
    const head = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (head) { out.push(c.bold(head[1])); continue; }
    out.push(line
      .replace(/`([^`\n]+)`/g, (_, code) => c.cyan(code))
      .replace(/\*\*([^*\n]+)\*\*/g, (_, b) => c.bold(b)));
  }
  return out.join('\n');
}

export function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-9;]*m/g, '');
}

const GRAPHEME_SEG = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function isWideCodePoint(cp) {
  if (cp < 0x1100) return false;
  return (
    (cp >= 0x1100 && cp <= 0x115f)
    || cp === 0x2329 || cp === 0x232a
    || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe19)
    || (cp >= 0xfe30 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function graphemeWidth(g) {
  if (!g) return 0;
  if (/^[\u0000-\u001f\u007f-\u009f]+$/u.test(g)) return 0;
  if (/^[\p{Mn}\p{Me}\p{Cf}\ufe0e\ufe0f\u200d]+$/u.test(g)) return 0;
  if (/\p{Emoji_Presentation}/u.test(g) || /\ufe0f/u.test(g)) return 2;
  const cp = g.codePointAt(0) || 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

function splitGraphemes(s) {
  if (!s) return [];
  return GRAPHEME_SEG ? [...GRAPHEME_SEG.segment(s)].map((x) => x.segment) : [...s];
}

export function displayWidth(s) {
  const plain = stripAnsi(s);
  if (!plain) return 0;
  let w = 0;
  for (const g of splitGraphemes(plain)) w += graphemeWidth(g);
  return w;
}

function tokenizeAnsiGraphemes(s) {
  const str = String(s || '');
  const tokens = [];
  const re = /\x1b\[[0-9;]*m/g;
  let last = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) {
      for (const g of splitGraphemes(str.slice(last, m.index))) {
        tokens.push({ type: 'g', value: g, width: graphemeWidth(g) });
      }
    }
    tokens.push({ type: 'sgr', value: m[0] });
    last = re.lastIndex;
  }
  if (last < str.length) {
    for (const g of splitGraphemes(str.slice(last))) {
      tokens.push({ type: 'g', value: g, width: graphemeWidth(g) });
    }
  }
  return tokens;
}

export function sliceDisplayCols(s, maxCols) {
  const limit = Math.max(0, Number(maxCols) || 0);
  if (limit === 0) return '';
  let out = '';
  let used = 0;
  let hasSgr = false;
  let openSgr = false;
  for (const tok of tokenizeAnsiGraphemes(s)) {
    if (tok.type === 'sgr') {
      out += tok.value;
      hasSgr = true;
      openSgr = tok.value !== '\x1b[0m' && tok.value !== '\x1b[m';
      continue;
    }
    if (used + tok.width > limit) break;
    out += tok.value;
    used += tok.width;
  }
  if (hasSgr && openSgr) out += '\x1b[0m';
  return out;
}

export function padDisplayRight(s, width) {
  const target = Math.max(0, Number(width) || 0);
  const clipped = sliceDisplayCols(s, target);
  const w = displayWidth(clipped);
  return w < target ? `${clipped}${' '.repeat(target - w)}` : clipped;
}

export function wrapAnsiLines(text, maxWidth = 80) {
  const width = Math.max(8, Number(maxWidth) || 80);
  const rawParagraphs = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let activeSgr = [];
  const trackSgr = (seq) => {
    if (seq === '\x1b[0m' || seq === '\x1b[m') activeSgr = [];
    else activeSgr.push(seq);
  };
  const openPrefix = () => activeSgr.join('');

  for (const para of rawParagraphs) {
    const tokens = tokenizeAnsiGraphemes(para);
    if (!tokens.some((t) => t.type === 'g')) {
      for (const tok of tokens) trackSgr(tok.value);
      out.push('');
      continue;
    }
    let line = openPrefix();
    let lineW = 0;
    let lastSpaceOutIdx = -1;
    let lastSpaceTokEnd = -1;
    let lastSpaceSgr = null;

    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (tok.type === 'sgr') {
        trackSgr(tok.value);
        line += tok.value;
        i += 1;
        continue;
      }
      if (lineW + tok.width > width && lineW > 0) {
        if (lastSpaceOutIdx > 0 && lastSpaceTokEnd >= 0 && lastSpaceOutIdx >= openPrefix().length + Math.floor(line.length * 0.25)) {
          const cutLine = line.slice(0, lastSpaceOutIdx) + (lastSpaceSgr?.length ? '\x1b[0m' : '');
          out.push(cutLine);
          activeSgr = [...lastSpaceSgr];
          line = openPrefix();
          lineW = 0;
          lastSpaceOutIdx = -1;
          i = lastSpaceTokEnd + 1;
          lastSpaceTokEnd = -1;
          lastSpaceSgr = null;
          while (i < tokens.length && tokens[i].type === 'g' && tokens[i].value === ' ') i += 1;
          continue;
        }
        out.push(line + (activeSgr.length ? '\x1b[0m' : ''));
        line = openPrefix();
        lineW = 0;
        lastSpaceOutIdx = -1;
        lastSpaceTokEnd = -1;
        lastSpaceSgr = null;
        if (tok.value === ' ') i += 1;
        continue;
      }
      if (tok.value === ' ') {
        lastSpaceOutIdx = line.length;
        lastSpaceTokEnd = i;
        lastSpaceSgr = [...activeSgr];
      }
      line += tok.value;
      lineW += tok.width;
      i += 1;
    }
    if (lineW > 0 || !para) out.push(line + (activeSgr.length ? '\x1b[0m' : ''));
    else if (activeSgr.length) out.push(`${line}\x1b[0m`);
  }
  return out;
}

/** Remove internal tool-status / tool-booking blocks from finalized assistant text for CLI display. */
export function stripToolStatusBlocks(text = '') {
  const cleaned = String(text || '')
    .replace(/\n*<!--\s*tool-status-start:[a-z][a-z0-9_]*\s*-->[\s\S]*?<!--\s*tool-status:[a-f0-9]{16}\s*-->/g, '')
    .replace(/\n*\*\*Status from the tool \([^)\n]+\)(?:, unchanged)?:\*\*[\s\S]*?<!--\s*tool-status:[a-f0-9]{16}\s*-->/g, '')
    .replace(/\n*\*\*Booking condition from the tool, unchanged:\*\*\nBOOK AT:[^\n]+\n<!--\s*tool-booking:[a-f0-9]{16}\s*-->/g, '')
    .replace(/\n*\*\*Status from the tool \([^)\n]+\)(?:, unchanged)?:\*\*[\s\S]*?(?=\n\n(?!\*\*Status from the tool)|\n*$)/g, '');
  return stripToolStatusComments(cleaned);
}

export function shouldUseColor({ argv = [], env = process.env, isTTY = !!process.stdout.isTTY } = {}) {
  const list = Array.isArray(argv) ? argv : [];
  if (list.includes('--no-color') || list.includes('--json') || list.includes('--stream-json')) return false;
  if (env?.NO_COLOR !== undefined && String(env.NO_COLOR) !== '') return false;
  if (String(env?.TERM || '').toLowerCase() === 'dumb') return false;
  if (list.includes('--color') || String(env?.FORCE_COLOR || '') === '1') return true;
  return !!isTTY;
}

export function formatConnectionError({ base, status = 0, err = null, platform = process.platform } = {}) {
  const target = base || 'http://127.0.0.1:4777';
  if (status === 401 || status === 403) {
    return [
      `Authentication rejected by Ruvo at ${target} (HTTP ${status}).`,
      'Set AGENT_STUDIO_PASSWORD or verify the password in data/initial-password.txt.',
    ].join('\n');
  }
  const reason = err?.code || err?.cause?.code || err?.message || (status ? `HTTP ${status}` : 'connection refused');
  const startCmd = platform === 'win32' ? 'npm start  (or .\\start.bat)' : 'npm start  (or ./start.sh)';
  return [
    `Could not connect to Ruvo at ${target} (${reason}).`,
    `Start Ruvo first with: ${startCmd}`,
    'If Ruvo uses a custom port, check "port" in data/settings.json or pass --port <n>.',
  ].join('\n');
}

export function formatDuration(ms) {
  const totalSec = Math.max(0, ms / 1000);
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatSpinnerDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

const STAR_FRAMES = ['✻', '✽', '✶', '✳', '✢', '·'];
const ASCII_FRAMES = ['*', '+', 'x', '+'];
export const SPINNER_VERBS = [
  'Thinking…',
  'Pondering…',
  'Analyzing…',
  'Ruminating…',
  'Reasoning…',
  'Synthesizing…',
  'Inspecting…',
  'Checking…',
];

export function formatCompactTokens(n = 0) {
  const num = Number(n) || 0;
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 10000) return `${Math.round(num / 1000)}k`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

export function formatContextMeter(usedTokens = 0, ctxSize = 0, { color = true } = {}) {
  const ctx = Number(ctxSize) || 0;
  if (ctx <= 0) return '';
  const used = Math.max(0, Number(usedTokens) || 0);
  const pct = Math.min(999, Math.round((used / ctx) * 100));
  const txt = `ctx ${formatCompactTokens(used)}/${formatCompactTokens(ctx)} (${pct}%)`;
  const c = makeStyle(color);
  if (pct >= 85) return c.red(txt);
  if (pct >= 65) return c.yellow(txt);
  return c.green(txt);
}

export function formatBusyStatus({
  frame = 0,
  phase = 'Thinking…',
  elapsedMs = 0,
  thoughtMs = 0,
  promptTokens = 0,
  outputTokens = 0,
  tokensPerSec = null,
  usedTokens = 0,
  ctxSize = 0,
  maxWidth = 0,
  color = true,
  ascii = false,
} = {}) {
  const c = makeStyle(color);
  const f = Math.abs(Math.floor(frame));
  const glyphs = ascii ? ASCII_FRAMES : STAR_FRAMES;
  const glyph = glyphs[f % glyphs.length];
  const displayPhase = /^(?:Thinking|Working)…$/i.test(String(phase || ''))
    ? SPINNER_VERBS[Math.floor(f / 16) % SPINNER_VERBS.length]
    : (phase || 'Thinking…');
  const dur = formatSpinnerDuration(elapsedMs);
  const tokTotal = outputTokens > 0 ? outputTokens : promptTokens;
  const tokStr = tokTotal > 0 ? `↓ ${formatCompactTokens(tokTotal)} tokens` : '';
  const thoughtStr = thoughtMs >= 1000 ? `thought for ${formatSpinnerDuration(thoughtMs)}` : '';
  const tpsStr = Number.isFinite(tokensPerSec) && tokensPerSec > 0 ? `${tokensPerSec.toFixed(1)} tok/s` : '';
  const meterStr = formatContextMeter(usedTokens || promptTokens, ctxSize, { color: false });
  const escStr = !/stop|interrupt|reconnect/i.test(displayPhase) ? 'esc to interrupt' : '';

  const buildParts = ({ includeCtx = true, includeTps = true, includeThought = true, esc = escStr } = {}) => [
    dur,
    tokStr,
    includeThought ? thoughtStr : '',
    includeTps ? tpsStr : '',
    includeCtx ? meterStr : '',
    esc,
  ].filter(Boolean);

  const renderPlainLen = (parts) => stripAnsi(`${glyph} ${displayPhase} (${parts.join(' · ')})`).length;
  let chosen = buildParts();
  if (Number(maxWidth) > 0 && renderPlainLen(chosen) > maxWidth) {
    for (const attempt of [
      { includeCtx: false, includeTps: true, includeThought: true, esc: escStr },
      { includeCtx: false, includeTps: false, includeThought: true, esc: escStr },
      { includeCtx: false, includeTps: false, includeThought: false, esc: escStr },
      { includeCtx: false, includeTps: false, includeThought: false, esc: escStr ? 'esc' : '' },
      { includeCtx: false, includeTps: false, includeThought: false, esc: '' },
    ]) {
      chosen = buildParts(attempt);
      if (renderPlainLen(chosen) <= maxWidth) break;
    }
  }
  const meta = `(${chosen.join(' · ')})`;
  const full = `${c.accent(glyph)} ${c.bold(displayPhase)} ${c.dim(meta)}`;
  if (Number(maxWidth) > 0 && stripAnsi(full).length > maxWidth) {
    const budget = Math.max(12, maxWidth - stripAnsi(`${glyph} ${displayPhase} `).length);
    return `${c.accent(glyph)} ${c.bold(displayPhase)} ${c.dim(meta.slice(0, budget))}`;
  }
  return full;
}

export function formatTurnSummary({
  elapsedMs = 0,
  outputTokens = 0,
  tokensPerSec = null,
  now = new Date(),
  verb = 'Worked',
  color = true,
} = {}) {
  const c = makeStyle(color);
  const d = now instanceof Date ? now : new Date(now);
  const h24 = d.getHours();
  const h12 = h24 % 12 || 12;
  const mins = String(d.getMinutes()).padStart(2, '0');
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const meta = [`${verb} for ${formatSpinnerDuration(elapsedMs)}`];
  if (outputTokens > 0) meta[0] += ` · ↓ ${formatCompactTokens(outputTokens)} tokens`;
  if (Number.isFinite(tokensPerSec) && tokensPerSec > 0) meta[0] += ` · ${tokensPerSec.toFixed(1)} tok/s`;
  meta.push(`done ${h12}:${mins} ${ampm}`);
  return `${c.accent('✻')} ${c.dim(meta.join(' · '))}`;
}

export function createBusySpinner({
  write = (s) => process.stdout.write(s),
  isTTY = !!process.stdout.isTTY,
  color = true,
  ascii = false,
  intervalMs = 120,
  now = () => Date.now(),
  getWidth = () => (Number(process.stdout.columns) || 80),
} = {}) {
  let timer = null;
  let active = false;
  let paused = false;
  let visible = false;
  let frame = 0;
  let startedAt = 0;
  let thinkingSince = 0;
  let thoughtMsTotal = 0;
  let phase = 'Working…';
  let stats = { promptTokens: 0, outputTokens: 0, tokensPerSec: null, usedTokens: 0, ctxSize: 0 };

  const clearLine = () => {
    if (isTTY && visible) {
      write('\r\x1b[2K');
      visible = false;
    }
  };

  const render = () => {
    if (!active || paused || !isTTY) return;
    const curThought = thoughtMsTotal + (thinkingSince > 0 ? Math.max(0, now() - thinkingSince) : 0);
    const cols = Number(typeof getWidth === 'function' ? getWidth() : getWidth) || 80;
    const line = formatBusyStatus({
      frame: frame++,
      phase,
      elapsedMs: Math.max(0, now() - startedAt),
      thoughtMs: curThought,
      promptTokens: stats.promptTokens,
      outputTokens: stats.outputTokens,
      tokensPerSec: stats.tokensPerSec,
      usedTokens: stats.usedTokens,
      ctxSize: stats.ctxSize,
      maxWidth: Math.max(40, cols - 1),
      color,
      ascii,
    });
    write(`\r\x1b[2K${line}`);
    visible = true;
  };

  return {
    start(nextPhase = 'Working…') {
      phase = nextPhase;
      paused = false;
      if (!active) {
        active = true;
        startedAt = now();
        thinkingSince = 0;
        thoughtMsTotal = 0;
        frame = 0;
        stats = { promptTokens: 0, outputTokens: 0, tokensPerSec: null, usedTokens: 0, ctxSize: stats.ctxSize || 0 };
      }
      if (isTTY && !timer) {
        render();
        timer = setInterval(render, intervalMs);
        timer.unref?.();
      } else if (active && isTTY) {
        render();
      }
    },
    setPhase(nextPhase) {
      phase = nextPhase || 'Working…';
      paused = false;
      if (active && isTTY) render();
    },
    markThinking() {
      if (!thinkingSince) thinkingSince = now();
    },
    endThinking() {
      if (thinkingSince) {
        thoughtMsTotal += Math.max(0, now() - thinkingSince);
        thinkingSince = 0;
      }
    },
    updateStats(next = {}) {
      if (!next || typeof next !== 'object') return;
      if (Number.isFinite(next.promptTokens)) stats.promptTokens = next.promptTokens;
      if (Number.isFinite(next.outputTokens)) stats.outputTokens = next.outputTokens;
      if (Number.isFinite(next.tokensPerSec)) stats.tokensPerSec = next.tokensPerSec;
      if (Number.isFinite(next.usedTokens)) stats.usedTokens = next.usedTokens;
      if (Number.isFinite(next.ctxSize) && next.ctxSize > 0) stats.ctxSize = next.ctxSize;
    },
    pause() {
      paused = true;
      clearLine();
    },
    resume() {
      if (!active) return;
      paused = false;
      if (isTTY) render();
    },
    stop() {
      active = false;
      paused = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      clearLine();
    },
    isActive() {
      return active;
    },
    isPaused() {
      return paused;
    },
  };
}

export function createUsageTracker(model = '', startedAt = Date.now()) {
  return {
    model: String(model || ''),
    startedAt,
    turns: 0,
    promptTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    toolCalls: 0,
    toolErrors: 0,
    lastTps: null,
    lastPromptTokens: 0,
    ctxSize: 0,
    seenEvents: new Set(),
  };
}

export function recordUsageEvent(tracker, ev = {}) {
  if (!tracker || !ev?.stats) return false;
  if (ev.id && tracker.seenEvents.has(ev.id)) return false;
  if (ev.id) tracker.seenEvents.add(ev.id);
  const s = ev.stats;
  tracker.turns += 1;
  const p = Number(s.promptTokens) || 0;
  const ch = Number(s.cachedTokens) || 0;
  tracker.promptTokens += p;
  tracker.cachedTokens += ch;
  tracker.outputTokens += Number(s.outputTokens) || 0;
  tracker.lastPromptTokens = p + ch;
  if (Number.isFinite(s.ctxSize) && s.ctxSize > 0) tracker.ctxSize = s.ctxSize;
  if (Number.isFinite(s.tokensPerSec) && s.tokensPerSec > 0) tracker.lastTps = s.tokensPerSec;
  return true;
}

export function formatUsage(tracker, { now = Date.now(), color = true, savings = null } = {}) {
  const c = makeStyle(color);
  const t = tracker || createUsageTracker();
  const isCloud = /^cloud:/i.test(t.model);
  const totalIn = isCloud ? t.promptTokens : t.promptTokens + t.cachedTokens;
  const cachePct = totalIn > 0 ? Math.round((t.cachedTokens / totalIn) * 100) : null;
  const elapsed = formatDuration(Math.max(0, now - (t.startedAt || now)));
  const ctxLine = t.ctxSize > 0 ? [`  Context:    ${formatContextMeter(t.lastPromptTokens, t.ctxSize, { color })}`] : [];
  let costLine = [];
  if (savings && typeof savings === 'object') {
    if (savings.isLocal) {
      costLine = [`  Cost:       ${c.green('$0.0000')} ${c.dim(`(saved ~$${savings.savedUsd.toFixed(4)} vs ${savings.refLabel})`)}`];
    } else {
      costLine = [`  Est. cost:  ${c.yellow(`~$${savings.actualUsd.toFixed(4)}`)} ${c.dim(`(${savings.refLabel})`)}`];
    }
  }
  return [
    c.bold('Session usage'),
    `  Model:      ${t.model || 'auto'} (${isCloud ? 'cloud' : 'free · local'})`,
    `  Duration:   ${elapsed}  ·  ${t.turns} model turn(s)  ·  ${t.toolCalls} tool call(s)${t.toolErrors ? ` (${t.toolErrors} error)` : ''}`,
    `  Tokens:     ${t.promptTokens.toLocaleString()} in · ${t.outputTokens.toLocaleString()} out · ${t.cachedTokens.toLocaleString()} cached${cachePct != null ? ` (${cachePct}% cache)` : ''}`,
    ...(t.lastTps ? [`  Throughput: ${t.lastTps.toFixed(1)} tok/s (latest turn)`] : []),
    ...ctxLine,
    ...costLine,
  ].join('\n');
}

export function formatStatusLine({
  model = '',
  agentId = '',
  branch = '',
  dirtyCount = 0,
  usage = null,
  autoApprove = false,
  permissionMode = '',
  think = 'auto',
  color = true,
} = {}) {
  const c = makeStyle(color);
  const shortModel = String(model || 'auto').replace(/^cloud:[^/]+\//, '');
  const ctxMeter = usage?.ctxSize > 0 ? formatContextMeter(usage.lastPromptTokens, usage.ctxSize, { color }) : '';
  let modeBadge = autoApprove ? c.yellow('auto') : c.dim('ask');
  if (permissionMode === 'accept-edits') modeBadge = c.green('accept-edits');
  else if (permissionMode === 'plan') modeBadge = c.magenta('plan');
  else if (permissionMode === 'auto') modeBadge = c.yellow('auto');
  else if (permissionMode === 'ask') modeBadge = autoApprove ? c.yellow('auto') : c.dim('ask');
  const parts = [
    c.cyan(shortModel),
    agentId ? c.dim(`id:${agentId}`) : '',
    branch ? `${branch}${dirtyCount ? `*${dirtyCount}` : ''}` : '',
    usage ? `${(usage.promptTokens || 0).toLocaleString()}in/${(usage.outputTokens || 0).toLocaleString()}out` : '',
    usage?.lastTps ? `${usage.lastTps.toFixed(1)}t/s` : '',
    ctxMeter,
    `think:${think}`,
    modeBadge,
  ].filter(Boolean);
  return c.dim('─ ') + parts.join(c.dim(' · '));
}

export function extractInlineDiff(resultText = '', maxLines = 10) {
  const text = String(resultText || '').replace(/\r\n/g, '\n');
  if (!text) return { lines: [], hiddenCount: 0 };
  const raw = text.split('\n');
  const diffLines = [];
  let inPreview = false;
  for (const l of raw) {
    if (/^Diff preview\b/.test(l)) { inPreview = true; continue; }
    if (inPreview) {
      if (/^[+-]\s+\d+\|/.test(l)) { diffLines.push(l); continue; }
      if (diffLines.length && !/^[+-]\s+\d+\|/.test(l)) inPreview = false;
    }
    if (/^(?:--- |\+\+\+ |@@ )/.test(l) || (/^[+-]/.test(l) && !/^[+-]{3}/.test(l) && /\n@@ /.test(text))) {
      diffLines.push(l);
    }
  }
  if (!diffLines.length) return { lines: [], hiddenCount: 0 };
  const shown = diffLines.slice(0, maxLines);
  return { lines: shown, hiddenCount: Math.max(0, diffLines.length - shown.length) };
}

export function formatToolDetail(entry = {}, { color = true, maxLines = 80 } = {}) {
  const c = makeStyle(color);
  const name = String(entry.name || 'tool');
  const argsJson = JSON.stringify(entry.args || {});
  const raw = String(entry.result || '').replace(/\r\n/g, '\n').trimEnd();
  if (!raw) return `${c.bold(name)}(${c.gray(argsJson)})\n  ${c.dim('(no output)')}`;
  const all = raw.split('\n');
  const clipped = all.slice(0, maxLines).map((l) => {
    if (/^[+-]\s+\d+\||^\+(?!\+\+)/.test(l)) return c.green(l);
    if (/^-\s+\d+\||^-(?!-)/.test(l)) return c.red(l);
    if (/^@@/.test(l)) return c.cyan(l);
    return l;
  });
  if (all.length > maxLines) clipped.push(c.dim(`... (${all.length - maxLines} more lines omitted)`));
  return `${c.bold(name)}(${c.gray(argsJson)})\n${clipped.join('\n')}`;
}

export function listCoderSessions(agents = [], { excludeEval = true } = {}) {
  return (Array.isArray(agents) ? agents : [])
    .filter((a) => a && a.id && a.role === 'coder' && (!excludeEval || !/^eval /i.test(String(a.name || ''))))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

export function formatSessionList(sessions = [], { currentId = '', color = true } = {}) {
  const c = makeStyle(color);
  if (!sessions.length) return c.dim('(no saved Coder sessions yet)');
  return sessions.slice(0, 15).map((s, idx) => {
    const mark = s.id === currentId ? c.green('*') : ' ';
    const num = c.bold(`[${idx + 1}]`);
    const model = String(s.model || '').replace(/^cloud:[^/]+\//, '');
    const ws = s.workspace ? path.basename(String(s.workspace)) : '';
    const task = String(s.lastTask || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    return `${mark} ${num} ${c.cyan(s.id)}  ${s.status || 'idle'}  ${model}  ${c.dim(ws)}${task ? `  ${task}` : ''}`;
  }).join('\n');
}

export function createMultiLineBuffer() {
  let lines = [];
  let fence = false;
  return {
    isPending() {
      return fence || lines.length > 0;
    },
    reset() {
      lines = [];
      fence = false;
    },
    push(rawLine = '') {
      const line = String(rawLine ?? '');
      if (!fence && lines.length === 0 && line.trimStart().startsWith('"""')) {
        const afterOpen = line.trimStart().slice(3);
        const closeIdx = afterOpen.indexOf('"""');
        if (closeIdx >= 0) {
          return { ready: true, text: afterOpen.slice(0, closeIdx) };
        }
        fence = true;
        lines.push(afterOpen);
        return { ready: false, prompt: '… ' };
      }
      if (fence) {
        const closeIdx = line.indexOf('"""');
        if (closeIdx >= 0) {
          lines.push(line.slice(0, closeIdx));
          const text = lines.join('\n').replace(/^\n+|\n+$/g, '');
          lines = [];
          fence = false;
          return { ready: true, text };
        }
        lines.push(line);
        return { ready: false, prompt: '… ' };
      }
      if (/\\$/.test(line) && !/\\\\$/.test(line)) {
        lines.push(line.slice(0, -1));
        return { ready: false, prompt: '… ' };
      }
      if (lines.length > 0) {
        lines.push(line);
        const text = lines.join('\n');
        lines = [];
        return { ready: true, text };
      }
      return { ready: true, text: line };
    },
  };
}

export function defaultHistoryFile(env = process.env, homedir = os.homedir()) {
  return env?.RUVO_CODER_HISTORY || path.join(homedir, '.ruvo-coder-history');
}

export function loadHistory(filePath, max = 200) {
  if (!filePath) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const items = raw.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    const deduped = [];
    for (const item of items) {
      if (deduped.at(-1) !== item) deduped.push(item);
    }
    return deduped.slice(-max).reverse(); // readline expects newest at index 0
  } catch { /* missing or unreadable history file */
    return [];
  }
}

export function appendHistory(filePath, line, _max = 200) {
  if (!filePath) return;
  const single = String(line || '').replace(/\r?\n/g, ' ').trim();
  if (!single) return;
  try {
    let lastLine = '';
    let needsLeadingNewline = false;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > 0) {
        const tailLen = Math.min(stat.size, 8192);
        const buf = Buffer.alloc(tailLen);
        const fd = fs.openSync(filePath, 'r');
        try {
          fs.readSync(fd, buf, 0, tailLen, stat.size - tailLen);
        } finally {
          fs.closeSync(fd);
        }
        const tail = buf.toString('utf8');
        needsLeadingNewline = !tail.endsWith('\n');
        lastLine = tail.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).at(-1) || '';
      }
    } catch { /* first history write */ }
    if (lastLine === single) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${needsLeadingNewline ? '\n' : ''}${single}\n`, 'utf8');
  } catch { /* best-effort history persistence */ }
}

export function formatJsonEvent(type, data = {}) {
  return JSON.stringify({ type, ts: new Date().toISOString(), ...data });
}

export function middleTruncatePath(p, maxLen = 46) {
  const s = String(p || '');
  if (s.length <= maxLen) return s;
  const keep = Math.max(8, Math.floor((maxLen - 3) / 2));
  return `${s.slice(0, keep)}...${s.slice(-(maxLen - 3 - keep))}`;
}

export function formatDiffBlock(diffLines = [], { color = true, hiddenCount = 0 } = {}) {
  const c = makeStyle(color);
  if (!Array.isArray(diffLines) || !diffLines.length) return [];
  const entries = [];
  let oldLine = 1;
  let newLine = 1;
  let maxNumWidth = 2;

  for (const raw of diffLines) {
    const line = String(raw || '');
    const hunk = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      entries.push({ kind: 'hunk', line });
      continue;
    }
    if (/^(?:---|\+\+\+)\s/.test(line)) {
      entries.push({ kind: 'hdr', line });
      continue;
    }
    const numPref = line.match(/^([+-])\s*(\d+)\|\s?(.*)$/);
    if (numPref) {
      const num = numPref[2];
      maxNumWidth = Math.max(maxNumWidth, num.length);
      entries.push({ kind: numPref[1] === '+' ? 'add' : 'del', num, code: numPref[3] });
      continue;
    }
    if (line.startsWith('+')) {
      const num = String(newLine++);
      maxNumWidth = Math.max(maxNumWidth, num.length);
      entries.push({ kind: 'add', num, code: line.slice(1) });
      continue;
    }
    if (line.startsWith('-')) {
      const num = String(oldLine++);
      maxNumWidth = Math.max(maxNumWidth, num.length);
      entries.push({ kind: 'del', num, code: line.slice(1) });
      continue;
    }
    const ctxNum = String(newLine++);
    oldLine++;
    maxNumWidth = Math.max(maxNumWidth, ctxNum.length);
    entries.push({ kind: 'ctx', num: ctxNum, code: line.startsWith(' ') ? line.slice(1) : line });
  }

  const maxCodeLen = Math.max(24, ...entries.map((e) => (e.code ? e.code.length : 0)));
  const out = entries.map((e, idx) => {
    const prefix = idx === 0 ? `  ${c.gray('⎿')}  ` : '     ';
    if (e.kind === 'hdr') return `${prefix}${c.bold(e.line)}`;
    if (e.kind === 'hunk') return `${prefix}${c.cyan(e.line)}`;
    const numStr = String(e.num || '').padStart(maxNumWidth, ' ');
    if (e.kind === 'add') {
      const cell = ` ${numStr} + ${String(e.code || '').padEnd(maxCodeLen)} `;
      return `${prefix}${c.bgAdd(cell)}`;
    }
    if (e.kind === 'del') {
      const cell = ` ${numStr} - ${String(e.code || '').padEnd(maxCodeLen)} `;
      return `${prefix}${c.bgDel(cell)}`;
    }
    return `${prefix}${c.dim(` ${numStr}   ${e.code || ''}`)}`;
  });

  if (hiddenCount > 0) {
    out.push(`     ${c.dim(`… +${hiddenCount} lines (ctrl+o to expand)`)}`);
  }
  return out;
}

export function formatPlanPanel(plan = [], { color = true } = {}) {
  const c = makeStyle(color);
  if (!Array.isArray(plan) || !plan.length) return c.dim('(no active todos)');
  const done = plan.filter((s) => String(s?.status || '') === 'done').length;
  const head = `${c.green('●')} ${c.bold('Update Todos')} ${c.dim(`(${done}/${plan.length} done)`)}`;
  const rows = plan.map((s, idx) => {
    const st = String(s?.status || 'pending');
    const stepText = String(s?.step ?? s ?? '');
    const mark = st === 'done'
      ? c.green('☒')
      : st === 'in_progress'
        ? c.cyan('☐')
        : st === 'skipped'
          ? c.gray('☒')
          : c.gray('☐');
    const text = st === 'done' || st === 'skipped' ? c.dim(stepText) : st === 'in_progress' ? c.bold(stepText) : stepText;
    const prefix = idx === 0 ? `  ${c.gray('⎿')}  ` : '     ';
    return `${prefix}${mark} ${text}`;
  });
  return [head, ...rows].join('\n');
}

export function formatBoxTop(width = 76, label = '', color = true) {
  const c = makeStyle(color);
  const w = Math.max(40, width);
  const inner = w - 2;
  const tag = String(label || '').trim();
  if (!tag || tag.length + 6 >= inner) return c.gray(`╭${'─'.repeat(inner)}╮`);
  const cleanTag = tag.slice(0, inner - 8);
  const leftFill = Math.max(2, inner - cleanTag.length - 3);
  return `${c.gray(`╭${'─'.repeat(leftFill)} `)}${c.dim(cleanTag)}${c.gray(' ─╮')}`;
}

export function formatInputBox({
  lines = [''],
  width = 76,
  label = '',
  placeholder = 'Try "fix a bug" or type / for commands',
  color = true,
} = {}) {
  const c = makeStyle(color);
  const w = Math.max(40, width);
  const inner = w - 2;
  const rowsList = Array.isArray(lines) && lines.length ? lines : [''];
  const isEmpty = rowsList.length === 1 && rowsList[0] === '';
  const top = formatBoxTop(w, label, color);
  const bot = c.gray(`╰${'─'.repeat(inner)}╯`);
  const body = rowsList.map((raw, idx) => {
    const lead = idx === 0 ? `${c.bold(c.cyan('❯'))} ` : '  ';
    const content = isEmpty && idx === 0 ? c.dim(placeholder) : String(raw || '');
    const text = `${lead}${content}`;
    const vis = stripAnsi(text).length;
    const shown = vis > inner - 2 ? `${text.slice(0, inner - 5)}...` : text;
    const pad = Math.max(0, inner - 2 - stripAnsi(shown).length);
    return `${c.gray('│')} ${shown}${' '.repeat(pad)} ${c.gray('│')}`;
  });
  return [top, ...body, bot].join('\n');
}

export function formatHintLine({
  permissionMode = 'ask',
  autoApprove = false,
  model = '',
  usedTokens = 0,
  ctxSize = 0,
  width = 76,
  color = true,
} = {}) {
  const c = makeStyle(color);
  const mode = permissionMode || (autoApprove ? 'auto' : 'ask');
  let left = c.dim('? for shortcuts');
  if (mode === 'accept-edits') left = `${c.green('⏵⏵ accept edits on')} ${c.dim('(shift+tab to cycle)')}`;
  else if (mode === 'plan') left = `${c.magenta('⏸ plan mode on')} ${c.dim('(shift+tab to cycle)')}`;
  else if (mode === 'auto' || (mode === 'ask' && autoApprove)) left = `${c.yellow('⏵⏵ auto mode on')} ${c.dim('(shift+tab to cycle)')}`;

  const shortModel = String(model || '').replace(/^cloud:[^/]+\//, '');
  let ctxTag = '';
  if (Number(ctxSize) > 0) {
    const pct = Math.min(999, Math.round((Math.max(0, Number(usedTokens) || 0) / Number(ctxSize)) * 100));
    const txt = `ctx ${pct}%`;
    ctxTag = pct >= 85 ? c.red(txt) : pct >= 65 ? c.yellow(txt) : c.dim(txt);
  }
  const rightParts = [shortModel ? c.dim(shortModel) : '', ctxTag].filter(Boolean);
  const right = rightParts.join(c.dim(' · '));
  if (!right) return `  ${left}`;
  const gap = Math.max(2, width - 2 - stripAnsi(left).length - stripAnsi(right).length);
  return `  ${left}${' '.repeat(gap)}${right}`;
}

export function formatPickerMenu(items = [], { selected = 0, maxVisible = 7, width = 76, color = true } = {}) {
  const c = makeStyle(color);
  if (!Array.isArray(items) || !items.length) return '';
  const sel = Math.max(0, Math.min(items.length - 1, Number(selected) || 0));
  const half = Math.floor(maxVisible / 2);
  let start = Math.max(0, sel - half);
  if (start + maxVisible > items.length) start = Math.max(0, items.length - maxVisible);
  const slice = items.slice(start, start + maxVisible);
  const nameCol = Math.min(28, Math.max(12, ...slice.map((m) => String(m?.name || m || '').length)) + 2);
  const lines = slice.map((item, i) => {
    const idx = start + i;
    const isSel = idx === sel;
    const name = String(item?.name || item || '');
    const desc = String(item?.desc || item?.description || '');
    const scopeTag = item?.scope && item.scope !== 'builtin' ? ` [${item.scope}]` : '';
    const maxDesc = Math.max(10, width - nameCol - 6);
    const shortDesc = `${desc}${scopeTag}`.slice(0, maxDesc);
    const ptr = isSel ? c.cyan('❯') : ' ';
    const label = isSel ? c.bold(c.cyan(name.padEnd(nameCol))) : c.cyan(name.padEnd(nameCol));
    return `  ${ptr} ${label}${shortDesc ? c.dim(shortDesc) : ''}`;
  });
  if (items.length > slice.length) {
    lines.push(`    ${c.dim(`(${items.length} matches · ↑/↓ select, Tab/Enter accept, Esc close)`)}`);
  }
  return lines.join('\n');
}

export function createPlanPanel({ write = (s) => process.stdout.write(s), isTTY = !!process.stdout.isTTY, color = true } = {}) {
  let renderedLines = 0;
  let atBottom = false;

  return {
    update(plan = []) {
      const box = formatPlanPanel(plan, { color });
      const lines = box.split('\n');
      if (isTTY && atBottom && renderedLines > 0) {
        write(`\x1b[${renderedLines}A\r\x1b[J`);
      }
      write(`${box}\n`);
      renderedLines = lines.length;
      atBottom = true;
      return box;
    },
    breakInPlace() {
      atBottom = false;
      renderedLines = 0;
    },
    isInPlaceActive() {
      return isTTY && atBottom && renderedLines > 0;
    },
  };
}

export function completeSlashWithDescriptions(prefix = '/', { workspace = process.cwd(), customCommands = null, homedir = os.homedir() } = {}) {
  const low = String(prefix || '/').toLowerCase();
  const seen = new Set();
  const merged = [];
  for (const item of BUILTIN_COMMAND_DOCS) {
    seen.add(item.name);
    merged.push({ name: item.name, desc: item.desc, scope: 'builtin' });
  }
  const customs = Array.isArray(customCommands) ? customCommands : loadCustomCommands(workspace, { homedir });
  for (const cc of customs) {
    const name = cc.name || (cc.cmd ? `/${cc.cmd}` : '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    merged.push({ name, desc: cc.description || cc.desc || 'Custom prompt command', scope: cc.scope || 'project' });
  }
  return merged.filter((m) => m.name.startsWith(low));
}

export function formatCommandCompletions(matches = [], { color = true } = {}) {
  const c = makeStyle(color);
  if (!matches.length) return '';
  const width = Math.min(24, Math.max(10, ...matches.map((m) => m.name.length)) + 2);
  return matches.map((m) => {
    const tag = m.scope && m.scope !== 'builtin' ? ` ${c.magenta(`[${m.scope}]`)}` : '';
    return `  ${c.cyan(m.name.padEnd(width))}${c.dim(m.desc || m.description || '')}${tag}`;
  }).join('\n');
}

export function formatCheckpointList(list = [], { color = true } = {}) {
  const c = makeStyle(color);
  if (!Array.isArray(list) || !list.length) return c.dim('(no checkpoints saved yet)');
  return list.map((x, idx) => {
    const num = c.bold(`[${idx + 1}]`);
    const kindTag = c.dim(x.kind || 'git');
    const safeTag = x.isSafety ? ` ${c.yellow('[safety]')}` : '';
    const extra = x.agentCreatedFiles?.length ? c.dim(` (${x.agentCreatedFiles.length} agent file)`) : '';
    return `  ${num} ${c.cyan(x.id)}  ${String(x.hash || '').slice(0, 7)}  ${kindTag}  ${x.label}${safeTag}${extra}  ${c.dim(x.time || '')}`;
  }).join('\n');
}

export function sortModelsForPicker(models = []) {
  const toolModels = (Array.isArray(models) ? models : []).filter((m) => m && m.name && m.tools);
  const rank = (m) => (/^auto:/i.test(m.name) ? 2 : /^cloud:/i.test(m.name) ? 1 : 0);
  return [...toolModels].sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)));
}

export function formatModelPicker(models = [], { activeModel = '', color = true } = {}) {
  const c = makeStyle(color);
  const sorted = sortModelsForPicker(models);
  if (!sorted.length) return c.dim('(no tool-capable models reported by server)');
  return sorted.map((m, idx) => {
    const mark = m.name === activeModel ? c.green('*') : ' ';
    const num = c.bold(`[${idx + 1}]`);
    const tag = billingTag(m);
    const tier = /^auto:/i.test(m.name)
      ? c.dim('auto')
      : /^cloud:/i.test(m.name)
        ? c.yellow(tag ? `cloud · [${tag}]` : 'cloud')
        : c.green(tag ? `local · free [${tag}]` : 'local · free');
    const ctxVal = Number(m.ctx || m.contextLength || 0);
    const ctx = ctxVal > 0 ? c.dim(`ctx ${Math.round(ctxVal / 1024)}k`) : '';
    const why = tag && m.billing?.why ? c.dim(`(${billingWhy(m).slice(0, 48)})`) : '';
    return `${mark} ${num} ${c.bold(m.name)}  ${tier}${ctx ? `  ${ctx}` : ''}${why ? `  ${why}` : ''}`;
  }).join('\n');
}

export function pickModelChoice(models = [], query = '') {
  const sorted = sortModelsForPicker(models);
  const q = String(query || '').trim();
  if (!q) return null;
  if (/^\d+$/.test(q)) {
    const idx = Number(q) - 1;
    return sorted[idx]?.name || null;
  }
  const low = q.toLowerCase();
  const exact = sorted.find((m) => m.name.toLowerCase() === low);
  if (exact) return exact.name;
  const partial = sorted.find((m) => m.name.toLowerCase().includes(low));
  return partial?.name || null;
}

export function formatHookResult(res = {}, { color = true } = {}) {
  const c = makeStyle(color);
  const evLabel = res.event ? ` ${c.dim(res.event)}` : '';
  const badge = res.blocked
    ? c.yellow('⊘ Hook blocked')
    : res.ok
      ? c.green('✓ Hook')
      : c.red('✗ Hook');
  const tag = res.timedOut
    ? c.yellow(' [timeout]')
    : (!res.ok && !res.blocked ? c.red(` [exit ${res.exitCode ?? 1}]`) : '');
  const head = `${badge}${evLabel}${c.dim('(')}${c.gray(res.command || '')}${c.dim(')')}${tag}`;
  const raw = res.output || res.reason || '';
  const lines = String(raw).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(0, 6);
  if (!lines.length) return head;
  const body = lines.map((l) => `  ${c.gray('⎿')}  ${res.ok ? c.dim(l) : c.red(l)}`).join('\n');
  return `${head}\n${body}`;
}

export function formatBestOfResult(msg = {}, { color = true } = {}) {
  const c = makeStyle(color);
  const lines = [];
  for (const cand of (Array.isArray(msg.candidates) ? msg.candidates : [])) {
    const badge = cand.testsPassed && cand.diagnosticsOk ? c.green('PASS') : c.yellow('FAIL');
    lines.push(`  ${badge} ${cand.label}: score=${cand.score}, tests=${cand.testsPassed}, diag=${cand.diagnosticsOk}, files=${Array.isArray(cand.changedFiles) ? cand.changedFiles.length : cand.changedFiles}, diff=${cand.diffLines}`);
  }
  if (msg.winner && msg.merged?.length) {
    lines.push(c.green(`✓ Best-of-${msg.count || msg.candidates?.length || 2} merged ${msg.winner.label} (${msg.merged.join(', ')})`));
  } else if (msg.conflicts?.length) {
    lines.push(c.red(`✗ Winner ${msg.winner?.label || ''} had merge conflicts: ${msg.conflicts.join(', ')}`));
  } else if (msg.error) {
    lines.push(c.red(`✗ Best-of failed: ${msg.error}`));
  } else {
    lines.push(c.yellow('No winning file changes were merged.'));
  }
  return lines.join('\n');
}
