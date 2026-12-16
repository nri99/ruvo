// Full-screen terminal UI engine (alt-screen, row-diff + DEC Mode 2026 flush, raw input decoder,
// pinned multi-line editor, scrollable transcript viewport, live dock, and overlays) for `asc`.
import fs from 'node:fs';
import path from 'node:path';
import {
  completeSlashWithDescriptions,
  displayWidth,
  formatBusyStatus,
  formatHintLine,
  formatPickerMenu,
  formatPlanPanel,
  formatTurnSummary,
  makeStyle,
  padDisplayRight,
  sliceDisplayCols,
  sortModelsForPicker,
  stripAnsi,
  approvalPreviewLines,
  renderMarkdownLite,
  wrapAnsiLines,
} from './coder-cli-ui.mjs';
import { billingTag } from '../public/modellist.js';

export const ENTER_ALT_SCREEN = '\x1b[?1049h';
export const EXIT_ALT_SCREEN = '\x1b[?1049l';
export const ENABLE_MOUSE = '\x1b[?1000h\x1b[?1006h';
export const DISABLE_MOUSE = '\x1b[?1006l\x1b[?1000l';
export const ENABLE_PASTE = '\x1b[?2004h';
export const DISABLE_PASTE = '\x1b[?2004l';
export const HIDE_CURSOR = '\x1b[?25l';
export const SHOW_CURSOR = '\x1b[?25h';
export const SYNC_START = '\x1b[?2026h';
export const SYNC_END = '\x1b[?2026l';

