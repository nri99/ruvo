// Tests for the full-screen Coder TUI (scripts/coder-cli-tui.mjs): frame layout, editor,
// key decoding, and that the terminal is always restored (alt screen, cursor, raw mode).
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  ENTER_ALT_SCREEN, EXIT_ALT_SCREEN, SHOW_CURSOR,
  createScreenRenderer, createInputDecoder, createEditorState, editorText, reduceEditor,
  createTuiState, appendTranscriptBlock, renderTuiFrame, createTuiController, getWrappedTranscriptLines,
} from './coder-cli-tui.mjs';
import { approvalPreviewLines, renderMarkdownLite } from './coder-cli-ui.mjs';
import { formatBanner, formatToolCall } from './coder-cli.mjs';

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

// 6. Approvals show what will run (code, command), never just "Approve run_python".
{
  const st = createTuiState({ workspace: 'C:/tmp/demo', model: 'm', color: false });
  st.overlay = { kind: 'approval', selected: 0, ev: { name: 'run_python', args: { code: 'import subprocess\nprint(subprocess.run(["node", "--test"]))' } } };
  const rows = renderTuiFrame(st, { cols: 90, rows: 30, now: 0 }).rows.map(strip).join('\n');
  check('approval overlay shows the Python code it will run', rows.includes('import subprocess') && rows.includes('print(subprocess.run'), rows);
  st.overlay = { kind: 'approval', selected: 0, ev: { name: 'run_command', args: { command: 'npm test' } } };
  const rows2 = renderTuiFrame(st, { cols: 90, rows: 30, now: 0 }).rows.map(strip).join('\n');
  check('approval overlay shows the command it will run', rows2.includes('$ npm test'), rows2);
  const long = Array.from({ length: 30 }, (_, i) => `line_${i} = ${i}`).join('\n');
  const lp = approvalPreviewLines({ args: { code: long } }, { maxLines: 8 });
  check('long code previews keep the first lines and count the rest', lp.length === 8 && lp[0] === 'line_0 = 0' && lp[7] === '… +23 more lines', JSON.stringify(lp));
}

// 7. Rows are cleared before they are written, never erased after: a row that fills the last column
//    leaves the cursor in "pending wrap", and a trailing ESC[K then wipes the box's right border.
{
  const t = fakeTerm();
  const r = createScreenRenderer({ stdin: t.stdin, stdout: t.stdout, processRef: new EventEmitter() });
  r.enter();
  const full = `╭${'─'.repeat(78)}╮`;
  r.flush({ rows: [full, 'short'], cursor: { row: 2, col: 1 } });
  const o = t.out();
  check('frame rows are cleared first (ESC[2K) and not followed by ESC[K', o.includes(`\x1b[2K${full}`) && !o.includes(`${full}\x1b[K`), JSON.stringify(o.slice(-200)));
  r.destroy();
}

// 8. The welcome box keeps its right border in every mode and with a long model name.
for (const [mode, model] of [['ask', 'Qwen3.6-35B-A3B-UD-IQ3_S'], ['accept-edits', 'Qwen3.6-35B-A3B-UD-IQ3_S'], ['auto', 'a-very-long-model-name-that-would-not-fit-in-the-box-Q4_K_M']]) {
  const lines = formatBanner({ version: '1.0.0', model, workspace: 'C:/tmp/demo', branch: 'main', permissionMode: mode, sessionId: 'abc12345', color: true }).split('\n').map(strip);
  const widths = new Set(lines.map((l) => [...l].length));
  check(`welcome box rows line up (${mode})`, widths.size === 1 && lines.slice(1, -1).every((l) => l.endsWith('│')), JSON.stringify(lines));
}

