# Ruvo architecture

A map for people and AI coding agents. Read this first, then open only the files you need. Each `server/*.js`
file starts with a comment saying what it does and why; this page is the index. `scripts/architecture-test.mjs`
fails when a server file is missing from this page, so keep it current.

## How a task runs

1. **Browser UI** (`public/app.js`, `index.html`) sends a message over a WebSocket.
2. **Server** (`server/index.js`) checks the sign-in (`auth.js`, `cfaccess.js` for remote use), then hands the
   message to that chat's agent. It listens on 127.0.0.1 only.
3. **Agent loop** (`server/agent.js`, class `Agent`):
   - builds the prompt (`agentprompt.js`): role (`roles.js`), this PC (`environment.js`), memory and playbooks
     (`knowledge.js`, `memory.js`), lessons (`lessons.js`), facts (`facts.js`), past tasks (`pasttasks.js`);
   - picks a short tool list (`toolpicker.js`), then calls the model (`llm.js`, which goes to `llamacpp.js` locally
     or to `cloud.js`, `chatgpt.js` or `anthropic.js` in the cloud);
   - keeps history under budget: old tool results shrink, old turns become notes (`modeltext.js`, `CLOUD_CTX`);
   - runs each tool call (`tools.js` and `tools/*.js`), asking for approval when needed (approvals live in the
     tool's `approval()`, plus `injectionguard.js`, `safety.js` and `claims.js` for actions that can't be undone);
   - before finishing, checks the answer: every value needs a source (`factcheck.js`, `grounding.js`), plus the
     answer checks (`answerchecks.js`, pure functions) and an expert review (`expertcheck.js`). Any failure sends
     the agent back to work with a note.
4. Every step goes to the task's **trace** (`trace.js`, `data/traces/`) and the **event log** (`log.js`).
5. After the task: lessons (`lessons.js`), past-task record (`pasttasks.js`), and nightly self-improvement
   (`improver.js`).

## Server files

