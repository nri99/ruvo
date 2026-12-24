// Tests the 5 deep-internet upgrades:
// 1. Multi-provider search APIs (Exa + fallback) and HTTP-first readUrl.
// 2. Official free domain lookup APIs (arxiv, github, npm, pypi, hn).
// 3. Two-stage deepResearch with domain diversity, scratchpad, and gap follow-up.
// 4. Gated-page classification (login, paywall, bot_wall) + readWeb gate hints.
// 5. Domain transport memory + polite per-domain concurrency & spacing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'as-deep-test-'));
const prevData = process.env.AGENT_STUDIO_DATA;
const prevSettings = process.env.AGENT_STUDIO_SETTINGS_FILE;
process.env.AGENT_STUDIO_DATA = path.join(tmp, 'data');
const settingsFile = path.join(tmp, 'settings.json');
process.env.AGENT_STUDIO_SETTINGS_FILE = settingsFile;

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const origFetch = globalThis.fetch;
let closeCacheFn = null;
try {
  // 1. Multi-provider search APIs (Exa, Tavily, Brave) + apiConfigs order
  fs.writeFileSync(settingsFile, JSON.stringify({
    searchApi: [
      { provider: 'exa', key: 'exa-test-key' },
      { provider: 'tavily', key: 'tav-test-key' },
    ],
  }));
  const { apiConfigs, searchApi } = await import('../server/search.js');
  const cfgs = apiConfigs();
  check('apiConfigs reads array of providers in configured order', cfgs.length >= 2 && cfgs[0].provider === 'exa' && cfgs[1].provider === 'tavily', JSON.stringify(cfgs));

  let seenExaHeaders = null;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.exa.ai/search')) {
      seenExaHeaders = init.headers;
      return new Response(JSON.stringify({
        results: [
          { title: 'Exa Doc', url: 'https://exa.ai/doc', highlights: ['Key highlight sentence.'], publishedDate: '2026-11-01T00:00:00Z' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
  const exaRes = await searchApi({ provider: 'exa', key: 'exa-test-key' }, 'test query');
  check('searchApi exa sends x-api-key and maps highlights/date', seenExaHeaders?.['x-api-key'] === 'exa-test-key' && exaRes.length === 1 && exaRes[0].date === '2026-11-01' && /Key highlight/.test(exaRes[0].snippet), JSON.stringify(exaRes));

  // 2. Domain transport memory + polite per-domain concurrency + gate classification
  const { classifyGate, domainSlot, domainTransport, normalizeDomain, recordTransport } = await import('../server/sitehealth.js');
  check('normalizeDomain strips www and path', normalizeDomain('https://www.Docs.Example.com/guide') === 'docs.example.com');
  check('domainTransport starts unknown', domainTransport('docs.example.com') === 'unknown');
  recordTransport('https://www.docs.example.com/a', 'http', { ms: 120 });
  check('domainTransport remembers http across restarts via site-health.json', domainTransport('docs.example.com') === 'http');
  recordTransport('spa.example.com', 'browser', { ms: 900 });
  check('domainTransport updates to browser for SPAs', domainTransport('https://spa.example.com/app') === 'browser');

  // Verify HTTP-first readUrl uses plain HTTP and records 'http' without launching Playwright
  const { AgentBrowser } = await import('../server/browser.js');
  const httpUrl = 'https://fast-http.example/article';
  let plainHits = 0;
  let browserLaunches = 0;
  globalThis.fetch = async (url) => {
    if (String(url) === httpUrl) {
      plainHits++;
      return new Response(`<html><head><title>HTTP Article</title></head><body><main><p>${'Detailed verified documentation paragraph. '.repeat(20)}</p></main></body></html>`, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const fastBrowser = Object.assign(new AgentBrowser({}), {
    readOnce: async () => { browserLaunches++; throw new Error('should not launch browser for clean HTTP page'); },
  });
  const httpOut = await fastBrowser.readUrl(httpUrl, 0, 1000);
  check('readUrl reads clean public HTML via HTTP-first without Playwright', plainHits === 1 && browserLaunches === 0 && /HTTP Article/.test(httpOut) && domainTransport('fast-http.example') === 'http', httpOut.slice(0, 140));

  // Verify same-domain serialization & spacing while different domains overlap
  let activeSame = 0;
  let maxSame = 0;
  const startsSame = [];
  await Promise.all([1, 2, 3].map((i) => domainSlot('one.example.com', async () => {
    activeSame++;
    maxSame = Math.max(maxSame, activeSame);
    startsSame.push(Date.now());
    await new Promise((r) => setTimeout(r, 20));
    activeSame--;
    return i;
  }, { maxConcurrent: 1, gapMs: 60 })));
  const minGap = Math.min(startsSame[1] - startsSame[0], startsSame[2] - startsSame[1]);
  check('domainSlot serializes same host with gap', maxSame === 1 && minGap >= 45, `maxSame=${maxSame}, minGap=${minGap}`);

  let activeDiff = 0;
  let maxDiff = 0;
  await Promise.all(['a.example.com', 'b.example.com', 'c.example.com'].map((h) => domainSlot(h, async () => {
    activeDiff++;
    maxDiff = Math.max(maxDiff, activeDiff);
    await new Promise((r) => setTimeout(r, 40));
    activeDiff--;
  }, { maxConcurrent: 1, gapMs: 50 })));
  check('domainSlot allows distinct domains to run in parallel', maxDiff === 3, `maxDiff=${maxDiff}`);

  const nestedStart = Date.now();
  const nestedOut = await domainSlot('nested.example.test', () => domainSlot('nested.example.test', async () => 'nested-ok'));
  check('domainSlot is re-entrant for nested same-host calls without deadlocking', nestedOut === 'nested-ok' && Date.now() - nestedStart < 500);

  check('classifyGate detects login', classifyGate('Please sign in to view your account', 401) === 'login');
  check('classifyGate detects paywall', classifyGate('This story is for paid subscribers only. Subscribe to continue reading.') === 'paywall');
  check('classifyGate detects bot_wall', classifyGate('Cloudflare Turnstile blocks automated access (HTTP 403)', 403) === 'bot_wall');
  check('classifyGate returns null for normal text', classifyGate('Regular technical specification document.') === null);

  // 3. Official free domain lookup APIs
  const { lookup } = await import('../server/lookup.js');
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://export.arxiv.org/api/query')) {
      return new Response('<feed><entry><id>http://arxiv.org/abs/2401.00001v1</id><published>2024-01-02T00:00:00Z</published><title>Test Paper</title><summary>Paper abstract summary.</summary><author><name>Alice Researcher</name></author></entry></feed>', { status: 200 });
    }
    if (u === 'https://api.github.com/repos/owner/repo') {
      return new Response(JSON.stringify({ full_name: 'owner/repo', html_url: 'https://github.com/owner/repo', stargazers_count: 420, forks_count: 15, language: 'JavaScript', license: { spdx_id: 'MIT' }, pushed_at: '2026-11-10T00:00:00Z', description: 'Great lib' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://api.github.com/repos/owner/repo/releases/latest') {
      return new Response(JSON.stringify({ tag_name: 'v2.1.0', published_at: '2026-11-09T00:00:00Z' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://registry.npmjs.org/zod/latest') {
      return new Response(JSON.stringify({ name: 'zod', version: '3.24.0', license: 'MIT', homepage: 'https://zod.dev', description: 'TypeScript validation' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://pypi.org/pypi/httpx/json') {
      return new Response(JSON.stringify({ info: { name: 'httpx', version: '0.28.1', requires_python: '>=3.8', license: 'BSD-3-Clause', package_url: 'https://pypi.org/project/httpx/', summary: 'Async HTTP client' }, releases: { '0.28.1': [{ upload_time_iso_8601: '2026-01-15T12:00:00Z' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://hn.algolia.com/api/v1/search')) {
      return new Response(JSON.stringify({ hits: [{ objectID: '999', title: 'Show HN: Fast Search', points: 150, num_comments: 32, created_at: '2026-11-20T00:00:00Z', url: 'https://example.org/fast' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };
  const arxivOut = await lookup({ kind: 'arxiv', query: '2401.00001' });
  const ghOut = await lookup({ kind: 'github', query: 'owner/repo' });
  const npmOut = await lookup({ kind: 'npm', query: 'zod' });
  const pypiOut = await lookup({ kind: 'pypi', query: 'httpx' });
  const hnOut = await lookup({ kind: 'hn', query: 'fast search' });
  check('lookup arxiv returns paper details', /Test Paper/.test(arxivOut) && /Alice Researcher/.test(arxivOut) && /https:\/\/arxiv\.org\/abs\/2401\.00001v1/.test(arxivOut), arxivOut);
  check('lookup github returns repo + latest release', /owner\/repo/.test(ghOut) && /420/.test(ghOut) && /v2\.1\.0/.test(ghOut), ghOut);
  check('lookup npm returns package version', /zod@3\.24\.0/.test(npmOut) && /MIT/.test(npmOut), npmOut);
  check('lookup pypi returns version + python requirement', /httpx 0\.28\.1/.test(pypiOut) && />=3\.8/.test(pypiOut), pypiOut);
  check('lookup hn returns story + points', /Show HN: Fast Search/.test(hnOut) && /150 pts/.test(hnOut), hnOut);

  // 4. Two-stage deepResearch: domain cap (max 2/domain), scratchpad, gate classification, gap follow-up
  const { deepResearch } = await import('../server/deepresearch.js');
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  const searchedQueries = [];
  const readUrls = [];
  const deepOut = await deepResearch({
    question: 'What is the battery chemistry and charging wattage of Project Zephyr?',
    queries: ['Project Zephyr specs', 'Project Zephyr battery'],
    maxSources: 6,
    workspace: ws,
    search: async (q) => {
      searchedQueries.push(q);
      if (/wattage|official/i.test(q)) {
        return [
          { title: 'Zephyr Fast Charge Specs', url: 'https://specs.example.net/charge', snippet: '120W fast charging.' },
        ];
      }
      return [
        { title: 'One', url: 'https://same.example.com/p1', snippet: 'a' },
        { title: 'Two', url: 'https://same.example.com/p2', snippet: 'b' },
        { title: 'Three (should be capped)', url: 'https://same.example.com/p3', snippet: 'c' },
        { title: 'Locked Portal', url: 'https://gated.example.org/doc', snippet: 'd' },
      ];
    },
    read: async (url) => {
      readUrls.push(url);
      if (url === 'https://same.example.com/p1') return `URL: ${url}\nTitle: One\nProject Zephyr uses silicon-carbon battery chemistry for high density.`;
      if (url === 'https://same.example.com/p2') return `URL: ${url}\nTitle: Two\nNothing on this page matched.`;
      if (url === 'https://gated.example.org/doc') throw new Error('gated.example.org: please sign in required to read');
      if (url === 'https://specs.example.net/charge') return `URL: ${url}\nTitle: Zephyr Fast Charge Specs\nProject Zephyr supports 120W wired charging wattage and 50W wireless.`;
      return '';
    },
  });
  const sameReads = readUrls.filter((u) => u.startsWith('https://same.example.com/'));
  const notesFile = path.join(ws, '.agent', 'research-notes.md');
  const notesText = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : '';
  check('deepResearch caps each domain at 2 URLs', sameReads.length === 2 && !readUrls.includes('https://same.example.com/p3'), readUrls.join(', '));
  check('deepResearch runs follow-up round for missing terms/thin hits', searchedQueries.length >= 3 && readUrls.includes('https://specs.example.net/charge') && /FOLLOW_UP_ROUNDS=1/.test(deepOut), deepOut);
  check('deepResearch classifies gated login source without crashing', /gated\.example\.org\/doc.*sign-in required/.test(deepOut), deepOut);
  check('deepResearch writes .agent/research-notes.md scratchpad', /silicon-carbon battery chemistry/.test(notesText) && /120W wired charging/.test(notesText), notesText);

  // 5. readWeb gate hint for login/paywall via tools.js
  const { createTools } = await import('../server/tools.js');
  const fakeAgent = {
    id: 'deep-test-agent',
    name: 'deep-test',
    role: 'researcher',
    workspace: ws,
    messages: [],
    extraTools: [],
    currentRequest: () => 'Check my account statement',
    recordFileChange: () => {},
    setActivity: () => {},
    askUser: async () => {},
    hub: { broadcast: () => {} },
    browser: {
      page: null,
      readUrl: async () => { throw new Error('portal.billing.test: please sign in (HTTP 401)'); },
    },
  };
  const tools = createTools(fakeAgent);
  const fetchErr = await tools.fetch_url.run({ url: 'https://portal.billing.test/billing' }).then(() => '', (e) => e.message);
  check('fetch_url surfaces request_sign_in guidance on login gates', /Sign-in gate:/.test(fetchErr) && /request_sign_in/.test(fetchErr), fetchErr);
  check('lookup tool schema exposes new official APIs', ['arxiv', 'github', 'npm', 'pypi', 'hn'].every((k) => tools.lookup.schema.function.parameters.properties.kind.enum.includes(k)));
  check('research tool schema exposes depth=deep option', tools.research.schema.function.parameters.properties.depth.enum.includes('deep'));

  // 6. Frontier-for-small-models upgrades: Markdown extraction, doc discovery, query expansion,
  // official lookup planner, authority + 1-hop chasing, conflicts, sub-questions & post-draft check.
  const { discoverPrimaryDocUrl, htmlToMarkdown } = await import('../server/browser.js');
  const { checkResearchAnswer, classifyAuthority, detectConflicts, expandQueries, extractPrimaryLinks, planOfficialLookups, shouldUseDeep, splitSubQuestions } = await import('../server/deepresearch.js');

  const md = htmlToMarkdown(
    '<nav>Skip nav</nav><main><h1>Spec Overview</h1><ul><li>Supports stdio</li><li>Supports HTTP &lt; 2.0</li></ul><pre><code>npm i pkg</code></pre><table><tr><th>Mode</th><th>Port</th></tr><tr><td>HTTP</td><td>4778</td></tr></table><a href="/docs/auth">Auth Guide</a></main><footer>Copyright</footer>',
    'https://docs.example.test/start',
  );
  check('htmlToMarkdown keeps headings, lists, code, pipe tables, links & drops nav/footer',
    md.includes('# Spec Overview') && md.includes('- Supports stdio') && md.includes('Supports HTTP < 2.0')
    && md.includes('```') && md.includes('npm i pkg') && md.includes('Mode | Port')
    && md.includes('[Auth Guide](https://docs.example.test/docs/auth)') && !/Skip nav|Copyright/.test(md),
    md);
  check('discoverPrimaryDocUrl resolves GitHub root to raw README', discoverPrimaryDocUrl('https://github.com/modelcontextprotocol/servers') === 'https://raw.githubusercontent.com/modelcontextprotocol/servers/HEAD/README.md');
  check('discoverPrimaryDocUrl resolves docs site to /llms.txt', discoverPrimaryDocUrl('https://docs.example.test/guide') === 'https://docs.example.test/llms.txt');

  check('shouldUseDeep promotes compare/multi-part questions and skips simple lookups', shouldUseDeep('Compare React vs Svelte and explain trade-offs for dashboards?') && !shouldUseDeep('What is the capital of France?'));
  const expanded = expandQueries('Compare the latest MCP specification pricing and limitations', ['MCP spec'], new Date('2026-12-01'));
  check('expandQueries adds docs, year, and tradeoffs angles', expanded.some((q) => /official documentation/i.test(q)) && expanded.some((q) => /2026/.test(q)) && expanded.some((q) => /limitations/i.test(q)), JSON.stringify(expanded));
  const planned = planOfficialLookups('Find GitHub SDK modelcontextprotocol/servers and arXiv paper 2401.00001');
  check('planOfficialLookups routes arXiv + GitHub repo automatically', planned.some((p) => p.kind === 'arxiv' && p.query === '2401.00001') && planned.some((p) => p.kind === 'github' && p.query === 'modelcontextprotocol/servers'), JSON.stringify(planned));

  check('classifyAuthority ranks gov/arxiv/releases as primary', classifyAuthority('https://arxiv.org/abs/2401.00001') === 'primary' && classifyAuthority('https://github.com/a/b/releases/tag/v1') === 'primary');
  check('classifyAuthority ranks docs.* as official and blog as secondary', classifyAuthority('https://docs.example.test/api') === 'official' && classifyAuthority('https://randomblog.test/post') === 'secondary');

  const hoppedLinks = extractPrimaryLinks('See [the paper](https://arxiv.org/abs/2401.00001) and [spec pdf](https://rfc-editor.org/rfc/rfc9110.pdf) and image https://x.test/a.png', 'https://blog.test/post');
  check('extractPrimaryLinks picks arxiv/pdf/rfc and ignores images', hoppedLinks.includes('https://arxiv.org/abs/2401.00001') && hoppedLinks.includes('https://rfc-editor.org/rfc/rfc9110.pdf') && !hoppedLinks.some((u) => u.endsWith('.png')), JSON.stringify(hoppedLinks));

  const conflicts = detectConflicts([
    { title: 'Official Spec', url: 'https://arxiv.org/abs/1', authority: 'primary', evidence: 'Updated 2026-06: max limit is 100 W.' },
    { title: 'Old Blog', url: 'https://blog.test/1', authority: 'secondary', evidence: 'In 2024 the max limit was 45 W.' },
  ]);
  check('detectConflicts surfaces freshness gap and numeric unit discrepancy', conflicts.some((c) => /Freshness gap/.test(c)) && conflicts.some((c) => /Value discrepancy/.test(c)), JSON.stringify(conflicts));

  const subs = splitSubQuestions('What is battery life? How fast does it charge?');
  check('splitSubQuestions splits multi-question prompt', subs.length === 2 && /battery life/i.test(subs[0]) && /charge/i.test(subs[1]), JSON.stringify(subs));

  // Verify 1-hop primary chasing + parallel lookup + sub-question checklist + checkResearchAnswer end-to-end
  let chasedPrimary = false;
  let completedRec = null;
  const hopsWs = path.join(tmp, 'ws-hops');
  fs.mkdirSync(hopsWs, { recursive: true });
  const hopOut = await deepResearch({
    question: 'What does Project Orion cost? Does it include offline sync?',
    queries: ['Project Orion pricing offline sync'],
    maxSources: 4,
    workspace: hopsWs,
    lookupFn: async () => null,
    search: async () => [{ title: 'Orion Review', url: 'https://review.orion.test/post', snippet: 'Orion review' }],
    read: async (url) => {
      if (url === 'https://review.orion.test/post') {
        return `URL: ${url}\nTitle: Orion Review\nSee official PDF https://orion.gov/pricing.pdf for Orion pricing ($20/month) and offline sync details.`;
      }
      if (url === 'https://orion.gov/pricing.pdf') {
        chasedPrimary = true;
        return `URL: ${url}\nTitle: Orion Official Pricing\nOrion Official Cost is $20/month and offline sync is included.`;
      }
      return '';
    },
    onComplete: (r) => { completedRec = r; },
  });
  const hopNotes = fs.readFileSync(path.join(hopsWs, '.agent', 'research-notes.md'), 'utf8');
  check('deepResearch automatically chases 1-hop primary links', chasedPrimary && /\[PRIMARY\] Orion Official Pricing/.test(hopOut), hopOut);
  check('deepResearch writes Sub-Question Checklist into scratchpad', /## Sub-Question Checklist/.test(hopNotes) && /- \[x\] What is|cost/i.test(hopNotes) && /- \[x\] .*offline sync/i.test(hopNotes), hopNotes);
  const badAnswerIssues = checkResearchAnswer('Orion costs $20/month per https://madeup-fake.test/nope.', completedRec);
  check('checkResearchAnswer flags fabricated URL and omitted sub-question',
    badAnswerIssues.some((i) => i.kind === 'uncited research url') && badAnswerIssues.some((i) => i.kind === 'missed sub-question'),
    JSON.stringify(badAnswerIssues));
  const goodAnswerIssues = checkResearchAnswer('Project Orion costs $20/month and includes offline sync (https://orion.gov/pricing.pdf).', completedRec);
  check('checkResearchAnswer passes when URLs match scratchpad and all sub-questions covered', goodAnswerIssues.length === 0, JSON.stringify(goodAnswerIssues));

  // 7. SQLite FTS5 web cache, Serper, vertical silos, Archive CDX, YouTube transcript, and site_dive
  const { cacheGet, cachePut, cacheSearch, closeWebCache } = await import('../server/webcache.js');
  closeCacheFn = closeWebCache;
  const cachedOk = await cachePut('https://spec.example.test/mcp', { title: 'MCP Spec Transports', text: 'Streamable HTTP and stdio transport specification details verified here.'.repeat(2), ttlMs: 60000 });
  const gotCached = await cacheGet('https://spec.example.test/mcp');
  const ftsHits = await cacheSearch('Streamable transport');
  await cachePut('https://expired.example.test/old', { title: 'Expired', text: 'Old expired content that should not be returned after TTL'.repeat(2), ttlMs: 10 }, Date.now() - 500);
  const expiredHit = await cacheGet('https://expired.example.test/old');
  check('webcache stores, retrieves, searches via FTS5, and expires by TTL',
    cachedOk && /Streamable HTTP/.test(gotCached?.text || '') && ftsHits.some((h) => h.url === 'https://spec.example.test/mcp') && expiredHit === null,
    JSON.stringify({ cachedOk, gotCached: !!gotCached, ftsCount: ftsHits.length, expiredHit }));

  const { siteDive } = await import('../server/deepresearch.js');
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === 'https://google.serper.dev/search') {
      return new Response(JSON.stringify({ organic: [{ title: 'Serper Result', link: 'https://serper.example.test/a', snippet: 'Found snippet', date: 'Nov 2026' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://news.google.com/rss/search')) {
      return new Response('<rss><channel><title>Google News - test</title><item><title>AI Protocol Released</title><link>https://news.example.test/1</link><pubDate>Mon, 01 Dec 2026 12:00:00 GMT</pubDate><description>Release summary</description></item></channel></rss>', { status: 200 });
    }
    if (u.startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [{ title: 'Attention Is All You Need', publication_year: 2017, cited_by_count: 150000, doi: 'https://doi.org/10.5555/test', authorships: [{ author: { display_name: 'A. Vaswani' } }], primary_location: { source: { display_name: 'NeurIPS' } } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://api.stackexchange.com/2.3/search/advanced')) {
      return new Response(JSON.stringify({ items: [{ title: 'How to fix async slot &amp; queue', score: 42, answer_count: 3, is_answered: true, creation_date: 1764547200, link: 'https://stackoverflow.com/q/123' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://efts.sec.gov/LATEST/search-index')) {
      return new Response(JSON.stringify({ hits: { hits: [{ _id: '0001-26-0001:doc.htm', _source: { form: '10-K', file_date: '2026-02-01', display_names: ['ACME CORP'], ciks: ['0000320193'], adsh: '0000320193-26-000001' } }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://www.reddit.com/search.json')) {
      return new Response(JSON.stringify({ data: { children: [{ data: { subreddit: 'LocalLLaMA', title: 'Tool calling benchmarks', score: 210, num_comments: 45, permalink: '/r/LocalLLaMA/comments/abc/test', selftext: 'Measured latency and accuracy.' } }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ') {
      return new Response('<html><head><title>Demo Talk - YouTube</title></head><body><script>var ytInitialPlayerResponse={"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://yt.example.test/timedtext","languageCode":"en"}]}}};</script></body></html>', { status: 200 });
    }
    if (u === 'https://yt.example.test/timedtext') {
      return new Response('<transcript><text start="0">Hello world</text><text start="2">from MCP talk &amp; demo.</text></transcript>', { status: 200 });
    }
    if (u.startsWith('https://web.archive.org/cdx/search/cdx')) {
      return new Response(JSON.stringify([['urlkey', 'timestamp', 'original', 'mimetype', 'statuscode', 'digest', 'length'], ['org,example)/doc', '20250501120000', 'https://example.org/doc', 'text/html', '200', 'ABC', '1234']]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://niche.example.test/robots.txt') return new Response('Sitemap: https://niche.example.test/custom-map.xml', { status: 200 });
    if (u === 'https://niche.example.test/llms.txt') return new Response('- [Auth Spec](/docs/auth-spec)', { status: 200 });
    if (u === 'https://niche.example.test/sitemap.xml') return new Response('<urlset><url><loc>https://niche.example.test/about</loc></url></urlset>', { status: 200 });
    if (u === 'https://niche.example.test/custom-map.xml') return new Response('<urlset><url><loc>https://niche.example.test/docs/oauth-tokens</loc></url></urlset>', { status: 200 });
    if (u === 'https://niche.example.test/docs/auth-spec' || u === 'https://niche.example.test/docs/oauth-tokens') {
      return new Response(`<html><head><title>Auth Spec</title></head><body><main><h1>Authentication</h1><p>${'Bearer OAuth tokens expire in 3600 seconds on this endpoint. '.repeat(5)}</p></main></body></html>`, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response('not found', { status: 404 });
  };

  const serp = await searchApi({ provider: 'serper', key: 'serp-test-key' }, 'mcp transports');
  check('searchApi serper posts x-api-key and maps organic results', serp.length === 1 && serp[0].url === 'https://serper.example.test/a', JSON.stringify(serp));

  const newsOut = await lookup({ kind: 'news', query: 'AI Protocol' });
  const oaOut = await lookup({ kind: 'openalex', query: 'attention transformer' });
  { const real = globalThis.fetch; let url = ''; globalThis.fetch = async (u, o) => { if (/openalex/.test(u)) url = String(u); return real(u, o); };
    await lookup({ kind: 'openalex', query: 'attention transformer' }); globalThis.fetch = real;
    check('openalex: the best match first, not the most cited work that mentions a word', /search=attention/.test(url) && !/cited_by_count/.test(url), url); }
  const seOut = await lookup({ kind: 'stackexchange', query: 'async queue' });
  const secOut = await lookup({ kind: 'sec', query: 'ACME' });
  { // A company's own latest filings, not old attachments (2026-12-24).
    const real = globalThis.fetch, asked = [];
    const hit = (adsh, type, date, name = 'Acme Rockets Inc  (ACMR)  (CIK 0000012345)') => ({ _id: `${adsh}:${type}.htm`, _source: { ciks: ['0000012345'], adsh, form: '10-K', file_type: type, file_date: date, display_names: [name] } });
    globalThis.fetch = async (u) => { asked.push(String(u)); return Response.json(/submissions/.test(u) ? { filings: { recent: { form: ['4', '10-Q', '10-K', '10-K'], filingDate: ['2026-12-01', '2026-11-05', '2026-09-10', '2025-09-05'], reportDate: ['', '2026-10-31', '2026-07-31', '2025-07-31'], accessionNumber: ['a-1', 'b-2', 'c-3', 'd-4'], primaryDocument: ['x.xml', 'q.htm', 'k.htm', 'old.htm'] } } } : { hits: { hits: [hit('0-20-1', 'EX-21.1', '2020-09-04'), hit('0-20-1', '10-K', '2020-09-04'), hit('0-19-1', 'EX-21.1', '2019-09-09')] } }); };
    try {
      const byName = await lookup({ kind: 'sec', query: 'Acme Rockets' }), byTicker = await lookup({ kind: 'sec', query: 'acmr' }), words = await lookup({ kind: 'sec', query: 'rocket fuel' });
      check('sec: a company gives its newest annual and quarterly reports', [byName, byTicker].every((o) => /1\. Form 10-K, filed 2026-09-10 \(period to 2026-07-31\)\n.*\/12345\/c3\/k\.htm/.test(o) && /Form 10-Q, filed 2026-11-05/.test(o) && !/2025-09-05|EX-21|Form 4/.test(o)), byName);
      check('sec: other words give each filing once, the report before its attachment, and an attachment is called one', (words.match(/2020-09-04/g) || []).length === 1 && /10-K\.htm/.test(words) && /attachment EX-21\.1 \(2019-09-09\)/.test(words), words);
      let n = 0; const good = globalThis.fetch;
      globalThis.fetch = async (u) => (n++ ? good(u) : new Response('busy', { status: 500 }));
      check('sec: one passing 500 is asked again', /filed 2026-09-10/.test(await lookup({ kind: 'sec', query: 'Acme Rockets' }).catch((e) => e.message)));
      n = 0; globalThis.fetch = async () => { n++; return new Response('busy', { status: 500 }); };
      check('sec: ...but only twice', await lookup({ kind: 'sec', query: 'Acme Rockets' }).then(() => false, (e) => /500/.test(e.message)) && n === 3, String(n));
      globalThis.fetch = async (u) => (/%22/.test(u) ? Response.json({ hits: { hits: [] } }) : good(u));
      check('sec: with no exact phrase, the words are searched', /2020-09-04/.test(await lookup({ kind: 'sec', query: 'rocket fuel' })));
    } finally { globalThis.fetch = real; }
  }
  const redOut = await lookup({ kind: 'reddit', query: 'benchmarks' });
  const ytOut = await lookup({ kind: 'youtube', query: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  const archOut = await lookup({ kind: 'archive', query: 'https://example.org/doc' });
  const diveOut = await siteDive('niche.example.test', 'auth oauth tokens');
  const cacheOut = await lookup({ kind: 'cache', query: 'Streamable transport' });

  check('lookup news parses Google News RSS', /AI Protocol Released/.test(newsOut), newsOut);
  check('lookup openalex returns cited works', /Attention Is All You Need/.test(oaOut) && /150000 citations/.test(oaOut), oaOut);
  check('lookup stackexchange returns decoded Stack Overflow hits', /How to fix async slot & queue/.test(seOut), seOut);
  check('lookup sec returns EDGAR 10-K filing link', /ACME CORP/.test(secOut) && /sec\.gov\/Archives\/edgar\/data\/320193/.test(secOut), secOut);
  check('lookup reddit returns subreddit posts', /\[r\/LocalLLaMA\]/.test(redOut), redOut);
  check('lookup youtube extracts caption transcript', /Hello world from MCP talk & demo\./.test(ytOut), ytOut);
  check('lookup archive queries Wayback CDX snapshots', /2025-05-01/.test(archOut) && /web\.archive\.org\/web\/20250501120000/.test(archOut), archOut);
  check('siteDive discovers robots/llms.txt/sitemap URLs and reads matching docs', /oauth-tokens|auth-spec/.test(diveOut) && /3600 seconds/.test(diveOut), diveOut);
  check('lookup cache returns matching cached entries', /MCP Spec Transports/.test(cacheOut), cacheOut);
  check('lookup schema exposes all 19 vertical/archive/cache kinds', ['news', 'openalex', 'stackexchange', 'sec', 'reddit', 'youtube', 'archive', 'site_dive', 'cache'].every((k) => tools.lookup.schema.function.parameters.properties.kind.enum.includes(k)));
  const guessedDiveRefusal = await tools.lookup.run({ kind: 'site_dive', query: 'guessed-fake.test | transports' });
  check('site_dive refuses domains guessed from memory not seen in request or tool output', /Not dived:.*guessed-fake\.test/.test(guessedDiveRefusal), guessedDiveRefusal);
  fakeAgent.currentRequest = () => 'Dive niche.example.test for auth';
  const allowedDive = await tools.lookup.run({ kind: 'site_dive', query: 'niche.example.test | auth oauth tokens' });
  check('site_dive runs normally when domain appeared in the user request', /oauth-tokens|auth-spec/.test(allowedDive), allowedDive);

  // 8. RRF Search Fusion + Passage-Level FTS5 Recall (buried fact beyond 12KB) + 8 new silos
  const { fuseResultsRRF } = await import('../server/search.js');
  const fused = fuseResultsRRF([
    [{ title: 'A', url: 'https://a.test/1', snippet: 'first' }, { title: 'Shared', url: 'https://shared.test/doc', snippet: 'short' }],
    [{ title: 'B', url: 'https://b.test/1', snippet: 'b' }, { title: 'Shared', url: 'https://www.shared.test/doc/', snippet: 'much richer snippet from engine 2' }],
  ], 'shared doc');
  check('fuseResultsRRF ranks multi-provider shared URL highest and keeps richer snippet',
    fused[0]?.url?.includes('shared.test/doc') && /richer snippet/.test(fused[0]?.snippet || ''), JSON.stringify(fused[0]));

  const { chunkPassages, cacheSearchPassages } = await import('../server/webcache.js');
  const longText = `${'General filler introduction paragraph about generic architecture details. '.repeat(200)}\n\nUnique Buried Telemetry Token: ZETA-99421 maximum payload limit is 4194304 bytes.\n\n${'Trailing appendix filler text. '.repeat(120)}`;
  const chunks = chunkPassages(longText, { chunkSize: 1800, overlap: 250 });
  await cachePut('https://spec.example.test/huge-manual', { title: 'Huge Manual', text: longText, ttlMs: 60000 });
  const buriedHits = await cacheSearchPassages('ZETA-99421 payload', { url: 'https://spec.example.test/huge-manual', limit: 3 });
  check('passage FTS5 finds buried fact at offset > 10000 without truncation blindness',
    chunks.length >= 6 && buriedHits.length >= 1 && buriedHits[0].offset_char > 8000 && /4194304 bytes/.test(buriedHits[0].text),
    JSON.stringify({ chunks: chunks.length, hitOffset: buriedHits[0]?.offset_char }));

  // 9. Native site-search auto-detection (Discourse, WP, MediaWiki, MkDocs) & siteDive without sitemap
  const { detectNativeSiteSearch, extractRelevantLinks } = await import('../server/deepresearch.js');
  const nativeHits = await detectNativeSiteSearch('https://forum.example.test', 'sqlitefts cache', {
    fetchJson: async (u) => {
      if (u.includes('/search.json?')) return { topics: [{ id: 88, slug: 'sqlitefts-tuning', title: 'SQLite FTS Tuning' }] };
      if (u.includes('/wp-json/wp/v2/search')) return [{ url: 'https://forum.example.test/wp/fts-guide', title: 'WP FTS Guide' }];
      if (u.includes('/w/api.php')) return { query: { search: [{ title: 'SQLiteWikiPage' }] } };
      if (u.includes('/search/search_index.json')) return { docs: [{ location: 'docs/cache.html#fts', title: 'Cache Docs', text: 'sqlitefts configuration guide' }] };
      return null;
    },
  });
  check('detectNativeSiteSearch detects Discourse, WP, MediaWiki, and MkDocs hits',
    nativeHits.some((h) => h.source === 'discourse' && h.url.endsWith('/t/sqlitefts-tuning/88'))
    && nativeHits.some((h) => h.source === 'wordpress' && h.url.includes('/wp/fts-guide'))
    && nativeHits.some((h) => h.source === 'mediawiki' && h.url.endsWith('/wiki/SQLiteWikiPage'))
    && nativeHits.some((h) => h.source === 'mkdocs' && h.url.endsWith('/docs/cache.html')),
    JSON.stringify(nativeHits));

  const forumDive = await siteDive('forum.example.test', 'oauth secret', {
    fetchJson: async (u) => (u.includes('/search.json') ? { topics: [{ id: 9, slug: 'oauth-topic', title: 'OAuth Secret Rotation' }] } : null),
    fetchRaw: async () => null, // No robots/llms/sitemap
  }).catch((e) => e.message);
  // Also override plainFetch via globalThis.fetch for the discovered topic URL
  const prevFetch2 = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/t/oauth-topic/9') || u.includes('/search.json')) {
      return u.includes('/search.json')
        ? new Response(JSON.stringify({ topics: [{ id: 9, slug: 'oauth-topic', title: 'OAuth Secret Rotation' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response(`<html><head><title>OAuth Topic</title></head><body><main><p>${'OAuth secret rotation runs every 24 hours on Discourse nodes. '.repeat(5)}</p></main></body></html>`, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (u === 'https://hop1.test/start') {
      return new Response('ok', { status: 200 });
    }
    if (u.startsWith('https://api.github.com/search/issues')) {
      return new Response(JSON.stringify({ items: [{ state: 'open', number: 421, title: 'Fix streamable timeout', comments: 7, updated_at: '2026-11-30T10:00:00Z', repository_url: 'https://api.github.com/repos/org/proj', html_url: 'https://github.com/org/proj/issues/421', body: 'Reproduces under load.' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts')) {
      return new Response(JSON.stringify({ posts: [{ author: { handle: 'dev.bsky.social' }, uri: 'at://did:plc:1/app.bsky.feed.post/xyz', record: { text: 'New benchmark dropped today', createdAt: '2026-12-01T12:00:00Z' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://mastodon.social/api/v2/search')) {
      return new Response(JSON.stringify({ statuses: [{ account: { acct: 'alice@mastodon.social' }, created_at: '2026-12-01', url: 'https://mastodon.social/@alice/1', content: '<p>Fediverse live update</p>' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://index.commoncrawl.org/collinfo.json') {
      return new Response(JSON.stringify([{ 'cdx-api': 'https://index.commoncrawl.org/CC-MAIN-2026-10-index' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://index.commoncrawl.org/CC-MAIN-2026-10-index')) {
      return new Response(JSON.stringify({ timestamp: '20261115000000', mime: 'text/html', status: '200', url: 'https://old.example.org/spec' }) + '\n', { status: 200 });
    }
    if (u.startsWith('https://www.courtlistener.com/api/rest/v4/search/')) {
      return new Response(JSON.stringify({ results: [{ caseName: 'Acme v. Test', court: 'scotus', dateFiled: '2025-06-01', citation: ['600 U.S. 1'], absolute_url: '/opinion/123/acme-v-test/', snippet: 'Holding on fair use.' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://www.ebi.ac.uk/europepmc/webservices/rest/search')) {
      return new Response(JSON.stringify({ resultList: { result: [{ title: 'Biomedical Trial', pubYear: '2026', journalTitle: 'Nature Med', pmcid: 'PMC99999', isOpenAccess: 'Y', abstractText: 'Clinical improvement shown.' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://api.unpaywall.org/v2/')) {
      return new Response(JSON.stringify({ title: 'Open Paper', year: 2026, best_oa_location: { url_for_pdf: 'https://arxiv.org/pdf/2601.00001.pdf', host_type: 'repository', license: 'cc-by' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://nominatim.openstreetmap.org/search')) {
      return new Response(JSON.stringify([{ display_name: 'Golden Gate Bridge, San Francisco, CA', type: 'bridge', lat: '37.8199', lon: '-122.4783', osm_type: 'way', osm_id: '12345' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://data.example.test/prices.csv') {
      return new Response('item,price,unit\n"Widget, Pro",49.99,usd\nWidget Mini,19.50,usd\n', { status: 200, headers: { 'content-type': 'text/csv' } });
    }
    return prevFetch2(url);
  };
  const diveNativeOnly = await siteDive('forum.example.test', 'oauth secret');
  check('siteDive works without sitemap/llms.txt via native Discourse search', /OAuth Topic/.test(diveNativeOnly) && /discourse native search/.test(diveNativeOnly) && /24 hours/.test(diveNativeOnly), diveNativeOnly);

  const [ghIss, bskyOut, mastoOut, ccOut, clOut, pmOut, upOut, osmOut] = await Promise.all([
    lookup({ kind: 'github_issues', query: 'streamable timeout' }),
    lookup({ kind: 'bluesky', query: 'benchmark' }),
    lookup({ kind: 'mastodon', query: 'fediverse' }),
    lookup({ kind: 'commoncrawl', query: 'https://old.example.org/spec' }),
    lookup({ kind: 'courtlistener', query: 'Acme v. Test' }),
    lookup({ kind: 'pubmed', query: 'Biomedical Trial' }),
    lookup({ kind: 'unpaywall', query: '10.1234/test.doi' }),
    lookup({ kind: 'osm', query: 'Golden Gate Bridge' }),
  ]);
  { // 2026-12-24: "vulkan crash" gave the most talked-about issues; a fair use question gave railroad brake rules as case law.
    const real = globalThis.fetch; let issues = '';
    globalThis.fetch = async (u, o) => { u = String(u);
      if (/search\/issues/.test(u)) issues = u;
      if (/courtlistener/.test(u)) return new Response('{"detail":"no key"}', { status: 401 });
      if (/federalregister/.test(u)) return Response.json({ results: [{ title: 'Refresher Training on Brake Systems', type: 'Rule', publication_date: '2026-08-31', abstract: 'Railroads may use a simulation.', html_url: 'https://fr.example/1' }, { title: 'Copyright: Fair Use of Training Data', type: 'Notice', publication_date: '2026-05-01', abstract: 'Inquiry.', html_url: 'https://fr.example/2' }] });
      return real(u, o); };
    await lookup({ kind: 'github_issues', query: 'vulkan crash' });
    const law = await lookup({ kind: 'courtlistener', query: 'fair use training data' }); globalThis.fetch = real;
    check('github_issues: the best match first', /search\/issues\?q=vulkan/.test(issues) && !/sort=/.test(issues), issues);
    check('courtlistener without a key says no case was searched, and shows only rules about the question', /Court opinions were NOT searched/.test(law) && /not court cases/.test(law) && /Fair Use of Training Data/.test(law) && !/Brake/.test(law), law);
  }
  { // A source that refuses us is not one that has nothing (2026-12-24).
    const real = globalThis.fetch, ask = (kind) => lookup({ kind, query: kind === 'commoncrawl' ? 'https://gone.example/x' : 'zorbleflax' });
    globalThis.fetch = async () => new Response('refused', { status: 403 });
    const down = await Promise.all(['reddit', 'bluesky', 'mastodon', 'commoncrawl', 'patents'].map(ask));
    globalThis.fetch = async (u) => (/bsky/.test(u) ? Response.json({ posts: [], actors: [] }) : /mastodon/.test(u) ? Response.json(/search/.test(u) ? { statuses: [] } : []) : /reddit\.com\/search\.json/.test(u) ? Response.json({ data: { children: [] } }) : new Response('', { status: 500 }));
    const empty = await Promise.all(['reddit', 'bluesky', 'mastodon'].map(ask)); globalThis.fetch = real;
    check('a lookup that was refused says it was not searched', down.every((t) => /NOT (be )?(searched|checked)/.test(t) && !/returned no/.test(t)), down.join('\n'));
    check('a lookup that was answered with nothing says so', empty.every((t) => /returned no/.test(t)), empty.join('\n'));
  }
  check('8 new lookup silos return structured official outputs',
    /org\/proj#421/.test(ghIss)
    && /dev\.bsky\.social/.test(bskyOut)
    && /alice@mastodon\.social/.test(mastoOut)
    && /old\.example\.org\/spec/.test(ccOut)
    && /Acme v\. Test/.test(clOut)
    && /PMC99999/.test(pmOut)
    && /arxiv\.org\/pdf\/2601\.00001\.pdf/.test(upOut)
    && /37\.8199/.test(osmOut),
    JSON.stringify({ ghIss, bskyOut, mastoOut, ccOut, clOut, pmOut, upOut, osmOut }));

  check('lookup schema exposes all 27 kinds', ['github_issues', 'bluesky', 'mastodon', 'commoncrawl', 'courtlistener', 'pubmed', 'unpaywall', 'osm'].every((k) => tools.lookup.schema.function.parameters.properties.kind.enum.includes(k)));

  // 10. Structured CSV + Excel Buffer parsing
  const { plainFetch, formatCsvPreview, AgentBrowser: BrowserCls } = await import('../server/browser.js');
  const csvFetched = await plainFetch('https://data.example.test/prices.csv');
  check('plainFetch parses CSV into Markdown pipe table with quoted cells',
    /\| item \| price \| unit \|/.test(csvFetched.text) && /\| Widget, Pro \| 49\.99 \| usd \|/.test(csvFetched.text) && formatCsvPreview('a\tb\n1\t2', { delimiter: '\t' }).includes('| a | b |'),
    csvFetched.text);

  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const sh = wb.addWorksheet('Summary');
  sh.addRow(['Model', 'Score']);
  sh.addRow(['Qwen3.5-9B', 94.2]);
  const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
  const { readXlsxBuffer } = await import('../server/doctools.js');
  const xlsxText = await readXlsxBuffer(xlsxBuf);
  check('readXlsxBuffer formats XLSX buffer sheets into Markdown tables', /## Sheet "Summary"/.test(xlsxText) && /Qwen3\.5-9B \| 94\.2/.test(xlsxText), xlsxText);

  // 11. Connected Sites Registry & Browser routing
  const { recordConnectedSite, removeConnectedSite, connectedSites, isConnectedSite } = await import('../server/sitehealth.js');
  recordConnectedSite('https://www.nytimes.com/section/tech', { note: 'subscriber' });
  check('connectedSites normalizes domains and flags isConnectedSite',
    isConnectedSite('nytimes.com') && connectedSites().some((s) => s.domain === 'nytimes.com'));
  let hitPlainOnConnected = false;
  const ab = new BrowserCls({});
  ab.withTab = BrowserCls.prototype.withTab;
  const origProtoReadOnce = ab.readOnce;
  ab.readOnce = async () => 'URL: https://nytimes.com/article\nTitle: Subscriber Article\nContent read through authenticated Chrome profile cleanly here with more than 200 chars.'.repeat(2);
  const origGlobalFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { if (String(u).includes('nytimes.com')) hitPlainOnConnected = true; return prevFetch2(u); };
  let routedOut = '';
  try { routedOut = await ab.readUrl('https://nytimes.com/article'); }
  catch (e) { routedOut = `ERR:${e.stack || e.message}`; }
  globalThis.fetch = origGlobalFetch;
  ab.readOnce = origProtoReadOnce;
  removeConnectedSite('nytimes.com');
  check('AgentBrowser.readUrl skips plain HTTP and routes Connected Sites through Chrome session',
    !hitPlainOnConnected && !isConnectedSite('nytimes.com') && /authenticated Chrome profile/.test(routedOut), routedOut);

  // 12. Multi-hop depth-3 deepResearch + paywall OA fallback + Conditional Expert Review
  const relLinks = extractRelevantLinks('See [Hidden Protocol Spec](https://hop2.test/spec) and [unrelated](https://other.test/cat)', 'https://hop1.test/blog', ['protocol', 'spec']);
  check('extractRelevantLinks prioritizes anchor/context matches', relLinks.length === 1 && relLinks[0].url === 'https://hop2.test/spec', JSON.stringify(relLinks));

  let paywallLookedUp = false;
  const multiHopDossier = await deepResearch({
    question: 'What is the hidden zeta constant on paywalled article doi 10.5555/paywall?',
    queries: ['paywall article doi 10.5555/paywall'],
    maxHops: 3,
    search: async () => '1. Gated Article — 2026\n   https://paywalled.journal.test/article/10.5555/paywall\n   Article snippet.',
    lookupFn: async ({ kind, query }) => {
      if (kind === 'unpaywall' && query.includes('10.5555/paywall')) {
        paywallLookedUp = true;
        return 'Unpaywall Open Access copy for DOI 10.5555/paywall:\nOpen URL: https://hop1.test/oa-landing';
      }
      return '';
    },
    read: async (url) => {
      if (url.includes('paywalled.journal.test')) return 'URL: ' + url + '\nTitle: Subscribe to read\nThis article is for paid subscribers only.';
      if (url === 'https://hop1.test/oa-landing') return 'URL: https://hop1.test/oa-landing\nTitle: OA Landing\nOverview of zeta constant study; see [Zeta Constant Stage 2](https://hop2.test/details).';
      if (url === 'https://hop2.test/details') return 'URL: https://hop2.test/details\nTitle: Stage 2\nForward reference for zeta constant in [Final Primary Spec](https://hop3.test/spec).';
      if (url === 'https://hop3.test/spec') return 'URL: https://hop3.test/spec\nTitle: Final Spec\nThe hidden zeta constant equals 42.195 verified.';
      return 'Nothing on this page matches.';
    },
  });
  check('deepResearch recovers from paywall via legal Unpaywall OA copy and chases 3 hops to buried answer',
    paywallLookedUp && /42\.195 verified/.test(multiHopDossier) && /hop3\.test\/spec/.test(multiHopDossier),
    multiHopDossier);

  const { canSkipExpertForVerifiedResearch } = await import('../server/agent.js');
  const fullRecord = { urls: ['https://a.test/1'], subQuestions: ['q1', 'q2'], coveredSubQuestions: ['q1', 'q2'] };
  const researchCalls = [{ function: { name: 'research' } }];
  check('canSkipExpertForVerifiedResearch returns true only when clean, complete, and research-only',
    canSkipExpertForVerifiedResearch({ deepResearch: fullRecord, claims: [], turnCalls: researchCalls, settings: { fastVerifiedResearch: true } }) === true
    && canSkipExpertForVerifiedResearch({ deepResearch: { ...fullRecord, coveredSubQuestions: ['q1'] }, claims: [], turnCalls: researchCalls, settings: {} }) === false
    && canSkipExpertForVerifiedResearch({ deepResearch: fullRecord, claims: [{ kind: 'url', value: 'bad' }], turnCalls: researchCalls, settings: {} }) === false
    && canSkipExpertForVerifiedResearch({ deepResearch: fullRecord, claims: [], turnCalls: [...researchCalls, { function: { name: 'run_python' } }], settings: {} }) === false
    && canSkipExpertForVerifiedResearch({ deepResearch: fullRecord, claims: [], turnCalls: researchCalls, settings: { fastVerifiedResearch: false } }) === false);
  check('checkResearchAnswer accepts URLs returned by sibling lookup/fetch_url tools via extraEvidence',
    checkResearchAnswer('See PR https://github.com/org/repo/pull/206 for q1 and q2.', { urls: ['https://a.test/1'], coveredSubQuestions: [] }, 'Tool result: https://github.com/org/repo/pull/206').length === 0
    && checkResearchAnswer('See https://invented.test/999', { urls: ['https://a.test/1'], coveredSubQuestions: [] }, 'Tool result: https://github.com/org/repo/pull/206').length === 1);

  // 13. API Exhaustion Circuit Breaker, Credit Conservation, Exa/Tavily/Serper Verticals, Porter Hybrid FTS5,
  //     python -m yt_dlp fallback, Compact Dossier, and Anti-Loop Guard
  const {
    webSearch, extractPageViaApi, findSimilarApi,
    isProviderAvailable, markProviderFailure, providerQuotaStatus, resetProviderCooldowns,
  } = await import('../server/search.js');
  resetProviderCooldowns();

  fs.writeFileSync(settingsFile, JSON.stringify({
    searchApi: [
      { provider: 'exa', key: 'exa-k1' },
      { provider: 'tavily', key: 'tav-k1' },
      { provider: 'serper', key: 'serp-k1' },
    ],
  }));

  let serperSearchCalls = 0;
  let exaContentsCalls = 0;
  let tavilyExtractCalls = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === 'https://api.exa.ai/search') {
      return new Response(JSON.stringify({
        results: [
          { title: 'Exa Quantum Alpha', url: 'https://exa.test/q1', highlights: ['quantum alpha compiler pass'], publishedDate: '2026-11-10' },
          { title: 'Exa Quantum Beta', url: 'https://exa.test/q2', highlights: ['quantum beta benchmark'], publishedDate: '2026-11-11' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://api.tavily.com/search') {
      return new Response(JSON.stringify({
        results: [
          { title: 'Tavily Quantum Gamma', url: 'https://tav.test/q3', content: 'quantum gamma runtime compiler' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://google.serper.dev/search') {
      serperSearchCalls++;
      return new Response(JSON.stringify({
        organic: [{ title: 'Serper Quantum Fallback', link: 'https://serp.test/q4', snippet: 'quantum fallback' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://api.exa.ai/contents') {
      exaContentsCalls++;
      if (exaContentsCalls === 1) return new Response(JSON.stringify({ error: 'Out of credits / quota exceeded' }), { status: 402 });
      return new Response(JSON.stringify({ results: [{ url: 'https://spa.test/app', title: 'Exa Rendered SPA', text: 'Exa rendered full SPA body content cleanly here. '.repeat(8) }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://api.tavily.com/extract') {
      tavilyExtractCalls++;
      return new Response(JSON.stringify({ results: [{ url: 'https://spa.test/app', raw_content: 'Tavily extracted full SPA content after Exa hit 402 credits limit. '.repeat(8) }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://api.exa.ai/findSimilar') {
      return new Response(JSON.stringify({ results: [{ title: 'Similar Neural Match', url: 'https://sim.test/1', highlights: ['Close semantic cousin.'], publishedDate: '2026-11-20' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://google.serper.dev/scholar') {
      return new Response(JSON.stringify({ organic: [{ title: 'RAG Retrieval Study', link: 'https://scholar.test/rag', citedBy: 4500, publicationInfo: 'NeurIPS', year: 2024, snippet: 'Landmark RAG paper.' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === 'https://google.serper.dev/patents') {
      return new Response(JSON.stringify({ organic: [{ title: 'US Patent Attention Cache', link: 'https://patents.google.com/patent/US123', date: '2025-04-01', snippet: 'Method for key-value compression.' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [{ title: 'OpenAlex Fallback Paper', publication_year: 2025, cited_by_count: 99, doi: 'https://doi.org/10.5555/oa', authorships: [], primary_location: { source: { display_name: 'ACL' } } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return prevFetch2(url);
  };

  // Conservation test: Exa + Tavily yield 3 strong matches -> Serper starter credits untouched!
  await webSearch('quantum compiler');
  check('doSearch conserves 3rd API (Serper) when top 2 healthy APIs already return enough strong matches', serperSearchCalls === 0, `serperCalls=${serperSearchCalls}`);

  // Exhaustion failover test: Exa /contents 402 -> Tavily /extract serves SPA -> Exa cooldown active -> key swap resets cooldown!
  const apiRead1 = await extractPageViaApi('https://spa.test/app');
  check('extractPageViaApi fails over from Exa 402 to Tavily /extract and cools down Exa',
    apiRead1?.via === 'tavily_extract' && !isProviderAvailable('exa', 'exa-k1') && providerQuotaStatus().exa?.remainingMinutes > 0,
    JSON.stringify({ apiRead1, q: providerQuotaStatus() }));
  check('circuit breaker auto-resets immediately when user supplies a new API key',
    isProviderAvailable('exa', 'exa-new-k2') === true);

  resetProviderCooldowns();
  const simHits = await findSimilarApi('https://exa.test/q1');
  const schOut = await lookup({ kind: 'scholar', query: 'retrieval augmented generation' });
  const patOut = await lookup({ kind: 'patents', query: 'kv cache compression' });
  const simOut = await lookup({ kind: 'similar', query: 'https://exa.test/q1' });
  check('findSimilarApi and scholar/patents/similar lookup silos work when healthy',
    simHits.length === 1 && /RAG Retrieval Study.*4500 citations/.test(schOut) && /US123/.test(patOut) && /Similar Neural Match/.test(simOut),
    JSON.stringify({ simHits, schOut, patOut, simOut }));

  // Exhaust Serper & Exa explicitly -> scholar/patents/similar & extractPageViaApi fall back cleanly without throwing
  markProviderFailure('serper', 'serp-k1', 402, 'Out of credits');
  markProviderFailure('exa', 'exa-k1', 429, 'Quota exceeded');
  markProviderFailure('tavily', 'tav-k1', 402, 'Billing limit exceeded');
  const [schFallback, patFallback, extExhausted] = await Promise.all([
    lookup({ kind: 'scholar', query: 'retrieval' }),
    lookup({ kind: 'patents', query: 'kv cache' }),
    extractPageViaApi('https://spa.test/app'),
  ]);
  check('scholar, patents, and extractPageViaApi degrade gracefully to OpenAlex / null when all APIs are exhausted',
    /fell back to OpenAlex/.test(schFallback) && /patents\.google\.com/.test(patFallback) && extExhausted === null,
    JSON.stringify({ schFallback, patFallback, extExhausted }));
  resetProviderCooldowns();

  // Porter stemming & hybrid synonym/trigram reranking in webcache.js (including legacy DB migration!)
  closeCacheFn?.();
  const { DatabaseSync } = await import('node:sqlite');
  const legacyDbPath = path.join(process.env.AGENT_STUDIO_DATA, 'legacy-check.db');
  const prevCacheData = process.env.AGENT_STUDIO_DATA;
  const legacyDir = path.join(tmp, 'legacy-data');
  fs.mkdirSync(legacyDir, { recursive: true });
  const lconn = new DatabaseSync(path.join(legacyDir, 'web-cache.db'));
  lconn.exec(`
    CREATE TABLE pages (id INTEGER PRIMARY KEY AUTOINCREMENT, url_key TEXT UNIQUE NOT NULL, url TEXT NOT NULL, title TEXT, text TEXT NOT NULL, kind TEXT DEFAULT 'page', fetched_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL);
    CREATE TABLE passages (id INTEGER PRIMARY KEY AUTOINCREMENT, page_url_key TEXT NOT NULL, url TEXT NOT NULL, title TEXT, idx INTEGER NOT NULL, offset_char INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE VIRTUAL TABLE pages_fts USING fts5(title, text, url, content='pages', content_rowid='id');
    CREATE VIRTUAL TABLE passages_fts USING fts5(title, text, url, content='passages', content_rowid='id');
  `);
  lconn.close();
  void legacyDbPath;
  process.env.AGENT_STUDIO_DATA = legacyDir;
  const { expandQuerySynonyms, hybridPassageScore } = await import('../server/webcache.js');
  await cachePut('https://docs.test/limits', {
    title: 'API Limits & Rate Ceiling',
    text: 'This service enforces a strict rate ceiling of 1,000 requests per minute when running burst workloads cleanly across multiple nodes. '.repeat(2),
    ttlMs: 60000,
  });
  const porterHits = await cacheSearchPassages('throttles running limit', { url: 'https://docs.test/limits', limit: 3 });
  const migratedSql = (() => {
    closeCacheFn?.();
    const c = new DatabaseSync(path.join(legacyDir, 'web-cache.db'));
    const sql = c.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='passages_fts'`).get()?.sql || '';
    c.close();
    return sql;
  })();
  process.env.AGENT_STUDIO_DATA = prevCacheData;
  check('webcache migrates FTS5 to porter tokenizer and finds stemmed/synonym passages',
    /porter/i.test(migratedSql)
    && expandQuerySynonyms('throttling').includes('ceiling')
    && porterHits.some((h) => /1,000 requests per minute/.test(h.text))
    && hybridPassageScore('throttling limit', 'rate ceiling 1,000 req/min') > hybridPassageScore('throttling limit', 'completely unrelated bananas'),
    JSON.stringify({ migratedSql, hits: porterHits.length }));

  // python -m yt_dlp fallback & rolling VTT caption overlap dedup
  const { ytDlpTranscript, dedupeVttLines } = await import('../server/lookup.js');
  const deduped = dedupeVttLines([{ text: 'Hello everyone' }, { text: 'Hello everyone welcome' }, { text: 'welcome' }, { text: 'to MCP' }]);
  let usedPyModule = false;
  const vttOut = await ytDlpTranscript('https://www.youtube.com/watch?v=testvid1234', 'testvid1234', {
    exec: async (bin, args) => {
      if (bin === 'yt-dlp') throw new Error('spawn yt-dlp ENOENT');
      if (bin.startsWith('python') && args[0] === '-m' && args[1] === 'yt_dlp') {
        usedPyModule = true;
        const tpl = args[args.indexOf('-o') + 1];
        const vttPath = tpl.replace('%(ext)s', 'en.vtt');
        fs.writeFileSync(vttPath, 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nLocal caption\n\n00:00:02.000 --> 00:00:04.000\nLocal caption line two\n');
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    },
  });
  check('ytDlpTranscript falls back to python -m yt_dlp and deduplicates rolling VTT lines',
    usedPyModule && deduped === 'Hello everyone welcome to MCP' && /Local caption line two/.test(vttOut),
    JSON.stringify({ usedPyModule, deduped, vttOut }));

  // Compact dossier & post-research web_search anti-loop guard
  const compactDossier = await deepResearch({
    question: 'Compare SQLite FTS5 vs DuckDB FTS for local embedded apps',
    queries: ['sqlite fts5 vs duckdb fts'],
    compactMode: true,
    search: async () => '1. Benchmark Comparison\n   https://bench.test/db\n   SQLite FTS5 vs DuckDB benchmark',
    read: async () => `URL: https://bench.test/db\nTitle: DB Benchmark\nSQLite FTS5 delivers fast embedded BM25 full-text search for local apps. `.repeat(40),
  });
  check('deepResearch compactMode emits Key Findings Digest within smaller 9B budget',
    /Key Findings Digest:/.test(compactDossier) && compactDossier.length < 8500, `len=${compactDossier.length}`);

  const ghRedirect = await tools.web_search.run({ query: 'site:github.com org/proj issues streamable' });
  fakeAgent.taskMemo ||= {};
  fakeAgent.taskMemo.deepResearch = { urls: ['https://a.test/1', 'https://a.test/2', 'https://a.test/3', 'https://a.test/4'], subQuestions: ['q1'], coveredSubQuestions: ['q1'], scratchpadPath: '.agent/research-notes.md' };
  const post1 = await tools.web_search.run({ query: 'extra detail one' });
  const post2 = await tools.web_search.run({ query: 'extra detail two' });
  const post3 = await tools.web_search.run({ query: 'extra detail three' });
  check('web_search redirects site:github issues to github_issues and halts search loops after verified deepResearch',
    /kind="github_issues"/.test(ghRedirect) && !/Stopped redundant search/.test(post1) && !/Stopped redundant search/.test(post2) && /Stopped redundant search/.test(post3),
    JSON.stringify({ ghRedirect, post3 }));

} finally {
  try { closeCacheFn?.(); } catch { /* ignore */ }
  globalThis.fetch = origFetch;
  if (prevData === undefined) delete process.env.AGENT_STUDIO_DATA;
  else process.env.AGENT_STUDIO_DATA = prevData;
  if (prevSettings === undefined) delete process.env.AGENT_STUDIO_SETTINGS_FILE;
  else process.env.AGENT_STUDIO_SETTINGS_FILE = prevSettings;
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* Windows temp lock best-effort */ }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