// 9. Answers: wrapped lines keep their indent, and markdown is rendered instead of shown raw.
{
  const st = createTuiState({ workspace: 'C:/tmp/demo', model: 'm', color: false });
  appendTranscriptBlock(st, { kind: 'assistant', text: 'The bug was in applyDiscount, which subtracted the raw percent number instead of computing the percentage of the amount.\n\n- first bullet that is long enough to wrap onto a second line here' });
  const lines = getWrappedTranscriptLines(st, 50, {}).map(strip).filter((l) => l.trim());
  const answerStart = lines.findIndex((l) => l.startsWith('● The bug'));
  check('wrapped answer lines continue under the text (2-space indent), never at column 0',
    answerStart >= 0 && lines.slice(answerStart + 1).every((l) => l.startsWith('  ')), JSON.stringify(lines));
  const bullet = lines.findIndex((l) => l.includes('- first bullet'));
  check('a wrapped bullet continues under its text', bullet >= 0 && lines[bullet + 1]?.startsWith('    '), JSON.stringify(lines));

  const md = createTuiState({ workspace: 'C:/tmp/demo', model: 'm', color: true });
  appendTranscriptBlock(md, { kind: 'assistant', text: '## Fix\nThe fix: **use a percentage** in `applyDiscount()`.\n```js\nreturn amount * (1 - percent / 100);\n```' });
  const raw = getWrappedTranscriptLines(md, 90, {}).join('\n');
  const shown = strip(raw);
  check('markdown markers are not shown raw (**, `, ```, ##)', !/\*\*|`|^##/m.test(shown) && shown.includes('use a percentage') && shown.includes('applyDiscount()') && shown.includes('return amount * (1 - percent / 100);'), shown);
  check('bold and code get their own styles', raw.includes('\x1b[1muse a percentage') && raw.includes('\x1b[38;5;105mapplyDiscount()'), JSON.stringify(raw.slice(0, 300)));
  check('an unclosed marker mid-stream stays as typed', renderMarkdownLite('half **stream', false) === 'half **stream');
}

// 12. A long command wraps in the approval box instead of being cut at the edge: every character is shown.
{
  const st = createTuiState({ workspace: 'C:/tmp/demo', model: 'm', color: false });
  const cmd = 'cd C:\\Users\\example\\projects\\demo-app; node scripts/run-every-check.mjs --filter invoice --reporter compact --bail';
  st.overlay = { kind: 'approval', selected: 0, ev: { name: 'run_command', args: { command: cmd } } };
  const rows = renderTuiFrame(st, { cols: 60, rows: 30, now: 0 }).rows.map(strip);
  const box = rows.filter((r) => r.startsWith('│'));
  const shown = box.map((r) => r.slice(1, -1).trim()).join('');
  check('a long command is shown in full across wrapped rows', shown.replace(/\s/g, '').includes(`$${cmd}`.replace(/\s/g, '')), JSON.stringify(box));
  check('wrapped approval rows keep the box borders', box.every((r) => [...r].length === 60 && r.endsWith('│')), JSON.stringify(box.find((r) => [...r].length !== 60)));
  const huge = Array.from({ length: 6 }, () => 'x'.repeat(200)).join('\n');
  st.overlay = { kind: 'approval', selected: 0, ev: { name: 'run_python', args: { code: huge } } };
  const rows2 = renderTuiFrame(st, { cols: 60, rows: 40, now: 0 }).rows.map(strip);
  check('a very long preview is capped and says how much more there is', rows2.some((r) => /… \+\d+ more lines/.test(r)) && rows2.filter((r) => /x{20}/.test(r)).length <= 14, '');
}

// 13. The model and resume pickers have a top border that reaches the right edge.
{
  const st = createTuiState({ workspace: 'C:/tmp/demo', model: 'local-a', color: false });
  st.overlay = { kind: 'model', models: [{ name: 'local-a', tools: true }, { name: 'cloud:x/b', tools: true }], filter: '', selected: 0 };
  const rows = renderTuiFrame(st, { cols: 70, rows: 30, now: 0 }).rows.map(strip);
  const top = rows.find((r) => r.includes('Pick Model'));
  check('model picker top border is the full width', !!top && [...top].length === 70 && top.endsWith('╮'), JSON.stringify(top));
  st.overlay = { kind: 'model', models: [{ name: 'cloud:chatgpt/gpt-x', tools: true, ready: false, blocked: 'ChatGPT ended the sign-in: sign in again.' }, { name: 'local-a', tools: true, ready: true }], filter: 'gpt', selected: 0 };
  const off = renderTuiFrame(st, { cols: 70, rows: 30, now: 0 }).rows.map(strip);
  check('an unusable model is tagged unavailable, with the reason under the selected one', off.some((r) => /cloud:chatgpt\/gpt-x.*unavailable/.test(r)) && off.some((r) => r.includes('sign in again')) && off.every((r) => [...r].length <= 70), JSON.stringify(off.filter((r) => /gpt-x|sign in/.test(r))));
  st.overlay = { kind: 'resume', sessions: [{ id: 'abc123', lastTask: 'fix the invoice total' }], filter: '', selected: 0 };
  const top2 = renderTuiFrame(st, { cols: 70, rows: 30, now: 0 }).rows.map(strip).find((r) => r.includes('Resume Session'));
  check('resume picker top border is the full width', !!top2 && [...top2].length === 70 && top2.endsWith('╮'), JSON.stringify(top2));
}

// 14. Scrolled up, plain End jumps to the bottom (the marker says "PgDn/End"); at the bottom, End stays the
// editor's end-of-line key.
{
  const t = fakeTerm();
  const ctl = createTuiController({ stdin: t.stdin, stdout: t.stdout, color: false, onSubmit: () => {} });
  ctl.start();
  for (let i = 0; i < 80; i += 1) ctl.appendText(`row ${i}`);
  await new Promise((r) => setTimeout(r, 60)); // let it render, so it knows how far it can scroll
  t.stdin.write('\x1b[5~'); // PgUp
  await new Promise((r) => setTimeout(r, 40));
  const wasScrolled = !ctl.state.followBottom && ctl.state.scrollOffset > 0;
  t.stdin.write('\x1b[F'); // End
  await new Promise((r) => setTimeout(r, 40));
  check('End while scrolled up jumps back to the bottom', wasScrolled && ctl.state.followBottom && ctl.state.scrollOffset === 0, JSON.stringify({ wasScrolled, follow: ctl.state.followBottom, off: ctl.state.scrollOffset }));
  t.stdin.write('abc\x1b[D\x1b[D\x1b[F!');
  await new Promise((r) => setTimeout(r, 40));
  check('End at the bottom still moves the cursor to the end of the line', editorText(ctl.state.editor) === 'abc!', JSON.stringify(editorText(ctl.state.editor)));
  ctl.destroy();
}

// 10. The provenance note for the model ("AGENT WORK PRODUCT …") is not shown to the person.
{
  const shownTool = formatToolCall({ name: 'read_file', status: 'done', args: { path: 'src/invoice.js' }, result: 'AGENT WORK PRODUCT (including legacy generated workspace files): not independent evidence; verify its claims from original sources.\nsrc/invoice.js (lines 1-19 of 19)\n 1| // Invoice totals' }, { color: false });
  check('tool results hide the internal provenance note', !shownTool.includes('AGENT WORK PRODUCT') && shownTool.includes('src/invoice.js (lines 1-19 of 19)'), shownTool);
}

// 11. Scrolled up, the "↑ scrolled" marker gets its own row instead of covering the last transcript line,
// and scrolling all the way up still reaches the first line.
{
  const st = createTuiState({ workspace: 'C:/tmp/demo', model: 'm', color: false });
  for (let i = 0; i < 60; i += 1) appendTranscriptBlock(st, { kind: 'assistant', text: `scroll line ${i} ${'x'.repeat(60)}` });
  const all = getWrappedTranscriptLines(st, 80, { formatToolCall, now: 0 }).map(strip);
  const unscrolled = renderTuiFrame(st, { cols: 80, rows: 24, now: 0 }).rows.map(strip);
  check('no marker while following the bottom', !unscrolled.some((r) => r.includes('↑ scrolled')), '');
  st.followBottom = false;
  // Scroll to a spot where the bottom transcript row is a full text line (not a blank spacer row).
  let s = 20;
  while (!all[all.length - 1 - s].includes('scroll line')) s += 1;
  st.scrollOffset = s;
  const f = renderTuiFrame(st, { cols: 80, rows: 24, now: 0 });
  const rows = f.rows.map(strip);
  const markers = rows.map((r, i) => (r.includes('↑ scrolled') ? i : -1)).filter((i) => i >= 0);
  check('scrolled frame keeps the terminal height', f.rows.length === 24, f.rows.length);
  check('the marker is on exactly one row of its own', markers.length === 1 && rows[markers[0]].trim() === '↑ scrolled (PgDn/End)', JSON.stringify(markers.map((i) => rows[i])));
  check('the row above the marker is the complete transcript line', rows[markers[0] - 1]?.trimEnd() === all[all.length - 1 - s].trimEnd(), JSON.stringify([rows[markers[0] - 1], all[all.length - 1 - s]]));
  st.scrollOffset = f.maxScroll;
  const top = renderTuiFrame(st, { cols: 80, rows: 24, now: 0 }).rows.map(strip);
  check('scrolled all the way up, the first line is visible', top.some((r) => r.includes('scroll line 0 ')), JSON.stringify(top.slice(0, 3)));
}

if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('all checks passed');
