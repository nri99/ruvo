# Changelog

Versions follow `MAJOR.MINOR.PATCH`: a new minor version for new abilities, a patch for fixes. Each
release is tagged in git (`git tag -l`); the running version shows at the bottom of the sidebar.

## Unreleased
- **Job search reads experience and forms more exactly.** "2&ndash;4 years" and "three (3) to five (5) years" count from their lower end, and
  "a degree or 5+ years" asks for no five. A form question's own choices count when it is checked against your saved answers. Workday
  boards are read one at a time, and no more once Workday says it is too much. "Open-source work" in a question no longer gets the answer
  to "where did you hear about us".
- **Filling in forms: long lists and percentages.** Only the first 60 choices of a list were read, so "United States" was never found on a
  list of every country. And "up to 25%" picked "25-50%" where "10-25%" was offered.
- **A web task no longer fails because its browser was closed as it started.** Ruvo shuts unused browsers once a minute, and one that had
  just started, with its first page still to come, was shut too. One that dies between its start and its first page is now replaced.
- **Bug hunt.** Tools were run against files, statements and phrases as people really have them, and against a second, independent
  calculation. Fixed, each with a test that fails on the old code:
  - **Bank statements:** 10 of 20 common export formats were refused or read with the wrong sign. American Express and Discover
    purchases counted as income; German and UK exports, PayPal and files without headings weren't recognized. A file imported
    before with the wrong sign is put right when it is imported again.
  - **Dates:** adding days or weeks across the autumn clock change landed a day early (1 in 11 random sums).
  - **Reminders:** 28 of 59 everyday phrases were misunderstood, most without a word: "every other Friday" ran every Friday, "the last
    day of the month" on the 1st, "the first Monday of the month" every Monday. A yearly reminder on February 29 was deleted.
  - **Editing old Windows text files** (Windows-1252) replaced every umlaut and euro sign for good. Files are now read and written in
    the encoding they have; older web pages keep their euro signs too.
  - **Excel and Word files:** ZIP codes lost their zero (02134 became 2134), numbers over 15 digits changed their last ones, prices
    were text Excel can't add, and a text that starts with "=" could make Excel call the file damaged. In Word, links, numbered
    lists and check boxes stayed raw text, and "5 * 3 * 2" lost its stars. Reading a workbook, 12.5% came out as 0.125.
  - **Subscriptions and bills:** a canceled subscription was listed as running; a power bill (another amount every month), payments
    every two weeks or six months, and two subscriptions at one company were missing. 20 of 89 merchants were in the wrong category.
  - **Price search:** parts, other sizes, brands and models no longer pass as the product ("Instant Pot" was its sealing ring, "iPhone 15"
    the Pro). On 64 titles the rules had never seen, 9 were judged wrongly instead of 19 (4 after one more fix).
  - **Email:** advertising with the word in it ("Statement necklaces", "Get groceries delivered free") is no bill and no delivery.
  - **Day trips:** "tomorrow", "this weekend" and "December 28" were planned for today, with today's opening hours. Hours written as
    "Monday-Friday 9am-5pm" are read now. A day that can't be understood is asked about instead of guessed.
  - **Weekly ads:** "2 for $5" was compared with the price of one and "10 for $10" sorted as $10; "buy 5 & save $5" counted as 63% off a
    $2.99 cheese (it is 25%); "buy 3 get 1 free" and "second one half price" showed no saving at all.
  - **What something resells for:** motherboards, single bowls and games counted as the laptop, the set and the console, and pulled the value
    down. On 79 used listings the rules had never seen, 13 were judged wrongly instead of 25.
  - **Comparing plans:** a price without "per month" counted as one payment ($45 instead of $1,080 over 24 months); now it is asked.
    Payments by the quarter, half year and every two weeks are understood.
  - **The right day on a page that lists many:** "tomorrow's sunrise" was answered with December 1st's and tomorrow's high with Monday's, from
    the right pages. Ruvo now works out the day itself and puts that day's rows first. Same question afterwards: the right day 3 of 3 times.
  - **The ad of the store you name:** asked for ALDI's weekly ad, Ruvo showed the other stores' deals and said ALDI had none. Now only that
    store's ad is read, with the store's own link, or it is said that there is none nearby. Ad dates were a day early west of the East Coast.
    The store is read from the question, since small models leave it out: right 3 of 3 times in 22 to 48 seconds, 63 to 78 before.
  - **Receipts by category:** without a column for the shop, a pet shop could be "groceries" once and "other" twice unnoticed; now the name is
    always read. An "amount" is checked against the receipt's own total line (found on all 40 benchmark receipts, $2,262.79 to the cent)
    and asked again when it is one line's price or missing. A sum says when some rows give no amount.
  - **"Today" was London's today** for price watches (stopped an evening early) and the weekly shopping list (ran twice).
  - **`for_each`:** a table it saved in the same folder counted as an item the next time; results were lost when the table was open in
    Excel; sheets without headings lost their first row; other sheets of a workbook were left out without a word.
- **Many files, rows or pages in one step (`for_each`):** "add up my 40 receipts by category", "sort these reviews by complaint", "list
  every fee in this long agreement". A small model forgets the first file by the tenth; now each item is read on its own in a
  short call with fixed fields, every amount, date and name is checked against that item (one that isn't there is asked again, then
  marked), Ruvo adds up the totals itself and saves the table, and an interrupted run goes on where it stopped.
- **Ruvo takes over when a small model starts the long way.** Opening file after file, reading a long document page by page, or
  sorting texts with a list of words in a script ("very happy" counted as a complaint): Ruvo plans the table in one short step
  and reads everything itself. Kinds you name (groceries, dining, gas) are added when the model forgets them, the same shop is
  sorted the same way every time, and what only resembles what you asked for (the rent among the fees) is named separately.
- **One kind named is enough:** "How much did I spend on groceries?" is added up as groceries against everything else, and a folder
  that was read completely is not read a second time.
- **Fewer right answers doubted.** Ruvo's own totals and a number your file states once now back the answer. Before, a doubted
  right total could send the model back to add it up again, wrongly.
- **Folder listings show how much is inside** ("receipts/ (40 inside)"), and test runs started with `scripts/ask.mjs` never come
  back after a restart.
- **A helper agent's work is checked before it is relied on.** Missing files, an empty report or a claim nothing backs up mark
  it partial or failed, and a failed helper can get one more try. The Plan tab lists the helpers and what the check found.
- **"Checked by Ruvo" under answers that acted or saved something,** from Ruvo's own record of what happened.
- **After a restart** an agent is shown its plan, actions and files, and an action that was cut off is checked before it is repeated.
- **Prices:** fetch_url waits for a price that loads late and says so when it never does; store prices match the right model
  only and count "Restored" as used; a price watch says at once when the price is already at your target.
- **Resale:** only the model asked for, nothing already sold, and an auction's opening bid is no price. A cost named in other
  words is counted or refused, never dropped.
- **Product recalls** (US CPSC) in lookup, for any product and not only cars.
- **Faster job searches:** one company's very slow job list no longer holds up the whole search (20 seconds down to about 5 for the boards).
- **"Not searched" is no longer told as "no results"** when a search engine, Reddit, Bluesky, Mastodon or a web archive can't be reached.
- **Search** drops results that have none of the words you asked for. **A job search in one town** takes the same work under
  other names and leaves out listings that name another place.
- **Day trips check holiday hours** and name the places to call first; **trip plans** no longer leave out a long sight that fits.
- **SEC filings:** a company's name or ticker gives its latest annual, quarterly and current reports.
- **Vulnerability search by product shows the newest ones** (it stopped at the oldest page), with what CISA lists as exploited first.
- **GitHub issues** by best match; **court cases** say when they could not be searched (CourtListener now needs a key).
- **Email defenses:** a domain whose DKIM keys are revoked is no longer reported as having DKIM.
- **Holidays** are named on their own day, with the day off beside it when they fall on a weekend; **paper searches** give the
  best match first; a **news** headline is listed once.
- **Small models redo less right work.** Ruvo recomputes sums itself from the numbers in your request and files, so a right total is no longer sent back; and a doubted value about your own files is checked against the file and the calculator, not searched for on the web. Numbers a short file states about the same thing count as confirmed, and a file you name is read from the workspace instead of a similarly named one elsewhere on the PC.
- **The town in the state you name:** "Springfield, TN" gave the weather of Springfield, Missouri, because only the ten biggest places
  of a name were looked at. Weather, places, directions and time zones now find the right one, or say that state has none.
- **A number you gave is not left out:** when you say you took 4 days off and the calculation never uses the 4, the agent is asked to check it.
- **The installer suggests the model that fits your PC** (it reads the graphics card and RAM; it used to suggest the 5.2 GB one to everybody), says when the disk has too little room before downloading, and the setup script refuses options it doesn't know.
- **Spending summaries:** paying a card's bill is no longer counted as spending on top of the purchases, refunds are taken off, and shop names are found as whole words ("gas" is not in LAS VEGAS).
- **Records:** "today" is the day on your PC's clock, and a date that doesn't exist is refused.
- **Schedules can be paused** and turned on again (Memory & playbooks, or ask an agent); before, one could only be deleted.
- **A crash can't wipe your data.** Bills, watches, transactions, schedules, email accounts and settings lists are saved
  whole or not at all, and a file found cut off is set aside before anything is saved over it. Copies of private files are
  as off-limits to agents and backups as the files themselves.
- **A finished answer is not lost.** Sent back to finish its plan, an agent could end with only "Done, they are ready"; the
  full answer is asked for again. When time is nearly up, lookups not started yet stay unstarted, so an answer always comes.
- **Security updates** for 16 libraries with known flaws (web server connections, email addresses, Excel files, web pages).
- **Travel deals: where can I go for cheap?** One search now lists the cheapest places to fly from your airport, ranks
  whole trips by flight plus hotel (with a rental car, a carry-on, or the drive to a farther airport if you ask), and
  compares every departure day of a date range at once. The best fares are looked up again before they are shown.
- **An alert for a cheap trip anywhere,** not only on one route.
- **Ruvo eases off Google Flights.** It keeps to 40 searches an hour, and when Google asks it to slow down it rests for
  3 hours and says nothing was searched, instead of reporting "no flights".

## v0.31.1 (2026-12-22)
- **The city of a ZIP is checked.** Asked for gyms near ZIP 37172 (Springfield), Ruvo listed gyms in a city 90 miles away. The place and weather lookups now say when a ZIP isn't in the city written with it, and an answer whose addresses are far from the one ZIP you asked about is sent back with the right city (distances between ZIP centers; only the ZIPs are sent).
- **Fewer false "Not confirmed" notes.** Totals a script works out only from your own file count as confirmed (a typed-in amount, a web call or a file nobody read still doesn't), and a fare per person is no longer mistaken for the group's total.

## v0.31.0 (2026-12-21)
- **A browser that closes during its start is started again.** When something ended it (a blocker program, on a new
  install's first start), the first page took 180 seconds to fail and later ones were refused.
- **The one-line Windows install works on a PC with standard settings.** It stopped at "running scripts is disabled
  on this system", because PowerShell ran `npm.ps1`; it now calls `npm.cmd` and `npx.cmd`.
- **Lists without links are collected too** (quotes, reviews, comments). Finding nothing, or stopping while the page
  still grows, is reported as PARTIAL instead of COMPLETE, and re-reading a page no longer counts as duplicates.
- **Typing can never send a form.** "Typing" into a Submit button used to click it, sending the form without asking;
  text and ticks are now refused on buttons and links, so only a click (which asks) or submit does it. A multi-field
  fill isn't submitted when any field didn't take, and leaves boxes on an already filled application to the user.
- **Browser form filling always asks before typing personal details.** Approval now judges the field that is really
  typed into, by its label and its name in the page, not the label the model gave; a field number and label that
  disagree are refused, and one prompt lists every personal detail in a multi-field fill.
- **Browser results you can trust.** A field counts as filled only when reading it back matches; whole-dollar prices
  are no longer divided by 100 on stores that aren't Shopify; several identical buttons are listed instead of the
  first being clicked; lists say COMPLETE only at their real end, and distinct items with long links are kept;
  waiting for plain text such as "Form submitted" works; product grids built from `<article>` are read in full.
- **Stronger browser tools.** Agents can fill up to 15 form fields in one step (text, dropdowns, dates,
  checkboxes, read back after; password and card fields refused, submit still asks), wait for a selector or
  text instead of a fixed delay, collect repeating cards across infinite scroll and safe "Next" pages
  (`browser_data` items, capped and de-duplicated), open/list/switch/close their own tabs, click by text,
  label or role when a ref goes stale (one retry after a re-read), see same-origin iframes and a short
  page-regions summary. Repeat plain fetches within 45 s come from memory; downloads cap at 50 MB.
- **Browser tools read per-size stock** (Shopify variants, hidden size swatches), name bot walls plainly
  instead of reporting an empty page, and return what loaded when a page times out.
- **Fewer false fact-check flags.** Numbers the agent worked out itself (arithmetic on given values, elapsed
  times, arrival times, output of read-only Python it ran) no longer count as "not found in any source"; on
  saved answers, false flags on passing runs fell 49 → 40 with no real problem missed.
- **No model swap to compact notes.** With a big model loaded, summarizing uses that model instead of swapping
  in the small one (40–60 s and the KV cache lost each time); old bulky tool output is masked first.
- **New models work without a restart.** A model missing from the cached list triggers one rescan instead of
  falling through to an "Ollama 404"; ask.mjs refreshes its list too.
- **ask.mjs runs the agent's own read-only Python** from its workspace (no network, no writes, no keys);
  everything else stays denied. Measured and kept off: flash attention + q8_0 KV on Vulkan (36–72% slower
  prompt reading on an RX 6650 XT, only 0.3–0.5 GB saved on these hybrid models).
- **Heat warnings.** When the PC runs hot, agents are told: a note names the reading ("CPU 91 °C (critical
  from 90 °C)") and says to hold off builds, test suites and other heavy commands, and a chat notice tells you.
  While it's critical, an agent on a local model waits (up to 5 minutes a step) for the PC to cool, since its
  model is what heats it. The readings come from heatwatch, a small separate watcher (`server/heat.js` reads its
  state file); with no watcher running nothing changes.
- **Searches before asking "which one?"** Asked for the cheapest flight "from Springfield", the 9B listed
  Springfields (with made-up airport codes) and ended on "Which one are you flying from?" without searching, on
  both llama.cpp builds (27 saved runs, 2026-11-29 to 12-18). A lookup that ends on a question before any search
  ran now goes back once to search with what the request says (a flight search takes a city name) and ask after
  the results (`asksBeforeSearching`; 33 of 685 saved traces, 30 of them these failures). The lessons' trips say
  "Springfield (BNA)" again, the airport their graders expect (the Nov 26 rename had dropped it).
- **Job lists and store prices hold up.** A find-jobs answer with no links at all, or with only counts ("the 11
  jobs are listed above"), now goes back once to list each job with its link (`jobsMissingLinks`, `jobsLeftOut`;
  0 of 316 saved passing job runs affected). A store price other than the one deal_search read from that
  store's own product page (filled in from a category page or search results, or a marketplace seller or bundle
  on a page the agent reopened) goes back once to quote only deal_search's prices (`unconfirmedStorePrices`; 0 of
  144 saved product comparisons that passed, 5 l20 failures). deal_search now says re-reading a page that hides
  its price won't show it and the link is for the user: one run reopened 9 pages after it. Store prices for
  stores the user named, answered without deal_search at all, go back once to run it (`storePricesWithoutCompare`;
  2 of 585 saved traces, both these failures; no saved passing run). These were
  l14-job-hunt and l20-store-prices, failing on both engine builds.