/** Terminal alt-screen + synchronized row-diff renderer with guaranteed idempotent cleanup. */
export function createScreenRenderer({
  stdin = process.stdin,
  stdout = process.stdout,
  altScreen = true,
  mouse = true,
  onResize = null,
  onFatal = null,
  onSignalExit = null,
  processRef = process,
} = {}) {
  let entered = false;
  let destroyed = false;
  let mouseEnabled = !!mouse;
  let pasteActive = false;
  let altActive = false;
  let prevRows = [];
  let lastCursor = null;
  let resizeTimer = null;

  const writeOut = (str, { sync = false } = {}) => {
    if (!str) return;
    if (sync && typeof stdout?.fd === 'number') {
      try {
        fs.writeSync(stdout.fd, str);
        return;
      } catch { /* fall back to stream write when fd is non-blocking/mocked */ }
    }
    try { stdout.write(str); } catch { /* ignore closed output stream during shutdown */ }
  };

  const restore = ({ sync = false } = {}) => {
    if (!entered && !altActive && !pasteActive && !mouseEnabled) return;
    let seq = '';
    if (mouseEnabled) seq += DISABLE_MOUSE;
    if (pasteActive) seq += DISABLE_PASTE;
    seq += SHOW_CURSOR;
    if (altActive) seq += EXIT_ALT_SCREEN;
    mouseEnabled = false;
    pasteActive = false;
    altActive = false;
    entered = false;
    prevRows = [];
    lastCursor = null;
    if (seq) writeOut(seq, { sync });
    try { stdin?.setRawMode?.(false); } catch { /* ignore raw mode restore failures */ }
  };

  const handleResize = () => {
    prevRows = [];
    lastCursor = null;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (!destroyed) onResize?.();
    }, 12);
    resizeTimer.unref?.();
  };

  const handleExit = () => restore({ sync: true });
  const handleSigTerm = () => {
    restore({ sync: true });
    detachLifecycle();
    if (typeof onSignalExit === 'function') onSignalExit('SIGTERM', 143);
    else if (processRef === process) process.exit(143);
  };
  const handleSigHup = () => {
    restore({ sync: true });
    detachLifecycle();
    if (typeof onSignalExit === 'function') onSignalExit('SIGHUP', 129);
    else if (processRef === process) process.exit(129);
  };
  const handleUncaught = (err) => {
    restore({ sync: true });
    detachLifecycle();
    if (typeof onFatal === 'function') onFatal(err);
    else {
      try { process.stderr.write(`${err?.stack || err}\n`); } catch { /* ignore */ }
      if (processRef === process) process.exit(1);
    }
  };

  function detachLifecycle() {
    if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = null; }
    stdout?.off?.('resize', handleResize);
    stdout?.removeListener?.('resize', handleResize);
    processRef?.off?.('exit', handleExit);
    processRef?.removeListener?.('exit', handleExit);
    processRef?.off?.('SIGTERM', handleSigTerm);
    processRef?.removeListener?.('SIGTERM', handleSigTerm);
    processRef?.off?.('SIGHUP', handleSigHup);
    processRef?.removeListener?.('SIGHUP', handleSigHup);
    processRef?.off?.('uncaughtException', handleUncaught);
    processRef?.removeListener?.('uncaughtException', handleUncaught);
  }

  return {
    enter() {
      if (entered || destroyed) return;
      entered = true;
      prevRows = [];
      lastCursor = null;
      let seq = '';
      if (altScreen) { seq += ENTER_ALT_SCREEN; altActive = true; }
      seq += ENABLE_PASTE;
      pasteActive = true;
      if (mouse) { seq += ENABLE_MOUSE; mouseEnabled = true; }
      else mouseEnabled = false;
      try { stdin?.setRawMode?.(true); } catch { /* stream without raw mode (e.g. PassThrough) */ }
      writeOut(seq);
      stdout?.on?.('resize', handleResize);
      processRef?.on?.('exit', handleExit);
      processRef?.on?.('SIGTERM', handleSigTerm);
      processRef?.on?.('SIGHUP', handleSigHup);
      processRef?.on?.('uncaughtException', handleUncaught);
    },
    setMouse(nextOn) {
      const want = !!nextOn;
      if (!entered || want === mouseEnabled) return want;
      mouseEnabled = want;
      writeOut(want ? ENABLE_MOUSE : DISABLE_MOUSE);
      return want;
    },
    isMouseEnabled() { return mouseEnabled; },
    invalidate() {
      prevRows = [];
      lastCursor = null;
    },
    getSize() {
      const cols = Math.max(40, Math.min(260, Number(stdout?.columns) || 88));
      const rows = Math.max(12, Math.min(120, Number(stdout?.rows) || 30));
      return { cols, rows };
    },
    flush({ rows = [], cursor = null } = {}) {
      if (destroyed || !entered) return false;
      const dirty = [];
      const maxLen = Math.max(prevRows.length, rows.length);
      for (let r = 0; r < maxLen; r++) {
        const nextRow = r < rows.length ? String(rows[r] ?? '') : '';
        if (prevRows[r] !== nextRow) dirty.push([r, nextRow]);
      }
      const nextCurKey = cursor
        ? `${cursor.visible === false ? 0 : 1}:${cursor.row || 1}:${cursor.col || 1}`
        : '0:1:1';
      const curChanged = nextCurKey !== lastCursor;
      if (!dirty.length && !curChanged) return false;

      let out = SYNC_START;
      if (dirty.length) out += HIDE_CURSOR;
      for (const [r, rowText] of dirty) {
        // Clear first, then write: a row that fills the last column leaves the cursor in the
        // "pending wrap" state, where a trailing erase-to-end-of-line (ESC[K) wipes that last
        // column on Windows Terminal/xterm, cutting off the right border of every box.
        out += `\x1b[${r + 1};1H\x1b[2K${rowText}`;
      }
      if (cursor && cursor.visible !== false) {
        const r = Math.max(1, Number(cursor.row) || 1);
        const c = Math.max(1, Number(cursor.col) || 1);
        out += `\x1b[${r};${c}H${SHOW_CURSOR}`;
      } else {
        out += HIDE_CURSOR;
      }
      out += SYNC_END;
      writeOut(out);
      prevRows = [...rows];
      lastCursor = nextCurKey;
      return true;
    },
    restore,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      restore({ sync: false });
      detachLifecycle();
    },
  };
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/** Incremental raw stdin byte/escape decoder emitting normalized key, mouse, and paste events. */
export function createInputDecoder({ onKey = () => {}, onMouse = () => {}, onPaste = () => {}, escTimeoutMs = 35 } = {}) {
  let pending = '';
  let inPaste = false;
  let pasteBuf = '';
  let escTimer = null;

  const clearEscTimer = () => {
    if (escTimer) { clearTimeout(escTimer); escTimer = null; }
  };

  const emitNamed = (name, extra = {}) => onKey({ name, ctrl: false, meta: false, shift: false, text: '', ...extra });

  const parseCsi = (seq) => {
    // SGR mouse: ESC [ < btn ; col ; row M|m
    const mMouse = seq.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/);
    if (mMouse) {
      const btn = Number(mMouse[1]);
      const x = Number(mMouse[2]);
      const y = Number(mMouse[3]);
      if ((btn & 64) === 64) {
        const kind = (btn & 3) === 0 ? 'wheel-up' : (btn & 3) === 1 ? 'wheel-down' : 'wheel';
        if (kind !== 'wheel') onMouse({ kind, x, y });
      }
      return true;
    }
    const fixed = {
      '\x1b[A': ['up', {}], '\x1bOA': ['up', {}],
      '\x1b[B': ['down', {}], '\x1bOB': ['down', {}],
      '\x1b[C': ['right', {}], '\x1bOC': ['right', {}],
      '\x1b[D': ['left', {}], '\x1bOD': ['left', {}],
      '\x1b[H': ['home', {}], '\x1bOH': ['home', {}], '\x1b[1~': ['home', {}], '\x1b[7~': ['home', {}],
      '\x1b[F': ['end', {}], '\x1bOF': ['end', {}], '\x1b[4~': ['end', {}], '\x1b[8~': ['end', {}],
      '\x1b[5~': ['pageup', {}],
      '\x1b[6~': ['pagedown', {}],
      '\x1b[3~': ['delete', {}],
      '\x1b[Z': ['tab', { shift: true }],
      '\x1b[1;5D': ['left', { ctrl: true }], '\x1b[5D': ['left', { ctrl: true }],
      '\x1b[1;5C': ['right', { ctrl: true }], '\x1b[5C': ['right', { ctrl: true }],
      '\x1b[1;5A': ['up', { ctrl: true }], '\x1b[1;5B': ['down', { ctrl: true }],
      '\x1b[1;5H': ['home', { ctrl: true }], '\x1b[1;5F': ['end', { ctrl: true }],
      '\x1b[13;2u': ['return', { shift: true }], '\x1b[27;2;13~': ['return', { shift: true }],
      '\x1b[13;5u': ['return', { ctrl: true }], '\x1b[13;3u': ['return', { meta: true }],
      '\x1b[13;1u': ['return', {}], '\x1b[13u': ['return', {}],
    };
    if (fixed[seq]) {
      const [name, mods] = fixed[seq];
      emitNamed(name, mods);
      return true;
    }
    return false;
  };

  const processBuffer = () => {
    clearEscTimer();
    while (pending.length) {
      if (inPaste) {
        const endIdx = pending.indexOf(PASTE_END);
        if (endIdx < 0) {
          // Retain potential partial end marker at tail
          let hold = 0;
          for (let k = Math.min(pending.length, PASTE_END.length - 1); k > 0; k--) {
            if (PASTE_END.startsWith(pending.slice(-k))) { hold = k; break; }
          }
          pasteBuf += pending.slice(0, pending.length - hold);
          pending = pending.slice(pending.length - hold);
          return;
        }
        pasteBuf += pending.slice(0, endIdx);
        pending = pending.slice(endIdx + PASTE_END.length);
        inPaste = false;
        const normalized = pasteBuf.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        pasteBuf = '';
        if (normalized) onPaste(normalized);
        continue;
      }

      if (pending.startsWith(PASTE_START)) {
        pending = pending.slice(PASTE_START.length);
        inPaste = true;
        pasteBuf = '';
        continue;
      }

      const ch = pending[0];
      if (ch === '\x1b') {
        if (pending.length === 1) {
          escTimer = setTimeout(() => {
            escTimer = null;
            if (pending === '\x1b') {
              pending = '';
              emitNamed('escape');
            }
          }, escTimeoutMs);
          escTimer.unref?.();
          return;
        }
        if (PASTE_START.startsWith(pending)) return; // partial bracketed paste marker
        const next = pending[1];
        if (next === '[') {
          const m = pending.match(/^\x1b\[[0-9;<>?]*[A-Za-z~]/);
          if (!m) {
            if (pending.length > 24) { pending = pending.slice(2); continue; } // drop malformed escape
            return;
          }
          const seq = m[0];
          pending = pending.slice(seq.length);
          parseCsi(seq);
          continue;
        }
        if (next === 'O') {
          if (pending.length < 3) return;
          const seq = pending.slice(0, 3);
          pending = pending.slice(3);
          parseCsi(seq);
          continue;
        }
        pending = pending.slice(2);
        if (next === '\r' || next === '\n') emitNamed('return', { meta: true });
        else if (next === '\x7f' || next === '\x08') emitNamed('backspace', { meta: true });
        else emitNamed(next.toLowerCase(), { meta: true, shift: next >= 'A' && next <= 'Z', text: next });
        continue;
      }

      if (ch === '\r') {
        pending = pending.startsWith('\r\n') ? pending.slice(2) : pending.slice(1);
        emitNamed('return');
        continue;
      }
      if (ch === '\n') { pending = pending.slice(1); emitNamed('return'); continue; }
      if (ch === '\t') { pending = pending.slice(1); emitNamed('tab'); continue; }
      if (ch === '\x7f' || ch === '\x08') { pending = pending.slice(1); emitNamed('backspace'); continue; }
      const code = ch.charCodeAt(0);
      if (code >= 1 && code <= 26) {
        pending = pending.slice(1);
        emitNamed(String.fromCharCode(96 + code), { ctrl: true });
        continue;
      }
      if (code < 32) { pending = pending.slice(1); continue; }

      // Consume surrogate pair / complete codepoint cleanly
      const cp = pending.codePointAt(0);
      const cpLen = cp > 0xffff ? 2 : 1;
      const text = pending.slice(0, cpLen);
      pending = pending.slice(cpLen);
      onKey({ name: text, ctrl: false, meta: false, shift: false, text });
    }
  };

  return {
    feed(chunk) {
      if (chunk === undefined || chunk === null) return;
      pending += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      processBuffer();
    },
    destroy() {
      clearEscTimer();
      pending = '';
      pasteBuf = '';
      inPaste = false;
    },
  };
}

export function createEditorState(history = []) {
  return {
    lines: [''],
    row: 0,
    col: 0,
    history: Array.isArray(history) ? [...history] : [],
    historyIdx: -1,
    draft: null,
  };
}

export function editorText(editor) {
  return (editor?.lines || ['']).join('\n');
}

function clampPos(lines, row, col) {
  const r = Math.max(0, Math.min(lines.length - 1, row));
  const c = Math.max(0, Math.min(lines[r].length, col));
  return { row: r, col: c };
}

