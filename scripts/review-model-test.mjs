// Who reviews whom (the owner, 2026-11-20: "Qwen shouldn't review models work that is smarter than it"): the local
// expert reviewer checks local models' work, never a cloud model's (cloud:<provider>/<model>), which checks itself.
import { reviewModelFor, reviewerFitsAlongside, isCloudModel, settings } from '../server/llm.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const saved = settings.reviewModel;
settings.reviewModel = 'Qwen3.8-Flash-Next-P192-UD-IQ1_S';
check('a local 9B is reviewed by the local expert', reviewModelFor('Qwen3.5-9B-Q4_K_M') === 'Qwen3.8-Flash-Next-P192-UD-IQ1_S');
check('the expert reviewing itself means no separate review', reviewModelFor('Qwen3.8-Flash-Next-P192-UD-IQ1_S') === 'Qwen3.8-Flash-Next-P192-UD-IQ1_S');
for (const m of ['cloud:chatgpt/gpt-6.2-sol', 'cloud:chatgpt/gpt-5.6-luna', 'cloud:openrouter/some-model']) {
  check(`${m} is not reviewed by the local model`, reviewModelFor(m) === m, reviewModelFor(m));
}
check('isCloudModel tells cloud from local', isCloudModel('cloud:chatgpt/gpt-6.2-sol') && !isCloudModel('Qwen3.5-9B-Q4_K_M') && !isCloudModel('') && !isCloudModel(undefined));

// Local reviewer fit/loaded checks: never unload a working local model for a huge reviewer on small VRAM/RAM.
const m35 = 'Qwen3.6-35B-A3B-UD-IQ3_S';
const m9 = 'Qwen3.5-9B-Q4_K_M';
const mRev = 'Qwen3.8-Flash-Next-P192-UD-IQ1_S';
const catalog = [
  { name: m9, size: 5 * 1024 ** 3, lazyBytes: 0 },
  { name: m35, size: 18 * 1024 ** 3, lazyBytes: 0 },
  { name: mRev, size: 45 * 1024 ** 3, lazyBytes: 20 * 1024 ** 3 },
  { name: 'Small-Reviewer-7B', size: 4 * 1024 ** 3, lazyBytes: 0 },
];
const ram32 = 32 * 1024 ** 3;
check('llamacpp with 35B loaded never swaps to 45GB reviewer',
  reviewModelFor(m35, { engine: 'llamacpp', loadedModel: m35, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m35);
check('llamacpp with 9B loaded never swaps out for a different un-loaded reviewer',
  reviewModelFor(m9, { engine: 'llamacpp', loadedModel: m9, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m9);
check('already-loaded reviewer is allowed without swap',
  reviewModelFor(m9, { engine: 'llamacpp', loadedModel: mRev, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === mRev);
check('bigger-than-RAM reviewer is rejected even when no model is loaded yet',
  reviewModelFor(m35, { engine: 'llamacpp', loadedModel: null, models: catalog, vramMiB: 8192, ramBytes: ram32 }) === m35);
check('8 GB VRAM multi-model engine rejects 35B + small reviewer that do not fit together',
  !reviewerFitsAlongside(m35, 'Small-Reviewer-7B', { engine: 'ollama', loadedModel: null, models: catalog, vramMiB: 8192, ramBytes: ram32 }));
check('24 GB VRAM multi-model engine allows 9B + 4GB reviewer when both fit',
  reviewerFitsAlongside(m9, 'Small-Reviewer-7B', { engine: 'ollama', loadedModel: null, models: catalog, vramMiB: 24576, ramBytes: ram32 }));

settings.reviewModel = '';
check('no reviewer set: every model reviews itself', reviewModelFor('Qwen3.5-9B-Q4_K_M') === 'Qwen3.5-9B-Q4_K_M');
settings.reviewModel = saved;
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