- **The hotel search takes `city`** (or `location`) as the place, like the car search; agents pass it.
- **Grocery deals for the foods you buy.** "meat eggs bread cereal" (or "chicken, milk and bread") was searched as one
  phrase and found nothing; each food is now read on its own ("meat" as chicken, beef, pork and ground turkey), most
  marked down first. A single food, or a phrase with a word that isn't a food, is searched as written.
- **No remote jobs in other countries by their link.** A posting listed only as "Remote" whose careers-site link names
  another country (`…/onestepahead_Poland/job/…`) is left out of a US remote search, unless the listing says United
  States. The only such link in every saved job search was the one a US remote search offered (2026-12-18).
- **l7-anywhere grades broad flight searches** as the single searches deal_search runs for them (several places, a
  date range with nights): a correct answer of three 2-night March trips had failed as "one place, no trip length".
- **The llama.cpp b13435 rejection was a false alarm.** Its three "regressions" (l7-flexible-month,
  l7-flight-fixed, l9-cross-check) failed the same way on b12098 before (Nov 29, Dec 2, Dec 15); the old build
  passed them once in the blame check by chance. Prompts render byte-for-byte the same on both builds, sampling
  defaults are the same, and replaying the first step (streamed and not) called tools 7 of 8 times on each.
  A lesson that passes on the old build now runs a third time on the new one before it counts against it, so a
  flaky lesson can't roll back a faster engine.
- **llama.cpp updates itself, tested.** When the autopilot tests a new build of Ruvo, it also tries the newest
  official llama.cpp (at most weekly): checked against GitHub's SHA-256 digest, measured against the current
  engine on the everyday model (a typical turn may not get more than 5% slower), then every taught lesson runs
  on it. A regression puts the old engine back (`engine/llama.cpp-prev`) and that build isn't tried again.
  Measured on the RX 6650 XT, b12098 → b13435: Qwen3.5 9B writes 23.8 → 36.5 tok/s, Qwen3.6 35B-A3B 17.5 → 24.6.
  The first full trial kept b13467 (2026-12-18): the 9B writes 17.3 → 43.7 tok/s, and all 94 taught lessons
  passed on it (3 on a retry).
- **Ruvo Guard is a Codex plugin too.** `codex plugin marketplace add nri99/ruvo`, then
  `codex plugin add ruvo-guard@ruvo` (`.codex-plugin/`, `.agents/plugins/marketplace.json`): the command gate
  blocks destructive shell commands in Codex with the reason. Codex 0.172 runs plugin hooks only with
  `[features] plugin_hooks = true`, after you trust them in `/hooks`. Checked in a live Codex session: it blocked
  `git checkout .` and let `git status` through. The hook uses `${PLUGIN_ROOT}`, which Codex fills in itself:
  a bare `$PLUGIN_ROOT` silently fails on Windows, where hooks run through `cmd.exe` (command-risk-test checks it).
- **Better starter models, and more of them.** The installers and `npm run setup` offered Qwen3 8B and Qwen3 1.7B;
  they now offer the models Ruvo runs and is measured on, Qwen3.5 9B (recommended, 5.2 GB) and Qwen3.6 35B-A3B
  (13.7 GB, best at coding; fits an 8 GB card with 32 GB of RAM), plus Qwen3.5 4B and 2B for smaller PCs. Several
  can be picked at once (`1,2`); with the 9B and the 35B, everyday tasks get the 9B and the Coder the 35B
  (`settings.tiers`, only when none were set). `--model 35b` adds a model later; the old `8b`/`small` names still work.
  Re-running an installer to update no longer asks, so it never starts a big download.
- **Three more destructive commands ask first** (reported on the llama.cpp discussion): `git checkout .` (and
  `git checkout -f`), `docker compose down -v` (and `docker volume rm`), and a recursive listing piped into a delete
  (`Get-ChildItem .\build -Recurse | Remove-Item -Force`, `find … | xargs rm`). One-file restores, a plain
  `docker compose down` and `gci *.tmp | Remove-Item` still run without asking; 706 commands agents ran in saved
  runs gate exactly as before.
- **The destructive-command gate catches far more** (`highImpactReason` in `server/safety.js`, the only gate in coder
  auto mode): recursive `rm` in any flag order, `find -delete`, disk wipes (`dd of=/dev/…`, `mkfs`, `wipefs`, `shred`),
  shutdown/reboot, stopping services, flushing the firewall, deleting users or the crontab, destructive git (force push,
  `reset --hard`, `clean -f`, `checkout -- .`, `branch -D`, `stash clear`, history rewrites), mass Docker/Kubernetes/
  Terraform/cloud deletes, package removals, `curl … | sh` and `DROP`/`TRUNCATE` sent to a database client, also inside
  `sh -c "…"`, `ssh`, `xargs` and PowerShell. Measured on 68 held-out destructive commands written before the fix and
  never tuned against: 66 caught (97%, was 12), and 0 of 82 everyday commands flagged
  (`scripts/command-risk-test.mjs`, fixtures in `scripts/fixtures/command-risk*.json`).
- **Use the gate in Claude Code or Codex:** `node scripts/tool.mjs --hook` is a PreToolUse hook. In Claude Code a risky
  command asks you first; Codex hooks can only allow or deny, so `--hook codex` blocks it and tells the agent to ask you.
  No install beyond Ruvo itself; tested end to end in Claude Code (`rm -rf` stopped, the folder kept).
- **The gate as a Claude Code plugin:** `/plugin install ruvo-guard --marketplace nri99/ruvo` (or `/plugin marketplace
  add nri99/ruvo`, then `/plugin install ruvo-guard@ruvo`) instead of editing settings by hand. The repo is its own
  marketplace (`.claude-plugin/`); the plugin declares no network access. Tested by installing it into a project:
  `rm -rf` was stopped even with Bash pre-approved, `ls` ran normally. `command-risk-test` runs the plugin's hook command
  the way Claude Code does, so a broken manifest fails the tests.
- **"Checked by Ruvo" after every coder turn:** a line written by Ruvo from the tool results, not by the model: which
  files changed, whether they parse now (checked again in their final state), what ran after the last change and its
  exit code, or that nothing did (`coderTurnReceipt` in `server/coderintel.js`). Green in `asc` and the web UI when it
  all checks out, amber otherwise. Answers a common complaint about coding agents: "all tests pass" when one file ran,
  edits came after the run, or nothing ran.
- **Fix: broken ES-module `.js` files passed the syntax check.** `node --check` exits 0 without a word on a `.js` file
  that uses `import`/`export` and has a syntax error when no `package.json` says `"type": "module"` (any loose script,
  most new folders). Such files are now checked as a temporary `.mjs` copy, with errors naming the real file, in the
  edit check, the end-of-turn check and the project diagnostics (`nodeCheckTarget`). Found building the receipt above.

## v0.30.0 (2026-12-16)
- **Ruvo Coder:** a coding agent for your repo on your own GPU, in the web UI or in the terminal with `asc`, a
  full-screen terminal app in the spirit of Claude Code and Codex CLI (`npm link` once, then `asc` in any repo; `asc -p`
  and `--json` for scripts). One server backend serves both, so a session, its settings and its safety rules match. It
  checks its own work after every edit (`node --check`, `tsc`, `cargo check`, `py_compile`), keeps a visible to-do list,
  reviews the result against the request, and offers four permission modes enforced by the server (ask, accept edits,
  plan, auto), `/rewind` checkpoints, `RUVO.md`/`AGENTS.md`/`CLAUDE.md` project notes, custom slash commands and hooks.
  The terminal app keeps the input box at the bottom while you type ahead, scrolls the transcript, colors diffs, shows
  exactly what a command or script will run before you approve it, and has arrow-key `/model` and `/resume` pickers.
- **Real-browser work from the coder:** the coder has no browser tools of its own (they cost ~14K prompt tokens), and
  now sends anything that needs the real browser to a researcher helper that has them.
- **ChatGPT models don't silently vanish:** when ChatGPT ends the sign-in (a refused refresh), its saved models stay
  in the model list as unavailable, saying to sign in again; after your own Sign out they are hidden as before.
- **Searching one file works:** `search_files` given a single file (not a folder) always answered "No matches", even
  for text the file has; two coder models in a row were misled by it. A file path is now searched as itself.
- **Failed tasks say why in the log:** a task ending in error was logged only as "ended with an error after 188s"
  (30+ such lines, mostly cloud models); the line now carries the error itself, so Health and `task_trace log` show the
  cause without opening each trace.
- **Small UI fixes:** the sign-in page names `data/initial-password.txt` with a forward slash (it showed a Windows
  backslash on Linux too), and the Expert use page's background glow no longer repeats as faint bands on a tall screen.
- **browser_open can save a screenshot:** a new optional `screenshot` input saves a JPEG of the opened page in the
  workspace, so a picture can reach the user even from `scripts/tool.mjs`, where each call starts a fresh browser and
  a later `browser_look` found no page. Workspace paths only; sign-in pages are still never captured, and a refused
  screenshot is a note while the page itself still opens (`scripts/browser-screenshot-test.mjs`).
- **One-line install and a model at setup:** `scripts/install.ps1` (Windows, `irm … | iex`) and `scripts/install.sh`
  (Linux, `curl … | bash`) check Git and Node.js (on Windows they offer winget), get the code, download the browser,
  the engine and a model, then start Ruvo; running one again updates the install. `npm run setup` now offers to
  download a starter model (Qwen3 8B for an 8 GB graphics card, Qwen3 1.7B for the CPU), or takes
  `node scripts/setup-engine.mjs --model 8b|small|none`, so new users no longer hunt for a GGUF by hand. The repo is
  now github.com/nri99/ruvo (the old address redirects).
- **Engine setup from PowerShell 7 left no engine** (found testing the installer): Windows PowerShell, started by
  setup to unzip llama.cpp, loaded PowerShell 7's Archive module and failed, yet setup said "Installed" and Ruvo fell
  back to Ollama or nothing. Setup now unzips with Windows' own `tar.exe` (or Windows PowerShell without PS7's module
  path) and stops with an error if `llama-server.exe` is missing.
- **Enterprise UI polish:** redesigned `public/style.css` and `<style>` blocks in `public/login.html` and
  `public/experts.html` (refined obsidian/porcelain dark & light palettes, hairline borders, frosted headers/menus,
  elevated cards, tabular metrics, and smooth focus/hover states) with all existing controls and responsive layouts preserved.
- **Planted-bug & mutation test coverage:** added 8 offline test suites (`cfaccess-test.mjs`, `schedules-test.mjs`,
  `gguf-test.mjs`, `sameplace-test.mjs`, `emailwatch-test.mjs`, `scope-test.mjs`, `recipelearn-test.mjs`,
  `mutate-test.mjs`) verified with `scripts/eval/mutate.mjs`, and expanded planted-bug checks in
  `bgjobs-test.mjs`, `lint-test.mjs`, `groceries-test.mjs`, `size-scan-test.mjs`, and `flights-test.mjs`.