/** Pure multi-line input editor reducer supporting editing, paste, backlog newlines, and history. */
export function reduceEditor(editor, ev = {}) {
  const ed = editor || createEditorState();
  const lines = [...(ed.lines?.length ? ed.lines : [''])];
  let { row, col, history, historyIdx, draft } = ed;
  ({ row, col } = clampPos(lines, row, col));

  const out = (nextLines, nextRow, nextCol, extra = {}) => ({
    editor: {
      lines: nextLines,
      row: nextRow,
      col: nextCol,
      history: extra.history ?? history,
      historyIdx: extra.historyIdx !== undefined ? extra.historyIdx : -1,
      draft: extra.draft !== undefined ? extra.draft : null,
    },
    submit: extra.submit ?? null,
    handled: extra.handled !== false,
  });

  if (ev.type === 'paste' && typeof ev.text === 'string') {
    const pasteLines = ev.text.split('\n');
    const cur = lines[row];
    const before = cur.slice(0, col);
    const after = cur.slice(col);
    if (pasteLines.length === 1) {
      lines[row] = `${before}${pasteLines[0]}${after}`;
      return out(lines, row, col + pasteLines[0].length);
    }
    const inserted = [
      `${before}${pasteLines[0]}`,
      ...pasteLines.slice(1, -1),
      `${pasteLines.at(-1)}${after}`,
    ];
    lines.splice(row, 1, ...inserted);
    return out(lines, row + inserted.length - 1, pasteLines.at(-1).length);
  }

  const name = ev.name || '';
  if (name === 'return') {
    if (ev.shift || ev.meta || ev.ctrl) {
      const cur = lines[row];
      lines.splice(row, 1, cur.slice(0, col), cur.slice(col));
      return out(lines, row + 1, 0);
    }
    const full = lines.join('\n');
    const curLine = lines[row];
    // Trailing single backslash acts as multi-line continuation (matching inline REPL)
    if (row === lines.length - 1 && col === curLine.length && /\\$/.test(curLine) && !/\\\\$/.test(curLine)) {
      lines[row] = curLine.slice(0, -1);
      lines.push('');
      return out(lines, row + 1, 0);
    }
    const trimmed = full.trim();
    const nextHist = trimmed && history[0] !== trimmed ? [trimmed, ...history].slice(0, 200) : history;
    return {
      editor: { lines: [''], row: 0, col: 0, history: nextHist, historyIdx: -1, draft: null },
      submit: full,
      handled: true,
    };
  }

  if (name === 'backspace') {
    if (col > 0) {
      const cur = lines[row];
      lines[row] = cur.slice(0, col - 1) + cur.slice(col);
      return out(lines, row, col - 1);
    }
    if (row > 0) {
      const prevLen = lines[row - 1].length;
      lines[row - 1] += lines[row];
      lines.splice(row, 1);
      return out(lines, row - 1, prevLen);
    }
    return out(lines, row, col);
  }

  if (name === 'delete') {
    const cur = lines[row];
    if (col < cur.length) {
      lines[row] = cur.slice(0, col) + cur.slice(col + 1);
      return out(lines, row, col);
    }
    if (row < lines.length - 1) {
      lines[row] += lines[row + 1];
      lines.splice(row + 1, 1);
      return out(lines, row, col);
    }
    return out(lines, row, col);
  }

  if (name === 'left' && !ev.ctrl) {
    if (col > 0) return out(lines, row, col - 1, { historyIdx, draft });
    if (row > 0) return out(lines, row - 1, lines[row - 1].length, { historyIdx, draft });
    return out(lines, row, col, { historyIdx, draft });
  }
  if (name === 'right' && !ev.ctrl) {
    if (col < lines[row].length) return out(lines, row, col + 1, { historyIdx, draft });
    if (row < lines.length - 1) return out(lines, row + 1, 0, { historyIdx, draft });
    return out(lines, row, col, { historyIdx, draft });
  }
  if (name === 'left' && ev.ctrl) {
    const leftText = lines[row].slice(0, col);
    const m = leftText.match(/\S+\s*$/);
    return out(lines, row, m ? col - m[0].length : 0, { historyIdx, draft });
  }
  if (name === 'right' && ev.ctrl) {
    const rightText = lines[row].slice(col);
    const m = rightText.match(/^\s*\S+/);
    return out(lines, row, m ? col + m[0].length : lines[row].length, { historyIdx, draft });
  }

  if (name === 'home' || (ev.ctrl && name === 'a')) return out(lines, row, 0, { historyIdx, draft });
  if (name === 'end' || (ev.ctrl && name === 'e')) return out(lines, row, lines[row].length, { historyIdx, draft });

  if (ev.ctrl && name === 'u') {
    if (col > 0) {
      lines[row] = lines[row].slice(col);
      return out(lines, row, 0);
    }
    return out([''], 0, 0);
  }
  if (ev.ctrl && name === 'k') {
    lines[row] = lines[row].slice(0, col);
    return out(lines, row, col);
  }
  if (ev.ctrl && name === 'w') {
    const before = lines[row].slice(0, col);
    const after = lines[row].slice(col);
    const stripped = before.replace(/\S+\s*$/, '');
    lines[row] = `${stripped}${after}`;
    return out(lines, row, stripped.length);
  }

  if (name === 'up' && !ev.ctrl) {
    if (row > 0) return out(lines, row - 1, Math.min(col, lines[row - 1].length), { historyIdx, draft });
    if (!history.length) return out(lines, row, col, { historyIdx, draft });
    const nextIdx = historyIdx < 0 ? 0 : Math.min(history.length - 1, historyIdx + 1);
    const savedDraft = historyIdx < 0 ? [...lines] : draft;
    const item = String(history[nextIdx] || '').split('\n');
    return out(item, item.length - 1, item.at(-1).length, { historyIdx: nextIdx, draft: savedDraft });
  }
  if (name === 'down' && !ev.ctrl) {
    if (row < lines.length - 1) return out(lines, row + 1, Math.min(col, lines[row + 1].length), { historyIdx, draft });
    if (historyIdx < 0) return out(lines, row, col, { historyIdx, draft });
    if (historyIdx === 0) {
      const restored = draft?.length ? [...draft] : [''];
      return out(restored, restored.length - 1, restored.at(-1).length, { historyIdx: -1, draft: null });
    }
    const nextIdx = historyIdx - 1;
    const item = String(history[nextIdx] || '').split('\n');
    return out(item, item.length - 1, item.at(-1).length, { historyIdx: nextIdx, draft });
  }

  if (ev.text && !ev.ctrl && !ev.meta) {
    const cur = lines[row];
    lines[row] = cur.slice(0, col) + ev.text + cur.slice(col);
    return out(lines, row, col + ev.text.length);
  }

  return { editor: { lines, row, col, history, historyIdx, draft }, submit: null, handled: false };
}

export function createTuiState({
  workspace = process.cwd(),
  model = '',
  permissionMode = 'ask',
  autoApprove = false,
  color = true,
  history = [],
  mouseEnabled = true,
} = {}) {
  return {
    workspace,
    workspaceLabel: path.basename(workspace || '') || workspace || 'workspace',
    model,
    permissionMode,
    autoApprove: !!autoApprove,
    color: !!color,
    mouseEnabled: !!mouseEnabled,
    usedTokens: 0,
    ctxSize: 0,
    blocks: [],
    followBottom: true,
    scrollOffset: 0,
    unreadLines: 0,
    spinner: {
      active: false,
      phase: 'Thinking…',
      startedAt: 0,
      thoughtMs: 0,
      thinkingSince: 0,
      frame: 0,
      stats: { promptTokens: 0, outputTokens: 0, tokensPerSec: null, usedTokens: 0, ctxSize: 0 },
    },
    plan: [],
    queued: [],
    activeRun: false,
    editor: createEditorState(history),
    overlay: null,
  };
}

