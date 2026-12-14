# Ruvo — instructions for coding agents

Read `CLAUDE.md` (canonical project rules) and `docs/architecture.md` (codebase map and safety boundaries) before making changes. Ruvo is a local-first AI agent app (`server/`, `public/`, llama.cpp + local GGUF models) designed to handle tasks locally, improve over time, and never regress. Keep contributions focused on Ruvo.

## Repository layout

- `server/` — Node.js HTTP/WebSocket server (`server/index.js`), agent loop (`server/agent.js`), tools (`server/tools.js`, `server/tools/*.js`), local/cloud model adapters, and safety/verification modules. Any new `server/*.js` module must be documented in `docs/architecture.md` (`architecture-test` checks it).
- `public/` — Browser UI (`index.html`, `app.js`, `login.html`, `experts.html`, `style.css`).
- `scripts/` — CLI entrypoints (`tool.mjs`, `ask.mjs`, `release.mjs`, `setup-engine.mjs`), offline unit tests (`scripts/*-test.mjs`), and evaluation/maintenance runners (`scripts/eval/`).
- `playbooks/` & `knowledge/` — Agent playbooks and shipped knowledge.
- `data/` — Local runtime state, credentials, and logs (gitignored; never commit personal data).

## Essential commands

- `npm start` — Start Ruvo locally.
- `npm run setup` — Interactive setup for the browser, llama.cpp engine, and starter model.
- `node scripts/eval/unit.mjs` — Run the full offline unit test suite (run before committing).
- `node scripts/codebase-test.mjs` — Verify no unused scripts or stray top-level files exist.
- `node scripts/architecture-test.mjs` — Verify `docs/architecture.md` lists all `server/` modules.
- `node scripts/eval/mutate.mjs --only <file>.js` — Mutation-test a module (`server/` must not be edited while it runs).
- `node scripts/tool.mjs <tool> '<json>'` (`--list`) — Run a Ruvo tool directly instead of writing throwaway scripts.
- `node scripts/ask.mjs "task"` — Hand a real task to a Ruvo agent (run one at a time).

## Engineering rules

- **One unified tool:** Every file must be wired into Ruvo (`server/tools.js` or `server/maintenance.js`), never standalone one-off scripts or stray root files.
- **Prove every fix with tests:** Add offline tests in `scripts/*-test.mjs` verified against `mutate.mjs`, and graded lessons in `scripts/eval/lesson-tasks.mjs` for agent behavior. Never use today's date in tests (pass a fixed `now`), derive expected outputs independently rather than copying code output, and never judge test runs through `| tail` (check the exit code or `"all checks passed"` directly).
- **Never regress or bypass gates:** Releases require `node scripts/eval/guard.mjs` to pass every taught lesson. Never set `SKIP_LESSON_GUARD` without owner approval, and never hand-edit `scripts/eval/taught.json`. Keep `COVERED` complete in `scripts/eval/replay.mjs` and rerun `node scripts/answer-checks-test.mjs --update` only after intended answer-check changes.
- **Check live state before restarting or releasing:** Inspect `data/autopilot.json` (`phase` not `testing`) and active lesson runs (`data/eval/`) first. Never commit personal documents or private details.

## Safety & privacy boundaries

- **Never read or print credentials or private stores:** `data/auth.json`, `data/sessions.json`, `data/email.json`, `data/push.json`, `data/initial-password.txt`, `data/chatgpt-auth.dat`, `data/cloud-keys.dat`, `data/browser-state/**`, `data/agent-profile/**`, or browser credential stores. Do not wipe `data/agent-profile` or touch the owner's browser profiles.
- **Local-first by default:** Cloud providers go only through `server/cloud.js` when enabled and explicitly consented in `data/cloud-consent.json`. Never default to cloud, widen consent, touch API keys/ChatGPT OAuth (`server/chatgpt.js`), or weaken `chatgpt-signin-test`.
- **Finances & MCP:** Financial transactions (`server/finance.js`) are local-model-only; never weaken `finance-test` or `scripts/mcp-test.mjs`. MCP servers/clients stay off by default and only `EXPOSABLE` public tools may be exposed.
- **Safe execution:** Tests and `ask.mjs` runs never send email, book, pay, or solve CAPTCHAs. Ask before creating scheduled tasks. Backups go only to the explicit `settings.backupDir`. Never rewrite git history (`git reset --hard`, force-push) or remove `data/` files without owner approval.
