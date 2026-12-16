// The coder's toolset stays focused (2026-11-16): every coding prompt carried ~14K tokens of unrelated tool
// descriptions (money, travel, jobs, email...) and the first step waited ~2 minutes reading them.
import { createTools } from '../server/tools.js';
import { ROLES } from '../server/roles.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const names = ROLES.coder.tools;
const tools = createTools({ workspace: process.cwd(), messages: [], browser: { page: null }, currentRequest: () => '', role: 'coder' });
const chars = names.reduce((s, n) => s + (tools[n]?.schema ? JSON.stringify(tools[n].schema).length : 0), 0);
check('every coder tool exists', names.every((n) => tools[n]), names.filter((n) => !tools[n]).join(', '));
check('the coding essentials are there', ['read_file', 'write_file', 'edit_file', 'list_dir', 'search_files', 'run_command', 'run_python', 'update_plan', 'web_search', 'fetch_url', 'delegate'].every((n) => names.includes(n)));
check('personal and errand tools are not', !['money', 'email', 'transactions', 'records', 'deal_search', 'travel_agent', 'job_hunt', 'weather', 'places'].some((n) => names.includes(n)));
// The coder has no browser tools, so its instructions point at a helper that has them (2026-12-16, owner).
check('the coder has no browser tools itself', !names.some((n) => n.startsWith('browser_')));
check('the coder is told to delegate real-browser work to a researcher helper', /real browser[^\n]*delegate[^\n]*role "researcher"/.test(ROLES.coder.prompt) && ROLES.researcher.tools.includes('browser_open'));
check('tool descriptions stay under ~6K tokens (21,000 characters)', chars < 21000, String(chars));
// The coding review checks argument kinds against parameter names (2026-11-17 c-feature-freeship: sub given to a
// parameter named subtotalUSD passed review twice). The reviewer prompt goes straight to a model, so this checks the source.
const src = (await import('node:fs')).readFileSync(new URL('../server/agent.js', import.meta.url), 'utf8');
check('the coding review asks whether call arguments match the parameters (coder only)', /this\.role === 'coder' \? 'For code: check that every call the agent added or changed passes arguments of the kind the function expects/.test(src));
// The coder's and reviewer's instructions must not carry benchmark answers (2026-11-17: examples named region.toUpperCase,
// subtotalUSD, EUR 46 and "buy milk" from the coding benchmark, which makes scores overstate real skill).
const { ROLES: R } = await import('../server/roles.js');
const reviewLine = (src.match(/this\.role === 'coder' \? 'For code:[^\n]*/) || [''])[0];
const leaks = ['subUSD', 'subtotalUSD', 'region.toUpperCase', 'region?.toUpperCase', 'FREESHIP', 'SAVE10', 'buy milk', 'findByTag', 'EUR 46', 'getUsrName', 'cart.js', 'stats.js']
  .filter((w) => R.coder.prompt.includes(w) || reviewLine.includes(w));
check('coder and review instructions carry no benchmark-specific names', leaks.length === 0, leaks.join(', '));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