export function appendTranscriptBlock(state, block) {
  const b = { id: block.id || `b-${state.blocks.length + 1}`, version: 1, expanded: false, ...block };
  state.blocks.push(b);
  if (!state.followBottom) state.unreadLines += 1;
  return b;
}

export function upsertTranscriptBlock(state, id, updater) {
  const existing = state.blocks.find((b) => b.id === id);
  if (!existing) return appendTranscriptBlock(state, updater(null));
  const updated = updater(existing);
  Object.assign(existing, updated);
  existing.version = (existing.version || 1) + 1;
  existing._cache = null;
  if (!state.followBottom) state.unreadLines += 1;
  return existing;
}

export function toggleLatestToolBlock(state) {
  for (let i = state.blocks.length - 1; i >= 0; i--) {
    if (state.blocks[i].kind === 'tool') {
      state.blocks[i].expanded = !state.blocks[i].expanded;
      state.blocks[i].version = (state.blocks[i].version || 1) + 1;
      state.blocks[i]._cache = null;
      return state.blocks[i];
    }
  }
  return null;
}

function renderBlockRaw(block, { color, formatToolCall, now }) {
  const c = makeStyle(color);
  switch (block.kind) {
    case 'banner': return String(block.text || '');
    case 'user': {
      const txt = String(block.text || '').trim();
      return `${c.bold(c.cyan('❯'))} ${txt.replace(/\n/g, '\n  ')}`;
    }
    case 'tool': return formatToolCall ? formatToolCall(block.event, { color, expanded: !!block.expanded }) : String(block.text || '');
    case 'toolOutput': {
      const chunk = String(block.text || '').trimEnd();
      return chunk ? chunk.split('\n').map((l) => `  ${c.gray('│')} ${c.dim(l)}`).join('\n') : '';
    }
    case 'assistant': {
      const txt = renderMarkdownLite(String(block.text || '').trim(), color);
      return txt ? `${c.white('●')} ${txt.replace(/\n/g, '\n  ')}` : '';
    }
    case 'notice': return `  ${c.dim(`· ${block.text || ''}`)}`;
    case 'error': return c.red(`✗ ${block.text || ''}`);
    case 'summary': return formatTurnSummary({ ...(block.data || {}), color, now: block.data?.now || new Date(now) });
    default: return String(block.text || '');
  }
}

/** Wrap each line to the width, continuing under its text rather than at column 0: "● answer…",
 *  "  - bullet…", "  1. step…" and indented tool output keep their indent when they wrap. */
export function wrapHanging(raw, width) {
  return String(raw).split('\n').flatMap((line) => {
    const plain = stripAnsi(line);
    const lead = plain.match(/^(\s*)(?:[●❯✻⎿│]\s+|[-*•]\s+|\d+[.)]\s+)?/)[0].length;
    const indent = Math.min(lead, Math.floor(width / 2));
    if (!indent) return wrapAnsiLines(line, width);
    const pieces = wrapAnsiLines(line, width - indent);
    return [pieces[0], ...pieces.slice(1).map((p) => `${' '.repeat(indent)}${p}`)];
  });
}

export function getWrappedTranscriptLines(state, cols, { formatToolCall, now = Date.now() } = {}) {
  const width = Math.max(24, cols);
  const lines = [];
  for (let i = 0; i < state.blocks.length; i++) {
    const b = state.blocks[i];
    const cache = b._cache;
    let wrapped;
    if (cache && cache.width === width && cache.version === b.version && cache.expanded === !!b.expanded && cache.color === state.color) {
      wrapped = cache.lines;
    } else {
      const raw = renderBlockRaw(b, { color: state.color, formatToolCall, now });
      wrapped = raw ? wrapHanging(raw, width) : [];
      b._cache = { width, version: b.version, expanded: !!b.expanded, color: state.color, lines: wrapped };
    }
    if (!wrapped.length) continue;
    if (lines.length && (b.kind === 'user' || b.kind === 'summary' || b.kind === 'assistant')) lines.push('');
    lines.push(...wrapped);
    if (b.kind === 'summary') lines.push('');
  }
  while (lines.length && lines.at(-1) === '') lines.pop();
  return lines;
}

function renderDockedInputBox(state, width, maxBodyRows = 5) {
  const c = makeStyle(state.color);
  const w = Math.max(40, width);
  const inner = w - 2;
  const maxContent = Math.max(8, inner - 4); // "│ ❯ " (4) + content + " │" (2) = w, inner = w - 2, prefix inside box is " ❯ " or "   " (3) + right space (1)
  const rawLines = state.editor?.lines?.length ? state.editor.lines : [''];
  const isEmpty = rawLines.length === 1 && rawLines[0] === '';
  const placeholder = 'Try "fix a bug" or type / for commands';

  const edRow = Math.max(0, Math.min(rawLines.length - 1, state.editor?.row || 0));
  const edCol = Math.max(0, Math.min(rawLines[edRow].length, state.editor?.col || 0));
  let startRow = 0;
  if (rawLines.length > maxBodyRows) {
    startRow = Math.max(0, Math.min(rawLines.length - maxBodyRows, edRow - maxBodyRows + 1));
  }
  const visibleSlice = rawLines.slice(startRow, startRow + maxBodyRows);

  const label = state.workspaceLabel || 'workspace';
  const cleanTag = label.length + 8 >= w ? '' : label.slice(0, w - 10);
  const top = cleanTag
    ? `${c.gray(`╭${'─'.repeat(Math.max(2, inner - cleanTag.length - 3))} `)}${c.dim(cleanTag)}${c.gray(' ─╮')}`
    : c.gray(`╭${'─'.repeat(inner)}╮`);
  const bot = c.gray(`╰${'─'.repeat(inner)}╯`);

  let cursorColOffset = 0;
  let cursorRowOffset = 1 + (edRow - startRow);
  const body = visibleSlice.map((raw, idx) => {
    const absIdx = startRow + idx;
    const lead = absIdx === 0 ? `${c.bold(c.cyan('❯'))} ` : c.dim('… ');
    if (isEmpty && absIdx === 0) {
      const clip = sliceDisplayCols(placeholder, maxContent);
      const pad = Math.max(0, maxContent - displayWidth(clip));
      cursorColOffset = 4; // 1-based col inside box: '│'(1) + ' '(2) + '❯'(3) + ' '(4) -> next is col 5
      return `${c.gray('│')} ${lead}${c.dim(clip)}${' '.repeat(pad)} ${c.gray('│')}`;
    }
    let sliceStart = 0;
    let shownRaw = raw;
    if (absIdx === edRow) {
      const beforeCursor = raw.slice(0, edCol);
      const beforeW = displayWidth(beforeCursor);
      if (beforeW > maxContent - 2) {
        sliceStart = Math.max(0, edCol - Math.floor(maxContent / 2));
        shownRaw = `…${raw.slice(sliceStart)}`;
        const shownBefore = `…${raw.slice(sliceStart, edCol)}`;
        cursorColOffset = Math.min(maxContent, displayWidth(shownBefore));
      } else {
        cursorColOffset = beforeW;
      }
    }
    const clip = sliceDisplayCols(shownRaw, maxContent);
    const pad = Math.max(0, maxContent - displayWidth(clip));
    return `${c.gray('│')} ${lead}${clip}${' '.repeat(pad)} ${c.gray('│')}`;
  });

  return {
    rows: [top, ...body, bot],
    cursorRowOffset,
    cursorCol1Based: 5 + Math.max(0, Math.min(maxContent, cursorColOffset)),
  };
}