**Core:** `index.js` (HTTP + WebSocket handlers), `agent.js` (agent loop), `agentprompt.js` (system prompt),
`modeltext.js` (cleaning model output), `tools.js` (tool registry and guards), `tools/*.js` (tool definitions by
area: `browser`, `commands`, `control`, `desktop`, `everyday`, `files`, `jobs`, `personal`, `travel`, `web`),
`toolpicker.js`, `argaliases.js` (near-miss argument names), `roles.js`, `environment.js`, `codehash.js`,
`resume.js` (restarting interrupted tasks), `startupcheck.js`, `log.js`, `trace.js`, `timesplit.js`, `savefile.js`, `localday.js` (today where the user is, not in London), `pageday.js` (a page's rows for the day asked about)
(replacing a data file when another program briefly has it open; changing settings.json without wiping it).

**Models:** `llm.js` (engine-neutral), `llamacpp.js`, `ollama.js`, `gguf.js`, `gpumem.js`, `gaming.js`,
`experts.js`, `expertimatrix.js`, `cloud.js`, `chatgpt.js`, `anthropic.js`, `keystore.js` (encrypted keys),
`billing.js` (Free/Plan/Paid evidence), `cost.js`, `modelpick.js` (the local model used when none is named).

**Answer quality:** `factcheck.js`, `grounding.js`, `ownmath.js` (sums Ruvo proves itself), `claimsources.js` (what the sources say about a doubted value), `answerchecks.js`, `expertcheck.js`, `offerchecks.js`,
`requestcheck.js`, `sources.js`, `provenance.js`, `toolstatus.js`, `jobstatus.js`, `notfound.js`, `sameplace.js`,
`syntaxcheck.js`.

**Knowledge and learning:** `knowledge.js`, `memory.js`, `lessons.js`, `facts.js`, `pasttasks.js`, `improver.js`,
`scope.js` (general or personal), `recipelearn.js`, `tape.js` (tool tapes), `feedback.js`, `health.js`,
`selftest.js`, `maintenance.js` (Settings → Maintenance jobs, autopilot), `archive.js`.

**Web and browser:** `browser.js` (Playwright, stealth), `aerolith.js`, `search.js`, `deepresearch.js` (two-stage deep research + scratchpad), `webcache.js` (SQLite FTS5 web cache), `sites.js` (site recipes),
`sitecheck.js`, `sitehealth.js`, `netcheck.js`, `lookup.js`, `security.js`, `localnetwork.js`, `readcommands.js`.

**Deals and travel:** `deals.js`, `dealsweep.js`, `stays.js`, `gas.js`, `groceries.js`, `shopping.js`,
`sizescan.js`, `pricehistory.js`, `watches.js`, `resale.js`, `moneyops.js`, `travelagent.js`, `tripfinder.js`, `googlepace.js`, `daytrip.js`, `directions.js`, `places.js`,
`weather.js`, `flightalerts.js`.

**Jobs:** `jobs.js`, `jobboards.js` (company job boards met while hunting, read in full later), `jobhunt.js`, `bigtech.js`, `formfill.js`.

**Personal (private data):** `email.js`, `emailwatch.js`, `subscriptions.js`, `records.js`, `transactions.js`,
`finance.js` (local models only), `schedules.js`, `push.js`, `ownitems.js`, `fileindex.js`,
`fileindex-worker.js`.

**PC and code:** `desktop.js` (Windows apps), `sandboxwindow.js` (isolated web & hidden-desktop preview for Coder), `coderintel.js` (Coder failure triage, import/export guards & symbol map), `codeintel.js` (cross-repo symbol definitions, references & workspace diagnostics), `coderworkspace.js` (shared permission modes, `RUVO.md` init, custom slash commands, `@file` expansion, git/non-git safe checkpoints, trusted `.ruvo/hooks.json` runner & session matching), `worktree.js` (git-worktree isolation for parallel editing delegates), `handoff.js` (checks a helper agent's report before its parent relies on it, and whether a failed one may be tried again), `bestof.js` (Best-of-N parallel worktree solver), `safety.js`, `bgjobs.js`, `customtools.js`, `projectnotes.js`,
`temps.js`, `heat.js` (heat warnings to agents from the heatwatch watcher's state file), `claims.js`, `injectionguard.js`, `mcp.js`, `connectors.js`.

**Exact math:** `datetools.js`, `money.js`, `units.js`, `foreach.js` (for_each: the same job on many files, rows, pages or parts of a long document, one short checked call each), `doctools.js` (office documents).

**Sign-in:** `auth.js`, `cfaccess.js`.

## Data files (`data/`, never committed)

| File | Written by | Notes |
|---|---|---|
| `agents.json`, `agents-archive.jsonl` | `index.js`, `archive.js` | chats and agent state |
| `settings.json` | Settings UI | `AGENT_STUDIO_SETTINGS_FILE` overrides it in tests |
| `logs/events.jsonl` | `log.js` | warnings and errors; tests write to a scratch log |
| `for-each/` | `foreach.js` | what an unfinished for_each run has read so far; deleted when it is done |
| `for-each-tables.json` | `tools/files.js` | where for_each saved its tables, so that a later run doesn't read them as items |
| `traces/` | `trace.js` | one file per task: steps, tools, tokens |
| `ask-runs/` | `scripts/ask.mjs` | tasks given from the command line |
| `lessons.json`, `facts.json`, `improvements.json`, `playbooks/` | learning modules | what agents learned |
| `past-tasks.db` | `pasttasks.js` | SQLite |
| `billing.json`, `cloud-consent.json` | `billing.js`, `cloud.js` | consent changes only in Settings |
| `hook-trust.json`, `checkpoints/` | `coderworkspace.js` | SHA-256 workspace trust for `.ruvo/hooks.json` & non-git file-copy snapshots |
| `feedback.jsonl` / `claude-reviews.jsonl` | owner's 👍/👎 / Claude's reviews | never mix them |
| `autopilot.json`, `selftest.json`, `eval/` | autopilot, self-test, lessons | release state |
| `helper-results.json` | `handoff.js` | how each helper agent did, as Ruvo checked it: model, kind of work, result, seconds |
| **Secret:** `auth.json`, `sessions.json`, `initial-password.txt`, `cloud-keys.dat`, `chatgpt-auth.dat`, `email.json`, `push.json`, `browser-state/`, `agent-profile/`, `transactions.json`, `finance.json` | various | never read, print or back up (see CLAUDE.md) |

## Safety boundaries (and where they are enforced)

- **Cloud models:** off unless turned on; each provider needs the owner's consent → `cloud.js` (`cloudBlock`).
- **Keys:** `keystore.js` (DPAPI on Windows, AES-256-GCM with a keyring or owner-only key file on Linux); agents run without key variables (`agentEnv`); reading keys asks
  (`injectionguard.js`).
- **Finances:** local models only → `finance.js` `financeBlock`, guard in `tools.js`.
- **Desktop control:** asks first on tasks that aren't about the PC → `guardApproval` in `tools.js`.
- **Prompt injection:** `injectionguard.js`. **Commands:** `safety.js` (`highImpactReason` is also offered to Claude Code and
  Codex as a PreToolUse hook: `node scripts/tool.mjs --hook [codex]`, packaged for Claude Code as the `ruvo-guard` plugin in `.claude-plugin/`). **Irreversible steps:** `claims.js`.
- **MCP:** `mcp.js`, off by default; only `EXPOSABLE` tools are served.
- Tests that must never get weaker: injection, chatgpt-signin, mcp, pc-command, keystore, finance.

## Tests and debugging

- `node scripts/eval/unit.mjs` runs every `scripts/*-test.mjs` (no model, no GPU). `lint-test.mjs` finds undefined
  names and use-before-definition without running code. `scripts/eval/mutate.mjs --only <file>.js` plants bugs
  to prove a test catches them.
- Graded lessons (real model): `scripts/eval/lesson-tasks.mjs`, gated by `scripts/eval/guard.mjs`.
- Coder Index (models side by side on the graded Coder tasks): `node scripts/eval/coder-index.mjs --run "m1,m2"`, report in
  `data/eval/coder-index.md` / `.html`.
- To debug a chat: read its trace in `data/traces/`, then `data/logs/events.jsonl`. Rerun a task with
  `node scripts/ask.mjs "task"`, or one tool with `node scripts/tool.mjs <tool> '<json>'`.
- Past root causes worth knowing:
  - A lone half-emoji in a tool result made ChatGPT return 400 (fixed in `llamacpp.js` `toOpenAI`).
  - A `const` used before its line crashed every task (`lint-test` catches this now).
  - A helper defined inside a block was invisible to a handler (`checkBilling`, caught by lint).
