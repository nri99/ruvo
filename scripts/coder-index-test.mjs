// Coder Index math (scripts/eval/coder-index.mjs). Expected values worked out by hand below, never copied from output.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODER_MODELS, html, indexFor, latestRuns, markdown, resolveCoderModel, sortRows } from './eval/coder-index.mjs';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };

// Task A: 3/3 checks (1.0). Task B: 1 of 4 checks (0.25). Task C: offline (skipped). Index = (1 + 0.25) / 2 = 62.5 -> 63.
// Tokens: A 1000 in + 200 out, B 3000 in + 600 out -> 4000 in, 800 out over 2 tasks = 2000 / 400 per task.
// Price $2 in / $8 out per million: (4000*2 + 800*8) / 1e6 = 0.0144 total -> 0.0072 per task. Times 30 s and 90 s -> median 60.
const results = [
  { id: 'a', pass: true, seconds: 30, checks: ['ok   x', 'ok   y', 'ok   z'], modelSteps: [{ prompt: 1000, written: 200 }] },
  { id: 'b', pass: false, seconds: 90, checks: ['ok   x', 'FAIL y', 'FAIL z', 'FAIL w'], modelSteps: [{ prompt: 1000, written: 100 }, { prompt: 2000, written: 500 }] },
  { id: 'c', offline: true, pass: false, checks: [] },
];
const r = indexFor('cloud:openrouter/some-model', results, { 'cloud:openrouter/some-model': { in: 2, out: 8 } });
check('index is the average share of checks passed (63)', r.index === 63, JSON.stringify(r));
check('strict pass count 1 of 2 (offline task skipped)', r.passed === 1 && r.tasks === 2, JSON.stringify(r));
check('median time 60 s', r.medianSeconds === 60, String(r.medianSeconds));
check('tokens per task 2000 in / 400 out', r.inPerTask === 2000 && r.outPerTask === 400, `${r.inPerTask}/${r.outPerTask}`);
check('cost per task $0.0072 from the owner\'s prices', r.costPerTask === 0.0072, String(r.costPerTask));
check('local model is free, ChatGPT is the plan, unpriced cloud is unknown',
  indexFor('Qwen3.5-9B-IQ4_XS', results).costPerTask === 'local' && indexFor('cloud:chatgpt/x', results).costPerTask === 'plan' && indexFor('cloud:openrouter/y', results).costPerTask === null);

// 2026-11-27: Gemini hit its quota on 10 of 11 tasks and still scored 35, because "unchanged behavior" checks pass on the
// untouched starter files. A task the model never ran (agentError) is an error, not a score: index from the rest only.
const quota = indexFor('m', [results[0], { id: 'q', pass: false, agentError: 'quota', seconds: 3, checks: ['ok   unchanged', 'FAIL new'] }]);
check('a task that never ran is counted as an error, not scored', quota.errors === 1 && quota.tasks === 1 && quota.index === 100, JSON.stringify(quota));
const allErr = indexFor('cloud:openrouter/some-model', [{ id: 'q', agentError: 'quota', checks: ['ok   x'] }], { 'cloud:openrouter/some-model': { in: 2, out: 8 } });
check('all tasks erroring gives no index, tokens, or cost', allErr.index === null && allErr.costPerTask === null && allErr.inPerTask === null && allErr.outPerTask === null, JSON.stringify(allErr));

// Cache accounting (cloud vs local llama.cpp split counters) and sorting/HTML presentation of incomplete runs.
const cached = indexFor('cloud:chatgpt/m-cached', [{ id: 'a', pass: true, seconds: 10, checks: ['ok   x'], modelSteps: [{ prompt: 1000, cached: 800, written: 100 }] }]);
const localCached = indexFor('Qwen3.5-9B-IQ4_XS', [{ id: 'a', pass: true, seconds: 10, checks: ['ok   x'], modelSteps: [{ prompt: 1000, cached: 3000, written: 100 }] }]);
check('cacheRate counts cloud cached/prompt (80%) and local cached/(prompt+cached) (75%)',
  cached.cachedPerTask === 800 && cached.cacheRate === 80 && localCached.cacheRate === 75,
  JSON.stringify({ cached, localCached }));
const complete90 = { model: 'complete-90', tasks: 10, errors: 0, index: 90, passed: 9, medianSeconds: 20, inPerTask: 1000, outPerTask: 100, costPerTask: 'plan' };
const sorted = sortRows([allErr, quota, complete90]);
check('sortRows ranks complete 90 above incomplete 100 and null last', sorted.map((x) => x.model).join(',') === 'complete-90,m,cloud:openrouter/some-model', sorted.map((x) => x.model).join(','));
const renderedHtml = html([complete90, quota, cached]);
check('html shows incomplete warning, dimmed bar, and Cache column', /\(incomplete: 1 of 2 ran\)/.test(renderedHtml) && /opacity="0\.45"/.test(renderedHtml) && />100\*<\/text>/.test(renderedHtml) && />80%<\/td>/.test(renderedHtml), renderedHtml);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cidx-'));
try {
  fs.writeFileSync(path.join(dir, 'coder-index-100.json'), JSON.stringify({ model: 'm1', results: [results[1]] }));
  fs.writeFileSync(path.join(dir, 'coder-index-200.json'), JSON.stringify({ model: 'm1', results: [results[0]] }));
  fs.writeFileSync(path.join(dir, 'coder-index-150.json'), JSON.stringify({ model: 'm2', results }));
  fs.writeFileSync(path.join(dir, 'run-300.json'), JSON.stringify({ model: 'm3', results }));
  const runs = latestRuns(dir);
  check('latest run per model, other labels ignored', runs.size === 2 && runs.get('m1').at === 200 && !runs.has('m3'), JSON.stringify([...runs.keys()]));
  fs.writeFileSync(path.join(dir, 'coder-index-autoverify-500.json'), JSON.stringify({ model: 'Qwen3.6-35B-A3B-UD-IQ3_S', results: [results[0]] }));
  const customRuns = latestRuns(dir, 'coder-index-autoverify');
  check('custom label latestRuns finds labeled run only', customRuns.size === 1 && customRuns.has('Qwen3.6-35B-A3B-UD-IQ3_S'), JSON.stringify([...customRuns.keys()]));
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
check('CODER_MODELS includes Qwen3.6-35B-A3B-UD-IQ3_S and resolveCoderModel maps aliases',
  CODER_MODELS.some((m) => m.id === 'Qwen3.6-35B-A3B-UD-IQ3_S')
  && resolveCoderModel('35b') === 'Qwen3.6-35B-A3B-UD-IQ3_S'
  && resolveCoderModel('9b') === 'Qwen3.5-9B-IQ4_XS'
  && resolveCoderModel('Qwen3.6-35B-A3B-UD-IQ3_S') === 'Qwen3.6-35B-A3B-UD-IQ3_S'
  && resolveCoderModel('cloud:chatgpt/gpt-6.1-terra') === 'cloud:chatgpt/gpt-6.1-terra');
check('markdown table lists the model, index, and Cache column', /\| cloud:openrouter\/some-model \| \*\*63\*\* \| 1\/2 \| 0 \|/.test(markdown([r])) && /\| 80% \|/.test(markdown([cached])));

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
