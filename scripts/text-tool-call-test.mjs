// Tool calls written as text (2026-11-23): a cloud model ended a turn with 'Search Sacramento hotels Sep 22-25.' plus bare
// arguments and no tool name; the self-check had to send it back. Now run as the one tool whose parameters fit, and only
// then. Uses Ruvo's real tool list.
const { parseTextToolCalls } = await import('../server/agent.js');
const { createTools } = await import('../server/tools.js');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const agent = { id: 't', name: 't', role: 'general', model: 'x', workspace: '.', browser: null, messages: [], extraTools: [], currentRequest: () => '', recordFileChange: () => {}, setActivity: () => {}, askUser: async () => '', hub: { broadcast: () => {} } };
const tools = Object.entries(createTools(agent));
const names = tools.map(([n]) => n);
const schemas = Object.fromEntries(tools.map(([n, t]) => [n, t.schema?.function?.parameters]));
const real = 'Search Sacramento hotels Sep 22-25.{"kind":"hotel","where":"Sacramento, CA","checkin":"2027-09-22","checkout":"2027-09-25","travelers":2,"adults":2,"min_rating":7}';
const got = parseTextToolCalls(real, names, schemas);
check('the real reply runs deal_search with its arguments', got.length === 1 && got[0].function.name === 'deal_search' && got[0].function.arguments.where === 'Sacramento, CA' && got[0].bareArgs, JSON.stringify(got));
check('arguments several tools take (just a query) stay text', parseTextToolCalls('Let me look.{"query":"cheap flights"}', names, schemas).length === 0);
check('an argument no tool has stays text', parseTextToolCalls('Done.{"kind":"hotel","banana":1}', names, schemas).length === 0);
check('JSON shown inside a normal answer (not at its end) stays text', parseTextToolCalls('Example config {"kind":"hotel","where":"Sacramento, CA"} and that is all.', names, schemas).length === 0);
check('a long answer ending in JSON stays text', parseTextToolCalls(`${'Here is the full report. '.repeat(40)}{"kind":"hotel","where":"Sacramento, CA"}`, names, schemas).length === 0);
check('without the tool list\'s parameters nothing is guessed', parseTextToolCalls(real, names).length === 0);
check('the named forms still work', parseTextToolCalls('<tool_call>{"name":"deal_search","arguments":{"kind":"gas","zip":"37172"}}</tool_call>', names, schemas)[0]?.function.name === 'deal_search');
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
