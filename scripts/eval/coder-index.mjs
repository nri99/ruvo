// Ruvo Coder Index (2026-11-27, the owner: benchmarks "like Artificial Analysis has for coding agents" for the
// Coder with different models). Runs the graded Coder tasks (coder-tasks.mjs: exact checks against the files the agent
// left, no model judging) on each model, then scores them side by side: index 0-100 (average share of each task's
// checks passed), strict pass rate, median time, tokens and cost per task (the owner's prices in Settings; ChatGPT is
// part of the plan, local models are free).
// Run:    node scripts/eval/coder-index.mjs --run "Qwen3.5-9B-IQ4_XS,cloud:chatgpt/gpt-6.1-terra" [--only id,id]
// Report: node scripts/eval/coder-index.mjs        (latest run per model -> data/eval/coder-index.md and .html)
// Cloud models run only if the owner already allowed that provider in Settings (cloud.js refuses otherwise).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EVAL = path.join(ROOT, 'data', 'eval');
const LABEL = 'coder-index';

// Selectable local Coder models for coder-index runs (does not change any default model).
export const CODER_MODELS = [
  { id: 'Qwen3.5-9B-IQ4_XS', aliases: ['9b', 'qwen3.5-9b'], kind: 'local', note: '9B dense baseline' },
  { id: 'Qwen3.6-35B-A3B-UD-IQ3_S', aliases: ['35b', 'qwen3.6-35b', 'qwen3.6-35b-a3b'], kind: 'local', note: '35B-A3B MoE Coder (A:\\AgentStudioModels\\qwen3.6-35b-a3b\\, moeTuning in data/settings.json)' },
];

export function resolveCoderModel(spec) {
  const s = String(spec || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  const hit = CODER_MODELS.find((m) => m.id.toLowerCase() === low || m.aliases.some((a) => a.toLowerCase() === low));
  return hit ? hit.id : s;
}

const checkShare = (r) => {
  const c = (r.checks || []).filter((x) => /^(ok  |FAIL)/.test(x));
  return c.length ? c.filter((x) => x.startsWith('ok  ')).length / c.length : (r.pass ? 1 : 0);
};
const median = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// One model's scorecard from a run file's results. prices: { model: { in, out } } in USD per million tokens.
export function indexFor(model, results = [], prices = {}) {
  // A task the model never ran (quota, provider error) is an error, not a score: untouched starter files pass some checks.
  const errored = results.filter((r) => !r.offline && r.agentError);
  const rs = results.filter((r) => !r.offline && !r.agentError);
  let inTok = 0, outTok = 0, cachedTok = 0;
  for (const r of rs) for (const s of r.modelSteps || []) { inTok += s.prompt || 0; outTok += s.written || 0; cachedTok += s.cached || 0; }
  const n = rs.length;
  const p = prices[model];
  const local = !/^cloud:/.test(model);
  const totalIn = local ? inTok + cachedTok : inTok;
  const cost = !n ? null : local ? 'local' : /^cloud:chatgpt\//.test(model) ? 'plan' : p ? Math.round(((inTok * p.in + outTok * p.out) / 1e6 / n) * 10000) / 10000 : null;
  return {
    model,
    tasks: n,
    errors: errored.length,
    index: n ? Math.round((rs.reduce((s, r) => s + checkShare(r), 0) / n) * 100) : null,
    passed: rs.filter((r) => r.pass).length,
    medianSeconds: median(rs.map((r) => r.seconds)),
    inPerTask: n ? Math.round(inTok / n) : null,
    outPerTask: n ? Math.round(outTok / n) : null,
    cachedPerTask: n ? Math.round(cachedTok / n) : null,
    cacheRate: n && totalIn ? Math.round((cachedTok / totalIn) * 100) : null,
    costPerTask: cost,
  };
}

export const sortRows = (rows) => [...rows].sort((a, b) =>
  Number(a.index == null) - Number(b.index == null)
  || Number((a.errors || 0) > 0) - Number((b.errors || 0) > 0)
  || (b.index ?? -1) - (a.index ?? -1));

// The newest coder-index run file per model.
export function latestRuns(dir = EVAL, label = LABEL) {
  const byModel = new Map();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.startsWith(`${label}-`) || !f.endsWith('.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const at = Number(f.match(/-(\d+)\.json$/)?.[1]) || 0;
      if (j.model && (!byModel.has(j.model) || byModel.get(j.model).at < at)) byModel.set(j.model, { at, results: j.results || [] });
    } catch { /* a half-written run file is skipped */ }
  }
  return byModel;
}

const costText = (c) => (c === 'local' ? 'free (local)' : c === 'plan' ? 'ChatGPT plan' : c == null ? 'no price set' : `$${c.toFixed(4)}`);

