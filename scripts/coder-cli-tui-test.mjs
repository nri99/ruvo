// Tests for the full-screen Coder TUI (scripts/coder-cli-tui.mjs): frame layout, editor,
// key decoding, and that the terminal is always restored (alt screen, cursor, raw mode).
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  ENTER_ALT_SCREEN, EXIT_ALT_SCREEN, SHOW_CURSOR,
  createScreenRenderer, createInputDecoder, createEditorState, editorText, reduceEditor,
  createTuiState, appendTranscriptBlock, renderTuiFrame, createTuiController,
} from './coder-cli-tui.mjs';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`);
  if (!ok) failed += 1;
};
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// 1. Frame: exact height, transcript on top, input box + hint bar pinned at the bottom.
{
  const st = createTuiState({ workspace: 'C:/tmp/demo', model: 'Qwen3.6-35B', permissionMode: 'plan', color: false });
  appendTranscriptBlock(st, { kind: 'assistant', text: 'Hello from the transcript' });
  const f = renderTuiFrame(st, { cols: 80, rows: 24, now: 0 });
  const rows = f.rows.map(strip);
  check('frame has exactly the terminal height', f.rows.length === 24, `got ${f.rows.length}`);
  check('every row fits the width', rows.every((r) => [...r].length <= 80), JSON.stringify(rows.find((r) => [...r].length > 80)));
  const textRow = rows.findIndex((r) => r.includes('Hello from the transcript'));
  const boxRow = rows.findIndex((r) => /^╭/.test(r.trim()) || /^─{3}/.test(r.trim()));
  check('transcript text is shown above the input box', textRow >= 0 && boxRow > textRow, `text=${textRow} box=${boxRow}`);
  check('hint bar (last row) shows plan mode', /plan/i.test(rows[23]), rows[23]);
  check('cursor sits inside the input area near the bottom', f.cursor.row > textRow && f.cursor.row <= 24, JSON.stringify(f.cursor));
  // Many lines: the newest stays visible (follow bottom) and the frame height never changes.
  for (let i = 0; i < 80; i += 1) appendTranscriptBlock(st, { kind: 'assistant', text: `line ${i}` });
  const f2 = renderTuiFrame(st, { cols: 80, rows: 24, now: 0 });
  const r2 = f2.rows.map(strip);
  check('long transcript keeps height and shows the newest line', f2.rows.length === 24 && r2.some((r) => r.includes('line 79')) && !r2.some((r) => r.includes('line 0 ')), '');
  check('long transcript reports something to scroll', f2.maxScroll > 0, `maxScroll=${f2.maxScroll}`);
  // Narrow terminal still yields a full frame.
  const f3 = renderTuiFrame(st, { cols: 40, rows: 12, now: 0 });
  check('small terminal still renders a full frame', f3.rows.length === 12 && f3.rows.map(strip).every((r) => [...r].length <= 40), '');
}

// 2. Editor: typing, backspace, multi-line paste, history recall, submit.
{
  let ed = createEditorState(['first prompt', 'second prompt']);
  for (const ch of 'hi') ({ editor: ed } = reduceEditor(ed, { name: ch, text: ch }));
  check('typing inserts text', editorText(ed) === 'hi', editorText(ed));
  ({ editor: ed } = reduceEditor(ed, { name: 'backspace' }));
  check('backspace deletes one character', editorText(ed) === 'h', editorText(ed));
  ({ editor: ed } = reduceEditor(ed, { type: 'paste', text: 'a\nb' }));
  check('multi-line paste keeps the newline', editorText(ed) === 'ha\nb', JSON.stringify(editorText(ed)));
  let hist = createEditorState(['second prompt', 'first prompt']); // newest first, like loadHistory()
  ({ editor: hist } = reduceEditor(hist, { name: 'up' }));
  check('up arrow recalls the latest history entry', editorText(hist) === 'second prompt', editorText(hist));
  ({ editor: hist } = reduceEditor(hist, { name: 'up' }));
  check('second up arrow goes further back', editorText(hist) === 'first prompt', editorText(hist));
  let sub = createEditorState();
  for (const ch of 'go') ({ editor: sub } = reduceEditor(sub, { name: ch, text: ch }));
  const res = reduceEditor(sub, { name: 'return' });
  check('enter submits the text', res.submit === 'go', JSON.stringify(res.submit));
  const shiftEnter = reduceEditor(sub, { name: 'return', shift: true });
  check('shift+enter adds a newline instead of submitting', !shiftEnter.submit && editorText(shiftEnter.editor) === 'go\n', JSON.stringify(editorText(shiftEnter.editor)));
}

// 3. Key decoding: arrows, shift+tab, Ctrl+C, a lone Esc, bracketed paste, mouse wheel.
{
  const keys = [];
  const pastes = [];
  const mice = [];
  const dec = createInputDecoder({ onKey: (k) => keys.push(k), onPaste: (t) => pastes.push(t), onMouse: (m) => mice.push(m), escTimeoutMs: 5 });
  dec.feed('\x1b[A');
  dec.feed('\x1b[Z');
  dec.feed('\x03');
  dec.feed('\x1b[200~line1\nline2\x1b[201~');
  dec.feed('\x1b[<64;10;5M');
  dec.feed('\x1b');
  await new Promise((r) => setTimeout(r, 40));
  check('up arrow decodes', keys.some((k) => k.name === 'up'), JSON.stringify(keys));
  check('shift+tab decodes as shifted tab', keys.some((k) => k.name === 'tab' && k.shift), JSON.stringify(keys));
  check('Ctrl+C decodes as ctrl+c', keys.some((k) => k.ctrl && k.name === 'c'), JSON.stringify(keys));
  check('bracketed paste arrives as one paste', pastes.length === 1 && /line1\s*\n?line2/.test(String(pastes[0]?.text ?? pastes[0])), JSON.stringify(pastes));
  check('mouse wheel up decodes', mice.some((m) => m.kind === 'wheel-up'), JSON.stringify(mice));
  check('a lone Esc decodes as escape after the timeout', keys.some((k) => k.name === 'escape'), JSON.stringify(keys));
  dec.destroy?.();
}

// 4. The terminal is always restored: destroy, SIGTERM and crashes.
const fakeTerm = () => {
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.rawCalls = [];
  stdin.setRawMode = (v) => { stdin.rawCalls.push(v); };
  const stdout = new PassThrough();
  stdout.isTTY = true;
  stdout.columns = 80;
  stdout.rows = 24;
  let written = '';
  stdout.on('data', (d) => { written += d.toString('utf8'); });
  return { stdin, stdout, out: () => written };
};
const restored = (t) => {
  const o = t.out();
  const tail = o.slice(o.lastIndexOf(ENTER_ALT_SCREEN));
  return tail.includes(EXIT_ALT_SCREEN) && tail.lastIndexOf(SHOW_CURSOR) > tail.lastIndexOf('\x1b[?25l') && t.stdin.rawCalls.at(-1) === false;
};
{
  const t = fakeTerm();
  const ctl = createTuiController({ stdin: t.stdin, stdout: t.stdout, color: false, model: 'm' });
  ctl.start();
  check('start enters the alternate screen and raw mode', t.out().includes(ENTER_ALT_SCREEN) && t.stdin.rawCalls.includes(true), JSON.stringify(t.stdin.rawCalls));
  ctl.destroy();
  await new Promise((r) => setImmediate(r));
  check('destroy restores the screen, cursor and raw mode', restored(t), JSON.stringify(t.stdin.rawCalls));
  ctl.destroy();
  check('destroy twice is safe', true);
}
for (const sig of ['SIGTERM', 'uncaughtException']) {
  const t = fakeTerm();
  const proc = new EventEmitter();
  const exits = [];
  const r = createScreenRenderer({ stdin: t.stdin, stdout: t.stdout, processRef: proc, onSignalExit: (s, code) => exits.push([s, code]), onFatal: () => exits.push(['fatal']) });
  r.enter();
  if (sig === 'SIGTERM') proc.emit('SIGTERM');
  else { try { proc.emit('uncaughtException', new Error('boom')); } catch { /* the renderer may rethrow after restoring */ } }
  await new Promise((res) => setImmediate(res));
  check(`${sig} restores the terminal before exiting`, restored(t), JSON.stringify({ raw: t.stdin.rawCalls, exits }));
  r.destroy?.();
}

// 5. Submitting from the TUI reaches onSubmit (Enter) and Esc reaches onInterrupt.
{
  const t = fakeTerm();
  const got = [];
  const ints = [];
  const ctl = createTuiController({ stdin: t.stdin, stdout: t.stdout, color: false, onSubmit: (s) => got.push(s), onInterrupt: (i) => ints.push(i) });
  ctl.start();
  t.stdin.write('hello');
  t.stdin.write('\r');
  await new Promise((r) => setTimeout(r, 30));
  check('typing + Enter submits through onSubmit', got.includes('hello'), JSON.stringify(got));
  t.stdin.write('\x1b');
  await new Promise((r) => setTimeout(r, 80));
  check('Esc while idle does not interrupt', ints.length === 0, JSON.stringify(ints));
  ctl.state.activeRun = true;
  t.stdin.write('\x1b');
  await new Promise((r) => setTimeout(r, 80));
  check('Esc during a running turn calls onInterrupt', ints.length === 1 && ints[0]?.escape === true, JSON.stringify(ints));
  ctl.destroy();
}

if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('all checks passed');