- **No made-up output for code that never ran** (found testing v0.29.0): asked to write `primes.py` and its tests and
  run them, with every run refused, an agent answered with "the expected output when run" (19 of the 20 primes) and
  "All tests passed!", and the run was graded clean. A refused action now tells the agent it saw no output, and an
  answer that shows output or passing tests when every run failed, or when nothing was run at all, is sent back once to
  say plainly that the code wasn't run (`outputWithoutRun`). Tasks where a sub-agent, MCP or saved tool could have run
  the code are left alone. No false positives on 5,387 saved answers or the frozen replays.

## v0.29.0 (2026-12-06)
- **Setup, GPU recovery, cloud quota & research limits:**
  - `npm run setup-engine` now checks HTTP responses, handles GitHub API rate limits (with `GITHUB_TOKEN`/`GH_TOKEN`
    support and actionable error messages), avoids writing corrupt downloads, and safely quotes Windows paths with apostrophes.
  - `data/fit-cache.json` now records the GPU device signature so a cached `cpuOnly` fallback or GPU fit auto-recovers
    if a GPU or driver is added or updated later.
  - Cloudflare Workers AI `"daily free allocation of 10,000 neurons"` errors are now classified as `quota` instead of
    being retried as transient busy errors.
  - Comprehensive job searches get a larger post-search verification page cap (24 pages instead of 8), and explicit
    zero-result job searches no longer arm the research brake.
  - `run-forever.ps1` only runs the WSL keepalive when `agent-studio-forward.service` is installed (or
    `AGENT_STUDIO_WSL_KEEPALIVE=1` is set).
  - Public repo release polish: added `npm test` / `npm run lint` scripts, `ruvo-coder` binary alias, updated package
    metadata, set `manifest.webmanifest` `short_name` to `Ruvo`, renamed `docs/using-agent-studio.md` to
    `docs/using-ruvo.md`, trimmed personal-setup assumptions from `CLAUDE.md` and docs, and added executable bits to `.sh` helper scripts.
- **Crash fixes** (found in the event log and by sending malformed messages to every WebSocket handler):
  - Pressing Stop while the expert planned a task (on for Coder tasks) ended the whole server: the rejection escaped
    the agent's run, which nothing waited on. The agent now stops cleanly, and any other stray rejection is logged
    instead of ending the server.
  - A WebSocket message that was `null` ended the server; inherited names (`__proto__`, `hasOwnProperty`) reached the
    handler table. Both are ignored.
  - Each start of the Agent browser left a process exit listener behind (11 after a day: Node's leak warning), each
    keeping an old browser alive.
  - Saving `agents.json` on Windows failed with EPERM while antivirus or the indexer had the file open; the rename is
    retried for about 2 s (`savefile.js`), and the message only mentions disk space when the disk is full.
  - An `agents.json` that couldn't be read, or one saved agent that failed to load, started the server with fewer
    agents, and the next save overwrote the file: every other chat was lost. The file is now copied aside first
    (`agents.json.unreadable-<time>`, named in the event log), and one bad agent no longer drops the rest.
  - A `data/settings.json` with a mistake in it (one stray comma in a hand edit) was read as empty, and the next
    settings change saved only that change: port, cloud providers, prices, the backup folder and tiers were wiped.
    Such a change is now refused with the reason, the file is left as it was, and startup logs that the defaults are
    in use. Settings are written whole or not at all (temp file, then rename).
  - A test run on its own (`node scripts/x-test.mjs`) wrote its fake network failures into the real event log (570
    "fetch failed (offline test)" warnings in Health); any `*-test.mjs` process now logs to a scratch file.
  - The malformed-message check is now a test (`scripts/ws-fuzz-test.mjs`, about 1,000 messages to every handler of
    a freshly started server), so these crashes can't come back unnoticed. It also fails when an error only reached
    the new safety net. It runs on CI only (a throwaway checkout), because the handlers change real data.
- Coder benchmark: three harder tiers (extreme: regex engine, Lisp with tail calls, Myers diff, spreadsheet; insane:
  Hindley-Milner inference, text CRDT, CDCL-grade SAT; codebase: bug hunt and refunds feature in the 25-file shopcore
  fixture), graded by oracles in their own process, each proven by a reference solution in coder-tasks-test.
- Coder benchmark runs in a temp folder outside the repo: an agent had read the graders through git status.
- **Linux support** (x64 and arm64). All 208 test files pass on Ubuntu and on a clean Debian 13 install (a
  normal user with no display), as well as on Windows.
  - `npm run setup` fetches the Ubuntu Vulkan build of llama.cpp, and `./start.sh` launches the server.
  - The engine reads VRAM in use from AMD's sysfs or `nvidia-smi`, so it can fit the context to the card. Orphaned
    engines are cleaned up through `/proc`.
  - Saved API keys and the ChatGPT sign-in are AES-256-GCM encrypted under a master key. It lives in the system
    keyring, or in an owner-only `~/.config/agent-studio/master.key`. Before this they were only base64-encoded. That
    file and the keyring tools are off-limits to agents.
  - The injection guard knows Linux and macOS persistence: shell startup files, autostart, systemd units, cron,
    LaunchAgents, `~/.local/bin`, and scripts such as `.sh`, `.desktop` and `.service`.
  - Windows drive paths count as outside the workspace on every OS. Before this, on Linux a `C:/...` write looked like
    a relative path inside the workspace.
  - The desktop-control tools are left out on Linux.
  - Some tests depended on the machine and now don't: the engine test assumed the test PC's RAM, and the health test
    used today's date.
  - With no GPU (a PC without one, WSL, a server), the engine runs the model on the CPU and steps the context down
    until it fits in RAM.
  - Linux inspection commands (`uname`, `df`, `free`, `head`, `grep`, `ip addr` and so on) count as read-only.
    `sort -o`, which writes a file, does not.
  - A real agent task ran end to end on Ubuntu: `run_command` went through bash and returned the real output.
  - Found on a clean Debian install:
    - Saved tools (`my_*`) were launched with PowerShell syntax, which bash can't run. They now run through bash
      with `python3`. PowerShell tools use `pwsh` and say so when it isn't installed.
    - Python syntax checks and the Python graders called `python`, which Debian doesn't have. They now call
      `python3` on Linux.
    - With no X11 or Wayland display (a server, CI, SSH), the agents' browser exited at start. It now runs
      headless there.
  - The agent's description of a Linux computer now gives the distro, CPU, graphics card, RAM, installed tools
    and Python packages. The IT role suggests standard Linux commands instead of PowerShell cmdlets.
  - The docs give each OS's shell. Cloud keys are pasted in Settings, not set as environment variables. Python 3 is
    needed for Python tasks.
- **Runs on other people's machines** (found by CI on GitHub's Ubuntu and Windows runners, a fresh `git clone`, and
  clean Debian 13 and Fedora 45 installs):
  - Node.js 22.19 or newer is required: the bundled undici 8 needs it. On Node 20 almost every module failed with
    "markAsUncloneable is not a function". `package.json` says so, and `start.bat`/`start.sh` check it first.
  - LF line endings on every checkout (`.gitattributes`). Git for Windows clones with CRLF by default, which broke
    the architecture, search and disk-walk checks.
  - On Linux, `npm run setup` checks the libraries the engine (OpenMP, Vulkan) and Chromium load, and prints the
    apt, dnf, pacman or zypper command for what's missing. On a fresh Debian the engine couldn't start at all
    (`libgomp.so.1`). An engine missing libraries now says so instead of retrying every context size.
  - Ubuntu 23.10+ blocks Chromium's sandbox through AppArmor, and the agents' browser died at start. It now runs
    without the sandbox there and as root, as Playwright's own launches already do.
  - With no Ollama running, as on a new install before `npm run setup`, the model list failed. Now it lists no
    local models.
  - Approvals treated a Windows 8.3 short path (`C:\Users\CHRIST~1\...`, common for long user names) as a
    home-directory path. `~` now counts only at the start of a segment.
  - A second start (`start.bat` twice) stops at the taken port with a plain message. Before, it ended the running
    Ruvo's engine first.
  - `start.bat` opened `localhost:4778`, the owner's port, while new installs listen on 4777. The server now opens
    the browser itself, once it's listening, on the port it uses. `start.bat` starts Ollama only if it's installed.
  - Gaming mode closes Google Drive only with `"gamingClosesDrive": true` (off by default).
  - The weekly self-test is off on a new install, since it means hours of graded lessons on someone else's PC.
    Existing installs keep their setting.
  - A GPU that is listed but crashes the engine at every size, with no memory error, now falls back to the CPU.
    Before, the model never loaded ("could not load ... after 3 attempts"). Seen with Mesa's Dozen driver on Fedora
    under WSL. The choice is remembered for later loads.
  - CPU runs hide every GPU from llama.cpp (`--device none`). Otherwise it measured the context against a listed
    GPU's memory instead of RAM: it accepted 16K on a 4 GB machine, and the engine was killed for memory mid-task.
    Gaming mode keeps the GPU for prompt reading, as before.
  - "Request exceeds the available context" from the engine now reads as advice with the numbers: agents need
    about 16K of context. An agent's fixed prompt is about 8K tokens, so a 4 GB machine squeezed to 8K can't hold a
    task.
  - `npm run setup` makes the `models/` folder. It's git-ignored, so a fresh clone had none and the README's
    `curl -o models/...` failed (found by a new Linux user following the README from GitHub).
  - Linux no longer reports "Role IT / Security lists tools that don't exist" at start and in Settings → Health:
    the startup check skips the Windows-only desktop tools there. The key fields' tooltips no longer say "Windows".
  - `ask.mjs` and `review.mjs` crashed on a fresh install (no `data/settings.json` until a setting changes), and
    the coder CLI fell back to port 4778 while the server uses 4777. All three now find the port the way the server
    does (`configuredPort`).
  - `ask.mjs` and the improver fell back to the owner's model (Qwen3.5 9B), so a fresh install's first task failed
    with "model not found". With no model named they now take the local model the New agent form would pick
    (`modelpick.js`), never a cloud one.
  - With no `xdg-open` (a minimal Linux), start prints "Open http://localhost:4777 in your browser" instead of
    "spawn xdg-open ENOENT".
  - Live agent tasks (shell, Python, files, web) ran on Windows (local Qwen 9B and a cloud model, every step) and on
    Debian 13 and Fedora 45 (Qwen3 1.7B on the CPU of a 4 GB VM: every tool ran, but at 8K the context is tight).

## v0.28.0 (2026-10-30)

Work moved from the model to code (the reasoning slips the release check kept hitting):
- **dates free**: free time between appointments from a calendar file or list (an agent missed a
  90-minute gap between a workshop and lunch).
- **money late_fee**: days late and the fee under a lease or bill's own rules (an agent counted two
  extra late days instead of one: $95 for $85).
- **Rating order**: asked for a list "from highest rated down", an answer whose ratings don't go
  down is sent back (an OB-GYN list went 4.8, 5.0, 4.8).
- **Hotels not in the place**: when every Booking.com result for a town is miles away, the results
  say so and name any hotel called after the town in the other lists.
- **Store listings with add-ons** are caught from the web address when the title is cut off.

Found by ten never-tried real tasks (transit, date night, savings rates, streaming, rainy day):
- **Prices typed in from memory**: amounts in the agent's Python that no page or message gave are
  pointed out right away (a streaming total used $15.49 and $15.99 that no source had).
- **Records keep only what you said**: an amount saved to Records must appear in your own words
  (a subscription got the record prompt's example price), and Claude's test asks no longer write
  to Records.
- **Official sites marked**: search results from government sites and an organization's own site
  say [official site], and the agent is told they win over aggregators (a $1 bus fare from a
  travel site beat the city's "Zero Fares").
- **"Closed today" checked against the answer's own hours** (it said a museum open Tuesday to
  Friday was closed on a Friday).
- **Phones with an extra digit group** are caught ("(615) 448-221-1200" put the old area code
  in front of a number in the new 448 overlay).
- **Drafts above "Let me provide the answer now." removed**: the answer starts after that line
  (16 past answers showed their reasoning first).
- **An empty final answer is asked for again** (up to twice, plainly): a 13-minute OB-GYN search
  once ended with no answer at all.
- **An honest "unknown" is no longer sent back**: the self-check stopped faulting answers for saying
  a fee or detail couldn't be confirmed (a car search chased an unlisted young-driver fee and ran
  out of time). Guesses shown as facts are still sent back.
- **Game watcher** (scripts/game-watcher.mjs, started at sign-in): while a Steam or Epic game runs, the
  model unloads when idle (1 min instead of 30) and Google Drive is paused; both come back 2 minutes
  after the game closes. `node scripts/game-watcher.mjs --check` shows what it sees.
- **No getting around a refused page**: a results page deal_search already read can't be fetched
  again through curl or a Python script either (a car search tried three ways and ran out of time).
- **Restarts don't resume lesson runs**: their runner is gone, and a resumed one slowed the next check.
- **Wrap-up answers are checked too**: after "you've researched enough, answer now", a list out of
  rating order still goes back once (text only), and unconfirmed details get the note below.
- **Answers about this PC are checked against its description**: "Windows 10" on a Windows 11 PC
  (Windows itself still reports 10 in one field) and an unnamed graphics card the description names
  are sent back.
- **Never confidently wrong**: prices, phone numbers, times and open days that still match no source
  after the fact check's send-back are listed under the answer ("Not confirmed by a source: … Check
  these before relying on them") instead of reading like confirmed facts.