export function markdown(rows) {
  return ['# Ruvo Coder Index', '', 'Graded Coder tasks (scripts/eval/coder-tasks.mjs). Index = average share of each task\'s checks passed.', '',
    '| Model | Index | Passed | Errors | Median time | Tokens in / out per task | Cache | Cost per task |', '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map((r) => `| ${r.model} | **${r.index ?? '-'}**${r.errors ? ` (incomplete: ${r.tasks} of ${r.tasks + r.errors} ran)` : ''} | ${r.passed}/${r.tasks} | ${r.errors || 0} | ${r.medianSeconds ?? '-'}s | ${r.inPerTask == null ? '- / -' : `${r.inPerTask.toLocaleString()} / ${r.outPerTask.toLocaleString()}`} | ${r.cacheRate == null ? '-' : `${r.cacheRate}%`} | ${costText(r.costPerTask)} |`)].join('\n') + '\n';
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function html(rows, when = new Date()) {
  const bars = rows.filter((r) => r.index != null).map((r, i) => `<g transform="translate(${i * 90 + 10},0)"><rect x="0" y="${210 - r.index * 2}" width="60" height="${r.index * 2}" rx="4" class="b"${r.errors ? ' opacity="0.45"' : ''}/><text x="30" y="${200 - r.index * 2}" class="v">${r.index}${r.errors ? '*' : ''}</text><text x="30" y="228" class="l">${esc(r.model.replace(/^cloud:[^/]+\//, '').slice(0, 14))}</text></g>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Coder Index</title>
<style>:root{--bg:#fff;--fg:#1a1a1a;--mut:#666;--bar:#2f6fde;--line:#ddd}@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#eee;--mut:#999;--bar:#5b8ff0;--line:#333}}
body{background:var(--bg);color:var(--fg);font:15px system-ui,sans-serif;margin:0 auto;max-width:960px;padding:16px}svg{width:100%;height:auto}.b{fill:var(--bar)}.v{fill:var(--fg);font-size:13px;text-anchor:middle}.l{fill:var(--mut);font-size:11px;text-anchor:middle}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:6px;text-align:right}td:first-child,th:first-child{text-align:left}p{color:var(--mut)}</style>
<h1>Ruvo Coder Index</h1><p>Graded Coder tasks, exact checks on the files the agent left. Index = average share of each task's checks passed. ${esc(when.toISOString().slice(0, 10))}</p>
<svg viewBox="0 0 ${Math.max(300, rows.length * 90 + 20)} 240" role="img" aria-label="Coder Index by model">${bars}</svg>
<table><tr><th>Model</th><th>Index</th><th>Passed</th><th>Errors</th><th>Median time</th><th>Tokens in / out per task</th><th>Cache</th><th>Cost per task</th></tr>${rows.map((r) => `<tr><td>${esc(r.model)}</td><td><b>${r.index ?? '-'}</b>${r.errors ? ` (incomplete: ${r.tasks} of ${r.tasks + r.errors} ran)` : ''}</td><td>${r.passed}/${r.tasks}</td><td>${r.errors || 0}</td><td>${r.medianSeconds ?? '-'}s</td><td>${r.inPerTask == null ? '- / -' : `${r.inPerTask.toLocaleString()} / ${r.outPerTask.toLocaleString()}`}</td><td>${r.cacheRate == null ? '-' : `${r.cacheRate}%`}</td><td>${esc(costText(r.costPerTask))}</td></tr>`).join('')}</table>`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? '' : args[i + 1] || ''; };
  const label = opt('label') || LABEL;
  const noAutoVerify = args.includes('--no-auto-verify');
  if (args.includes('--list-models')) {
    const { listLlamaModels, moeTuningFor } = await import('../../server/llamacpp.js');
    const local = await listLlamaModels().catch(() => []);
    const byName = new Map(local.map((m) => [m.name, m]));
    console.log('Selectable local Coder models:');
    for (const m of CODER_MODELS) {
      const found = byName.get(m.id);
      const tuning = moeTuningFor(m.id);
      const tuneStr = tuning ? `moeTuning(cpuMoe=${tuning.cpuMoe}, cacheMib=${tuning.cacheMib}${tuning.dflash ? `, dflash=${path.basename(tuning.dflash.draft)}` : ''})` : 'auto-fit';
      console.log(`- ${m.id}  [aliases: ${m.aliases.join(', ')}]  ${found ? 'INSTALLED' : 'NOT FOUND'}  ${tuneStr}`);
      console.log(`  ${m.note}`);
    }
    process.exit(0);
  }
  for (const rawModel of opt('run').split(',').map((m) => m.trim()).filter(Boolean)) {
    const model = resolveCoderModel(rawModel);
    console.log(`\n=== ${model}`);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'eval', 'run.mjs'), '--set', 'coder', '--model', model, '--label', label, ...(noAutoVerify ? ['--no-auto-verify'] : []), ...(opt('only') ? ['--only', opt('only')] : [])], { stdio: 'inherit', cwd: ROOT });
    if (r.status) console.log(`(${model}: run.mjs exited ${r.status})`);
  }
  const { cloudPrices } = await import('../../server/cost.js');
  const prices = cloudPrices();
  const rows = sortRows([...latestRuns(EVAL, label)].map(([model, run]) => indexFor(model, run.results, prices)));
  if (!rows.length) { console.log('No coder-index runs yet. Run with --run "model1,model2".'); process.exit(0); }
  fs.mkdirSync(EVAL, { recursive: true });
  fs.writeFileSync(path.join(EVAL, `${label}.md`), markdown(rows));
  fs.writeFileSync(path.join(EVAL, `${label}.html`), html(rows));
  console.log('\n' + markdown(rows) + `\nSaved data/eval/${label}.md and ${label}.html`);
}