function renderOverlayBox(overlay, width, color, modelName) {
  const c = makeStyle(color);
  const w = Math.max(40, width);
  const inner = w - 2;
  const maxText = Math.max(12, inner - 2);
  const frameRow = (txt) => `${c.gray('│')} ${padDisplayRight(txt, maxText)} ${c.gray('│')}`;
  // A top border that reaches the right edge, like the bottom one (pickers used to stop short with "─╮").
  const boxTop = (label) => `${c.cyan('╭─')} ${label} ${c.cyan(`${'─'.repeat(Math.max(1, w - 5 - displayWidth(label)))}╮`)}`;

  if (overlay.kind === 'cmd' || overlay.kind === 'file') {
    const menu = formatPickerMenu(overlay.items || [], { selected: overlay.selected || 0, maxVisible: 7, width: w, color });
    return menu ? menu.split('\n') : [];
  }

  if (overlay.kind === 'approval') {
    const ev = overlay.ev || {};
    // Long lines wrap (indented) instead of being cut at the box edge: the person must see the whole command
    // they approve (2026-12-16: "cd …; node scripts/coder-cli-tui" hid the rest of a long command).
    const wrapped = [];
    for (const l of approvalPreviewLines(ev, { maxLines: 8 })) {
      let rest = l;
      let first = true;
      do {
        const head = sliceDisplayCols(rest, first ? maxText : maxText - 2);
        wrapped.push(first ? head : `  ${head}`);
        rest = rest.slice(head.length);
        first = false;
        if (!head.length) break;
      } while (rest.length);
    }
    const MAX_PREVIEW_ROWS = 14;
    const preview = wrapped.length > MAX_PREVIEW_ROWS
      ? [...wrapped.slice(0, MAX_PREVIEW_ROWS - 1), `… +${wrapped.length - (MAX_PREVIEW_ROWS - 1)} more lines`]
      : wrapped;
    const reason = ev.approval ? sliceDisplayCols(String(ev.approval).replace(/\s+/g, ' ').trim(), maxText) : '';
    const opts = [
      '1. Yes',
      '2. Yes, and don\'t ask again for this session',
      '3. No, and tell Ruvo what to do differently (esc)',
    ];
    const sel = Math.max(0, Math.min(2, Number(overlay.selected) || 0));
    const rows = [
      `${c.yellow('╭─')} ${c.bold(c.yellow(`Approve ${ev.name || 'action'}`))} ${c.yellow(`${'─'.repeat(Math.max(2, inner - (`Approve ${ev.name || 'action'}`).length - 3))}╮`)}`,
    ];
    for (const line of preview) rows.push(frameRow(c.bold(line)));
    if (reason && !preview.some((l) => l.includes(reason))) rows.push(frameRow(c.dim(reason)));
    if (preview.length || reason) rows.push(frameRow(''));
    for (let i = 0; i < opts.length; i++) {
      const marker = i === sel ? c.bold(c.cyan('❯ ')) : '  ';
      const txt = i === sel ? c.bold(opts[i]) : opts[i];
      rows.push(frameRow(`${marker}${txt}`));
    }
    if (overlay.noteMode) {
      rows.push(frameRow(`${c.cyan('Reason: ')}${overlay.note || ''}_`));
    } else {
      rows.push(frameRow(c.dim('Press 1-3, y/a/n, Enter, or Esc to deny')));
    }
    rows.push(c.yellow(`╰${'─'.repeat(inner)}╯`));
    return rows;
  }

  if (overlay.kind === 'model') {
    const filter = String(overlay.filter || '').trim().toLowerCase();
    const sorted = sortModelsForPicker(overlay.models || []).filter((m) => !filter || m.name.toLowerCase().includes(filter));
    const visible = sorted.slice(0, 7);
    const sel = Math.max(0, Math.min(Math.max(0, visible.length - 1), Number(overlay.selected) || 0));
    const rows = [
      boxTop(`${c.bold('Pick Model')} ${c.dim(`(filter: ${overlay.filter || 'type to filter'})`)}`),
    ];
    if (!visible.length) rows.push(frameRow(c.dim('(no matching tool-capable models)')));
    for (let i = 0; i < visible.length; i++) {
      const m = visible[i];
      const mark = m.name === modelName ? c.green('*') : ' ';
      const ptr = i === sel ? c.cyan('❯') : ' ';
      const tag = billingTag(m);
      const scope = /^cloud:/i.test(m.name) ? c.yellow(tag ? `cloud [${tag}]` : 'cloud') : c.green(tag ? `local [${tag}]` : 'local · free');
      // A model that can't be used right now (e.g. the ChatGPT sign-in ended) says so, and the selected one says why.
      const off = m.ready === false ? `  ${c.yellow('unavailable')}` : '';
      rows.push(frameRow(`${ptr}${mark} ${i === sel ? c.bold(m.name) : m.name}  ${scope}${off}`));
      if (off && i === sel && m.blocked) rows.push(frameRow(`    ${c.dim(String(m.blocked))}`));
    }
    rows.push(frameRow(c.dim('↑/↓ select · Enter switch · Esc cancel')));
    rows.push(c.cyan(`╰${'─'.repeat(inner)}╯`));
    return rows;
  }

  if (overlay.kind === 'resume') {
    const filter = String(overlay.filter || '').trim().toLowerCase();
    const all = Array.isArray(overlay.sessions) ? overlay.sessions : [];
    const list = all.filter((s) => !filter || s.id.toLowerCase().includes(filter) || String(s.lastTask || s.name || '').toLowerCase().includes(filter)).slice(0, 7);
    const sel = Math.max(0, Math.min(Math.max(0, list.length - 1), Number(overlay.selected) || 0));
    const rows = [boxTop(`${c.bold('Resume Session')} ${c.dim(`(${all.length} found)`)}`)];
    if (!list.length) rows.push(frameRow(c.dim('(no coder sessions match filter)')));
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const ptr = i === sel ? c.cyan('❯') : ' ';
      const task = String(s.lastTask || s.name || '').replace(/\s+/g, ' ').slice(0, Math.max(12, maxText - 26));
      rows.push(frameRow(`${ptr} ${c.cyan(s.id)} ${c.dim(s.status || '')} ${task}`));
    }
    rows.push(frameRow(c.dim('↑/↓ select · Enter resume · Esc cancel')));
    rows.push(c.cyan(`╰${'─'.repeat(inner)}╯`));
    return rows;
  }

  return [];
}

