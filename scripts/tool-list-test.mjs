// The tools the model sees (2026-11-20, tools split into server/tools/<area>.js; the owner's worry: agents mustn't
// lose tools). Every tool is still offered, once, in the same order, each from exactly one area file. Adding or
// removing a tool means changing EXPECTED here on purpose.
import fs from 'node:fs';
import { createTools, toolsByArea, TOOL_ORDER } from '../server/tools.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const EXPECTED = [
  'run_command', 'read_file', 'write_file', 'edit_file', 'list_dir', 'search_files', 'web_search', 'fetch_url', 'research',
  'job_search', 'job_hunt', 'job_applications', 'mcp', 'weather', 'dates', 'money', 'units', 'lookup', 'security', 'places',
  'directions', 'itinerary', 'day_trip', 'travel_agent', 'deal_search', 'watch_price', 'download_file', 'read_document', 'for_each',
  'create_document', 'run_python', 'delegate', 'remember', 'recall', 'pc_health', 'model_scout', 'backup', 'playbook',
  'browser_open', 'browser_read', 'browser_data', 'browser_click', 'browser_type', 'fill_form', 'browser_upload',
  'browser_look', 'browser_scroll', 'browser_back', 'desktop_windows', 'desktop_read', 'desktop_click', 'desktop_type',
  'desktop_keys', 'desktop_launch', 'desktop_look', 'sandbox_window', 'search_my_files', 'save_tool', 'ask_user', 'records', 'transactions',
  'schedule', 'email', 'request_sign_in', 'wait', 'task_trace', 'more_tools', 'update_plan',
];
const agent = { id: 'tool-list-test', name: 'tool-list-test', role: 'general', workspace: '.', browser: null, messages: [], extraTools: [], currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} } };
const tools = createTools(agent);
const names = Object.keys(tools);
// Linux/macOS leave out the Windows desktop-control tools (2026-12-04).
const OFFERED = process.platform === 'win32' ? EXPECTED : EXPECTED.filter((n) => !n.startsWith('desktop_'));
check(`all ${OFFERED.length} tools are offered, in the same order`, JSON.stringify(names) === JSON.stringify(OFFERED), `\n  missing: ${OFFERED.filter((n) => !names.includes(n))}\n  extra: ${names.filter((n) => !OFFERED.includes(n))}`);
check('TOOL_ORDER is that order', JSON.stringify(TOOL_ORDER) === JSON.stringify(EXPECTED));
check('every tool has its schema (named for it, with a description) and run', names.every((n) => tools[n]?.schema?.function?.name === n && String(tools[n].schema.function.description || '').length > 20 && typeof tools[n].run === 'function'));
// Each area file makes its own tools, none twice (a repeated name would silently replace another area's tool).
const dir = new URL('../server/tools/', import.meta.url);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
const areas = toolsByArea(agent);
check(`every area file is used (${files.length})`, files.length === Object.keys(areas).length && files.every((f) => areas[f.replace(/\.js$/, '')]), `${files} vs ${Object.keys(areas)}`);
const seen = new Map();
for (const [area, made] of Object.entries(areas)) for (const n of Object.keys(made)) { if (seen.has(n)) check(`${n} is made by one area file only`, false, `${seen.get(n)} and ${area}`); seen.set(n, area); }
check(`the area files make every tool exactly once`, seen.size === EXPECTED.length && EXPECTED.every((n) => seen.has(n)), `${seen.size} made`);
for (const f of files) check(`${f} exports its area's tools as a function of ctx`, typeof (await import(new URL(f, dir).href)).default === 'function');
// Shared helpers reach the tools: a tool body mentioning a helper that its file doesn't take from ctx would fail only
// when run, so each file's destructured names must cover what it uses from tools.js's ctx.
const toolsText = fs.readFileSync(new URL('../server/tools.js', import.meta.url), 'utf8');
const ctxNames = new Set((toolsText.match(/const ctx = \{ ([^}]*) \};/) || [, ''])[1].split(',').map((s) => s.trim()).filter(Boolean));
check('tools.js builds ctx from its shared helpers', ctxNames.size > 50 && ctxNames.has('agent'));
for (const f of files) {
  const text = fs.readFileSync(new URL(f, dir), 'utf8');
  const taken = new Set((text.match(/const \{ ([^}]*) \} = ctx;/) || [, ''])[1].split(',').map((s) => s.trim()).filter(Boolean));
  const body = text.slice(text.indexOf('return {'));
  const used = [...new Set(body.match(/[A-Za-z_$][\w$]*/g))].filter((t) => ctxNames.has(t) && !taken.has(t));
  check(`${f} takes every shared helper it mentions from ctx`, used.length === 0, used.join(', '));
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