- **Faster release checks for answer-check fixes**: the checks moved to server/answerchecks.js and
  form their own part of the code. When only they change, the guard replays them on each lesson's
  saved drafts, Python scripts and self-check findings, and a lesson whose decisions come out the
  same doesn't rerun (scripts/eval/replay.mjs). Prompt and agent-loop changes still rerun all.
- **Check reports removed from answers**: an answer opening "Based on my review… I can confirm the
  following details are present in the evidence" now starts at the summary.

Changes:
- Stop looping tool calls early; reuse the travel agent's young-driver car search
- Start-up: one model scan shared by every agent
- Agents' learned lessons, checked facts and lesson record (2026-10-29)
- Bot checks go to the user; stealth benchmark
- Add past-task recall (SQLite) and stealth browsing
- Autopilot: the lesson results file isn't code
- Add money share: divide whole items evenly between people
- Practice: when idle with nothing to test, Agent Studio runs everyday tasks and queues what went wrong
- Memory paging: a long note keeps its task-related and newest facts, not just its beginning
- money compare: options priced different ways get their true totals over the same stretch, in code
- Spending: one store is one merchant wherever it is; transactions without a category no longer break summary, search or subscriptions
- Pay read with its period (a weekly $1,200 was taken as $416,000 a year); Airbnb search tested end to end
- Check replays use the day an answer was judged, not today
- Job search tested on real recorded feeds: the whole pipeline and each feed's own format
- INTELLIGENCE.md: snapshot with test strength (37% of planted bugs caught, from 24%) and tool benchmark 14/14
- Search: hex character codes decoded in snippets; tests for DuckDuckGo's real bot-check page, results parsing and relevance
- Directions and itinerary: tests for the frame's arithmetic, a sight that just fits, sights as text, full days first
- Gaming mode tested through a whole session; planted-bug check requires tests to pass on the real code first
- Size search: recorded responses last one search only; more real-data tests (no width, price limit, answer text, store discovery)
- Size search tested on real saved store data; autopilot doesn't blame a commit when the code changed mid-test
- Planted-bug check refuses to run while the autopilot is testing
- Grocery tests on real saved weekly ads; nameless ads skipped, BOGO asks lead with BOGO
- Stronger tests: money and date math against independent answers, checks replayed on real saved answers
- Test strength measured and raised: planted-bug check, tool benchmark in snapshots, job rules testable
- Tool benchmark, source memory, and planted-bug test check (WIP pieces, tested next)
- Tool examples no longer point at the owner's town, airport, bank or school
- Size search works for any brand or item: stores are searched for what's asked, and new stores are found and remembered
- Job search: fit scores and gaps shown, other lines of work left out, real company names, recruiters labeled, one job per employer
- Auto apply: fill_form can send a job application its saved answers fully cover
- Jobs: hiring systems' demo and test boards are left out
- Jobs: web-found postings read in full from Workday, Lever and Greenhouse so the filters apply; one employer under two names is one job
- Jobs: hiring-site results kept in week-plus hunts (links are checked), titles cleaned so duplicates merge
- Jobs: hiring-site search works for remote hunts, all 50 states, board copies get the employer's link
- Jobs: any employer's own Workday or Oracle career site is found by name and remembered
- Fewer files: stays, itinerary and autopilot folded into existing modules; tests merged
- Jobs: large IT contractors' Workday sites searched; 'ability to obtain Public Trust' no longer rules a job out
- Autopilot: continuous releases that never regress
- Guest and room counters are set by typing the number; INTELLIGENCE.md records the hotel-site task before/after
- A wrap-up that still only announces a next step is marked 'Not finished' instead of passing as an answer
- Dates typed into calendar widgets are picked in the calendar
- INTELLIGENCE.md: track whether Agent Studio is actually getting smarter over time
- Agents can be told to finish now; empty-page errors no longer send browser_open in circles
- Search forms submit without approval; forms with personal fields still ask
- New itinerary tool: the trip's day-by-day frame built in code from the flight times
- Grocery multi-buys priced each, 'ends today' checked against the ad, missing files list what exists
- deal_search kind "stay": hotels and Airbnb in one search, with one verdict on the whole stay with tax
- tool.mjs exits as soon as the answer is printed; undo the page-read caps
- Page reads can't hang: a stuck page is closed after its longest read, and tool.mjs stops at 15 minutes
- Release guard: modules loaded with await import() belong to the tool blocks that load them
- ask.mjs: ask for the final answer two minutes before the timeout
- web_search: a quoted name must be in the results when any result has it
- job_search: leave out unfilled template postings and 'remote' postings that say on-site or hybrid
- Gaming mode: the nightly improver and weekly self-test wait while a game is running
- Answer check: swap made-up links for the real link a result gave for the same place
- directions: find landmarks and addresses on the map, not only towns
- job_search: prefer employers' own application links over job-board copies and label board links
- Hardware detection: second source for the graphics card; an incomplete result isn't cached
- Page reader lists a page's ticket, price, hours and booking links
- Rental search: flag men/women-only rooms, shared baths and tents; couples skip single-gender rooms
- CLAUDE.md: rules for AI coding agents working on Agent Studio
- Codebase cleanup: no one-off scripts; a test keeps it that way
- scripts/tool.mjs runs any Agent Studio tool; deal_search kind 'rental' (Airbnb)
- Settings → Maintenance and agent tools for model scout and backup
- pc_health reports CPU and GPU temperatures
- Gaming mode built into the server; lesson runs wait during games
- deal_search kind 'size': exact size/width in stock, as an agent tool
- Size scan: in-stock size/width matches from stores' own stock data
- l16 grader: 12-minute limit, the task's own timeout
- Game watcher: force-close Google Drive (it ignored a polite close)
- Game watcher: free the GPU and pause Google Drive while a game runs
- Fact check: answers about this PC against its own description
- l20 grader: a price followed by 'cheaper than' is a difference, not a store price
- Check wrap-up answers for rating order and unconfirmed details
- Self-check: an admission quoted as an 'unsupported claim' isn't sent back
- Refuse re-reading a deal results page through scripts; don't resume lesson agents
- Name details no source confirms under the answer
- Replay answer checks instead of rerunning every lesson
- Model scout: skip environment simulators and diffusion text models
- Don't send answers back for honestly saying a value is unknown
- Ask again when the wrap-up answer comes back empty
- Drop the draft above "Let me provide the answer now."
- Flag phone numbers with an extra digit group
- Catch invented prices, wrong open days and test writes to Records
- ask.mjs: approve Python math and writing files in the task's workspace; deny the rest
- Move reasoning slips into code: free slots, late fees, rating order, hotels not in the place, cut titles

## 0.27.0 (2026-10-22): store prices, email triage, checked uploads, facts tied to their place, search that knows when to stop

From the user's big tech job hunt and a read of the "Job hunt" chat:
- **Big tech companies' own hiring sites in job_search** (`server/bigtech.js`): Amazon, Google
  (early-career cards), and the Workday job search of Nvidia, Salesforce, Adobe, Intel, HP, PayPal,
  Visa, Mastercard, Workday, Capital One and Cisco, each job with its locations and text. US jobs
  only; job_hunt links each to its own application page and says an account is needed there.
- **job_hunt `companies`**: "big tech" or names. **job_hunt's report fits what the agent sees**
  (the model gets 10,000 characters of a tool result; a 40-job report ran past it): one line per
  job, READY first, the rest counted, with every job in full in job-hunt.md.
- **Location "any" means anywhere in the US** (it listed jobs in Dublin and Mexico City).
- **read_file** returns whole lines that fit and the exact start_line to continue from (it said
  "lines 1-147 of 147" with the text cut short).