/** Pure frame layout engine returning exact `rows` screen lines and hardware cursor position. */
export function renderTuiFrame(state, { cols = 88, rows = 30, now = Date.now(), formatToolCall = null } = {}) {
  const c = makeStyle(state.color);
  const w = Math.max(40, Number(cols) || 88);
  const h = Math.max(12, Number(rows) || 30);

  // 1. Fixed Hint / Status Bar (bottom row)
  const hintBase = formatHintLine({
    permissionMode: state.permissionMode,
    autoApprove: state.autoApprove,
    model: state.model,
    usedTokens: state.usedTokens,
    ctxSize: state.ctxSize,
    width: w,
    color: state.color,
  });
  const hintRow = !state.mouseEnabled ? `${hintBase}` : hintBase;

  // 2. Pinned Input Box (above Hint Bar)
  const maxBodyRows = Math.max(1, Math.min(5, Math.floor(h * 0.28)));
  const box = renderDockedInputBox(state, w, maxBodyRows);
  const bottomChrome = [...box.rows, hintRow];

  // 3. Live Dock (above Input Box: spinner + live todos + queued notice)
  const dockRows = [];
  if (state.spinner?.active && state.overlay?.kind !== 'approval') {
    const sp = state.spinner;
    const curThought = sp.thoughtMs + (sp.thinkingSince > 0 ? Math.max(0, now - sp.thinkingSince) : 0);
    dockRows.push(formatBusyStatus({
      frame: sp.frame,
      phase: sp.phase,
      elapsedMs: sp.startedAt ? Math.max(0, now - sp.startedAt) : 0,
      thoughtMs: curThought,
      promptTokens: sp.stats?.promptTokens || 0,
      outputTokens: sp.stats?.outputTokens || 0,
      tokensPerSec: sp.stats?.tokensPerSec ?? null,
      usedTokens: sp.stats?.usedTokens || 0,
      ctxSize: sp.stats?.ctxSize || state.ctxSize,
      maxWidth: w - 1,
      color: state.color,
    }));
  }
  if (Array.isArray(state.plan) && state.plan.length && state.plan.some((p) => p.status !== 'done' && p.status !== 'skipped')) {
    const planLines = formatPlanPanel(state.plan, { color: state.color }).split('\n');
    const maxPlanRows = Math.max(2, Math.floor(h * 0.25));
    dockRows.push(...planLines.slice(0, maxPlanRows));
  }
  if (state.queued?.length) {
    const latestQ = String(state.queued.at(-1) || '').replace(/\s+/g, ' ');
    dockRows.push(c.yellow(`  » Queued (${state.queued.length}): ${sliceDisplayCols(latestQ, Math.max(16, w - 20))}`));
  }

  // 4. Transcript Viewport (+ optional anchored overlay above Input Box)
  const overlayRows = state.overlay ? renderOverlayBox(state.overlay, w, state.color, state.model) : [];
  const viewHeight = Math.max(1, h - bottomChrome.length - dockRows.length);
  const allTranscript = getWrappedTranscriptLines(state, w, { formatToolCall, now });
  // While scrolled, the "↑ scrolled" marker takes its own bottom row (it used to be drawn over the last transcript
  // line), so the transcript gets one row less and maxScroll counts with that height: the first line stays reachable.
  const scrolledHeight = Math.max(1, viewHeight - 1);
  const maxScroll = allTranscript.length <= viewHeight ? 0 : allTranscript.length - scrolledHeight;
  const clampedScroll = state.followBottom ? 0 : Math.min(maxScroll, Math.max(0, state.scrollOffset || 0));
  const scrolled = clampedScroll > 0 && viewHeight > 1;
  const endIdx = Math.max(0, allTranscript.length - clampedScroll);
  const startIdx = Math.max(0, endIdx - (scrolled ? scrolledHeight : viewHeight));
  let viewport = allTranscript.slice(startIdx, endIdx);

  if (scrolled) {
    const tag = state.unreadLines > 0
      ? ` ↑ scrolled (+${state.unreadLines} new · PgDn/End) `
      : ' ↑ scrolled (PgDn/End) ';
    while (viewport.length < scrolledHeight) viewport.push('');
    viewport.push(`${' '.repeat(Math.max(0, w - displayWidth(tag)))}${c.dim(sliceDisplayCols(tag, w))}`);
  }

  while (viewport.length < viewHeight) viewport.push('');

  // Anchor overlay cleanly above input box without losing transcript scroll position
  if (overlayRows.length) {
    const keepOverlay = overlayRows.slice(-viewHeight);
    const offset = Math.max(0, viewport.length - keepOverlay.length);
    for (let i = 0; i < keepOverlay.length; i++) {
      viewport[offset + i] = keepOverlay[i];
    }
  }

  const fullRows = [...viewport, ...dockRows, ...bottomChrome].slice(0, h);
  while (fullRows.length < h) fullRows.unshift('');
  const padded = fullRows.map((r) => padDisplayRight(r, w));

  const boxStartRow1Based = viewport.length + dockRows.length + 1;
  const cursor = state.overlay && ['approval', 'model', 'resume'].includes(state.overlay.kind)
    ? { visible: false, row: boxStartRow1Based + box.cursorRowOffset, col: box.cursorCol1Based }
    : { visible: true, row: boxStartRow1Based + box.cursorRowOffset, col: box.cursorCol1Based };

  return { rows: padded, cursor, maxScroll, viewHeight };
}

