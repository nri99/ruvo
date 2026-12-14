// Regression tests for the 6 Ruvo bugs & edge cases found in trace auditing (2026-12-02):
// 1. stripToolStatusComments strips raw HTML markers without breaking withToolStatus
// 2. deepResearch cache pre-check rejects off-topic cached pages & strips focused-read banners
// 3. environment.js parses true 64-bit GPU VRAM and discovers configured local modelDirs
// 4. bestPassages matches compact unit/spec tokens ("GB", "MB", "6650", "Q4") & skips 2-letter stopwords
// 5. htmlToMarkdown handles quoted Tailwind `[&>a]:hidden` classes & collapses CRLF blank lines
// 6. TimeSplit merges overlapping parallel tool intervals so tools <= wall
// Run: node scripts/agent-bugs-regression-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-reg-'));
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

try {
  // 1. stripToolStatusComments & withToolStatus compatibility
  const { stripToolStatusComments, withToolStatus } = await import('../server/toolstatus.js');
  const rawWithStatus = 'Recommendation.\n\n<!-- tool-status-start:search_files -->\n**Status from the tool (search files):**\nsearch limited.\n<!-- tool-status:9580cb4909a7d891 -->\n\n**Booking condition from the tool, unchanged:**\nBOOK AT: example.com\n<!-- tool-booking:1234567890abcdef -->';
  const stripped = stripToolStatusComments(rawWithStatus);
  check('stripToolStatusComments removes internal HTML comment markers',
    !stripped.includes('<!-- tool-status') && !stripped.includes('<!-- tool-booking') && stripped.includes('Recommendation.') && stripped.includes('search limited.'));
  const decorated = withToolStatus('Done.', ['search_files {"path":"C:\\\\Users\\\\alex"}\nC:\\Users\\alex\nCOUNTS: SEARCH LIMITED=1; FILES NOT READ=0']);
  check('withToolStatus still emits delimiters cleanly for internal UI tracking', Boolean(decorated) && decorated.includes('<!-- tool-status-start:search_files -->'));

  // 2. deepresearch cache topical gating & wrapper banner stripping
  const { isCachePassageRelevant, deepResearch } = await import('../server/deepresearch.js');
  const denverHit = {
    url: 'https://www.visitdenver.com/deals/the-district---winter-escape/',
    title: 'The District - Winter Escape | Visit Denver',
    text: 'Title: Visit Denver\nThe 1 parts of this page (825 characters) that best match "Find local retail deals and late night restaurant discounts", in page order:\n\nBest matching passage with neighboring text [at 0]:\n10% off your meal Tuesday-Thursday. Valid December 2, 2026 to March 2, 2027. Related items and system info available.',
  };
  const llmQuestion = 'As of late 2026 identify best verifiably released open weights local language models coding reasoning AMD Radeon RX 6650 XT';
  check('isCachePassageRelevant rejects off-topic Denver restaurant cache on LLM query',
    isCachePassageRelevant(llmQuestion, denverHit) === false);

  const relevantLlmHit = {
    url: 'https://docs.ollama.com/windows',
    title: 'Ollama Windows AMD Radeon GPU support',
    text: 'Ollama supports AMD Radeon RX 6650 XT and RDNA2 GPUs on Windows via Vulkan when ROCm is unavailable, enabling local open-weights GGUF language models to run fast.',
  };
  check('isCachePassageRelevant accepts genuinely topical cached LLM page',
    isCachePassageRelevant(llmQuestion, relevantLlmHit) === true);

  // End-to-end deepResearch pre-check leaves unrelated cache out when webcache has off-topic entries
  const oldData = process.env.AGENT_STUDIO_DATA;
  process.env.AGENT_STUDIO_DATA = tmpDir;
  const { cachePut, cacheSearchPassages, closeWebCache } = await import('../server/webcache.js');
  await cachePut(denverHit.url, { title: denverHit.title, text: denverHit.text });
  const dossier = await deepResearch({
    question: llmQuestion,
    queries: ['Qwen3.5 9B RX 6650 XT'],
    maxSources: 1,
    search: async () => '1. Qwen3.5 9B\n   https://ollama.com/library/qwen3.5:9b\n   Qwen3.5 9B Q4_K_M weights and RX 6650 XT compatibility\n',
    read: async () => 'URL: https://ollama.com/library/qwen3.5:9b\nTitle: Qwen3.5 9B\nQwen3.5 9B Q4_K_M weights are 5.6GB and run locally on AMD Radeon GPUs.',
  });
  check('deepResearch dossier never includes unrelated cached Visit Denver page',
    !dossier.includes('visitdenver.com') && dossier.includes('ollama.com/library/qwen3.5:9b'));

  // Regression: money/monetization cached pages must NOT pass topical gate or pollute Rust tools queries
  const moneyPages = [
    {
      url: 'https://vanja.io/one-person-company/',
      title: 'Indie Hacking in the AI Era: Odds, 10 Routes, a 90-Day Plan',
      text: 'How solo developers build open source developer tools, monetize products online, and ship new code projects for steady passive income and revenue.',
    },
    {
      url: 'https://www.indiehackers.com/post/maintaining-open-source-projects-that-millions-use-62997ab10c',
      title: 'Maintaining open-source projects that millions use - Indie Hackers',
      text: 'Tips for developers maintaining open source tools and software projects, sponsorships, consulting revenue, and sustainable funding.',
    },
    {
      url: 'https://www.remogrid.com/blog/online-income/how-to-monetize-a-github-profile-2026',
      title: 'How Developers Monetize GitHub in 2026: Sponsors, Bounties & SaaS Starters',
      text: 'Developers can monetize GitHub repositories and open source CLI tools through sponsors, paid licenses, SaaS starters, and bounty platforms.',
    },
    {
      url: 'https://www.reo.dev/blog/monetize-open-source-software',
      title: 'How to Monetize Open Source Software: 7 Strategies (2026)',
      text: 'Strategies to monetize open source software projects and developer tools on GitHub without alienating the community.',
    },
  ];
  const rustQuery = 'What are the best new open source Rust tools for developers?';
  const rustCliQuery = 'open source Rust CLI tools for developers on GitHub';
  check('isCachePassageRelevant rejects money/monetization cached pages on Rust tools queries',
    moneyPages.every((p) => !isCachePassageRelevant(rustQuery, p) && !isCachePassageRelevant(rustCliQuery, p)),
    JSON.stringify(moneyPages.filter((p) => isCachePassageRelevant(rustQuery, p) || isCachePassageRelevant(rustCliQuery, p)).map((p) => p.url)));

  const rustPage = {
    url: 'https://rustystars.dev/categories/system-tools',
    title: 'System tools: Rust repos',
    text: 'Curated directory of new open source Rust CLI and system tools for developers, including ripgrep, fd, bat, eza, zoxide, and Windows utilities.',
  };
  check('isCachePassageRelevant accepts genuine Rust tools cached page',
    isCachePassageRelevant(rustQuery, rustPage) === true && isCachePassageRelevant(rustCliQuery, rustPage) === true);

  for (const p of moneyPages) await cachePut(p.url, { title: p.title, text: p.text });
  await cachePut(rustPage.url, { title: rustPage.title, text: rustPage.text });
  const fillerLeadQuery = 'What are some of the best new open source Rust CLI tools for developers?';
  const rustHits = await cacheSearchPassages(fillerLeadQuery, { limit: 5 });
  check('cacheSearchPassages skips stopwords so trailing "Rust CLI" matches Rust page first',
    rustHits.length > 0 && rustHits[0].url === rustPage.url,
    JSON.stringify(rustHits.map((h) => h.url)));

  const rustDossier = await deepResearch({
    question: fillerLeadQuery,
    queries: ['new open source Rust CLI tools'],
    maxSources: 1,
    search: async () => '1. Awesome Rust CLI\n   https://rust-cli.example.test/list\n   Rust CLI tools overview\n',
    read: async () => 'URL: https://rust-cli.example.test/list\nTitle: Awesome Rust CLI\nPopular Rust CLI tools include ripgrep, fd, bat, and delta.',
  });
  closeWebCache();
  if (oldData === undefined) delete process.env.AGENT_STUDIO_DATA;
  else process.env.AGENT_STUDIO_DATA = oldData;
  check('deepResearch Rust dossier does not recall unrelated money/monetization cached pages',
    moneyPages.every((p) => !rustDossier.includes(p.url)) && rustDossier.includes('rust-cli.example.test/list'),
    rustDossier.slice(0, 400));

  // 3. environment.js GPU VRAM parser & model dir discovery
  const { discoverModelDirs, environmentText, parseGpuVramOutput } = await import('../server/environment.js');
  const parsedGpu = parseGpuVramOutput('Parsec Virtual Display Adapter|1\nAMD Radeon RX 6650 XT|8\nNVIDIA RTX 4090|24.0\nAMD Radeon RX 6650 XT|8');
  check('parseGpuVramOutput skips virtual adapters, deduplicates, and formats VRAM',
    parsedGpu === 'AMD Radeon RX 6650 XT (8 GB VRAM), NVIDIA RTX 4090 (24 GB VRAM)', parsedGpu);
  const customModelsDir = path.join(tmpDir, 'CustomModels');
  fs.mkdirSync(customModelsDir, { recursive: true });
  const fakeSettings = path.join(tmpDir, 'settings.json');
  fs.writeFileSync(fakeSettings, JSON.stringify({ modelDirs: [customModelsDir, path.join(tmpDir, 'MissingDir')] }));
  const dirs = discoverModelDirs(fakeSettings, tmpDir);
  check('discoverModelDirs finds existing custom modelDirs and skips nonexistent dirs',
    dirs.includes(path.resolve(customModelsDir)) && !dirs.some((d) => d.includes('MissingDir')));
  const envStr = environmentText({ os: 'Windows 11', user: 'u', admin: false, hardware: 'Ryzen; graphics RX 6650 XT (8 GB VRAM); 32 GB RAM', tools: [], apps: [], python: [], wsl: [], folders: [], modelDirs: [customModelsDir] });
  check('environmentText emits Local AI model folders line', envStr.includes(`- Local AI model folders: ${customModelsDir}`));

  // 4. bestPassages compact unit/spec tokens & stopword safety
  const { bestPassages } = await import('../server/search.js');
  const ollamaDoc = 'Intro section without sizes.\n\nDetails: quant Q4_K_M is 5.6GB weights plus 922MB clip projector for AMD RX 6650XT (2B/4B/9B family).';
  check('bestPassages matches "GB" inside "5.6GB"', bestPassages(ollamaDoc, 'GB').some((p) => p.text.includes('5.6GB')));
  check('bestPassages matches "MB" inside "922MB"', bestPassages(ollamaDoc, 'MB').some((p) => p.text.includes('922MB')));
  check('bestPassages matches "6650" inside "6650XT"', bestPassages(ollamaDoc, '6650').some((p) => p.text.includes('6650XT')));
  check('bestPassages matches "Q4" inside "Q4_K_M"', bestPassages(ollamaDoc, 'Q4').some((p) => p.text.includes('Q4_K_M')));
  check('bestPassages returns empty on pure 2-letter stopwords', bestPassages(ollamaDoc, 'in on to of').length === 0);

  // 5. htmlToMarkdown Tailwind bracket classes & CRLF blank runs
  const { htmlToMarkdown } = await import('../server/browser.js');
  const tailwindHtml = '<main><h1 class="[&>a]:hidden md:[&_svg]:block">Open Source LLMs</h1><p>Read <a class="[&>span]:underline" href="https://example.org/x">guide</a>.\r\n\t\r\n \r\n\t\r\nNext section here.</p></main>';
  const cleanMd = htmlToMarkdown(tailwindHtml, 'https://example.org/');
  check('htmlToMarkdown strips Tailwind `[&>a]:hidden` classes cleanly without leaking fragments',
    cleanMd.includes('# Open Source LLMs') && cleanMd.includes('[guide](https://example.org/x)') && !cleanMd.includes('a]:hidden') && !cleanMd.includes('span]:underline'), cleanMd);
  check('htmlToMarkdown collapses CRLF whitespace-only blank lines', !/\n{3,}/.test(cleanMd) && cleanMd.includes('Next section here.'));

  // 6. TimeSplit parallel vs sequential intervals
  const { TimeSplit } = await import('../server/timesplit.js');
  const sp = new TimeSplit();
  sp.onMessage({ event: { id: 't1', type: 'tool', status: 'running', name: 'research' } }, 10000);
  sp.onMessage({ event: { id: 't2', type: 'tool', status: 'running', name: 'list_dir' } }, 12000);
  sp.onMessage({ event: { id: 't1', type: 'tool', status: 'done', name: 'research' } }, 20000);
  sp.onMessage({ event: { id: 't2', type: 'tool', status: 'done', name: 'list_dir' } }, 22000);
  const splitRes = sp.result(15);
  check('TimeSplit merges overlapping parallel tool intervals without exceeding wall time',
    splitRes.tools === 12 && splitRes.other === 3, JSON.stringify(splitRes));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