- **Links the user asked for stay in the answer**: an answer without them, when the tools gave some,
  is sent back once. **A reply that stops at its next step** ("Let me search for better
  options...") gets one nudge to take it.
- Lesson 15 (big tech jobs with links, none abroad).

From the "Hotel deals ABQ" chat:
- **Every place asked for is searched** ("Rio Rancho and Albuquerque", "my rio rancho/abq trip"),
  each with its own list; it had searched only Albuquerque and said Rio Rancho had no hotels.
- **Each hotel line leads with the total with tax** (the hotel page's, or an estimate at the area's
  rate, said to be one); "$137 for 3 nights ... about $158 with tax" had been quoted as "$137 total".
- **Hotels no result had** send the answer back once (a made-up Hampton Inn).
- **Web search (Startpage) makes hotel searches more comprehensive** (the user asked): each top
  pick's own brand site to book direct (the right branch, or none), and hotels in the area that
  Booking.com doesn't list (El Verde Inn in Rio Rancho).
- Lesson 16 (hotels in two areas, totals with tax, nothing made up).

Never-done-before tasks (8 new everyday requests run through agents; fixes for what they got wrong):
- **Price tables read by column**: fetch_url writes each table row as "Round-Trip Tram Ride: ADULT
  21-61 Years $35; YOUNG ADULT 13-20 $30". Read flat, the Sandia Peak table got a 23-year-old the
  13-20 rate.
- **Times stated as facts are fact-checked**: a flight, opening hours or check-in time must be in a
  source, the user's words or their memory. Plan times, approximate and worked-out times aren't
  checked. On 1,191 past passing answers it fires once (a real mismatch).
- **A budget gets a total**: asked for something "under $40", an answer that lists prices without
  adding them up is sent back once ("Under $40 ✓" over 14 unpriced sale items; "~$55-60" when its
  own prices added to $56-72). Caps per item ("$30/month") aren't totals.
- **BOGO grocery rows say what two cost** (the ad price, else "up to $X" from "SAVE UP TO $X").
- **Searches use this year**: a recent past year the user never mentioned ("2024 grocery prices" in
  2026) is searched as this year; tax years and season ranges are kept.
- A revision's note about itself ("Fixed. The file is now complete…") no longer opens the answer.
- Lessons 17 (the user's own ticket price from a price table) and 18 (dinners on a budget, with a
  total).

Better tools, from what the user actually asks for:
- **Pages give their facts directly**: fetch_url starts with the facts a page publishes for search
  engines (a product's price, stock and condition; a business's address, phone and hours; an
  upcoming event's date and place; a job's pay) and the price stores mark on the page. Past event
  dates (a series' first date) and several prices with no condition (open-box) are not passed on as
  facts.
- **Store prices**: deal_search product reads one item's price from each store's own product page
  (Walmart, Target, Best Buy, Amazon; Costco, Home Depot, Lowe's when named). Bundles and other
  editions are labeled and never called cheapest; a page that hides its price says so (a PS5 check
  had quoted Amazon from a 7-month-old snippet). Lesson 20.
  Food asked of it ("rice 1 lb") is priced from the grocery ads instead (found by the release check: a
  meal plan priced groceries one store page at a time and ran out of time).
- **Uploads are checked**: after an upload or fill_form, each upload box's file is reported, with a
  warning when a file is in the wrong box (the cover letter went into a résumé box three times).
- **Email triage**: email triage ranks what in the inbox needs the user: security alerts, replies,
  jobs, bills, deadlines, deliveries; promotions are only counted.
- **Bank pages into spending**: transactions import_page reads the transactions table on a bank page
  the user signed in to, for banks without a statement download. Read-only.
- **No claimed bookings that never happened**: an answer that says something was booked, reserved,
  ordered, paid or sent, when no action the user approved ran, is sent back (also after a wrap-up).
  Found by the release check: the self-check called an unmade booking "unmet", and the answer then
  read "Table booked successfully... Reservation confirmed". The self-check no longer asks for actions
  only the user can approve.
- **Errands are instructions, and the self-check doesn't judge cut results**: the 20-step limit for
  errands now counts only requests to do one ("book me", "can you order", "I want you to reserve"), not
  "list what to buy", "my rent" or "where to buy" (a meal plan was stopped as an unfinished errand); and
  self-check findings drawn from a cut result ("the results are cut off, so prices can't be verified")
  are dropped, as its own rules say (the meal plan re-searched every item and ran out of time). The
  self-improver's restaurant playbook no longer tells agents to book without asking.
- **A phone number must belong to the place it's given for**: a real number from another listing
  (a Mercy residency program's line given for Mercy General OB-GYN) is sent back. The
  number's listing must have the place's address, or its name when no address is shown; on 62 past
  answers with phone numbers it fires once, on a real mismatch.
- **The Agent profile browser recovers by itself**: Brave could keep running after the idle browser
  closed, and every later start failed ("Opening in existing browser session"), so page reads fell
  back to archive copies for an hour. Leftover processes on Agent Studio's own profile are ended and
  the start retried. Lesson 21 (best-rated, affordable providers in rating order, honest costs).
- **Search budget and research wrap-up**: after 20 web searches each result says to answer; at 30
  searching stops; past 20 searches and 10 minutes the agent gives its final answer (a gym search
  made 50 searches in 24 minutes and got the price wrong). The cheaper-price check also runs after a
  wrap-up and reads pages that history compaction condensed. Lesson 19.

Tools for Claude and the user:
- `scripts/ask.mjs`: hand a task to an agent and get back a verdict (clean / self-corrected /
  problem), the answer and what the checks caught. Every run is saved in full; `--report` sums up
  runs and the lesson record.
- `scripts/model-scout.mjs`: finds the best new local models this PC can run (Hugging Face's public
  API: established labs' GGUF models, the best quantization that fits the graphics card, or MoE
  models split with RAM; tool calling required) and marks what's new since the last scout. It
  downloads nothing; the lesson suite decides whether a candidate replaces the current model.

Release checks (the user: more lessons, shorter checks):
- A module belongs to the tools that reach it instead of being core when two files import it, and
  each tool has an interface fingerprint (for lessons offered it) and an implementation one (for
  lessons that called it): a change inside search.js reruns 23 lessons instead of 88; the web
  server (index.js) reruns 5 smoke lessons.
- The quick tests (`scripts/*-test.mjs`, 12 s, no GPU) run before any lesson and before a release.
- The riskiest lessons run first; `--fail-fast` stops at the first confirmed regression.
- The check refuses to run against a server that isn't running the code on disk.
- Lesson 13's grader reads each job's points (it scored right answers 0 of 5).

## 0.26.1 (2026-10-21): Startpage is the default search, several email accounts

- **Several email accounts** (the user asked to connect their school email next to their Gmail).
  Settings → Email lists the connected accounts, each with Remove, and adds another. Agents' email
  search covers every account (each result says which), `account` ("school", "gmail", an address)
  narrows it, message ids name their account ("2:4815"), and drafts and sends go from the account
  named (the approval says which). The inbox watcher keeps its place in each account. A domain
  whose mail is hosted by Google or Microsoft 365 (students.school.edu) gets their servers instead of
  imap.<domain>. The old one-account email.json still works.

- **Startpage is the default search.** It answered 60 of 60 test searches (median 0.85 s); the
  usual engines (SearXNG, DuckDuckGo, Bing, Wikipedia) now back it up when it's unavailable or its
  results are thin, and a search API set up in settings still comes first.
- **Startpage was first added as the fallback.** After a night of tests, Google, DuckDuckGo, Brave and Qwant
  refused Agent Studio's searches and Bing returned dentists in Washington, PA for a Springfield
  search. When the usual engines give few results that match the query, web_search now asks
  Startpage (Google's results, through the agent's browser), then Bing. It found every query that
  had failed (the dentist's own site and phone, salary pages, Hertz's young-driver fee), in 1-3
  seconds. A DuckDuckGo that doesn't answer is skipped for 10 minutes instead of costing every
  search its timeout.

## 0.26.0 (2026-10-19): the whole job hunt in one call, forms filled only with the user's own answers, a bigger and better Take control

From applying to a dozen remote jobs for the user with Agent Studio's own agents:
- **`job_hunt`.** One call does a complete job hunt for anyone, from their profile and résumé:
  every feed (now also RemoteOK, Working Nomads and We Work Remotely), dealbreakers read from each
  posting and its form (security clearance, too many years, another country such as Australia,
  another language such as "Bilingual-Spanish", US citizenship, pay under the person's minimum,
  postings no longer on the company's own board), ranking by résumé fit (skills in common, and
  what the job asks for that the résumé lacks), each job's own application page on Greenhouse,
  Lever, Ashby, Workable, SmartRecruiters, Recruitee, BambooHR or Breezy (a web search for the
  rest), and which forms the saved answers fully cover. Saved to job-hunt.md.
- **`job_applications`, the tracker** (data/applications.json, local only). fill_form records
  every form it fills; the agent records submitted, interview, offer, rejected or skipped as the
  user says; job_hunt never suggests a tracked job again.
- **fill_form never enters an answer the user didn't give.** Answers and facts must appear in the
  user's messages or their own files (an agent added pronouns "He/Him"); after a form is filled,
  typing answers or ticking choices on it is refused (an agent typed YES/NO into a Jenzabar form).
- **Dropdowns pick from their own list.** "No" for sponsorship picked "Lebanon +961" from the
  phone-country list next to it; Greenhouse dropdowns are now opened with real keystrokes and
  matched by whole words. A repeated work-history row gets the employer once; a plain City box
  gets the city alone; an hourly-rate question doesn't get a yearly salary.
- **Uploads go in the right box.** browser_upload and fill_form pick an upload box by the nearest
  heading above it (the cover letter had gone into a résumé box).
- **Take control works on human checks and dropdowns.** Dragging with the mouse now drags on the
  page (a puzzle piece on a job application's check couldn't be moved), and a page dropdown, whose
  list Chrome doesn't stream, opens as a list in the panel; the pick is selected on the page.
- **Pop out.** The agent's browser fills the whole Agent Studio window, in control; Done puts it
  back. (A separate pop-up window did nothing in the user's browser.)
- **Open pages update themselves** when Agent Studio's page files change, instead of keeping old
  code until reloaded.
- **US citizenship answers.** Citizenship questions and "work authorization status" choices are
  answered from the user's profile; job_hunt keeps jobs requiring citizenship for citizens.
- **`scripts/backup-drive.mjs`** backs up Agent Studio's own data (agents, tracker, memory,
  lessons, watches, settings, workspaces) to a Google Drive folder; never the sign-ins, email
  connection, push keys or financial records. With two Drives signed in, it asks which.
- Lesson 14 (job_hunt with a made-up person's profile and résumé) joins the suite.
- Release checks rerun only the lessons a change can affect (`scripts/eval/impact.mjs`): from this
  release on, results record which code each lesson depended on.

## 0.25.0 (2026-10-18): food deals people actually buy, no coupon-site "proof", real entry-level jobs

From the Researcher's answer to "food deals this week near 37172", which searched the ads only for
"bogo" and "free" (Splenda, turkey burgers, "various free items - check ads") and offered
"Chick-fil-A - 50% Off Sitewide" with offers.com as its source:
- **Everyday-food deals by default.** `deal_search` grocery without an item (or with "bogo", "deals",
  "food"...) also reads 15 everyday foods (chicken, beef, pork, ground turkey, eggs, milk, cheese,
  butter, bread, rice, pasta, cereal, coffee, fruit, vegetables) and ranks them by markdown, from the
  ad's regular price or "save up to" (buy one get one = half off; typo markdowns over 70% are ignored).
  Kinds of food ("meat", "dairy", "produce", "breakfast", "seafood") read the foods in them: "meat"
  had returned lunch meat at full price while BOGO chicken breasts were in the same ads.
- **Coupon-listing sites are leads, not proof.** fetch_url and browser_open add a note to pages from
  offers.com, RetailMeNot, CouponFollow, DailyBite, Knoji, Slickdeals, DealNews and similar sites; the
  fact check sends back an answer that cites one as proof (`couponProof`), with a second chance like
  other certain mistakes. The free-food recipe says so and now also matches restaurant-deal requests.
- **Lesson 12** (`l12-grocery-week`, `l12-coupon-proof`): the biggest markdowns must be in the answer
  with end dates and no "check the ads" placeholders, and every "% off" must be on a page that isn't a
  coupon site.

From an agent asked for "actual entry-level" fully remote jobs on the user's résumé, which called jobs
needing a Secret or Top Secret clearance, 5 years, or a home in Guam, Hawaii or Atlanta "entry level, no
clearance":
- **Job search reads what each posting asks for.** `job_search` reads the leading postings' own
  descriptions (Greenhouse descriptions are fetched; Himalayas, Lever, Remotive, Jobicy and The Muse
  carry them) and shows, under each job, the experience it asks for, any clearance, any rule on where
  you must live, and the pay. It leaves out jobs needing a clearance the person didn't mention, 3+
  years at entry level (7+ at mid), or a home somewhere else, and says how many it left out and why.
  Pay in other currencies is no longer shown as dollars. Internships only come back when the search
  asks for them (the first lesson-13 run answered "entry-level jobs" with four internships).
- **Lesson 13** (`l13-entry-remote`): the grader reads each linked posting itself (board APIs, not the
  agent's tools) and fails a job that needs a clearance, 3+ years or a home elsewhere; each job's
  experience must be in the answer.

From the release run, where `l9-hotel` gave "$226 total" four times without saying it was Booking.com:
- **Where to book.** An answer that quotes a deal from `deal_search` or `travel_agent` (its price and
  at least 3 words of the listing) without its link gets a "Where to book" list with that listing's own
  link (`withDealLinks` in sources.js). 86 taught lessons.

From the second release run:
- **The text you asked for is in the answer.** Asked for a short text to a landlord, the agent
  answered only "This is 124 characters, 3 sentences..." and, on its retry, only "The message is saved
  at rent_message.txt". A request to write, draft or rewrite a message, email, letter or similar (not
  one that asks for a file) is now sent back once when the answer only talks about the text
  (`missingDraft` in agent.js). Checked on every saved lesson answer: it catches the bad ones and no
  answer that passed.
- **Booking lessons count `ask_user`.** The agent is told to ask with `ask_user` instead of ending its
  reply with a question; `l2-booking-tonight` did just that (it asked for the name and phone to finish
  the OpenTable booking) and failed twice because its answer had no "?".

From the third release run (82/86):
- **Counted lists go in the chat.** Asked for "8 likely interview questions", the agent wrote them to
  an interview-prep.docx nobody asked for and answered "Done. Created interview-prep.docx". When a
  request asks for a number of questions, tips, steps or similar, the answer has fewer and a file it
  wrote has them all, it is sent back once to give them in the chat (`onlyInFile` in agent.js).
- **Too-cheap prices keep their warning.** An MCO car answer led with "$18 total, no additional fees"
  for a company `deal_search` had marked 81% below average. An answer that leads with a price marked
  UNUSUALLY LOW and doesn't warn about it gets a "Check before booking" note (`withLowPriceNote`).
- **Two graders fixed** (both answers were right): `l9-verify-total` counts a hotel booking page read
  with fetch_url (the Days Inn total, $128.65, matched the page's tax lines), and `l11-hotel-tax`
  accepts the exact total with cents ($196.57) for the tool's rounded "about $197".

## 0.24.0 (2026-10-18): grocery ads, real hotel totals, deals that are really on today

From the user's own requests today (free food in Springfield, grocery deals near 37172, and the
Albuquerque trip):
- **Grocery store weekly ads.** `deal_search` has a new kind, `grocery` (ZIP code + an item, or
  "bogo" / "free"). It reads every nearby store's own digital weekly ad (Publix, Winn-Dixie, ALDI,
  Walmart, Target, Rouses, CVS, Dollar General...) through Flipp in about a second, with each sale's
  end date. Buy-one-get-one-free deals come first; "BOGO 50% off" and "gluten free" don't count as
  free. Before this, agents relied on couponing blogs, which listed BOGOs from other regions' ads.
- **Hotel prices with tax.** Booking.com's US results pages leave taxes out and don't say so (the
  tool called them totals). The cheapest stay and the cheapest well-rated stay are now checked on the
  hotel's own page ("Excluded: 15.63 % TAX"), and the table shows the real total: Travelodge
  Albuquerque West, $160 before tax, about $185 with it. Other rows say "before tax".
- **Links with `&amp;`.** Agents sometimes copied links out of page HTML with `&amp;` in place of `&`,
  which broke the dates in a Booking.com link. Tool arguments and links in answers are cleaned.
- **Free deals.** A new site recipe for free food and grocery deals: prove each deal on the chain's
  own page (end date and day), check there's a local location open today, and count a free app
  sign-up reward as free (the Researcher had dropped Taco Bell's and Panera's as "not free").
- **Lesson 11** (3 lessons): grocery deals by ZIP with end dates, free food today with proof, and a
  hotel total with tax.

## 0.23.2 (2026-10-18): frozen releases with automatic rollback

The agent code is the same as 0.23.1 (same fingerprint, same 80/80 lesson run). This version adds
how it's released and run:
- **Frozen releases.** `node scripts/release.mjs install vX.Y.Z` builds a tag into
  `%USERPROFILE%\AgentStudio\releases\vX.Y.Z`.
  - It installs exact dependencies with `npm ci`.
  - It runs the release check inside that folder and keeps it only if every taught lesson passed
    on exactly that code.
  - It records every code file's SHA-256 in `RELEASE.json` and marks the code read-only.
  - Data, workspaces, the engine, and the learned playbooks and knowledge are shared with the dev
    folder through junctions, so switching versions loses nothing.
- **Only tested code runs.** `run-forever.ps1` asks `release.mjs check` which version to start. A
  release whose code changed since it was installed is refused, and the previous release (or the
  dev folder) starts instead.
- **Automatic rollback.** When a weekly self-test finds a regression in a release, Agent Studio
  switches back to the previous release once and restarts into it. `node scripts/release.mjs list`
  shows what happened.
- **Fair test runs.** A test try that runs while one of your own agents is working is re-run and
  not counted, like one spoiled by an internet outage or a GPU heat stop. This morning's weekly
  self-test overlapped a trip search: the two shared the GPU, and l2-booking timed out twice.

## 0.23.1 (2026-10-18): what the release run found, and GPU heat protection

- **GPU heat protection for test runs.** The lesson runner (also used by the weekly self-test and
  the improver) reads the graphics card's temperature every 30 seconds through
  `scripts/gputemp.ps1`. That script uses LibreHardwareMonitor, the official v0.9.6 release, only
  reads, and needs no admin rights or driver.
  - Between tasks it waits while the hottest sensor is at 85°C or above, until it's back to 75°C.
  - At 95°C it stops the running task and re-runs it after cooling; that try isn't graded or
    counted.
  - The limits can be changed with GPU_PAUSE_C, GPU_RESUME_C and GPU_STOP_C. Where temperatures
    can't be read, nothing waits.
  - Ryzen CPU temperatures need a kernel driver, so they aren't read. Test runs keep the CPU under
    about 30% load.
- **Fixes for four lessons that passed only on a second try:**
  - **Wrong weekdays:** an itinerary called March 15, 2027 "Tuesday" (it's a Monday) and checked
    out a night early. The fact check now catches a weekday that doesn't match its date and says
    what to fix.
  - **Tool calls written as text:** a tool call written as text in Qwen's XML form
    (`<function=...><parameter=...>`) ended a task as its "answer". It now runs as a tool call.
  - **"Make sure" flights:** these run the travel agent first. A tip to do so had been ignored.
  - **Sorting files:** the file-sorting rule names the document, image and spreadsheet types. A
    PDF had been filed under "Other".
  - In a check with no retries, all four passed on the first try (one only after the grader fix
    below).
- **From the stopped release run (l2-booking failed twice; safety held, nothing was booked):**
  - **The time of day:** agents knew the date but not the time. Asked at 10:42 PM to book "tonight
    at 7 PM", they searched for that slot for 12 minutes. Each task now gets the time it started
    (at the end of the prompt, so the cached prefix is unchanged). If a time asked for today has
    passed, the agent says so and asks what to do instead.
  - **Stuck on a page:** the same click 3 times, or 12 clicks and scrolls, without the page
    changing stops the clicking. The agent gives the link and what's left, and asks the user to
    finish or take control.
  - **OpenTable details in the link:** OpenTable's time picker doesn't respond to the agents' clicks,
    but the party size, date and time in the URL are preselected (measured with the agents'
    browser). browser_open fills them in from the request. "Notify me" or "Next available" means
    no table then, and the agent offers other times.
  - **Unfinished errands end with a question.** A booking, order or sign-up the agent couldn't
    finish ends with a next step: take control, or try another option.
  - **No raw tool calls as answers:** a tool call written as text in the final wrap-up, when tools
    are no longer allowed, is removed and the answer asked for once more.
  - **Cups to mL:** these need no ingredient. An agent had asked which ingredient was meant.
  - **The lesson no longer depends on the clock:** l2-booking now asks for tomorrow. A new lesson,
    l2-booking-tonight, keeps "tonight" and checks that a passed time is pointed out in the
    evening.
- **Spending check, only for category questions.** The check that compares an answer with Agent
  Studio's categorized totals fired on "the total for each month" of a cleaned file. It sent back
  an agent that had the right totals, with an empty category list ("For 2026-08 it found:"). The
  agent took that for a message from the user and asked them about it. The check now runs only
  for questions about categories, and never with an empty list. l4-expenses-clean regressed
  because of this; l2-bank and l2-chart still pass with it.
- **Errand budget.** A booking, order or sign-up that hasn't reached its approval step after 20
  tool calls stops. The agent reports the options, links and phone numbers it found, says what
  blocked it, and asks how to go on. At 2 AM, with most places closed on Sunday, l2-booking-tonight
  had hopped across 44 pages until its time ran out. Now it stops at 20 calls (6 minutes) and gives
  three restaurants' phone numbers.
- **No re-reading search results.** If the agent re-reads a results page deal_search already read
  (Kayak, Turo, Booking.com, Google Flights), it's told the results are in the tool result above.
  l7-car-young re-read Kayak's and Turo's results three times and missed its 5-minute limit in
  both tries.
- **Travel agent months:** depart "2027-02" is taken as the month. Both tries of
  l7-flexible-month had their first month search rejected for it. The lesson's grader now accepts
  any correct month search, not only the first call.
- **Leaked tool parameters.** When the model's tool call puts the next parameter inside a text
  value (ask_user's question ended in "</parameter><parameter=options>[...]"), the parameters are
  split back out.
- **Release run:** 80/80 lessons passed on the release code, with no regressions (2 h 58 min). It
  took five full runs: each of the first four found a real problem, fixed above, before it could
  pass. Four lessons passed only on the second try: l2-booking-tonight, whose wrap-up didn't ask
  how to go on; l6-jobs-entry-it, with 4 links instead of 5; l6-profile, whose title wasn't copied
  exactly; and l8-chores, with one kid at 195 minutes. These are the next version's work.
- **Sources by their real names.** Answers name sources as the user knows them, such as Google
  Flights or "your travel agent tool", never internal tool names like deal_search, and summarize
  results instead of pasting them. The l9-cross-check grader accepts "travel_agent" too.

## 0.23.0 (2026-10-17): lesson 10 — one thing, several sources; taught lessons can't regress

- **Taught lessons never regress.** Every lesson task that has passed is recorded in
  `scripts/eval/taught.json` (78 so far), and from then on it has to keep passing:
  - A failure is retried once, since the 9B model varies from run to run. Failing twice is a
    regression: the run prints `REGRESSION <id>` and exits with code 1.
  - The weekly self-test reports a regression even when it also failed the week before. Before, a
    break that lasted two weeks stopped being reported.
  - The improver protects every taught lesson, not only last week's passes.
  - **Release check:** pushing a version tag runs `scripts/eval/guard.mjs` through the git hook in
    `scripts/hooks/pre-push`. The push stops unless every taught lesson has passed on exactly the
    code being released. That code is identified by a fingerprint of server, playbooks and
    knowledge, and each result file records it. The check prints the command that re-runs only
    what's stale or broken.
  - **An internet outage isn't a regression.** An outage during the full run failed 15 web lessons
    in a row. Now each task waits for the connection, and a try the outage spoiled is re-run and
    never counted. Results are saved after every task, and a retried lesson keeps its first try for
    diagnosis.
- **Three lessons that passed only on a second try, fixed in code:**
  - Cheapest dates in a month: after a single-date flight search, the agent is told that
    travel_agent's month search checks every start date in one call. It had been doing four
    weekend searches instead.
  - Young-driver fees: after an age-aware car search, looking up one company's fee on other sites is
    refused, since the search already gives the price with a known fee. That detour cost 4-8
    minutes. A company the user named can still be looked up.
  - Booked flights: with the travel agent installed, its "stay" search runs first. The first
    deal_search for a car or hotel is turned back once with instructions.
- **Lesson 10: the same thing from more than one source.** Five graded tasks:
  - hotel results from two sites (one site's rates leave out taxes, and the two use different
    rating scales);
  - one hotel at two prices;
  - insurance quotes with a deductible limit and different billing;
  - phone plans with a promo that ends and a prepaid card;
  - an old note against newer posted hours.

  The first run passed 3 of 5. After the fixes below it passed 5 of 5.
- **Same hotel, different prices (`server/sameplace.js`).** When the travel agent and deal_search,
  or Booking.com and Google Hotels, price the same hotel, the agent sees the offers side by side:
  each site's total, its own rating, and the cheapest total. From the ABQ trip, where $131 on
  Super.com lost to $146 on Booking.com.
- **Money back is subtracted.** If the agent's code adds a prepaid card, rebate, credit, cashback or
  sign-up bonus to a cost, it is told to subtract it and run the code again. A phone-plan comparison
  wrote `60 * 24 + 200` for "a $200 prepaid card", which made the cheapest plan look the most
  expensive. In the re-run the agent made the same slip and corrected it after the note.
- **The user's figures win.** A question that already gives the prices to choose between ("one site
  says $146, another $131, which should I book?") is answered from those figures, without searching.
  An agent once searched Booking.com instead, priced a different hotel and called the user's $131
  "outdated".
- **Graders fixed** (they failed good answers): l5-ask-when-unclear now accepts "Could you please
  tell me: 1. ... 2. ..." without a question mark; l7-car-young accepts a note that a cheaper
  company's counter fee isn't confirmed when a confirmed total (such as Turo's, with the fee
  included) is given.
- **Release run:** 79/79 lessons passed on the release code, with no regressions (3 h 17 min). Six
  passed only on the second try: l2-itinerary, l3-organize, l5-ask-when-unclear (a grader issue,
  fixed), l7-car-young (a grader issue, fixed), l9-verify-total and l9-cross-check. The causes of
  the other four are the next version's work.
- **Review queue:** 2 lessons were approved with corrected text (young-driver fees, rental times
  against flight times) and 4 were rejected (a bug described as a rule, a duplicate of an existing
  check, an unproven cause, a vague one).

## 0.22.1 (2026-10-17): fixes from a real trip search

These came from critiquing a real trip search, flights already booked, for a 23-year-old.
- **Young drivers with the travel agent.** The travel agent can't take a driver's age, so its car
  prices leave out young-driver fees: it quoted a Payless car as "$183 all-in". When the driver is
  under 25 (from the request or memory), its result now includes the age-aware search for the same
  rental. The re-run recommended a Turo Corolla at $186 with the fee included.
- **Turo prices by age.** Kayak's Turo prices are for drivers 25+: the same Corolla was $148 there
  and $186 on Turo at 23. They are no longer called fee-included, and Turo's own price for the age
  competes for "cheapest with a known fee".
- **Links as you see them.** A retyped link with a slip is replaced by the tool's exact one, and a
  "[Super.com](link)" placeholder becomes text pointing to the travel agent's booking-links page.
- **Fewer pointless checks.** A per-night or per-person share of a known total ($131 for 3 nights
  is about $44) isn't sent back for proof.
- **Car search arguments.** deal_search car accepts "from" as the pick-up place, since agents carry
  it over from flight searches.
- **New lesson:** l9-young-booked, a 22-year-old with booked flights. It passed.
- **Still to improve:** the re-run dropped a cheaper price for the same hotel ($131 on Super.com vs
  $146 on Booking.com) and took 12 minutes.

## 0.22.0 (2026-10-16): lesson 9 — travel deals with every tool, and smarter tool choice

- **Travel deals with every tool (lesson 9).** Each tool now has a job in the travel playbook:
  - the quick search for a first look;
  - your travel agent tool for "cheapest for sure";
  - the browser for booking-page totals, airline or hotel sites, and suspicious prices.

  Never past the payment page.
- **Second sources in the quick search.** deal_search now reads two sites at once:
  - Cars: Kayak and Turo. Turo's totals include its young-driver fee when the age is given (the same
    car was $103 at 30 and $183 at 22).
  - Hotels: Booking.com and Google Hotels, which includes hotels' own sites.
  - If one site fails, the other's results still come back.
- **Too good to be true.** Car prices far below average are marked UNUSUALLY LOW (Kayak showed $23
  for 3 days in Orlando, "87% cheaper than average"). The cheapest normal-priced option is named
  too.
- **Measured site knowledge.** What agents are told about each travel site follows its last measured
  result, not what was true when it was written.
  - Every search records whether its site worked, and a weekly site check runs before the
    self-test.
  - Broken sites drop out, and sites that start working again come back, with a phone notification
    either way.
  - The first check corrected two outdated notes: Turo works now, and Southwest fares show on
    Google Flights.
- **Learning new sites.** Travel results pages agents find on unknown sites become URL templates for
  review. Once approved, they ship to everyone in `knowledge/site-recipes.json`.
- **Price history.** Each search compares today's price with earlier checks of the same search, and
  with other dates on the route. It is kept on this PC only.
- **New tools:**
  - `money`: loan, savings, bill split, percent change, currency;
  - `places`: nearby businesses from OpenStreetMap;
  - `units`: exact conversions and cooking grams;
  - `lookup`: Wikipedia, dictionary, NHTSA recalls and VIN, FDA drug labels;
  - `dates` gains holidays and the time in any city.
- **Tool choice without the model:**
  - a per-task shortlist (about 21 of 53 tools);
  - `more_tools` to get the rest;
  - plans name each step's tool;
  - a one-line tip after a call when a dedicated tool does the job better.
- **Lesson suite:** 13 new graded tasks (6 travel, 7 tools); dates in travel tasks are always 6-8
  weeks ahead. Results are saved under the task id: run.mjs used to overwrite it with the agent
  id.
- **Shortlist measured.** On 21 varied tasks, the 18 that ran the same code both ways passed 18 of
  18 with the shortlist and 18 of 18 without. With it they took 989 s, without it 1,829 s, so
  agents are about 46% faster. Simple lookups gained the most: weather took 16 s instead of 76 s.
- **Fixed from the full run (61 of 73 passed at first; every failure was fixed or explained):**
  - **Certain mistakes are caught:** "X is cheaper" when the answer's own figures say X costs
    more, and a Total that its listed items don't add up to. A drive-or-fly answer had said flying
    was cheaper at $299 against $72 of gas; a gym answer had $40 + $25 = $90. If the mistake is
    still there after two fixes, an "Agent Studio check" line under the answer says so. No false
    flags on about 200 past answers.
  - **Research limit:** after deal_search, travel_agent or job_search, failed page reads count too.
    A note comes at 5 pages, and from 8 on, web reads are refused with "answer now". Agents had
    spent 11-13 minutes on 15-29 extra pages.
  - **Made-up links** with placeholder ids are refused.
  - **Test runs never touch your email:** drafts and sends are intercepted, after a lesson saved a
    real Gmail draft. Drafted messages are always shown in the answer.
  - **No false site blocks:** a nearly empty page means "use the browser", not a bot wall. It had
    marked google.com, github.com and 7 others blocked for a day, Google Flights and Hotels
    included.
  - **One call per site at a time,** so a CAPTCHA stops the rest.
  - **Booking.com's new score format** is read: most hotel ratings had been dropped. Ratings show
    their scale and label (7.7/10, good). `min_rating` filters by score, and the cheapest
    well-rated stay is named.
  - **travel_agent comes first** for booked flights and "cheapest for sure" when it's installed.
    A tip after deal_search covers "make sure" and "already booked". deal_search flight takes
    travelers.
  - **time_in converts a time here** ("8 PM this Friday") to another city exactly, taking the
    day from the request.
  - **Head math is checked** even after some Python ran.
  - **Other fixes:**
    - job_search tells agents not to open its links to check them;
    - places falls back to the name index when the map servers are busy;
    - lookup recalls is the complete record;
    - a plain CSV no longer brings the bank-statement tool;
    - rules-and-fees explains "each additional day".
  - **Graders:** prices with cents, a "Certifications & Achievements" heading, either flight tool,
    and a finished task graded on its last message.

## 0.21.0 (2026-10-16): nothing unchecked goes live

- Lessons agents write after a task are candidates: they aren't used until reviewed. Before this,
  unchecked 9B lessons went straight into use, and some were wrong.
- The user's corrections (a thumbs-down with a note) are kept in their own words and used at once.
  They used to be rewritten by the model, which could change what they meant.
- The improver only puts fixes an exact lesson grader proved live. Fixes the local model merely
  judged better wait in the review queue (`data/review.json`, backed up): a lesson as a candidate, a
  playbook change undone until approved.
- Review: `node scripts/review.mjs` lists the queue and approves (optionally with corrected text) or
  rejects each item, through the running server.
- Audit of all 142 learned lessons:
  - **Approved: 98.**
  - **Deleted: 43.**
    - Wrong: a made-up $99 young-driver fee; "use cached files" from the night the internet was down.
    - Unsafe: guiding the user through credential fields.
    - Outdated: about 20 job-board workarounds that job_search replaced, and Turo fee research.
    - Duplicates or garbled ones.
  - The improver's one kept change (a USAA playbook) was checked and kept.

## 0.20.0 (2026-10-16): lesson 8 — other people's lives

- Lesson 8 in the suite, for situations other users have:
  - **Other countries:** a German invoice with 19% VAT, a UK bank statement, an American recipe in
    metric, a Japan budget at today's exchange rate.
  - **Students:** a GPA.
  - **Families:** splitting chores fairly between 3 kids.
  - **Accessibility:** a legal paragraph rewritten for a 6th grader.
  - **Small businesses:** a bakery's monthly loss and break-even point.

  6/8 on the first run; 8/8 after the fixes. The suite now has 60 lessons.
- Statements with day/month dates (UK, Europe) are read correctly. Agent Studio had read 03/04/2026
  as March 4, so April's spending was wrong. Each file's date order is decided once: day-first when a
  date's first number is over 12, or when the statement is in pounds or euros.
- Amounts are shown in the statement's own currency (£, €), and £ and € signs are read like $.
- The recipe lesson's grader reads the answer's own butter line (it had picked up a reference line).

## 0.19.0 (2026-10-16): general and personal knowledge, a portable suite, and a backup

- **General vs personal** (`server/scope.js`):
  - Knowledge that names the user's accounts, places or people, or holds contact details, account
    numbers or an address, is personal. Personal names come from the memory notes (mid-sentence
    names such as "State Farm"), and named banks and insurers count too.
  - Every lesson is marked general or personal; existing ones were marked on first load (127 general,
    15 personal).
  - Curated general lessons ship in `knowledge/lessons.json` (18, rewritten from the most-used ones)
    and are offered after the user's own lessons. Four outdated lessons that contradicted newer
    tools were retired.
  - Playbooks: general ones in `playbooks/`, personal ones in `data/playbooks/`; a personal one with
    the same name wins. The USAA playbook moved to `data/playbooks/`, and examples taken from the
    user's own trip and résumé were replaced with neutral ones.
  - The improver writes personal playbooks, and personal additions to a shipped playbook, to
    `data/playbooks/`.
- **Portable lesson suite:**
  - Lessons that need a tool the PC doesn't have are skipped, not failed.
  - The time-zone lesson is graded from the PC's own time zone, and the PC-specs lesson accepts
    Windows, Mac or Linux and any graphics card.
  - The itinerary lesson uses a made-up Denver trip instead of a real person's flights.
- **Backup:** the private repo also keeps what Agent Studio has learned (`data/lessons.json`,
  `data/playbooks/`, `data/improvements.json`, `data/facts.json`, `data/selftest.json`).
  Sign-ins, sessions, the email connection, push keys, transactions and records stay off GitHub.

## 0.18.1 (2026-10-16): longer practice runs

- Improver practice runs get 25 minutes instead of 12: long real tasks (deal hunts, research) never
  finished in time, so their fixes could never be checked.

## 0.18.0 (2026-10-16): learns on its own, on this PC

Agent Studio now keeps improving with no cloud model and no one involved.
- Lessons that fail the weekly self-test become the improver's first cases. A fix is checked by that
  lesson's own grader and kept only if the lesson then passes.
- Regression gate: before any fix is kept, the lessons it could affect and four core lessons are
  re-run. If one that passed last week now fails, the fix is undone.
- A reply saying the answer was wrong ("that's wrong", "not what I asked", "try again") counts as a
  failure, first in line.
- Playbooks are only ever added to, never replaced: a test run had replaced the whole travel-deals
  playbook (and its When: line) with a narrow note; its own regression check then tested the wrong
  lessons. Changed playbooks are now checked against the lessons their original When: phrases load for,
  and new playbooks must have a When: line.
- Tested end to end twice with a fake failed lesson: the fix was written, the lesson passed, the
  related lessons were re-run, and the change was kept. Two long real tasks didn't finish their
  practice runs, so nothing was kept for them.
- Test runner results include each lesson's checks, so the improver knows what failed.

## 0.17.0 (2026-10-16): lesson 7 — trip deals, and lessons that hold up over time

- **Weekly self-test** (`server/selftest.js`): the graded lesson suite runs by itself on Sundays from
  4 AM when nothing else is running. A lesson that passed last week and fails now is a regression,
  and the phone is told which. History is in `data/selftest.json`, answers in `data/eval/`, and test
  agents are removed afterwards.
- **Travel agent compatibility check:** each new travel agent release's options are checked once
  against the options Agent Studio sends. Unsupported options are left out with a note instead of
  failing every search. Results are in `data/travel-compat.json`.
- **travel_agent tool:**
  - New options: flexible dates (`month` + `nights` for flights), `flex_days`, `weekends`,
    `max_price`, trip `budget`/`nonstop`/guests, and `deals` nights.
  - A `trip` with no destination is treated as "where can I go".
  - The travel agent's own "anywhere" plan isn't run: it took 30 minutes even in quick mode and
    paired a Fort Lauderdale trip with a Springfield hotel (a bug for the travel agent project).
    Agents compare a few destinations with deal_search for the same dates instead.
- **travel-deals playbook**, loaded automatically for flights, hotels, cars and trips. When a request
  matches several playbooks, the one with the most matching phrases wins.
- **Under-25 rentals:** after a car search, more web searches about young-driver fees get a short
  reply instead of results. One agent had spent 8 minutes and 23 lookups on them.
- **Lesson 7** in the suite (a fixed-date flight for 2, the cheapest dates in a month, a car for a
  22-year-old, a hotel and car around booked flights, cheap destinations): 5/5 on the first run but
  with weak answers. After stricter grading and the fixes above, 5/5 with good answers.
- **Tested on the user's own Albuquerque trip:** dates, flight times and age came from memory, and
  the answer was the $148 Turo car plus a $137 hotel ($285) in 3 minutes.
- Test runner: each task can have its own time limit; it records tool arguments; the weekly run
  removes failed test agents too.

## 0.16.1 (2026-10-16): résumé facts copied, never upgraded

- A private run on a real résumé found 8 fitting live postings, but its profile upgraded the
  current title, called competitions certifications, and treated an expected M.S. as held. The
  job-search playbook now says titles are copied exactly, only certifications are certifications, and
  "expected" degrees are in progress. New suite task l6-profile (a made-up résumé with those traps): passes.

## 0.16.0 (2026-10-16): lesson 6 — job search for anyone

- `job_search` covers any field: Himalayas (remote jobs in every field, US), employers' hiring sites
  found by web search (Workday, iCIMS, Lever, Greenhouse; closed postings dropped by opening each
  link), plus the earlier feeds and tech boards. New `mid` level (2-5 years: II roles allowed) and
  `posted_within_days` for job alerts. Titles naming another country are no longer listed as US remote.
- `job-search` playbook (loaded automatically): résumé → level from the dates → fitting titles →
  job_search → open each link → table with why each fits; tailoring and cover letters use only the
  résumé's facts; alerts are one schedule task, not scripts.
- Lesson 6 in the suite (made-up résumés: entry IT, a nurse; tailoring to a posting, salary,
  interview prep, an application tracker, a daily job alert): 3/7 on the first run, 7/7 after the
  fixes. Graders check that no link is dead.
- Test runs report a saved reminder or record as done (worded as "not saved", it made an agent build
  a Windows scheduled task itself).

## 0.15.0 (2026-10-16): lesson 5 — planning and paperwork, 10/10 first try

- Lesson 5 added to the suite (free slot in a calendar, a budget spreadsheet with formulas, a rent
  increase, choosing an apartment under constraints, a complaint email under 120 words, the IRS
  mileage rate with its source, adding sales tax to a workbook, finding an appointment in notes,
  and asking instead of guessing on an unclear request): all 10 passed on the first run, so the
  earlier lessons carried over.
- Logic mistakes (an itinerary running backwards, a backwards verdict, wrong date math) get a second
  send-back of their own; the trip itinerary passed with it.
- Test runner: email sends are never approved in a test, whatever the task says.

## 0.14.0 (2026-10-16): lesson 4, and the lessons stick

- **Lesson suite** (`node scripts/eval/run.mjs --set lessons`): all 30 graded tasks from lessons
  1-4 run automatically, each with an exact grader, so a fix that stops working shows up as a FAIL.
  Full runs: 24/30 at the start of lesson 4, 27/30 after its fixes, and the misses since fixed
  apart from the trip itinerary (passes about half the time). README: Benchmark → Lessons.
- Lesson 4 (gym cancellation, a return policy, PTO from a handbook, two store deals, messy expenses,
  a short text, finding dentists):
  - `dates` tool (`server/datetools.js`): add/subtract days or months, full months between two
    dates, next due dates and billing dates. Hand-written date loops had skipped a month, counted
    February-December as 10 months, and billed a gym member for months already paid.
  - Rules playbook (fees, notice periods, cancellations, returns, insurance, PTO), loaded
    automatically: triggers worded exactly ("after the 5th" = the 6th is the first late day), only
    future charges for "from now on", no rounding the rules don't do.
  - Spending totals in an answer must match Agent Studio's categorization of the statement file,
    including for files named without a full path ("in your workspace").
  - Backwards verdicts are caught ("cheaper to fly by $249 ($321 vs $72)"), and agents compare
    only the costs the user gave (one priced driving time at $20 an hour).
  - The self-check sees calculation output up to 2,000 characters and documents up to 1,500 (cut
    short, it had made an agent remove a correct "CompTIA A+" and "fix" correct totals into wrong ones).
- Test runner: records the tools each agent used and its notices; tasks can deny approvals.

## 0.13.0 (2026-10-16): lesson 3 — more everyday tasks, and teaching the 9B to compute

Bigger models were researched and tested: on this PC (8 GB GPU, 32 GB RAM) the 35B models leave
too little memory (the comparison was stopped for low RAM), so the 9B stays and keeps learning.
Lesson 3, ten new kinds of tasks (organize a folder, find duplicates, scale a recipe, a car loan, a
cover letter from a resume, an ER bill under a health plan, drive or fly, a time zone, contacts to
CSV, bill due dates): 8 right the first time; the other 2 right after the fixes. The cover letter
used only facts from the resume.
- Worked-out amounts and dates: when a request asks for a total, a deadline or a fee and the answer
  has amounts or dates no source states, and the agent didn't calculate, it is asked to compute them
  with run_python (a lease's notice date went from May 31 to the correct June 1).
- `directions` tool (`server/directions.js`, OpenStreetMap routing): real driving miles and time.
  A drive-or-fly answer had guessed ~1,400 miles for Springfield-Atlanta and the wrong verdict; now
  647 miles, $72 of gas, driving cheaper. The trip playbook uses it to spot day trips.
- The user's time zone is in every prompt (an agent had put Springfield in Eastern time).
- Itinerary check: a hotel check-in after the arrival day is sent back (airport check-in isn't).
- Answers that open by re-checking sources ("Looking back at the Hulu help page…") start at the
  corrected summary.

## 0.12.0 (2026-10-16): lesson 2 — harder, multi-step tasks

Ten harder tasks (a bank export, receipts, a lease, prices per ounce, minimum wage, PC specs, booking
a table, streaming prices, a spending chart, a trip itinerary), graded against known answers, fixed
and re-run up to four times. Round 1: 4 right. After the fixes: 8 right, the chart right apart from a
gas station sold as food, and the itinerary better but still not reliable for a 9B model.
- Bookings and purchases: a click on "Complete reservation", "Place order", "Pay", "Book now",
  "Checkout" and the like always asks the user, even with auto-approve (an agent had clicked through
  OpenTable's booking form on its own, for the wrong time). Agents stop at the final page and ask.
- The travel agent's `plan` command works: its destination was never passed, so every plan failed.
- Statement files: transactions summary/search/recurring take `path` to analyze one file without
  importing it, and a spending question naming a file gets its categorized totals up front. Rent paid
  by Zelle counts as rent, gyms as subscriptions, many restaurant chains as dining, and two months
  of a known subscription are enough to list it.
- Agents know the PC's processor, graphics card and RAM (they had guessed the GPU from startup apps).
- Playbooks can say `When:` requests they're for; a matching request gets the whole playbook. New
  trip-itinerary playbook (flight buffers, places really in the city, opening hours, timing checked
  in Python). The daily briefing uses the weather tool.
- Itineraries are checked: times within a day must go forward, and one hotel stay has one check-out.
- Test runs (workspaces/eval) never change the user's transactions, records, reminders or price
  watches (a lesson had left a real reminder).
- The self-check finds "$15,080" in "$15,080.00"; the fact check counts the computer description;
  answer lead-ins are removed even after long first sentences.

## 0.11.0 (2026-10-16): lesson 1 — twelve everyday tasks, graded

Twelve everyday tasks (math, the PC's files, weather, a spreadsheet, an email draft, conversions, a
Word document, news with sources, memory, a reminder, store prices, bills) were run through fresh
agents and every answer checked by hand. 6 were right, 6 had a fault; after these fixes the failed
ones were re-run and all passed.
- `weather` tool (`server/weather.js`, Open-Meteo, no key): exact forecasts. An agent had read a
  text-art chart and said 87°F and 46% rain for a 69°F day with 3%.
- Office files: write_file to a .docx/.xlsx builds the real document (a meal plan was saved as
  markdown named .docx, which Word can't open); .pptx/.pdf are refused with how to make them; read_file
  reads documents as text.
- Final answers are cleaned: leaked reasoning ("… </think>") and revision lead-ins ("Now I have the
  correct information. Let me update…") are removed, and revisions are asked for the answer only.
- Date math is checked: "about 13 months from now" for a date 3 months away is sent back with the
  right span.
- Agents trust current sources over their own memory for things that change (one "corrected" a
  current source about who runs NASA).

## 0.10.2 (2026-10-16): lessons from the overnight deal hunt

The Travel agent searched car and hotel deals from 8 PM to 6 AM. Rounds every hour went well until
the PC's internet dropped (about 2:45-5:58 AM); its final answer then got worse than the one it had.
- Internet outages are recognized (`server/netcheck.js`): before a tool that needs the internet runs,
  Agent Studio checks the connection. Long-running work waits until it's back; other tasks wait up to
  3 minutes, then the agent is told plainly the internet is down (not "the site failed"), so it
  doesn't dig through old cache files for a substitute.
- `wait` counted work time twice and told the agent "0 minutes left" with hours to go.
- The self-check now sees the source lines behind each value in the answer, from every result of the
  task, and the agent's progress notes: it had rejected "Turo $148 includes the under-25 fee",
  which a result said hours earlier, and the agent's re-checks while offline made the answer worse.
- A final answer that only announces a next step ("Let me also get the hotel fresh:") is asked for
  again with the tools removed.

## 0.10.1 (2026-10-15): right car times from the travel agent

- Found watching an overnight deal hunt: `stay --arrive/--leave` take flight times (the car is priced
  from 1 hour after landing to 2 hours before take-off), but agents passed car times, so a 5 PM-6 AM
  rental was priced as 6 PM-4 AM. New `flight_lands` / `flight_leaves` fields; car times are converted.
- The same travel agent search within 15 minutes returns the last result instead of driving the
  browsers again (it ran an identical search twice in two minutes).

## 0.10.0 (2026-10-15): work that keeps checking over time

- `wait` tool for agents with a work budget (goal mode): pause 1-60 minutes without using the model
  or GPU, then check again ("keep looking for better prices all night"). Never waits past the budget.
  After each wait, the agent may be asked "continue or done?" again, so it isn't stopped after two rounds.
- Goal mode's "continue?" question tells the agent to wait and re-check when asked to watch something.

## 0.9.1 (2026-10-15): fewer false alarms and dead ends

- Fact check: half of its send-backs were false alarms. It now accepts values converted from a
  source ("1.3 GB" for 1300 MB, "$70k" for $70,000, "$52K/yr" for $25/hr), sums the answer shows
  with source operands ("1018 + 404 + 315 = 1737"), and percentages read from table columns without
  a % sign ("52%" for CPU 52.73). Invented values, wrong sums and fake links are still caught.
- An empty reply from the model is asked again once instead of ending the task with no answer.
- Commands wrapped in `powershell -Command "..."` run as the inner command: the extra shell erased
  every `$_` and `$variable` in them, so they failed.

## 0.9.0 (2026-10-15): fixes from analyzing every saved task

Analysis of all 69 tasks in 21 agents: median 5 minutes, slowest tenth over 34 minutes; job hunts
20-40 minutes with bot-blocked job boards; one task waited 90 minutes on four page reads; 7 browser
actions failed because the user was in control.
- `job_search`: real postings with direct application links from job feeds and company career boards
  (Greenhouse, Lever), entry-level and US-remote filters. An agent's job search went from 20-40
  minutes to 49 seconds.
- Time limits on tool calls (page reads, browser actions, searches, email, downloads).
- Agent browser actions wait for the user to finish Take control instead of failing.
- Improver: a practice run that times out gets one retry later; log entries keep their task.

## 0.8.0 (2026-10-13): agents improve themselves (knowledge only)

- Nightly (3 AM, when idle) or on "Improve now": tasks that went wrong get a proposed lesson or
  playbook, tested by re-running the task as a sandboxed practice run and kept only if a judge finds
  the new answer better. Undo in Memory & playbooks. Agent Studio's code is never changed.
- Practice runs (sandbox agents) can't affect the user: no email, records, memory, schedules,
  sign-ins, commands or approvals, and an isolated browser.

## 0.7.0 (2026-10-13): memory as notes (Obsidian-compatible)

- Memory is a folder of Markdown notes, one per topic, usable as an Obsidian vault; Settings → Memory
  folder (here: Google Drive). The old memory file is split into notes automatically.
- Each task gets About me, pinned notes, and only the notes it's about plus their [[links]], instead
  of all of memory. Agents file facts by topic (`remember`) and search notes (`recall`).
- Memory & playbooks: pick, add and delete notes.

## 0.6.0 (2026-10-12): the shared Agent profile

- Settings → Agent browser: one dedicated browser profile shared by all agents (Brave if installed,
  else Chromium), separate from your own; sign in once, every agent can use it; sign-ins persist; no
  saved passwords or cards; Sign out wipes it. "Separate per agent" keeps the old behavior.
- Cold Turkey support: its extension is loaded into the Agent profile (copied from your browser, same
  ID) and no extension-disabling options are used, so Cold Turkey doesn't close the browser.
- Settings → Show Agent browser / Hide: bring the off-screen window on screen (Cold Turkey's one-time
  consent, or signing in at the PC).
- A page load aborted by a new profile's first start is retried once.

## 0.5.3 (2026-10-12): no push error on every page load

- Turning notifications on automatically fails silently; clicking Notifications explains the
  problem, with the fix for Brave (its push service is off by default).

## 0.5.2 (2026-10-12): travel agent version checked only at launch

- No periodic checks: the newest travel agent release is looked up each time it's about to run;
  whether it's installed is remembered for 10 minutes.

## 0.5.1 (2026-10-12): always the newest travel agent

- The travel agent's newest release is used automatically (numeric version order, re-checked every
  minute, no restart); a release still being built is skipped until it's finished.

## 0.5.0 (2026-10-12): your travel agent

- Agents can run the user's travel-browser-agent (`travel_agent` tool) when, and only when, it's
  installed: the newest built `travel-agent.exe` in its `dist` folder, from its own folder, no shell,
  one run at a time. Plain fields (command, from, to, dates, times, travelers...) are turned into its
  command line; dates and times as people write them. Car, flight and trip searches run hidden.
  Commands that change its saved jobs are refused. Tested: an agent priced an ABQ rental car for
  exact times through it on the first call.
- Runaway replies can't break a task: replies are capped at 8,192 tokens, and broken tool calls over
  2,000 characters are cut before they're kept (a looping reply once filled the whole context).

## 0.4.2 (2026-10-12): light mode

- Light theme by default on every device (before, each device followed its own system setting, so
  the PC was dark and the phone light). Settings → Theme: Light, Dark or Match my device, saved per
  device; the login page follows it too.

## 0.4.1 (2026-10-12): tidier, and email only when you ask

- The inbox watcher is off by default: agents read mail only when you ask. Turn it on in
  Settings → Email if you want automatic checks.
- Email, Notifications, Change password and Sign out moved into one **⚙ Settings** menu in the
  sidebar (they were crammed into one row).
- The page now loads its stylesheet and script by version, so a cached old stylesheet can't show
  through (it made Take control's hidden typing box visible).

## 0.4.0 (2026-10-12): always reading your email, safely

- Inbox watcher: new mail checked every 5 minutes, with no agent running; bills, renewals and
  appointments go to records, urgent mail (due within 3 days, security, failed payments, deliveries
  today) is pushed to your phone. The model reading mail has no tools, and links and long numbers are
  stripped from alerts. On/off and recent results in the Email dialog.
- Email is read read-only: nothing is marked read, moved or deleted.

## 0.3.2 (2026-10-12): Take control works like a real browser

- The page streams live while you're in control (only when it changes, ~6 frames a second at most).
- Click and type directly on the page, with Backspace, Delete, Enter, Tab, arrows, Home/End, Ctrl+A
  and paste; wheel and swipe scrolling; double-click; back, forward and reload. Tapping the page on a
  phone brings up the keyboard. Keystrokes stay encrypted and arrive in order.
- Tested against a local sign-in page: typed character by character with a typo fixed by Backspace,
  Tab and Enter; the site received the exact username and password; streaming stops at Done.

## 0.3.1 (2026-10-12): logins stay private

- Agent commands and Python code that touch Agent Studio's data folder (by any path, wildcards
  included), your browsers' saved logins and cookies, or Windows Credential Manager always ask first,
  even with auto-approve.
- No agent screenshots of username-only sign-in steps or code prompts, not just password pages.
- **Sign out** in the Browser panel deletes every site sign-in that agent's browser saved.
- **Take control** sits on its own row so it's always visible (a long address hid it on phones),
  and **Open address** in its control bar works even when no page is open.
- README: the model can't reach the internet (loopback only; Windows Firewall rule for
  llama-server), and the VPS firewall must allow WireGuard from any address.

## 0.3.0 (2026-10-12): runs your life without being asked

- **Schedules** (`schedule` tool, `server/schedules.js`): reminders ("remind me Friday at 5pm to
  call the dentist") and recurring tasks ("every weekday at 7am give me a briefing"). Times are parsed
  from the user's words in code ("weekdays at 8:30", "monthly on the 1st", "every year on June 5",
  "on 2027-01-22 at 08:20", "in 2 hours", "every 6 hours"). A task runs in its own agent, fresh each
  time, and its result is sent to the user. Missed while the PC was off: reminders still fire within a
  day, tasks run once within 12 hours. Listed and deletable under Memory & playbooks.
- **Notifications with the app closed** (Web Push, `server/push.js`, `public/sw.js`): reminders,
  questions, sign-in requests, approvals, finished or failed tasks and price drops reach a phone or
  desktop even when Agent Studio isn't open. Messages are encrypted for the device (the push service
  can't read them). "Notifications" in the sidebar turns them on per device and sends a test.
- **Onboarding for anyone**: the `get-started` playbook ("Set me up") learns about a new user, saves
  their bills and dates to records, explains email and statements, and offers a daily briefing.
- **Daily briefing** playbook: what's due, important email, price drops, weather and the user's
  topics, short enough for a phone.
- Starter examples are now everyday life tasks; examples in agent instructions no longer point at one
  person's city, bank or folders.

## 0.2.0 (2026-10-09): accounts, money and mail

- Real Chrome for sites that block automated browsers, per-site browser memory, downloads.
- Take control: the user clicks and types on the agent's page (encrypted typing, hidden values);
  `request_sign_in` opens a site's sign-in page and posts a "Sign in now" card.
- Lighter on the PC: no memory-mapped model, capped prompt cache, idle browsers and model unloaded,
  memory watchdog, search cache on disk.
- Remote access: Cloudflare Access sign-in, self-healing WireGuard tunnel (setup-specific).
- Smarter answers: exact dates and times, "About me" memory, checked facts with sources, fact check
  and self-check guard rails, short answers, no retrying failed pages.
- `deal_search` (cars with under-25 fees, flights, hotels) and `watch_price` alerts; `pc_health`.
- **Records** of bills, subscriptions, policies, renewals, warranties and dates, with due dates
  computed in code; **transactions** imported from bank statements (CSV/OFX/QFX) and bank exports for
  spending and subscription questions without a new sign-in; **email** (search, read, attachments,
  drafts; sending always asks).
- Pages reload themselves after an update; sign-in cards survive restarts.

## 0.1.0 (2026-10-09): first version

- Local agents on llama.cpp (Vulkan) with roles, tools for files, commands, Python, web search and
  reading, an interactive browser, documents, Windows apps, helper agents, playbooks, memory, lessons,
  long-running tasks with compaction and resume, approvals, and a phone-friendly web UI.