/** Interactive full-screen TUI controller managing screen flushing, raw input, and callbacks. */
export function createTuiController({
  stdin = process.stdin,
  stdout = process.stdout,
  workspace = process.cwd(),
  model = '',
  permissionMode = 'ask',
  autoApprove = false,
  color = true,
  history = [],
  formatToolCall = null,
  completeSlash = completeSlashWithDescriptions,
  listFiles = () => [],
  onSubmit = () => {},
  onInterrupt = () => {},
  onModeCycle = () => {},
  onExitRequest = () => {},
  onSelectModel = () => {},
  onSelectResume = () => {},
  onApprovalResult = null,
  customCommands = [],
} = {}) {
  const state = createTuiState({ workspace, model, permissionMode, autoApprove, color, history });
  let renderScheduled = null;
  let spinnerTimer = null;
  let approvalResolve = null;
  let maxScrollCached = 0;
  let lastSigIntAt = 0;
  let destroyed = false;

  const renderer = createScreenRenderer({
    stdin,
    stdout,
    altScreen: true,
    mouse: true,
    onResize: () => scheduleRender(),
  });

  const renderNow = () => {
    renderScheduled = null;
    if (destroyed) return;
    const { cols, rows } = renderer.getSize();
    const frame = renderTuiFrame(state, { cols, rows, now: Date.now(), formatToolCall });
    maxScrollCached = frame.maxScroll;
    if (state.followBottom) state.unreadLines = 0;
    else state.scrollOffset = Math.min(maxScrollCached, Math.max(0, state.scrollOffset));
    renderer.flush(frame);
  };

  function scheduleRender() {
    if (destroyed || renderScheduled) return;
    renderScheduled = setTimeout(renderNow, 16);
    renderScheduled.unref?.();
  }

  const refreshEditorOverlay = () => {
    const txt = editorText(state.editor);
    if (txt.startsWith('/') && !/\s/.test(txt)) {
      const items = completeSlash(txt, { workspace: state.workspace, customCommands });
      state.overlay = items.length ? { kind: 'cmd', prefix: txt, items, selected: 0 } : null;
      return;
    }
    const at = txt.match(/@([^\s]*)$/);
    if (at) {
      const files = listFiles(state.workspace, { maxFiles: 120, query: at[1] || '' }).slice(0, 12);
      state.overlay = files.length ? { kind: 'file', query: at[1] || '', items: files.map((f) => ({ name: `@${f}`, desc: '' })), selected: 0 } : null;
      return;
    }
    if (state.overlay?.kind === 'cmd' || state.overlay?.kind === 'file') state.overlay = null;
  };

  const applyApprovalChoice = (decision, note = '') => {
    const cb = approvalResolve;
    approvalResolve = null;
    state.overlay = null;
    scheduleRender();
    if (cb) cb({ decision, note });
    else onApprovalResult?.({ decision, note });
  };

  const handleKey = (ev) => {
    if (destroyed) return;
    const name = ev.name || '';

    // 1. Ctrl+C: always handled globally (interrupt active run or double-Ctrl+C quit)
    if (ev.ctrl && name === 'c') {
      const now = Date.now();
      const isDouble = lastSigIntAt && now - lastSigIntAt < 2500;
      lastSigIntAt = now;
      if (state.overlay?.kind === 'approval') applyApprovalChoice('deny', 'Interrupted by user.');
      onInterrupt({ doublePress: isDouble, now });
      scheduleRender();
      return;
    }
    lastSigIntAt = 0;

    // 2. Active modal overlays (Approval / Model / Resume)
    if (state.overlay?.kind === 'approval') {
      const ov = state.overlay;
      if (ov.noteMode) {
        if (name === 'escape') { applyApprovalChoice('deny', 'Denied by user in CLI.'); return; }
        if (name === 'return') { applyApprovalChoice('deny', (ov.note || '').trim() || 'Denied by user in CLI.'); return; }
        if (name === 'backspace') { ov.note = (ov.note || '').slice(0, -1); scheduleRender(); return; }
        if (ev.text && !ev.ctrl && !ev.meta) { ov.note = (ov.note || '') + ev.text; scheduleRender(); return; }
        return;
      }
      if (name === 'escape' || (!ev.ctrl && !ev.meta && (name === 'n'))) { applyApprovalChoice('deny', 'Denied by user in CLI.'); return; }
      if (!ev.ctrl && !ev.meta && (name === '1' || name === 'y')) { applyApprovalChoice('approve'); return; }
      if (!ev.ctrl && !ev.meta && (name === '2' || name === 'a')) { applyApprovalChoice('always'); return; }
      if (!ev.ctrl && !ev.meta && name === '3') { ov.selected = 2; ov.noteMode = true; ov.note = ''; scheduleRender(); return; }
      if (name === 'up' || name === 'down') { ov.selected = (ov.selected + (name === 'down' ? 1 : 2)) % 3; scheduleRender(); return; }
      if (name === 'return') {
        if (ov.selected === 0) applyApprovalChoice('approve');
        else if (ov.selected === 1) applyApprovalChoice('always');
        else { ov.noteMode = true; ov.note = ''; scheduleRender(); }
      }
      return;
    }

    if (state.overlay?.kind === 'model') {
      const ov = state.overlay;
      const filter = String(ov.filter || '').trim().toLowerCase();
      const sorted = sortModelsForPicker(ov.models || []).filter((m) => !filter || m.name.toLowerCase().includes(filter)).slice(0, 7);
      if (name === 'escape') { state.overlay = null; scheduleRender(); return; }
      if (name === 'up' || name === 'down') {
        if (sorted.length) ov.selected = (ov.selected + (name === 'down' ? 1 : sorted.length - 1)) % sorted.length;
        scheduleRender();
        return;
      }
      if (name === 'return') {
        const picked = sorted[ov.selected]?.name;
        state.overlay = null;
        scheduleRender();
        if (picked) onSelectModel(picked);
        return;
      }
      if (name === 'backspace') { ov.filter = (ov.filter || '').slice(0, -1); ov.selected = 0; scheduleRender(); return; }
      if (ev.text && !ev.ctrl && !ev.meta) { ov.filter = (ov.filter || '') + ev.text; ov.selected = 0; scheduleRender(); return; }
      return;
    }

    if (state.overlay?.kind === 'resume') {
      const ov = state.overlay;
      const filter = String(ov.filter || '').trim().toLowerCase();
      const list = (ov.sessions || []).filter((s) => !filter || s.id.toLowerCase().includes(filter) || String(s.lastTask || s.name || '').toLowerCase().includes(filter)).slice(0, 7);
      if (name === 'escape') { state.overlay = null; scheduleRender(); return; }
      if (name === 'up' || name === 'down') {
        if (list.length) ov.selected = (ov.selected + (name === 'down' ? 1 : list.length - 1)) % list.length;
        scheduleRender();
        return;
      }
      if (name === 'return') {
        const picked = list[ov.selected]?.id;
        state.overlay = null;
        scheduleRender();
        if (picked) onSelectResume(picked);
        return;
      }
      if (name === 'backspace') { ov.filter = (ov.filter || '').slice(0, -1); ov.selected = 0; scheduleRender(); return; }
      if (ev.text && !ev.ctrl && !ev.meta) { ov.filter = (ov.filter || '') + ev.text; ov.selected = 0; scheduleRender(); return; }
      return;
    }

    // 3. Global hotkeys
    if ((name === 'tab' && ev.shift) || (ev.ctrl && name === 'g')) {
      onModeCycle();
      scheduleRender();
      return;
    }
    if (ev.meta && name === 'm') {
      state.mouseEnabled = renderer.setMouse(!state.mouseEnabled);
      scheduleRender();
      return;
    }
    if (ev.ctrl && name === 'o') {
      const toggled = toggleLatestToolBlock(state);
      if (!toggled) appendTranscriptBlock(state, { kind: 'notice', text: '(no tool output to expand yet)' });
      scheduleRender();
      return;
    }
    if (name === 'pageup' || (ev.ctrl && name === 'home')) {
      state.followBottom = false;
      state.scrollOffset = name === 'pageup'
        ? Math.min(maxScrollCached, (state.scrollOffset || 0) + 10)
        : maxScrollCached;
      scheduleRender();
      return;
    }
    // Plain End jumps to the bottom while scrolled up (the marker says "PgDn/End"); otherwise it stays the editor's
    // end-of-line key.
    if (name === 'pagedown' || (name === 'end' && (ev.ctrl || !state.followBottom))) {
      if (name === 'pagedown') {
        const next = Math.max(0, (state.scrollOffset || 0) - 10);
        state.scrollOffset = next;
        if (next === 0) { state.followBottom = true; state.unreadLines = 0; }
      } else {
        state.followBottom = true;
        state.scrollOffset = 0;
        state.unreadLines = 0;
      }
      scheduleRender();
      return;
    }
    if (name === 'escape') {
      if (state.overlay) { state.overlay = null; scheduleRender(); return; }
      if (state.activeRun) { onInterrupt({ escape: true }); scheduleRender(); return; }
      if (!state.followBottom) { state.followBottom = true; state.scrollOffset = 0; state.unreadLines = 0; scheduleRender(); }
      return;
    }

    // 4. Command / @file picker navigation
    if (state.overlay && (state.overlay.kind === 'cmd' || state.overlay.kind === 'file')) {
      const ov = state.overlay;
      if (name === 'up' || name === 'down') {
        if (ov.items.length) ov.selected = (ov.selected + (name === 'down' ? 1 : ov.items.length - 1)) % ov.items.length;
        scheduleRender();
        return;
      }
      if (name === 'tab') {
        const pick = ov.items[ov.selected]?.name;
        if (pick) {
          const cur = editorText(state.editor);
          const next = ov.kind === 'cmd' ? `${pick} ` : cur.replace(/@[^\s]*$/, `${pick} `);
          state.editor = { ...state.editor, lines: next.split('\n'), row: 0, col: next.length };
          state.overlay = null;
          scheduleRender();
        }
        return;
      }
      if (name === 'return' && !ev.shift && !ev.meta) {
        const cur = editorText(state.editor).trim();
        const exactCmd = ov.kind === 'cmd' && ov.items.some((x) => x.name === cur);
        if (!exactCmd && ov.items[ov.selected]?.name) {
          const pick = ov.items[ov.selected].name;
          if (ov.kind === 'cmd') {
            state.editor = createEditorState(state.editor.history);
            state.overlay = null;
            onSubmit(pick);
            scheduleRender();
            return;
          }
          const updated = editorText(state.editor).replace(/@[^\s]*$/, pick);
          state.editor = { ...state.editor, lines: updated.split('\n'), row: 0, col: updated.length };
        }
      }
    }

    // 5. Pinned editor input (works both idle and while streaming!)
    const res = reduceEditor(state.editor, ev);
    state.editor = res.editor;
    if (res.submit !== null) {
      state.overlay = null;
      const text = res.submit.trim();
      if (text) onSubmit(text);
    } else if (res.handled) {
      refreshEditorOverlay();
    }
    scheduleRender();
  };

  const handleMouse = (ev) => {
    if (destroyed) return;
    if (ev.kind === 'wheel-up') {
      state.followBottom = false;
      state.scrollOffset = Math.min(maxScrollCached, (state.scrollOffset || 0) + 3);
      scheduleRender();
    } else if (ev.kind === 'wheel-down') {
      const next = Math.max(0, (state.scrollOffset || 0) - 3);
      state.scrollOffset = next;
      if (next === 0) { state.followBottom = true; state.unreadLines = 0; }
      scheduleRender();
    }
  };

  const handlePaste = (text) => {
    if (destroyed) return;
    const res = reduceEditor(state.editor, { type: 'paste', text });
    state.editor = res.editor;
    refreshEditorOverlay();
    scheduleRender();
  };

  const decoder = createInputDecoder({ onKey: handleKey, onMouse: handleMouse, onPaste: handlePaste });
  const onData = (chunk) => decoder.feed(chunk);

  return {
    state,
    renderer,
    start() {
      renderer.enter();
      stdin?.resume?.();
      stdin?.on?.('data', onData);
      renderNow();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (spinnerTimer) { clearInterval(spinnerTimer); spinnerTimer = null; }
      if (renderScheduled) { clearTimeout(renderScheduled); renderScheduled = null; }
      stdin?.off?.('data', onData);
      stdin?.removeListener?.('data', onData);
      decoder.destroy();
      if (approvalResolve) { const r = approvalResolve; approvalResolve = null; r({ decision: 'deny', note: 'CLI closed' }); }
      renderer.destroy();
    },
    renderNow,
    scheduleRender,
    setCustomCommands(list) { customCommands = Array.isArray(list) ? list : []; },
    setModel(m) { state.model = m || ''; scheduleRender(); },
    setPermissionMode(mode, auto = false) { state.permissionMode = mode; state.autoApprove = !!auto; scheduleRender(); },
    setUsageStats(u = {}) {
      if (Number.isFinite(u.lastPromptTokens)) state.usedTokens = u.lastPromptTokens;
      if (Number.isFinite(u.ctxSize) && u.ctxSize > 0) state.ctxSize = u.ctxSize;
      state.spinner.stats = { ...state.spinner.stats, ...u, usedTokens: state.usedTokens || state.spinner.stats.usedTokens };
      scheduleRender();
    },
    startSpinner(phase = 'Thinking…') {
      state.activeRun = true;
      if (!state.spinner.active) {
        state.spinner.active = true;
        state.spinner.startedAt = Date.now();
        state.spinner.thoughtMs = 0;
        state.spinner.thinkingSince = 0;
        state.spinner.frame = 0;
      }
      state.spinner.phase = phase;
      if (!spinnerTimer) {
        spinnerTimer = setInterval(() => {
          state.spinner.frame += 1;
          scheduleRender();
        }, 120);
        spinnerTimer.unref?.();
      }
      scheduleRender();
    },
    setSpinnerPhase(phase) {
      state.spinner.phase = phase || 'Thinking…';
      scheduleRender();
    },
    markThinking() {
      if (!state.spinner.thinkingSince) state.spinner.thinkingSince = Date.now();
    },
    endThinking() {
      if (state.spinner.thinkingSince) {
        state.spinner.thoughtMs += Math.max(0, Date.now() - state.spinner.thinkingSince);
        state.spinner.thinkingSince = 0;
      }
    },
    stopSpinner() {
      state.activeRun = false;
      state.spinner.active = false;
      state.spinner.thinkingSince = 0;
      if (spinnerTimer) { clearInterval(spinnerTimer); spinnerTimer = null; }
      scheduleRender();
    },
    setPlan(plan = []) { state.plan = Array.isArray(plan) ? plan : []; scheduleRender(); },
    pushQueued(text) { state.queued.push(String(text || '')); scheduleRender(); },
    shiftQueued() { state.queued.shift(); scheduleRender(); },
    clearQueued() { state.queued = []; scheduleRender(); },
    appendText(text) {
      const s = String(text || '');
      if (!s.trim()) return;
      appendTranscriptBlock(state, { kind: 'text', text: s });
      scheduleRender();
    },
    appendBanner(text) { appendTranscriptBlock(state, { id: 'banner', kind: 'banner', text }); scheduleRender(); },
    appendUser(text) { appendTranscriptBlock(state, { kind: 'user', text }); scheduleRender(); },
    appendNotice(text) { appendTranscriptBlock(state, { kind: 'notice', text }); scheduleRender(); },
    appendError(text) { appendTranscriptBlock(state, { kind: 'error', text }); scheduleRender(); },
    appendSummary(data) { appendTranscriptBlock(state, { kind: 'summary', data }); scheduleRender(); },
    upsertTool(ev) {
      const bid = `tool:${ev.id}`;
      const sameTool = state.blocks.find((b) => b.id === bid);
      const isTerminal = ev.status === 'done' || ev.status === 'error';
      if (isTerminal) state.blocks = state.blocks.filter((b) => b.id !== `toolOut:${ev.id}`);
      upsertTranscriptBlock(state, bid, (prev) => ({
        id: bid,
        kind: 'tool',
        expanded: prev?.expanded ?? false,
        event: { ...ev },
      }));
      if (!sameTool && state.followBottom) state.scrollOffset = 0;
      scheduleRender();
    },
    appendToolOutputDelta(eventId, chunk) {
      const bid = `toolOut:${eventId}`;
      upsertTranscriptBlock(state, bid, (prev) => ({
        id: bid,
        kind: 'toolOutput',
        text: (prev?.text || '') + String(chunk || ''),
      }));
      scheduleRender();
    },
    appendAssistantDelta(eventId, chunk) {
      const bid = `asst:${eventId}`;
      upsertTranscriptBlock(state, bid, (prev) => ({
        id: bid,
        kind: 'assistant',
        text: (prev?.text || '') + String(chunk || ''),
      }));
      scheduleRender();
    },
    finalizeAssistant(eventId, visibleText) {
      const bid = `asst:${eventId}`;
      upsertTranscriptBlock(state, bid, () => ({
        id: bid,
        kind: 'assistant',
        text: String(visibleText || ''),
      }));
      scheduleRender();
    },
    clearTranscript() { state.blocks = []; state.scrollOffset = 0; state.followBottom = true; state.unreadLines = 0; scheduleRender(); },
    openApproval(ev) {
      return new Promise((resolve) => {
        approvalResolve = resolve;
        state.overlay = { kind: 'approval', ev, selected: 0, noteMode: false, note: '' };
        scheduleRender();
      });
    },
    openModelPicker(models = []) {
      state.overlay = { kind: 'model', models, filter: '', selected: 0 };
      scheduleRender();
    },
    openResumePicker(sessions = []) {
      state.overlay = { kind: 'resume', sessions, filter: '', selected: 0 };
      scheduleRender();
    },
    toggleMouse() {
      state.mouseEnabled = renderer.setMouse(!state.mouseEnabled);
      scheduleRender();
      return state.mouseEnabled;
    },
    quit() { onExitRequest(); },
  };
}
