// Fix 3: no mid-task model swap for compaction + observation masking before dropping turns.
// Fix 5(a): stale llama.cpp model list rescans once on miss and refuses silent Ollama fallback.
import { Agent } from '../server/agent.js';
import { fastModelFor, findLlamaModel, reviewerFitsAlongside, settings, tierModelFor } from '../server/llm.js';
import { maskOldObservation, maskSupersededTools } from '../server/modeltext.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`);
  if (!ok) failed++;
};

// 1. fastModelFor never swaps a loaded 35B model out for 9B on llamacpp or when VRAM cannot hold both.
{
  const priorTiers = settings.tiers;
  const m35 = 'Qwen3.6-35B-A3B-UD-IQ3_S';
  const m9 = 'Qwen3.5-9B-IQ4_XS';
  const catalog = [
    { name: m9, size: 5 * 1024 ** 3, lazyBytes: 0 },
    { name: m35, size: 13 * 1024 ** 3, lazyBytes: 0 },
  ];
  const ram32 = 32 * 1024 ** 3;
  try {
    settings.tiers = { everyday: m9, coder: m35, fast: m9 };
    check('fastModelFor keeps 35B when llamacpp currently has 35B loaded (no mid-task swap)',
      fastModelFor(m35, 'coder', { engine: 'llamacpp', loadedModel: m35, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m35);
    check('fastModelFor keeps 35B when everyday tier promotes to 35B and VRAM cannot hold both',
      fastModelFor(m9, 'coder', { engine: 'ollama', loadedModel: null, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m35);
    check('fastModelFor allows fast model when it is already loaded',
      fastModelFor(m35, 'coder', { engine: 'llamacpp', loadedModel: m9, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m9);
    check('fastModelFor keeps 35B when fast tier points to cloud on a local task',
      (() => {
        settings.tiers = { everyday: m9, coder: m35, fast: 'cloud:openai/gpt-5-mini' };
        return fastModelFor(m35, 'coder', { engine: 'llamacpp', loadedModel: m35, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m35;
      })());
  } finally {
    settings.tiers = priorTiers;
  }
}

// 2. maskOldObservation preserves tool name, target, exit code, and first line while shrinking bulky outputs.
{
  const shortOut = '[exit code 0]\nok';
  check('maskOldObservation leaves short outputs unchanged', maskOldObservation('run_command', shortOut, { command: 'ls' }) === shortOut);

  const bigCmd = '[exit code 0]\nBuild complete\n' + 'verbose log line\n'.repeat(60);
  const maskedCmd = maskOldObservation('run_command', bigCmd, { command: 'npm run build' });
  check('maskOldObservation keeps command target, exit code, and first line',
    maskedCmd.length < bigCmd.length / 4
    && maskedCmd.includes('[run_command: npm run build] [exit code 0]')
    && maskedCmd.includes('Build complete')
    && maskedCmd.includes('chars masked'), maskedCmd);

  const bigFile = 'URL: https://example.test/doc\nHeading line\n' + 'body text\n'.repeat(60);
  const maskedUrl = maskOldObservation('fetch_url', bigFile, {});
  check('maskOldObservation extracts URL from content when args lack url',
    maskedUrl.includes('[fetch_url: https://example.test/doc]') && maskedUrl.includes('Heading line'), maskedUrl);

  // Boundary: 240 chars untouched, 241 chars masked.
  const exact240 = 'x'.repeat(240);
  const exact241 = 'x'.repeat(241);
  check('maskOldObservation leaves 240-char output untouched', maskOldObservation('read_file', exact240, { path: 'a.txt' }) === exact240);
  check('maskOldObservation masks 241-char output', maskOldObservation('read_file', exact241, { path: 'a.txt' }).includes('[read_file: a.txt]'));

  // JSON-string args, file target, query target, and [killed] exit status.
  const killedOut = '[killed after 30s]\npartial output\n' + 'z'.repeat(300);
  const maskedJsonArgs = maskOldObservation('read_file', killedOut, JSON.stringify({ file: 'notes.md' }));
  check('maskOldObservation handles JSON-string args, file target, and [killed] exit status',
    maskedJsonArgs.includes('[read_file: notes.md] [killed after 30s]') && maskedJsonArgs.includes('partial output'), maskedJsonArgs);
  const maskedQuery = maskOldObservation('web_search', 'Results:\n' + 'r'.repeat(300), { query: 'vulkan flash attention' });
  check('maskOldObservation uses query target when path/file/url/command absent',
    maskedQuery.includes('[web_search: vulkan flash attention]'), maskedQuery);
  // Single very long first line with no target -> head may not shrink below text if barely >240 chars.
  const noTarget241 = 'a'.repeat(241);
  const maskedNoTarget = maskOldObservation('custom_tool', noTarget241, {});
  check('maskOldObservation returns short header or original without throwing',
    maskedNoTarget.length <= noTarget241.length, String(maskedNoTarget.length));

  // Companion maskSupersededTools: repeated read_file, list_dir default '.', non-maskable run_command.
  const msgs = [
    { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'read_file', arguments: { path: 'src/a.js' } } }] },
    { role: 'tool', tool_name: 'read_file', tool_call_id: '1', content: 'old '.repeat(100) },
    { role: 'assistant', content: '', tool_calls: [{ id: '2', function: { name: 'list_dir', arguments: {} } }] },
    { role: 'tool', tool_name: 'list_dir', tool_call_id: '2', content: 'dir '.repeat(100) },
    { role: 'assistant', content: '', tool_calls: [{ id: '3', function: { name: 'run_command', arguments: { command: 'echo hi' } } }] },
    { role: 'tool', tool_name: 'run_command', tool_call_id: '3', content: 'cmd '.repeat(100) },
    { role: 'assistant', content: '', tool_calls: [{ id: '4', function: { name: 'read_file', arguments: { path: 'src/a.js' } } }] },
    { role: 'tool', tool_name: 'read_file', tool_call_id: '4', content: 'new '.repeat(100) },
    { role: 'assistant', content: '', tool_calls: [{ id: '5', function: { name: 'list_dir', arguments: { path: '.' } } }] },
    { role: 'tool', tool_name: 'list_dir', tool_call_id: '5', content: 'dir2 '.repeat(100) },
    { role: 'assistant', content: '', tool_calls: [{ id: '6', function: { name: 'run_command', arguments: { command: 'echo hi' } } }] },
    { role: 'tool', tool_name: 'run_command', tool_call_id: '6', content: 'cmd2 '.repeat(100) },
  ];
  const sup = maskSupersededTools(msgs, { keep: 2 });
  check('maskSupersededTools masks superseded read_file and list_dir(.) but never run_command',
    sup.has(msgs[1]) && sup.has(msgs[3]) && sup.get(msgs[3]).includes('(.)') && !sup.has(msgs[5]),
    JSON.stringify({ r: sup.has(msgs[1]), d: sup.has(msgs[3]), c: sup.has(msgs[5]) }));
}

// 2b. tierModelFor & reviewerFitsAlongside edge cases (cloud guard, VRAM/RAM fit, everyday promotion).
{
  const priorTiers = settings.tiers;
  const m9 = 'Qwen3.5-9B-IQ4_XS';
  const m35 = 'Qwen3.6-35B-A3B-UD-IQ3_S';
  const ram32 = 32 * 1024 ** 3;
  try {
    settings.tiers = { everyday: m9, coder: m35 };
    check('tierModelFor promotes everyday model to coder tier', tierModelFor(m9, 'coder') === m35);
    check('tierModelFor keeps explicit non-everyday model', tierModelFor('custom-local', 'coder') === 'custom-local');
    check('reviewerFitsAlongside returns false when either model is cloud',
      reviewerFitsAlongside('cloud:openai/gpt-5', m9) === false && reviewerFitsAlongside(m35, 'cloud:openai/gpt-5') === false);
    check('reviewerFitsAlongside returns false when combined VRAM exceeds budget',
      reviewerFitsAlongside(m35, m9, {
        engine: 'ollama',
        loadedModel: null,
        models: [{ name: m9, size: 5 * 1024 ** 3 }, { name: m35, size: 13 * 1024 ** 3 }],
        vramMiB: 8192,
        ramBytes: ram32,
      }) === false);
    check('reviewerFitsAlongside returns false when reviewer exceeds RAM',
      reviewerFitsAlongside(m9, m35, {
        engine: 'ollama',
        loadedModel: null,
        models: [{ name: m9, size: 4 * 1024 ** 3 }, { name: m35, size: 28 * 1024 ** 3 }],
        vramMiB: 65536,
        ramBytes: 16 * 1024 ** 3,
      }) === false);
  } finally {
    settings.tiers = priorTiers;
  }
}

// 3. Agent.shrink masks old bulky tool outputs before dropping whole turns.
{
  const ag = Object.create(Agent.prototype);
  ag.role = 'general';
  ag.charsPerToken = 4;
  ag.messages = [
    { role: 'user', content: 'Inspect files' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: { path: 'a.txt' } } }] },
    { role: 'tool', tool_name: 'read_file', tool_call_id: 'c1', content: 'A\n' + 'line a '.repeat(80) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c2', function: { name: 'run_command', arguments: { command: 'python calc.py' } } }] },
    { role: 'tool', tool_name: 'run_command', tool_call_id: 'c2', content: '[exit code 0]\nsum=42\n' + 'detail '.repeat(80) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c3', function: { name: 'run_command', arguments: { command: 'echo done' } } }] },
    { role: 'tool', tool_name: 'run_command', tool_call_id: 'c3', content: 'latest ok' },
  ];
  const orig = ag.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  ag.evidence = [...orig];
  // Choose ctx/overhead so budget ~ 2400 chars: after trimTool (600 chars each ~1500 total) > 1200 (0.5),
  // observation masking shrinks older results below 1200 without dropping turns!
  const res = ag.shrink(3600, 0, 0.4);
  const tools = ag.messages.filter((m) => m.role === 'tool');
  check('Agent.shrink masks old tool outputs before dropping turns and leaves latest turn & evidence untouched',
    res !== null
    && res.dropped.length === 0
    && /chars masked/.test(tools[0].content)
    && tools[0].compacted === true
    && /\[read_file: a\.txt\]/.test(tools[0].content)
    && tools[2].content === 'latest ok'
    && ag.evidence[0] === orig[0],
    JSON.stringify({ dropped: res?.dropped?.length, t0: tools[0].content.slice(0, 120) }));

  // Coder role preserves read_file outputs containing \nSymbols:\n while masking bulky non-symbol outputs.
  const coder = Object.create(Agent.prototype);
  coder.role = 'coder';
  coder.charsPerToken = 4;
  coder.messages = [
    { role: 'user', content: 'Refactor' },
    { role: 'assistant', content: '', tool_calls: [{ id: 's1', function: { name: 'read_file', arguments: { path: 'lib.js' } } }] },
    { role: 'tool', tool_name: 'read_file', tool_call_id: 's1', content: 'export const x = 1;\nSymbols:\n' + 'fn a() {}\n'.repeat(40) },
    { role: 'assistant', content: '', tool_calls: [{ id: 's2', function: { name: 'run_command', arguments: { command: 'npm test' } } }] },
    { role: 'tool', tool_name: 'run_command', tool_call_id: 's2', content: '[exit code 0]\ntest log\n' + 'ok line '.repeat(80) },
    { role: 'assistant', content: '', tool_calls: [{ id: 's3', function: { name: 'run_command', arguments: { command: 'echo end' } } }] },
    { role: 'tool', tool_name: 'run_command', tool_call_id: 's3', content: 'done' },
  ];
  coder.evidence = [];
  coder.shrink(3600, 0, 0.4);
  const cTools = coder.messages.filter((m) => m.role === 'tool');
  check('Agent.shrink preserves coder read_file Symbols stub while masking non-symbol tool output',
    cTools[0].content.includes('\nSymbols:\n') && !/chars masked/.test(cTools[0].content) && cTools[1].compacted === true && /chars masked/.test(cTools[1].content),
    JSON.stringify({ t0: cTools[0].content.slice(0, 80), t0Compacted: cTools[0].compacted, t1Compacted: cTools[1].compacted }));
}

// 4. findLlamaModel rescans once on cache miss and returns null when still missing.
{
  const calls = [];
  const fakeList = async ({ refresh = false } = {}) => {
    calls.push(refresh);
    return refresh ? [{ name: 'New-Model-Q4', path: 'm.gguf' }] : [{ name: 'Old-Model-Q4', path: 'o.gguf' }];
  };
  const found = await findLlamaModel('New-Model-Q4', { listFn: fakeList });
  check('findLlamaModel rescans once on miss and finds newly added GGUF',
    found?.name === 'New-Model-Q4' && JSON.stringify(calls) === '[false,true]', JSON.stringify(calls));

  calls.length = 0;
  const hit = await findLlamaModel('Old-Model-Q4', { listFn: fakeList });
  check('findLlamaModel uses cached list on hit without rescanning',
    hit?.name === 'Old-Model-Q4' && JSON.stringify(calls) === '[false]', JSON.stringify(calls));

  calls.length = 0;
  const miss = await findLlamaModel('Missing-Model', { listFn: fakeList });
  check('findLlamaModel returns null after one refresh miss',
    miss === null && JSON.stringify(calls) === '[false,true]', JSON.stringify(calls));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
