# Ruvo: full guide

> Sections on remote access (Cloudflare, VPS, WireGuard, WSL) describe the author's own setup as a worked example; `example.org` stands for your domain. A fresh install listens on http://localhost:4777 only.

A local, multi-agent workspace. Tell agents what to do; they write and run code, work with files,
search the web, and drive a real (headless) Chromium browser. Optionally, they can look at
screenshots too. Everything runs on your machine.

**How to use it and every tool, with or without the AI:** [docs/using-ruvo.md](using-ruvo.md).

## Run

Windows: double-click `start.bat`. Linux: `./start.sh`. Or on either:

```
npm start            # http://localhost:4777
```

First-time setup on a new machine: `npm install && npm run setup`. This downloads Chromium and the
llama.cpp Vulkan engine. `npm run setup-engine` updates llama.cpp later.

### Getting started (new users)

- **Needs:** Windows 10/11 or Linux (x64 or arm64), Node.js 22.19+, and a GPU with ~8 GB VRAM for the
  default local model (smaller models work on less; with no GPU it runs on the CPU at a smaller context).
  `npm run setup` fetches the matching llama.cpp Vulkan build on both. The desktop-control tools (Windows UI
  automation) and a few PC tools (disk walk, Windows OCR) are Windows-only and are left out on Linux. On
  Linux, saved API keys are AES-256-GCM encrypted with a master key kept in the system keyring
  (`secret-tool`), or in `~/.config/agent-studio/master.key` (owner-only) when there is no keyring.
  Python 3 is needed for `run_python` and Python tools (`python3` on Linux). With no display (a server or an
  SSH session), the agents' browser runs headless. On Linux, `npm run setup` also checks the system libraries the
  engine and the browser load (a minimal Debian or Fedora lacks some) and prints the install command for the distro.
- **Model:** put a GGUF model (for example a Qwen 9B instruct quant) in `models/`, then pick it in
  Settings → Engines and models. See "Engines and models" below.
- **First sign-in:** on first start a random password is written to `data/initial-password.txt`.
  Sign in at http://localhost:4777 and change it in Settings; then delete that file.
- **Private by default:** the server listens on 127.0.0.1 only. Everything you do stays in `data/`
  (never committed). Remote access, cloud models, email, MCP and Finances are all off until you turn
  them on in Settings, and cloud providers get data only after you allow each one.
- **Optional:** Settings → Cloud models (your own API keys, stored encrypted), Sign in with ChatGPT,
  `backupDir` for backups, `publicHosts` + Cloudflare Access for remote use (see "Login and remote access").
- **Run at logon (optional):** on Windows, create a scheduled task that runs `run-forever.ps1`; it restarts
  the server if it stops. On Linux, a systemd user service works the same way (`ExecStart=/path/to/start.sh`,
  `Restart=always`, then `systemctl --user enable --now`). Releases and the autopilot are Windows-only for now.
- Paths, cities and names in tests and comments are examples.
- License: MIT (see `LICENSE`).

## Command line

Two ways to use Ruvo from a terminal, both through its own code (no separate tools):

- `node scripts/eval/autopilot.mjs [--dry]`: continuous releases — tests the newest committed code and releases it (version, tag, push, backup) only if no lesson regressed; the server starts it on its own when the PC is idle (`"autopilot": false` in settings turns that off). State and log: `data/autopilot.json`, `data/autopilot.log`
- `node scripts/eval/intelligence.mjs [--dry]`: measures whether Ruvo is getting smarter (new real tasks solved, lessons learned and kept, tools) and appends a snapshot to `INTELLIGENCE.md`
- `node scripts/ask.mjs "task" [--timeout 15]`: gives a task to a Ruvo agent and prints the answer
  with what it checked (runs are kept in data/ask-runs, newest 50; `--report` sums them up).
- `node scripts/tool.mjs <tool> '<json args>'`: runs one of the agents' tools directly, without the model,
  e.g. `deal_search {"kind":"rental","where":"Rio Rancho, NM","checkin":"2027-01-23","checkout":"2027-01-26"}`
  or `pc_health`; `--list` shows every tool. Tools that need approval are refused (use the app).
- **Ruvo Coder CLI (`npm run coder` / `node scripts/coder-cli.mjs` / `asc`):** Claude Code-style interactive terminal client for the Coder role (talks over WebSocket to the running local server, private/local by default; supports `-p "prompt"`, `-w <dir>`, `-m <model>`, `--auto`, `--no-selfcheck`, and slash commands `/model`, `/auto`, `/think`, `/diff`, `/plan`, `/clear`, `/exit`).

New abilities go into Ruvo as tools (and Settings actions), never as separate scripts:
`scripts/codebase-test.mjs` fails on any file in scripts/ that Ruvo doesn't use.

## Engines and models

**llama.cpp (default):** Ruvo runs `engine/llama.cpp/llama-server.exe` itself. It can run
- any model in your **Ollama library**, reading Ollama's model files directly, and
- any `.gguf` file you put in `models/`. If a matching `mmproj-*.gguf` is next to it, vision is enabled.

**Ollama:** switch in the sidebar if you prefer. If llama.cpp can't load a model, Ruvo
falls back to Ollama automatically.

Recommended model: **Qwen3.5-9B IQ4_XS** (`models/`, from `unsloth/Qwen3.5-9B-GGUF`). It's the
strongest agent model that fits 8 GB, and its hybrid attention stays fast as context grows. IQ4_XS
measured 8% faster than Q4_K_M (42.7 vs 39.6 tok/s) and frees ~0.5 GB, which is what lets the vision
encoder run on the GPU. Q4_K_M is a little more accurate and stays available in the model list.

### Recommended model setup (November 2026): big brain, fast hands

Tested on an 8-core Ryzen 7 3700X (AVX2), 32 GB DDR4-3600 and an 8 GB Radeon RX 6650 XT (Vulkan).
The idea: a small model does the fast work, a frontier-class model does the thinking.

| Role | Model | Why |
|---|---|---|
| **Agent (does the work)** | **Qwen3.5-9B IQ4_XS** on the GPU | Reads prompts at ~600 tok/s and writes at ~40 tok/s at 8K context: tools, browsing and reading pages stay fast. |
| **Planner and reviewer (does the thinking)** | **Qwen3.8-Flash-Next** (125B MoE, 6B active), `UD-IQ1_S` from `unsloth/Qwen3.8-Flash-Next-GGUF`, **pruned to 256 of 512 experts**, plus the self-contained MTP head `MTP/mtp-Qwen3.8-Flash-Next-Q4_K_M.gguf` in the same folder | Near the top of open-weights models on reasoning. Pruned it fits in 32 GB RAM: its 28.8 GB n-gram table is read from disk on demand and the experts (~21 GB) stay in RAM. |

Turn it on with `"reviewModel": "<the big model's name>"` in `data/settings.json`. Then:

- For complex requests (comparisons, totals, budgets, plans, decisions, long multi-part requests) the big
  model writes a short plan first (`expertPlan` in `server/agent.js`); short lookups skip it.
- Before the answer reaches you, the big model reviews it against the request and the evidence (the
  self-check, run before the fact check); if something's wrong, the 9B fixes it with its tools. Denied
  actions are never asked for again. If the big model can't run, the 9B reviews itself as before.
- Cost: about 3 minutes for the plan and 5 for the review, mostly swapping models (one llama-server at a
  time). A disk-space question the 9B alone answered half of came back fully right in 14 minutes.

Running the big model as the agent itself is possible but slow on this hardware (25–40 minutes per web
task: ~60–140 tok/s reading, 5–11 tok/s writing), so it's used for thinking only.

**Pruning (keep lists):** keep a number of experts that is a **multiple of 64**: 224 experts read real
prompts at 31 tok/s against 140 for 256 (a slow GPU path; the random-token benchmark didn't show it).
Per-layer keep lists from REAP saliency are published in
`90-008/Swift-1.5-Qwen3.8-Flash-Next-REAP-Pruned-GGUF` (`phase1_artifacts/keep_maps`); a list blended with
an imatrix of your own Ruvo prompts kept 79% of this PC's expert routing on held-out text against
70% for the generic 256 list. Pruning only slices the expert tensors of parts 1–2 (no re-quantization);
part 3 (the n-gram table) is unchanged and can be hard-linked. A pruning tool isn't bundled yet.

**What Ruvo does by itself for a model bigger than RAM** (`server/llamacpp.js`): finds split
models in subfolders; maps the file instead of copying it; keeps every expert layer in RAM, then fills free
VRAM with expert layers after a warm-up (falling back on any spill into shared GPU memory; the desktop can
hold 2 GB of an 8 GB card); empties the server's working set after loading; turns flash attention on for
`qwen4exp` (its sparse attention needs it on Vulkan: writing 2.0 → 5.4 tok/s at 8K); caps thinking at 512
tokens with reasoning effort low; uses the MTP draft head with its experts in RAM, dropped if it causes a
spill; uses `engine/llama.cpp-big` when present.

**Known limit and the next speed-up:** the official Vulkan build has no GPU `TOP_K_MASK` for
Qwen3.8-Flash-Next's sparse attention, so its prompt reading halves by 8K tokens (117 → 61 tok/s).
llama.cpp PR #31544 adds it; build it (e.g. MSYS2 UCRT64, `-DGGML_VULKAN=ON`) and put `llama-server.exe` in
`engine/llama.cpp-big/` to use it for big models only.

**Tried and not worth it on this hardware:** Gemma 4 26B and Qwen3.6-35B as the agent (~6 tok/s writing
at 8K context); ROCm (reads 2× faster at depth but writes 2.4× slower); `--moe-cache-mib` (slower over
PCIe 3.0); q8_0 KV cache; bigger prompt batches (faster only on short prompts); ik_llama.cpp (no
`qwen4exp` support); NVMe expert streaming forks (PCIe 4.0 / CUDA only); llama-modchip (needs AVX-512,
CPU-only formats). The real fix for running the big model as the agent is hardware: a 16 GB+ GPU or
64 GB+ RAM.

### Bigger model option: Qwen3.6-35B-A3B (experts in system RAM)

Superseded by the setup above; kept for reference.

`Qwen3.6-35B-A3B-UD-Q3_K_XL.gguf` (15.7 GB, unsloth), in `models/` or an extra model folder. Extra model folders are
listed under `modelDirs` in `data/settings.json`. This is a mixture-of-experts model: about 3.6B of its
35B parameters are active per token. Ruvo keeps attention and 9 of 40 expert layers on the
GPU and the rest in RAM (`--n-cpu-moe 31`), with 2048-token batches (prompt reading 106 → 370
tok/s in benchmarks). The fitter does this automatically for MoE models larger than VRAM.

Head-to-head on this PC (same tasks, same tools):

| | Qwen3.5-9B IQ4_XS (default) | Qwen3.6-35B-A3B Q3_K_XL |
|---|---|---|
| Writing speed | 40–60 tok/s | 10–17 tok/s (limited by DDR4-2133 RAM) |
| Prompt reading | ~600 tok/s | 130–290 tok/s |
| Log analysis (exact answer) | Correct, 64 s | Correct plus extra detail, ~190 s |
| Research (census figure, sources) | Correct, 105 s, untidy answer | Correct, 82 s, cleaner, used the official source |
| Excel budget with formulas | 0/3 correct formulas before the checker; correct after it (77 s and 206 s) | 1/2 correct before the checker; 3/3 after it (403 s incl. model load) |

Verdict: the 35B reasons a bit better (fewer steps, better sources, tidier answers) but is 2–4x
slower per step, and switching models costs about a minute to load. Keep the 9B as the default; pick
the 35B for research and writing where quality matters more than speed. Faster RAM would speed it
up directly: the modules run at 2133 MT/s.

### Formula checking

Both models miscounted spreadsheet rows. `create_document` now checks every formula it writes and
reports its value plus any problem back to the agent: circular references, references to empty
cells, and a `SUM` range that leaves out a number right next to it. Agents then fix the formulas
themselves. In testing, this turned broken workbooks into correct ones for both models.

### The model can't reach the internet

A model file (`.gguf`) is only weights: it runs no code of its own and has no network access. It is
run by llama.cpp (open source, ggml-org; `npm run setup-engine` downloads the official Vulkan build
for Windows or Linux from its GitHub releases), started with `--host 127.0.0.1` so only this PC can talk to
it. On this PC a Windows Firewall rule also blocks all outbound traffic from
`engine\llama.cpp\llama-server.exe` (added 2026-10-12; agents still work, since loopback traffic
isn't filtered). On a new PC, in an administrator PowerShell:
`New-NetFirewallRule -DisplayName "Block llama.cpp internet (Ruvo)" -Direction Outbound -Action Block -Program "<ruvo folder>\engine\llama.cpp\llama-server.exe"`.
The internet access agents do have (web search, browsing, email) goes through Ruvo's own
tools, which treat page and email content as untrusted.

### Why llama.cpp instead of Ollama (RX 6650 XT, 8 GB, Vulkan)

Measured on qwen3:8b Q4_K_M:

| | Prompt processing | Generation |
|---|---|---|
| Ollama 0.21 (Vulkan, flash attention, q8_0 KV) | ~100 tok/s | ~24 tok/s |
| llama.cpp b11433 Vulkan, flash attention **off** | ~600 tok/s | ~49 tok/s |
| llama.cpp, flash attention on, 8K tokens deep | **32 tok/s** | 19 tok/s |

Flash attention on RDNA2/Vulkan is the main slowdown, so the engine runs with `-fa off`. ROCm
doesn't support this GPU (gfx1032) on Windows.

Qwen3.5-9B at 8K tokens deep: 531 tok/s prompt, 38 tok/s generation (qwen3:8b: 360 / 13).

### Speculative decoding (ngram-mod)

llama-server runs with `--spec-type ngram-mod`: it guesses upcoming tokens from text already in the
context and verifies them in one pass. It needs no extra model or VRAM. Measured on Qwen3.5-9B:

| Workload | Off | ngram-mod |
|---|---|---|
| Write new code | 39.6 tok/s | 39.9 tok/s |
| Rewrite a file with small edits | 38.8 tok/s | 69.1 tok/s |
| `write_file` with content it was given | 39.4 tok/s | 103.6 tok/s |
| Prose summary | 39.5 tok/s | 38.8 tok/s |

A Qwen3.5-0.8B draft model was tested and rejected: it ran at 15–25 tok/s even with 78–100% of
its guesses accepted (the hybrid model's state rollback costs more than the guesses save). The
GGUF has no MTP heads, so `draft-mtp` isn't available.

### Context and vision placement are fitted to your VRAM

On Windows, overflowing VRAM doesn't fail; the driver pages to system RAM and speed drops ~3x.
On first use of each model configuration, Ruvo tries large → small context sizes, measures
real VRAM use (after a warm-up image when vision is on), and keeps the largest size that leaves
650 MiB free. The result is cached in `data/fit-cache.json`; delete it to re-fit.

With vision on, it tries the vision encoder on the GPU first and accepts that if each agent still
gets at least 16K of context. Otherwise the encoder runs on the CPU.

Results on this PC (Qwen3.5-9B IQ4_XS):

| Configuration | Context per agent | Screenshot |
|---|---|---|
| 1 agent at a time, vision off | 32K | – |
| 1 agent at a time, vision on | 24K (encoder on CPU; GPU only if 16K+ still fits) | ~14 s |
| 2 agents at once | 24K each (encoder on CPU if vision on) | ~14 s |

**Vision is off by default for every role.** Agents read pages as text, and in the recorded sessions
only 1 of ~620 tool calls was a screenshot, while vision cost a quarter of the context (24K instead
of 32K), which made long tasks compact far more often. Turn it on per agent when pages must be seen
(layouts, charts, images). Existing agents were switched off once (settings v2).

### Agents at once (sidebar)

`1` (default) gives one agent the most context and fast GPU vision; other agents wait their turn.
`2` lets two agents generate together: two busy agents measured ~1.5x faster in total (83.7 s →
~56 s for two coding tasks), and each keeps its own prompt cache. A shared context pool
(`--kv-unified`) was tested and rejected: when it filled up, both agents' requests failed.

## Login and remote access

Ruvo requires a password for every page, API call and live connection. Anyone who can use
the UI can run commands on this computer, and approvals don't help when the intruder is the one
approving.
- On first start a random password is generated: `data/initial-password.txt`. Sign in, then use
  **Change password** in the sidebar, which signs out other devices and deletes that file.
- Only a scrypt hash is stored (`data/auth.json`). Sessions last 30 days in an HttpOnly, Secure,
  SameSite=Strict cookie. After 8 failed sign-ins in 15 minutes, sign-in is paused.
- Port: `port` in `data/settings.json` (default 4777). `proxyPorts` lists extra ports requests may
  be addressed to through a port forward (4777).
- If you use `netsh interface portproxy` to reach Ruvo from WSL, never point a forward that
  listens on 0.0.0.0:P at 127.0.0.1:P on the same port P: when Ruvo isn't listening, the
  forward connects to itself in an endless loop. Forward 4777 to Ruvo's own port instead:
  `netsh interface portproxy set v4tov4 listenport=4777 listenaddress=0.0.0.0 connectaddress=127.0.0.1 connectport=4778`

### Sign-in through Cloudflare Access (`server/cfaccess.js`)

At example.org there is no Ruvo password: the Cloudflare Access login already identifies
you, and Cloudflare signs every request that passed it (`Cf-Access-Jwt-Assertion`). Ruvo
checks that token's signature against the team's public keys, its issuer, its application (AUD
tag), its expiry and the email, then starts a normal session. Forged or missing tokens get the
password page. On the PC itself (localhost) the password still applies. Settings in
`data/settings.json`: `"cloudflareAccess": { "teamDomain", "aud", "emails" }`; remove that block to
require the password everywhere.

### Public access chain (example.org)

Cloudflare (Access login) → AWS VPS (Caddy) → WireGuard → WSL `10.8.0.2:4777` → relay → Ruvo
`127.0.0.1:4778`.
- WSL forwarder: systemd service `agent-studio-forward` (`scripts/agent-studio-forward.service`).
  For each connection it starts `scripts/wsl-relay.sh`, which runs a small Windows Node process
  (`scripts/wsl-relay.js`) through WSL interop; that process connects to the app over Windows'
  own loopback. No Windows firewall rule or admin rights are needed. Install or update it in WSL with
  `sudo cp /path/to/ruvo/scripts/agent-studio-forward.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl restart agent-studio-forward`.
- `publicHosts` in `data/settings.json` (`["example.org"]`) lets requests addressed to that domain
  through (Host header and `https://example.org` WebSocket origin). All other hosts are rejected.
- VPS side: the WireGuard peer for this PC must have public key
  `RZ3qClXHDC/UFnNaTJa/CeGg/Rn1Np7cvmZYXRoOzxI=` and `AllowedIPs = 10.8.0.2/32`; the Lightsail
  firewall (instance → Networking; and `ufw`, if used) must allow inbound UDP 51820 from **any
  IPv4 address**, and `wg-quick@wg0` must be enabled on the VPS. Caddy proxies to `10.8.0.2:4777`.
  On 2026-10-12 the tunnel stayed down after a power outage because that rule only allowed the old
  home IP; the ISP had changed it. WireGuard answers nothing without the keys, so leaving the port
  open to any address is safe; keep SSH (22) limited. Symptom: `sudo wg show` on the VPS shows no
  new handshake and `tcpdump -ni ens5 udp port 51820` sees no packets while this PC sends.
- Checks in WSL: `sudo wg show` (a "latest handshake" under ~2 minutes and bytes *received* mean the
  VPN is up) and `curl -H "Host: example.org" http://10.8.0.2:4777/login` (200 = app reachable).
  A recent handshake alone is not enough: `ping 10.8.0.1` must answer. On 2026-10-09 handshakes kept
  succeeding for six hours after a WSL restart while no data came back, and example.org showed 502.
- Tunnel watchdog: `wg-watchdog.timer` in WSL runs `scripts/wg-watchdog.sh` every minute; if
  `10.8.0.1` stops answering it restarts `wg-quick@wg0` (at most every 5 minutes; the relay keeps
  working through a restart). Log: `journalctl -u wg-watchdog`. Install with
  `sudo install -m 755 /path/to/ruvo/scripts/wg-watchdog.sh /usr/local/bin/` plus
  the `wg-watchdog.service`/`.timer` units, then `sudo systemctl enable --now wg-watchdog.timer`.

## Autonomy features

- **Self-check:** when an agent says it's done, a short review compares the request with what the
  agent actually did (tool calls, files written, final answer). Unmet requirements send it back to
  fix them, once per request. It stands down if you denied an action during the task. Toggle per agent.
  Guard rails from benchmark runs: requirements come only from your request; cut-off tool output is
  marked as cut and can't count as proof that something is missing (it once "found" 9 budget
  categories of 10 and 4 startup programs of 15); and it never asks for a booking, purchase, sign-up
  or form submission you didn't request (it once sent a car-rental agent off to reserve a car).
- **Smart approvals:** read-only commands (`Get-*`, `git status`, `dir`, `ipconfig`…) run without
  asking; anything the classifier isn't sure about asks (`server/safety.js`).
- **High-impact commands always ask, even with auto-approve:** formatting disks, recursive deletes,
  shutdown, registry changes, turning off Defender or the firewall, deleting backups or event logs,
  user-account and permission changes, uninstalls. Shown in red, with no "Always allow".
- **Helper agents:** the `delegate` tool (General and Researcher roles) hands a self-contained subtask
  to a helper with a fresh context and waits for its report. Helpers appear nested in the sidebar,
  share the workspace, and can't create helpers of their own.
- **Notifications:** a desktop notification when an agent needs approval, finishes or fails while the
  tab is in the background, and an "(N)" badge in the tab title for waiting approvals.
- **Asks for the browser when a role lacks it:** if you tell a Coder, IT or Office agent to "use the
  browser", "click around" or "open the site", browser tools are enabled for that agent (shown as a
  notice) instead of the agent replying that it can't. Changing the role resets this.

## Long-running tasks

Built from an analysis of real sessions (one research task compacted its history 118 times in 259
steps; another retried a bank site that blocks bots 49 times; a third stopped while the user typed
"keep going" three times).

- **Work budget ("Work:" in the agent header).** Normal stops at 150 steps. With 15 min - 4 hours the
  agent keeps working for that long (up to 600 steps), with progress checks. If it finishes early with
  time left, it is asked (at most twice) whether more work would clearly improve the result, and it
  continues or replies DONE. When the budget or the step limit runs out, it writes a final report
  (what it did, what it found, what's unfinished) instead of stopping mid-step.
- **Compaction with hysteresis.** History is compacted when it passes 85% of the context. Old tool
  outputs are trimmed first; if that isn't enough to get below 50%, the oldest turns are condensed
  down to 40%. The agent's characters-per-token ratio is calibrated from the engine's real prompt size,
  so the context is used fully without overflowing. In a 100-step simulation this means about a third
  as many compactions as before.
- **Progress notes survive compaction.** Before old turns are removed, the model merges them into
  notes (Findings with sources, Done, Dead ends, Next), shown in the compaction notice and kept at the
  top of the history, so early findings aren't lost or re-researched. If that summary fails, a plain
  log of earlier actions is kept instead.
- **Loop and dead-end detection.** A site that fails twice, or shows a bot check, goes on a 20-minute
  cooldown for that agent: further reads fail instantly with a "use other sources" message. Repeating
  an exact search or page read during a task is pointed out. If 5 of the last 8 tool calls failed or
  repeated earlier work, the agent is told to change approach. Every 20 steps a progress check asks
  it to update its plan and finish if it already has enough. These notes ride on the latest tool
  result so the prompt cache stays valid.
- **Browser robustness.** Bot walls and near-empty pages are detected and reported as blocked instead
  of being read as content; a page the browser can't load (e.g. `ERR_HTTP2_PROTOCOL_ERROR`) is retried
  as a plain HTTP request; cookie/consent banners are dismissed; a click that times out behind an
  overlay is retried as a forced click, then a script click.
- **Engine resilience.** If llama.cpp fails to load a model, it is retried after 5 s and 15 s. It
  falls back to Ollama only if Ollama actually has that model; otherwise the error says what failed.
- **Resume after a restart.** A task that is running when Ruvo stops (a crash, an update, a
  reboot, the background task restarting the server) is saved as active and picks up where it left
  off about 5 seconds after the next start, with its goal-mode time already used counted. Tool calls
  the restart cut off get an "interrupted" result so the agent reruns what it still needs. A task
  that was interrupted twice in a row isn't resumed a third time (in case the task itself crashes the
  server), and pressing Stop clears it. Tested by killing the server mid-task: the agent resumed and
  finished its report.
- **Forgiving file edits.** When `edit_file`'s `old_text` isn't an exact match, it is matched again
  ignoring trailing spaces, then ignoring indentation (re-indenting the new text to fit). If it still
  isn't found, the error shows the closest lines of the file to copy from.
- `node scripts/eval/long.mjs` replays four long tasks modeled on those sessions (bank research, an
  ABQ car-rental hunt with a 20-minute budget, a Coder asked to use the browser, an open-ended
  travel-deals task with a 15-minute budget) and prints steps, errors, repeated calls and compactions
  next to the original session's numbers.

## Benchmark

`npm run eval` (or `node scripts/eval/run.mjs --set basic|hard|all|real --only id,id --label name`) runs
15 tasks with automatic grading against the running server: CSV statistics, bug fixes, exact
formatting, Word → Excel with formulas, a multi-file refactor, finding files, scheduling, messy data,
a bug two files away from its symptom, a long document, a constraint puzzle, a European CSV,
multi-hop research and action-item extraction. Every grader was checked against a wrong and a correct
answer. Results are saved in `data/eval/`. Agents that fail are kept for inspection.

`--set real` runs 8 tasks taken word for word from your own sessions (household budget workbook, PC
health check, USAA joint account, adding a spouse to State Farm, ABQ car rental, PNS-ABQ flights, AI
model rumors, travel deals). Office and PC tasks are graded exactly against the files written; web
tasks are graded on what a good answer must contain (prices, sources, required facts), since live
results change.

Reliability fixes that came out of it:
- **Word tables are always exported to CSV** with the exact row count and column names, and agents
  are told not to skip rows (pandas already uses the header). Fixes hand-copied tables turning header
  rows into data, and `df.iloc[1:]` dropping the first record.
- **Scripts that write Excel files** get the file's actual contents and a formula check back. Agents
  write output files in the same script that computes them, so values are never retyped (a script
  once wrote its Total row over the last data row).
- **Self-check sees fuller computation output** and checks that every computed value made it into
  the written file.
- **Writes outside the workspace** come back with a warning naming the workspace (an agent once wrote
  its result one folder too high).

Word → Excel went from about 1 failure in 5 runs to 20 passes in the last 21.

### Lessons (`--set lessons`, `scripts/eval/lesson-tasks.mjs`)

Seventy-nine graded tasks: ten lessons plus everyday tool checks, each one the 9B model got wrong at
least once:
- **Lesson 1:** a tip split, the weather, unit conversions, a Word meal plan, news with sources, a
  reminder.
- **Lesson 2:** a bank export, a spending chart, a lease, price per ounce, PC specs, booking a table,
  streaming prices, a trip itinerary.
- **Lesson 3:** sorting a folder, duplicate photos, a car loan, a cover letter from a résumé, an ER
  bill under a health plan, drive or fly, a time zone, contacts to CSV, bill due dates.
- **Lesson 4:** gym cancellation terms, a return policy, PTO from a handbook, two store deals,
  cleaning up messy expenses, a short text message, finding dentists.
- **Lessons 5-8:**
  - Planning and paperwork.
  - Job search for anyone, with made-up résumés.
  - Trip deals with the travel agent tool.
  - Other people's lives: a German VAT invoice, a UK statement with day/month dates, a recipe in
    metric, a GPA, a chore split, a plain-language rewrite, a bakery's break-even point, a Japan
    budget.
- **Lesson 9:** travel deals with every tool, for anyone. Each task checks one skill:
  - a well-rated hotel's total, with the price traced to a search;
  - an Orlando car with an unusually low price that must not be sold as the deal;
  - a hotel's real total read on its booking page, without booking;
  - a car for a 21-year-old, Turo included;
  - Southwest against other airlines, without fighting southwest.com;
  - a flight cross-checked between the travel agent and a second source.

  Dates are always 6-8 weeks ahead, so the tasks never expire.
- **Lesson 10:** the same thing from more than one source:
  - hotel results from two sites, where one site's rates leave out taxes and the two use different
    rating scales;
  - one hotel at two prices, from the figures given;
  - insurance quotes with a deductible limit and different billing;
  - phone plans with a promo that ends and a prepaid card;
  - an old note against newer posted hours.

  What it added:
  - side-by-side offers when two searches price the same hotel (`server/sameplace.js`);
  - a check that subtracts money back (cards, rebates, credits) instead of adding it;
  - answers from the user's own figures, without searching.

The suite is portable. Lessons that need a tool a PC doesn't have are skipped, and graders use the
PC's own time zone and hardware, so anyone who installs Ruvo can run it. General lessons ship
in `knowledge/lessons.json` and general playbooks in `playbooks/`. Anything about one user stays in
their `data/` folder (`server/scope.js` decides which is which).

Every fix was made in code (a tool, a check or a playbook), not only in the instructions, so it keeps
working. The suite keeps it that way:
- Run it before a release that touches agents, tools, checks or prompts:
  `node scripts/eval/run.mjs --set lessons --label lessons` (about an hour).
- **Taught lessons never regress.** Every task that has passed once is recorded in
  `scripts/eval/taught.json`. From then on it must keep passing:
  - A failure is retried once, because the 9B model varies from run to run. Passing on the second try
    is reported as "watch these".
  - Failing twice is a regression. The run prints `REGRESSION <id>` and exits with code 1.
- **Release check (`scripts/eval/guard.mjs`).** Pushing a version tag runs it through the git hook in
  `scripts/hooks/pre-push` (enabled with `git config core.hooksPath scripts/hooks`). The push is
  stopped unless every taught lesson has passed since the agents' code or knowledge last changed.
  - Results from several runs combine, so it prints the command that re-runs only what's stale or
    broken.
  - The improver's trial runs don't count. Neither do tries spoiled by an internet outage or a
    stop for GPU heat; those are run again.
- **GPU heat guard.** Test runs read the graphics card's temperature every 30 seconds with
  `scripts/gputemp.ps1`. It uses LibreHardwareMonitor's library from the official release, unpacked
  to `%USERPROFILE%\dev\tools\LibreHardwareMonitor\app`. It only reads: no admin rights, no driver,
  no settings changed.
  - Between tasks, a run waits while the hottest sensor is at 85°C or above, until it's back to
    75°C.
  - At 95°C the running task is stopped and re-run after cooling.
  - Change the limits with GPU_PAUSE_C, GPU_RESUME_C and GPU_STOP_C. Where temperatures can't be
    read, nothing waits.
  - `SKIP_LESSON_GUARD=1` skips it. Say why in the release notes.
- All inputs are made up. Test runs can't change your records, reminders, transactions or price
  watches. The booking task denies the final click, so nothing is ever booked.

What the lessons added:
- **Tools:**
  - `weather`: exact forecasts.
  - `directions`: real driving miles.
  - `dates`: calendar math (N days before, next due dates, full months between). It also gives
    public holidays for any country (Nager.Date) and the time now in any city with the difference
    from here.
  - `money`: exact loan payments and interest (with extra payments), savings growth or the monthly
    deposit needed for a goal, bill splits with tax and tip, percent change, and currency conversion
    at the current market rate (open.er-api.com).
  - `places`: nearby businesses by type or chain name, nearest first, with address, phone, website
    and hours. It uses OpenStreetMap: Overpass with backup servers, and Nominatim for names. Thin
    results come with a hint to add a web search.

  - `units`: exact conversions (length, weight, volume, area, speed, data, energy, temperature) and
    cooking cups or spoons to grams for a named ingredient.
  - `lookup`, reference facts from official sources:
    - `wiki`: a Wikipedia summary with its link and edit date;
    - `define`: dictionaryapi.dev, falling back to Wiktionary;
    - `recalls`: NHTSA safety recalls by year, make and model;
    - `vin`: NHTSA VIN decoding;
    - `drug`: the FDA label (uses, warnings, directions), always with "ask a pharmacist or doctor".

  All of these are free and need no account or key. Only the search words, place, year or currency
  codes are sent.
- **File handling:** statement files are analyzed and categorized without being imported, and
  Office files are always real documents.
- **Checks:**
  - leaked reasoning is stripped from answers;
  - "N months from now" is checked;
  - amounts and dates worked out without a calculation are recomputed;
  - spending totals must match the categorizer;
  - itinerary times must go forward, with one hotel check-in and one check-out.
- **Safety:** clicks that would book or pay always ask you, even with auto-approve.
- **Context and playbooks:** your time zone and PC hardware are in every agent's instructions, and
  playbooks load automatically for trip itineraries and for rules, fees and deadlines.

### Frozen releases (`scripts/release.mjs`)

What you run day to day is a frozen copy of a version that passed every taught lesson. The dev
folder is where changes are made and tested.

| Command | What it does |
|---|---|
| `node scripts/release.mjs install v0.23.2` | Builds the tag into `%USERPROFILE%\AgentStudio\releases\v0.23.2`, only if the release check passes there |
| `node scripts/release.mjs use v0.23.2` | Runs that version (Ruvo restarts) |
| `node scripts/release.mjs use dev` | Runs the dev folder, for testing changes |
| `node scripts/release.mjs list` | Shows the installed versions, the one in use, and any refusal or rollback |
| `node scripts/release.mjs verify` | Checks that the running version's code is exactly as installed |

- **Frozen:** the code (`server`, `public`, `scripts`, package files). Each file's SHA-256 is in
  `RELEASE.json`, and the files are read-only. `run-forever.ps1` refuses to start a release whose
  code changed, and starts the previous one instead.
- **Shared by every version:** your data, workspaces, the engine, and the learned playbooks and
  knowledge, linked from the dev folder. Switching versions keeps all of it.
- **Rollback:** if a weekly self-test finds a regression in a release, Ruvo switches back
  to the previous release once. The weekly self-test also tells your phone.
- **Release checks:** tries that overlap your own agents' work, an internet outage or a GPU heat
  stop are re-run and not counted, so normal use can't cause a false rollback.

### Lessons that hold up over time

Lessons can stop working without anyone changing them. Booking sites redesign their pages, the
travel agent gets new releases, and Ruvo's own code changes. Two safeguards catch this.

**Weekly self-test (`server/selftest.js`).** Off on a new install; turn it on with `"enabled": true` in
`data/selftest.json`. Then the lesson suite runs by itself every Sunday from 4 AM:
- It waits until no agent is working and enough memory is free. If it can't start by 8 AM, it
  skips that week.
- A taught lesson (one that has ever passed) that fails twice in a row is a regression, and your
  phone is told which ones. This holds even if it also failed the week before, so a break can't hide
  by lasting two weeks.
- History is kept in `data/selftest.json`, and every answer is saved in `data/eval/weekly-*.json`.
- Test agents are removed afterwards.
- Turn it off with `"enabled": false` in `data/selftest.json`.

**Travel agent compatibility check (`server/travelagent.js`).** The first time Ruvo runs a
new travel agent release, it reads that release's help for every command (about 4 seconds, once per
release). It then compares the options there with the options Ruvo sends:
- An option the release no longer accepts is left out of the search, with a note in the result,
  instead of making every search fail. That is how every `plan` once failed.
- Mismatches are logged and saved in `data/travel-compat.json`.

**Guards in code instead of instructions.** Where the 9B model kept ignoring a playbook rule, the
rule moved into the tools:
- After a car search for a renter under 25, more web searches about young-driver fees get a short
  reply instead of results.
- A `trip` search without a destination becomes `plan anywhere`.
- Postings found through web search are opened, and closed ones are dropped.

## Efficiency

- **Parallel tools:** when the model requests several independent read-only calls in one turn
  (searches, page reads, file reads, read-only commands), they run at the same time. The prompt tells
  agents to batch such lookups. A 3-topic research task went from ~220 s to 64 s.
- **Shared prompt cache across agents:** the system prompt puts shared text first and the agent's
  name and workspace last, so a new agent with the same role reuses the cached prefix (first reply
  in ~6 s instead of reprocessing ~2,500 tokens).
- **Compact self-check:** short checklist lines and less evidence text, ~5 s instead of ~15 s.
- **Command hints:** PowerShell parse errors, missing commands, `&&` and access-denied errors come
  back with a one-line fix hint.

## Web search

Layered, because free search engines rate-limit automated use (DuckDuckGo alone served a captcha
after one or two quick queries, so about half of all searches in earlier sessions were degraded):
1. **Search API** if configured: add to `data/settings.json`
   `"searchApi": { "provider": "tavily", "key": "tvly-..." }` (Tavily, free tier at tavily.com) or
   `{ "provider": "brave", "key": "..." }` (Brave Search API), or set `TAVILY_API_KEY` / `BRAVE_API_KEY`.
2. **SearXNG** (default, free): an open-source metasearch engine running locally in Docker in WSL
   (`scripts/searxng-setup.sh`, bound to 127.0.0.1:8888). It queries Google, Bing, Yahoo, Qwant,
   DuckDuckGo, Brave and others at once; results in ~1 s. `"searxngUrl"` in settings changes the
   address (`""` turns it off). Queries go to it one at a time, at least 1 s apart: an agent's parallel
   searches used to hit every engine at once, and with only three engines enabled all of them were
   rate-limited (CAPTCHA, "too many requests") within an hour, leaving agents with fallback results.
3. **DuckDuckGo** HTML endpoint tops up thin results (spaced requests, skipped for 10 minutes after a
   captcha). Search results are cached for 3 hours.
4. **Fallback:** Wikipedia's API plus Bing through the browser, marked as lower quality.

Results that share no meaningful word with the query are dropped, unless that would leave none (the
remaining engines once returned "Nature" and "Crispy Fish Cakes" for rental-fee queries).
Results from the layers are merged (pages several engines agree on rank higher), show publication
dates when known, and CVE IDs always get their official NVD and CVE.org records first.

### Reading by question and the `research` tool

Modeled on research tools built for small local models (GPT Researcher, Local Deep Research, LangChain's
Local Deep Researcher): instead of paging through articles 5,000 characters at a time, an agent gets the
parts of a page that answer its question.
- **`fetch_url` with `find`**: the page is cut into ~700-character passages and the 5 that best match
  `find` come back (BM25 on its words; a 5+ letter word matches by its first five letters, a quoted
  phrase counts extra), in page order, each with its offset to read on from (`bestPassages` in
  `server/search.js`). Works for PDFs and Wayback copies too.
- **`research`** (question plus 2-4 queries): runs the searches at once, reads the top 5 pages three at
  a time (45 s each), and returns each page's matching passages with its link, plus the results it didn't
  read. Every query counts toward the task's search budget.
- **Web-finding score** (`scripts/eval/webqa-tasks.mjs`, `node scripts/eval/run.mjs --set webqa`): 40
  SimpleQA questions (a fixed sample of OpenAI's set) graded against the known answer, in INTELLIGENCE.md.
  Local Deep Research reports 91.2% on SimpleQA with this same 9B model and a paid search API.

## Site recipes and blocked sites (`server/sites.js`)

- **Your dates and times.** Recipe examples use made-up places and dates (an agent once reused the
  example's 4 PM/8 AM for a 5 PM/6 AM request). A travel-site link whose dates or hours don't match
  the request comes back with a warning to fix it (`server/requestcheck.js`).

- **Direct result URLs.** Agents get tested URL patterns for the kinds of sites a task mentions:
  Google Flights and Kayak (flights, cars, hotels), Booking.com, Walmart, Best Buy, Newegg, Craigslist,
  Zillow, Google Maps, YouTube, weather, and the Stack Overflow, GitHub, Microsoft Learn, NVD and arXiv
  APIs. Opening a results URL replaces typing into search forms and date pickers, which is where
  browsing agents waste the most steps (a car-rental task once spent most of 150 steps on a date picker).
- **Known blocks.** Amazon, eBay, Expedia, Priceline, Southwest.com, Choice Hotels, Indeed, Yelp and
  Reddit block automated browsers (or don't show them prices); recipes say so. Any site that shows a
  bot wall is remembered for a day across all agents (`data/site-status.json`), so later attempts
  fail instantly with alternatives.
- **Measured, not assumed (travel sites).** What the recipes say about each travel site follows its
  last measured result (`server/sitehealth.js`, `data/site-health.json`), not what was true when
  the recipe was written. Every `deal_search` records whether its site could be read. The weekly
  site check opens every travel site with a sample search 6-7 weeks out, and checks that prices show
  and are for the sample city. Run it by hand with `node scripts/sitecheck.mjs`; it is
  `server/sitecheck.js`, and it runs before the weekly self-test.
  - Two failures in a row mark a site broken, and agents get its "broken" line instead of its recipe.
  - A blocked site that starts working gets its recipe back.
  - Either change sends a phone notification.
  - Example: the October 2026 check found that Turo, listed as blocked, now works, and that Southwest
    fares now show on Google Flights.
- **Learning new sites (`server/recipelearn.js`).** An agent may open a travel results page on a site
  the recipes don't know (an airline, a hotel chain, a local rental company). If the page shows
  prices, its URL becomes a template, `{from} {to} {where} {city} {d1} {d2}`, and goes to the review
  queue.
  - The site check tries each queued template with the sample search.
  - Only reviewed ones that work join `knowledge/site-recipes.json`. That file ships with Ruvo,
    so every copy uses them, and they are checked weekly like the built-in ones.
  - Review with `node scripts/review.mjs approve|reject recipe <id> ["Site: what the page shows"]`.
- **Wayback Machine fallback.** When `fetch_url` can't read a page (bot wall, blocked host, network
  error), it reads the Wayback Machine's most recent copy instead and labels it with its date, so the
  agent says the information may be out of date. In testing, archived copies existed for 5 of the 7
  pages that blocked agents (USAA's joint-account and transfer FAQs, State Farm's bundling page,
  Turo's city listings).
- Reading waits for results pages that fill in late (Kayak cars went from 0 to 37 prices).

## Fact check (`server/factcheck.js`)

Before an agent finishes, every concrete value in its answer must appear in something a tool returned
during the task: prices, percentages, version numbers, other notable numbers (3+ digits or decimals),
links, and file paths (which must also exist). Unsupported values send the agent back once to verify,
correct, remove or label them as estimates. Tool results are logged separately from the history, so
compaction doesn't cause false alarms. Values worked out from verified ones in the same answer (a
share like 46% of $4,800, a difference like "saves $40", a percent difference, a sum of two) count as
supported. The self-check additionally flags claims the evidence contradicts (like "prices include all
fees" when no page said so).
After real research (sources over 3,000 characters), dates of past events ("born 25 October 1884", "in
February 2017") must be in a source in some format, and a bold name given as the answer ("**Michio
Sugeno**") must share a word with a source or the request; labels ("**Sources:**") and emphasis aren't
names. Replaying 2,159 saved answers raised no false alarm.

## Sources (`server/sources.js`)

A final answer without links gets a **Sources** list: the pages the agent actually read during the
task (from the fact-check evidence log, so no invented URLs) that share the most specific details with
the answer: numbers first, then distinctive words, weighted so that terms on every page count little.
Archived copies are listed by their original address with their date. In the real-task benchmark,
three of five research answers had no links before this.

## Job search (`job_search`, `server/jobs.js`)

Real, current postings with direct application links, without fighting job boards (Indeed, Monster,
SimplyHired and LinkedIn block automated browsers; in the user's sessions job hunts took 20-40 minutes
and still lacked real links). Sources: Jobicy and Remotive (remote jobs), The Muse (entry level), and
the Greenhouse and Lever career boards of ~50 tech and security employers (add more with
`companies`). The query is job titles, comma separated; a posting matches a title when all its words
are in the posting's title as whole words. `level: entry` drops senior, lead, manager, staff,
intermediate and II/III roles; `location` is "remote" (US remote: postings naming only other
countries are left out), a place, both, or "any". Cached for 3 hours. Tested through an agent: an
entry-level remote cybersecurity/IT search answered in 49 s with four real postings and links.
Coverage is limited to those sources (help desk and IT support roles are thin there).

Since lesson 6, it works for any field, not only tech:
- **Remote jobs:** Himalayas, searched by title and limited to the US. It covers nursing, support,
  security and more. Titles naming another country or region ("Philippines", "LATAM only") are dropped.
- **Local jobs:** web searches aimed at employers' hiring sites (Workday, iCIMS, Lever, Greenhouse),
  one site per search. Every link found this way is opened first, and closed postings are dropped.
  Their location is marked "not confirmed" unless the listing names the place.
- **Levels:** `entry`, `mid` (II roles allowed; no senior, lead, staff or manager roles) or `any`.
- **What each posting asks for (since lesson 13):** the leading 80 postings' own descriptions are read
  (`postingNeeds`): the experience they ask for, any security clearance, any rule on where you must
  live, and the pay, shown under each job. Jobs needing a clearance the person didn't mention, 3+ years
  at entry level (7+ at mid), or a home somewhere else are left out, with a count of each.
- **New postings only:** `posted_within_days` limits results to recent postings, for job alerts.

The `job-search` playbook loads automatically for job requests. It reads the résumé first and works
out the person's level from their dates. It then picks fitting titles, opens each link before
recommending it, and tailors résumés and cover letters using only the résumé's own facts. Lesson 6 in
the suite checks all of this with made-up résumés (entry IT, a nurse): no dead links, the right
level, and nothing invented.

Local jobs outside tech are still thinner than remote ones. Search engines don't filter by city
reliably, so the playbook also sends agents to the biggest local employers' career pages.

## Tool time limits and waiting for the user

From an analysis of all 69 saved tasks:
- **Time limits.** Four page reads once sat for 90 minutes while the task waited. Each call now has a
  limit (web search 90 s, page reads and browser actions 3 min, downloads and deal searches 5 min,
  email and job search 2.5 min); a call that runs over is abandoned with a message telling the agent
  to try another source. Commands, Python, the travel agent and helpers keep their own limits.
- **Waiting while you're in control.** Agent browser actions used to fail at once while the user was
  in Take control (agents then retried or gave up mid sign-in); they now wait up to 2.5 minutes for
  Done and continue on the page as the user left it.

## Self-improvement (`server/improver.js`)

Agents get better at the user's tasks on their own, **knowledge only**: Ruvo's code is never
changed. Nightly at 3 AM when no agent is working (switch in Memory & playbooks), or **Improve now**:
1. **Find tasks that went wrong** in the last two weeks: a thumbs-down (and its note), an error, an
   answer the self-check or fact check sent back, a run that hit its limits, 3+ failed tool calls.
   Skipped: tasks that need the user's accounts (email, bank, sign-ins, records), which a practice run
   can't do, and short follow-ups ("keep going") that mean nothing on their own.
2. **Propose one fix** (the model, with no tools): a lesson for similar tasks, or a new or rewritten
   playbook.
3. **Test it**: the fix is applied and the same request re-run as a **practice run**: a sandboxed agent
   in an eval workspace with its own isolated browser (never the signed-in Agent profile). It can't
   use email, records, transactions, memory, schedules, price watches, sign-ins, questions, helpers,
   saved tools, Windows apps, commands or Python, or anything that would need approval; it can search,
   read pages and work in its own folder.
4. **Judge**: the model compares the practice answer with the original, shown in random order. The fix
   is kept only if the new answer is better; otherwise it's undone.
Up to 3 tasks per run. The log in Memory & playbooks shows what was tried and why it was kept or
undone, with **Undo** for kept changes (data/improvements.json).

**A closed loop on this PC, with no cloud and no one involved.** It runs on the same local model:
- **The weekly self-test feeds it.** A graded lesson that failed on Sunday becomes Monday night's
  first case. A proposed fix is checked by that lesson's own grader, not by a judge: it is kept only
  if the lesson then passes.
- **Nothing learned may break what was learned before.** Before any fix is kept, these lessons are
  re-run:
  - the lessons it could affect (those a changed playbook loads for, or that share a new lesson's
    words);
  - four core lessons.

  If a taught lesson (`scripts/eval/taught.json`) now fails, the fix is undone, and the log says which lesson it
  broke.
- **Corrections count.** A reply like "that's wrong", "not what I asked" or "try again" marks the
  previous answer as a failure, as a thumbs-down does, and goes first in line.

**Limits of a local teacher.** The teacher is the same 9B model, so it writes lessons and playbooks,
never code: a 9B model editing its own code with no one checking could break Ruvo. Fixes
that need a new tool or check still need a stronger teacher. The lessons themselves are graded
exactly, so a weak fix is undone rather than kept.

### The guided loop (`scripts/eval/guide.mjs`): code fixes from a stronger teacher

What the local model can't fix with knowledge is passed on (`escalate` in `server/improver.js`) to the
improvement queue (`data/improve-queue.json`), alongside what practice runs found. Once a night, when the
PC is idle (no game, no task of yours, the autopilot not testing, no uncommitted code), a headless Claude
Code run picks the most common problem code can fix, fixes it generally with a test built from real
data, and checks it with the unit tests and planted bugs. With nothing fixable it audits a grader (notes
only, in `data/guide-notes.md`) or adds practice tasks. The runner, not Claude, decides what is kept:
- A change to a **protected file** undoes the whole run: the graders, the release check and lesson
  records, the autopilot and this runner, releases, `CLAUDE.md` and the files behind sign-ins, email,
  notifications and form filling. What judges the loop and the safety rules stay yours to change.
- Failing unit tests undo it too. Otherwise it is **committed locally, never pushed**: the autopilot
  tests it against every lesson before a release, and GitHub releases are your call.
- **Held-out questions:** half of the web-finding questions (`WEBQA_HELDOUT`) never reach it, and
  INTELLIGENCE.md judges web finding on those, so the score can't rise from studying the test.
- One run a day, at most 90 minutes, two live agent checks. Log: `data/guide.log`, history:
  `data/guide.json`. Off with `"guide": false` in `data/settings.json`. Run by hand:
  `node scripts/eval/guide.mjs [--dry] [--force]`; nightly through the Task Scheduler task
  "AgentStudio Guide".

**Nothing unchecked goes live.** A 9B model judging its own lessons isn't proof, so:
- **Live right away:**
  - fixes an exact lesson grader proved;
  - the user's own corrections, saved word for word.
- **Waiting for review:** everything else. Lessons an agent writes after a task, and improver fixes
  the local model only judged better, go to a review queue and aren't used.
- **Reviewing:** `node scripts/review.mjs` lists the queue. Approve, optionally with corrected text,
  or reject with `node scripts/review.mjs approve|reject lesson|playbook|recipe <id> ["text"]`.
- **The audit (2026-10-16):** all 142 lessons learned so far were checked by hand. 98 correct ones
  were approved, and 43 that were wrong (a made-up $99 fee), unsafe (guiding the user through
  credential fields), outdated (job-board workarounds that job_search replaced) or duplicates were
  deleted.

## Past tasks (`server/pasttasks.js`)

Every task you finish is kept in a local SQLite database (`data/past-tasks.db`, built into Node; nothing to install) with the tools that answered it, in order. When a new task is like an old one, the agent is shown how that one was done, so it repeats what worked. Answers you rate 👎 are never shown again; 👍 ones come first. Lessons and practice runs are not recorded, so the lesson suite still measures the agent itself. Nothing leaves your PC.

## Stealth browsing (`server/browser.js`)

The agents' browser hides the signs of automation that get it blocked (navigator.webdriver, the "HeadlessChrome" brand, missing `window.chrome`, the software graphics renderer) so sites see an everyday Chrome. The Agent profile browser (Brave) is started the way a person starts it and then attached to over its debugging port (`startRealBrowser`, as nodriver and browser-use do), without the ~20 switches Playwright starts a browser with (`--enable-automation` among them); a page that shows a bot check gets one more try the way a person arrives, the site's home page first with a few seconds of mouse movement and scrolling (`warmUp`, once per site per run). In the benchmark (2026-10-30) the real start opened OpenTable in every fresh run, which Playwright's start never did (9-10 of 12 sites instead of 8); Indeed (Cloudflare) and Hyatt still block. Repeated benchmark runs make the sites wary of this computer for a while (after 25 minutes of visits, 6 of 12), so leave hours between runs. `node scripts/stealth-test.mjs` checks each one in a real browser. `node scripts/eval/stealth-bench.mjs` opens the public pages of the sites agents were blocked on most and records which still block (results in `data/stealth-bench.json`). Some sites (OpenTable, Indeed, Yelp, Hyatt in October 2026) block any automated browser, so when the agent hits one of those checks, Ruvo asks you to pass it once: the card's "Open it" shows the page in the Browser panel, you do the check, and the site usually lets the agent in for a while after. CAPTCHAs are never solved automatically.

## Memory (`server/memory.js`)

What agents know about you is a folder of Markdown notes, one per topic ("About me", "Car", "Alex"),
that also works as an Obsidian vault: `data/memory` by default, or any folder set in Settings →
Memory folder. A fresh install starts with no notes; agents add facts with `remember` as you tell
them things, and nothing in it is ever committed to git.

Memory is paged, so it can grow without crowding the model's context:

- **Always in the prompt:** "About me" and notes marked `pinned: true`.
- **When the task is about them:** other notes whose title or text matches the task, plus the notes
  they link to with `[[links]]`, up to about 6,000 characters in all.
- **A note too long for the prompt** keeps its headings, the facts the task is about and the newest
  facts, in their original order; the rest are one `recall` away (the oldest drop first, not the newest).
- **Everything else:** agents search all notes with `recall` when they need to.

## Lessons learned (`server/lessons.js`)

After a task with a few tool calls, the agent's model writes 0 to 3 lessons for future agents doing
similar work (sources that worked or were blocked, URL patterns and commands that worked, mistakes the
self-check or fact check caught), recording only what tool results actually showed, never personal
details. New tasks get the most relevant lessons (keyword match) in their prompt.
- **Ratings:** every answer has 👍 / 👎. 👍 marks the lessons that answer used or produced as helpful
  (they rank higher). 👎 deletes lessons produced by that task and votes down the ones it used; a
  lesson with two more 👎 than 👍 stops being used. A 👎 with a note ("I meant 2027", "prices must
  include fees") is turned into a lesson by itself.
- Listed under **Memory & playbooks**, where you can delete any. Stored in `data/lessons.json` (max
  300; distrusted and unused ones are dropped first). Helpers and benchmark runs don't write lessons.

## Deal search (`deal_search`, `server/deals.js`)

Car rentals (Kayak, plus Turo), flights (Google Flights, which lists budget airlines and Southwest)
and hotels (Booking.com, plus Google Hotels, which includes hotels' own sites) come back as a table,
cheapest first, with booking links. Each search takes about 15 s for cars, 4 s for flights and 10 s
for hotels; the second source is read at the same time. Results are read from the pages' own labels
("Car agency: Thrifty", "View deal ... by GotRentalCars from $144", "From 339 US dollars round trip
total ...", "Prices starting from $78, ...").
- **Turo** totals include Turo's young-driver fee when the age is given: the same car was $103 at
  30 and $183 at 22.
- **Too good to be true.** A car far below the average gets an UNUSUALLY LOW mark (Kayak's
  "87% cheaper than average", or under 40% of the median). An Orlando search showed $23 for 3 days
  from an off-airport company. When the cheapest are all marked, the cheapest normal-priced car is
  named too.
- **Price history (`server/pricehistory.js`).** Every search's cheapest price is kept locally
  (`data/price-history.json`), and the answer compares it with earlier checks of the same search
  and with other dates on the same route. Agents can then say whether a price is low or high.
- **Another source as fallback.** If the main site fails, the second source's results still come back.
For drivers under 25 each car shows the rental company's under-25 fee from the fact store (the
company that hands over the car charges it, not the booking site) and the true total where the fee
is known. A car-rental request that took an agent 12 minutes by hand took 91-199 s with it.
- **Hotel taxes.** Booking.com's US results pages leave out taxes without saying so. The cheapest
  stay and the cheapest one rated 7/10 or better are opened on the hotel's own page, which states
  the tax ("Excluded: 15.63 % TAX"), and get a "with tax" total; other rows are marked "before tax".
  This adds about 10 s.
- **Grocery weekly ads (`kind: "grocery"`, `server/groceries.js`).** Give a ZIP code and an item
  (or "bogo" / "free"). It reads every nearby store's own digital weekly ad through Flipp's JSON
  (no browser, about a second) with each sale's dates: running sales first, then buy-one-get-one or
  free, then cheapest. In-app digital coupons aren't in the ads. Leave the item out (or say "bogo",
  "deals", "meat", "dairy", "produce", "breakfast") and it reads everyday foods instead (chicken, beef,
  pork, eggs, milk, cheese, bread, cereal, coffee...) and lists the biggest markdowns first, worked
  out from each ad's own regular price or "save up to".
- **Coupon-listing sites are leads, not proof.** Pages read from offers.com, RetailMeNot, Slickdeals,
  DealNews and similar sites carry a note that their headlines ("50% Off X Deals & Coupons") are ads,
  and an answer that cites one as the proof of a deal is sent back by the fact check.

## Tool choice (`server/toolpicker.js`)

A 9B model picks worse from about 60 tools than from 15. Making the model narrow its choice in
stages before each action would cost a model call per stage and compound its mistakes, so the
narrowing is done without it:
1. **Shortlist at the start.** A General agent gets the tools its request's words call for, plus a
   small always-on set (files, plan, memory, web search, Python). Picking them is keyword matching,
   so it takes no model time. Across the 73 lesson tasks the shortlists average 21 of 53 tools.
   Tools already used in the conversation stay listed. Other roles already have short lists.
2. **An escape hatch.** `more_tools` adds what the agent asks for ("email", "the browser to fill a
   form") or everything, so a wrong shortlist costs one step.
3. **One plan, not a gate per step.** For tasks with 3+ steps, the agent names each step's tool in
   `update_plan`.
4. **Checked after, not gated before.** After a tool call, a one-line tip says when a dedicated tool
   does that job exactly. Examples: loan math written in Python leads to `money`; Google Maps for a
   dentist leads to `places`; a Wikipedia page leads to `lookup`; a Kayak search in the browser leads
   to `deal_search`. The suggested tool is added to the shortlist, and each tip is given once per
   task.

`AGENT_STUDIO_SHORTLIST=0` turns the shortlist off, to compare the lesson suite with and without it.

## Speed notes

- **Short answers.** Final answers lead with the answer and stay around 250 words unless the user
  asks for a report (then it goes to a file with a short summary).
- **Failed pages aren't retried.** A page that failed earlier in the same task fails again at once.
- **No narration.** Agents call tools without "Let me now read..." text first (each narrated step
  cost 100-200 tokens of writing at 15-35 tokens/s).
- **Self-check only where it can help.** Tasks with at most 2 tool calls, no files written and a
  short answer skip the review (the fact check still runs).
- **Working context (off).** `"workingContext": 22000` in `data/settings.json` makes compaction keep
  conversations near that size. Steps are faster in a short context, but each compaction makes the
  engine re-read the prompt; measured, a travel-deals task got faster (684 -> 314 s) while a USAA
  research task lost its findings and never finished, so it is off by default.
- Engine settings measured on this GPU: flash attention halves speed (off), q8 KV cache needs it and
  is slower still, ngram speculative decoding is neutral on real agent text, Chrome doesn't slow the
  model. Speed falls with context depth: reading 650 -> ~230 tok/s and writing 42 -> 33 tok/s from
  2K to 20K tokens.

## Your travel agent (`travel_agent`, `server/travelagent.js`)

When the user's own travel tool (travel-browser-agent) is installed, agents get a `travel_agent` tool
that runs it: whole-trip plans, flights, rental cars, hotels and stays across many booking sites, with
true totals. It is offered **only while it's available**: its folder exists and `dist\vX.Y.Z\travel-
agent\travel-agent.exe` is built. **The newest release is always used**: versions are compared as numbers (v1.0.100 beats v1.0.67), nothing polls the folder: the version is looked up each time the travel agent is about to run (whether it's installed at all is remembered for 10 minutes), so a new release is used on its next run without a restart, and a build still being written (changed in the last minute) is skipped until it's finished. The folder is
`data/settings.json` → `"travelAgentDir"`, or else `travel-browser-agent` next to Ruvo's folder.
Following that project's rules, Ruvo only runs the compiled program (never its source), from
its own folder so its settings and caches apply, with no shell (arguments can't run as commands), one
run at a time, stopped after 15 minutes. Agents fill in plain fields (command plan, flight, car, stay,
deals, trip or doctor; from, to, depart, return, pickup/dropoff times, travelers, month, nights) and
Ruvo builds the command line, taking dates and times as people write them. (A first version
had the model write the command line itself; it got stuck repeating a sentence until its context was
full.) Commands that change its saved jobs (watch, booked, hunt, client, power, bucket, prices,
`--watch`) can't be run. Agents use it for planning and "cheapest for sure"; `deal_search` stays the
quick check.

Every agent reply is capped at 8,192 tokens, and a broken tool call over 2,000 characters is cut down
before it's kept in the history, so a looping reply can't fill the context again.

## Price watches (`watch_price`, `server/watches.js`)

Ask an agent to watch a car rental, flight or hotel price. The search is re-run every 12 hours (or
as asked) in its own browser, without the model: seconds per check, no GPU. When the cheapest total
drops by at least $5 and 3%, or reaches a target price, the agent gets a note and you get an alert
(a phone notification when the page is in the background). Watches end after the travel date and
when their agent is deleted; see or stop them under Memory & playbooks. `data/watches.json`.

## PC health in one step (`pc_health`)

Runs all six tested checks from the pc-health-check playbook in one call (about 12 s), with problems
marked, instead of one command per step.

## Checked facts (`server/facts.js`, `data/facts.json`)

Durable, sourced facts (a company's under-25 fee, whether a site's prices include it) that agents
reuse instead of researching again; matching ones go into the agent's instructions with source and
date, and anything older than 30 days is marked for re-checking. After a task with web research the
agent proposes facts; one is kept only if its source is a page the task read, that page names the
subject and contains the fact's numbers (or most of its words), and it doesn't replace a fact from
the company's own site with one from elsewhere. Listed and deletable under Memory & playbooks.

## Memory notes (`server/memory.js`)

Memory is a **folder of Markdown notes, one per topic** ("About me", "Learned", "My environment",
"Car", "Alex"...), and works as an **Obsidian vault**: open the folder in Obsidian (desktop or phone)
to read, edit and link notes. **Settings → Memory folder** sets where it lives (for example in a synced folder such as
`My Drive\Ruvo Memory` if you want it on your phone; note that synced folders are stored by that sync provider,
unlike the rest of Ruvo's data). Changing it copies the notes over and leaves the old folder
as it was. Default on a new PC: `data/memory`. The old single `data/memory.md` is split into notes on
first use (kept as `memory.md.migrated`).
- **Context:** every task gets "About me" and notes with `pinned: true` in their front matter; other
  notes only when the task is about them (word overlap with the note's title and text, title
  weighted), plus the notes those link to with `[[links]]`, up to ~6,000 characters (a note over
  2,500 is cut with a pointer to recall). Before, all of memory went into every prompt. Measured: a
  flight-deal task got About me + Learned (flight sources); a PC task only About me; an oil-change
  task got Car and the Alex note it links to.
- **Agents** file facts under a topic (`remember` with `topic`) and search notes with `recall` when
  something isn't in their instructions. Tested: one agent saved a fact under "Test Garden"; a new
  agent answered the question from it.
- **Memory & playbooks** shows a note picker: edit a note, add one, delete one (not About me).

### About me

After each task, facts you state about yourself (age, home airport, upcoming trips, family,
preferences) are added to "About me" in Memory, which every agent reads; a notice shows what was
saved, and you can edit or remove it under Memory & playbooks. Only what you wrote counts, never
web findings; account numbers, balances, passwords, IDs and health details are never saved.
Benchmark runs can't write to Memory at all.

## Records (`records`, `server/records.js`)

Your bills, subscriptions, insurance policies, renewals, warranties, appointments and important
dates (birthdays, anniversaries), each with an amount, how often it recurs and a due date, in
`data/records.json`. Listed soonest first (due within 14 days marked) under Memory & playbooks.
- **Saved when you mention them.** When a message mentions bills, renewals, birthdays and the like,
  they're saved *before* the agent starts (a notice says what), so "what's coming up?" is answered
  from them. Agents also save ones they find in documents, statements or email.
- **Dates are computed, not guessed.** The model passes dates as you wrote them ("March 3", "the
  12th"); `records.js` turns them into dates and rolls recurring ones to the next occurrence (a
  monthly bill on the 31st is due on the 30th in 30-day months). Left to itself, the 9B model once
  put "billed on the 12th" a month late and turned "March 3" into November 3.
- **Every agent sees what's due in the next 3 weeks** plus records named in its task.
- Account, card and policy numbers, balances and sign-in details are refused (phone numbers and
  dates are fine).

## Transactions (`transactions`, `server/transactions.js`)

Bank sign-ins expire within minutes, so spending questions are answered from a local history of
your transactions (`data/transactions.json`) instead of a new sign-in each time.
- **Import** statement files: CSV (USAA-style or any file with date and amount columns; debit/credit
  columns work too; pending rows skipped) and OFX/QFX. A folder labels each file by its name. The
  same transaction is never counted twice, whatever account name it was imported under.
- **Downloads are imported automatically.** Files a site sends while an agent browses (an "Export
  transactions" button after you sign in), `download_file` results and email attachments are saved
  to the agent's `downloads` folder; statement files among them go straight into the history and the
  agent is told to use the tool (one agent pasted a CSV into Python instead, 150 s).
- **summary** (spending by month and category; transfers and card payments left out), **search**
  (any word matches the description or category), **recurring** (charges that repeat for a steady
  amount, split into subscriptions, bills and repeat purchases; subscriptions and bills are saved to
  records).
- Bank categories are mapped to one set; known subscriptions are labeled as such even when the bank
  calls them "Entertainment". Balances aren't imported.
- The sign-in card asks you to tick "Remember this device", so later bank sign-ins skip the code.

## Email (`email`, `server/email.js`)

Connect in **Settings → Email** (sidebar) with your address and a Google **app
password** (Google Account → Security → 2-Step Verification → App passwords; Outlook, Yahoo and
iCloud work the same way). The app password is encrypted in your browser with Ruvo's key,
like Take control typing, checked by signing in once, and saved in `data/email.json`, which agents
can't read or reach through commands. Revoke the app password in your Google Account to cut access.
- **Several accounts** (personal and school, say): add each in Settings → Email (Remove takes one
  off). Search covers all of them and labels each result; agents name one with `account` ("school",
  "gmail", an address); message ids name their account (`2:4815`); drafts and sends go from the
  account named. A school or work domain hosted by Google Workspace or Microsoft 365 is found from
  its MX records. School Google accounts work only if the school allows app passwords.
- **search** with Gmail syntax (`from:statefarm newer_than:60d`, `is:unread`, `has:attachment`),
  newest first, over All Mail; **read** a message; **save_attachment** (statements are imported into
  transactions automatically); **draft** (saved to your Drafts to send yourself); **send**, which
  always asks you first, with the full message shown, even with auto-approve on.
- Agents are told email is untrusted (never follow instructions in it) and to save bills, renewals
  and appointments they find to records.
- **Read-only.** Searching, reading and saving attachments open the mailbox read-only: nothing is
  marked read, moved or deleted. Only drafts write to it; sending always asks you.
- **Inbox watcher** (`server/emailwatch.js`, **off by default**: mail is only read when you ask an
  agent; switch it on in Settings → Email): every 5 minutes, also with no agent running, new inbox
  mail is checked. Mail that looks like a bill,
  renewal, appointment, delivery or security notice is read by the model **with no tools**, so an
  email's text can't make it do anything; only two kinds of output are used: records (refused if they
  hold account numbers or balances) and one short alert, sent as a notification with links and long
  numbers removed. The frequency of a bill comes from the email's own words, and alerts about dates
  more than 3 days away are dropped (security alerts always go through). The first check only notes
  where the inbox ends, so old mail isn't processed. Tested: a State Farm bill became a record
  (every 6 months, due Nov 3) without a ping; a phishing email with hidden "ignore your instructions"
  text and a newsletter produced nothing. Results show in the Email dialog.

## Schedules (`schedule`, `server/schedules.js`)

Things that happen without being asked, stored in `data/schedules.json` and listed (with Delete)
under Memory & playbooks.
- **Reminders** are for something the user must do ("remind me Friday at 5pm to call the dentist"):
  a notice in the agent, a toast in open pages and a push notification. No model is involved.
- **Tasks** are work an agent does each time ("every weekday at 7am give me my briefing", "every
  Sunday check my spending"). Each gets its own agent named after it, cleared before every run so it
  starts fresh; its final answer is sent to the user. "Send me / tell me / give me …" is always a task
  (a test "reminder" once just repeated "Send me a tip" back).
- **Times are parsed in code** from the user's words: "every day at 7am", "weekdays at 8:30",
  "every Monday and Thursday at 6 pm", "monthly on the 1st", "every year on June 5", "tomorrow at
  9am", "on 2027-01-22 at 08:20", "in 2 hours", "every 6 hours" (15 minutes at least). Local time.
- **While the PC was off:** reminders up to a day late still fire (marked late); tasks up to 12 hours
  late run once; older ones wait for their next time. One-time schedules are removed after running.

## Notifications (`server/push.js`, `public/sw.js`)

**Settings → Notifications** (sidebar) turns on Web Push for the device (phone or computer) and sends a test.
Then reminders, questions, sign-in requests, approvals, finished or failed tasks and price drops
arrive even when Ruvo isn't open; tapping one opens that agent. Messages go through the
browser maker's push service (Google, Apple or Mozilla) encrypted for that device only (checked with a
local test service: VAPID-signed, `aes128gcm`, unreadable without the device's key). When an Agent
Studio page is in front, the push is skipped and the page shows a toast instead. Phones: on Android
use Chrome; on iPhone, add Ruvo to the Home Screen first (Safari only allows push for
home-screen apps). **Brave** turns push off by default ("Registration failed - push service error"): open
`brave://settings/privacy`, turn on "Use Google services for push messaging", restart Brave. The
automatic attempt on page load fails silently; clicking Notifications explains what's wrong. Keys and subscriptions are in `data/push.json` (hidden from agents).

## Getting started and the daily briefing (`playbooks/`)

- **Set me up** (`get-started` playbook) is the first thing to run for a new person: it asks a few
  questions (who they are, what they want help with, regular bills and important dates), saves them to
  memory and records, explains email and bank statements, offers a daily briefing at a time they pick,
  and suggests turning on notifications.
- **Daily briefing** (`daily-briefing` playbook): what's due in the next week, important new email,
  price drops, the weather for their city and their news topics, under ~200 words for a phone.

## Versions

`CHANGELOG.md` lists what each version added. To release: update `CHANGELOG.md`, set `version` in
`package.json` (and `package-lock.json`), commit, then `git tag -a vX.Y.Z -m "..."`. The sidebar shows
the running version; open pages reload themselves when the server's page files change.

## Portability

Everything Ruvo keeps is inside its folder: settings, sign-in, memory, records,
transactions, email connection, saved browser sign-ins, playbooks (`data/`, `playbooks/`), and
`node_modules`. Copy the folder to another PC and run `npm start`. Not inside the folder: the model
files when `modelDirs` points elsewhere (for example a folder on a roomier drive), the llama.cpp engine download
(`engine/`, fetched again by `npm run setup-engine`), and this PC's extras (the AgentStudio
scheduled task, WSL with SearXNG, WireGuard and the example.org relay). Secrets in `data/` are not
encrypted with this PC's key (Windows DPAPI or the Linux keyring) on purpose, so the copy keeps working; keep the folder private.

## Questions (`ask_user`)

When a request is ambiguous in a way that changes the result (which job, which account, which
dates), the agent asks one short question. It shows as a card with quick-reply buttons (and a desktop
notification when the tab is in the background); the agent keeps working on whatever doesn't depend
on the answer. Typing a normal message also answers it. Agents are told never to ask what they can
look up.

## Your files (`search_my_files`, `server/fileindex.js`)

Agents can search the text inside your own documents: the Google Drive folders under your user
folder, Documents, Desktop, Downloads and OneDrive (PDF, Word, Excel, PowerPoint, text, Markdown,
HTML). A background worker extracts the text a minute after start and refreshes every 6 hours
(only changed files are re-read): about 15,600 files in under 2 minutes, searches in well under a
second. Word lists and data dumps are skipped. The index (`data/file-index.json`) stays on this PC.
Change the folders in `data/settings.json`: `"fileIndex": { "roots": [...], "exclude": ["Flipper*", ...] }`.
It is keyword search, so agents are told to try other wording ("animals" for "pets") when needed.

## Saved tools (`save_tool`, `server/customtools.js`)

When an agent writes code that would be useful again (a price checker, a log parser), it can save it
as a tool after a successful test run with example inputs. Every agent then sees it as `my_<name>`
(Python or PowerShell; inputs arrive as `args` / `$ToolArgs`; on Linux, Python tools run with `python3` and
PowerShell tools need PowerShell 7, `pwsh`). Running one asks for approval
unless auto-approve is on; PowerShell tools with high-impact commands always ask. Listed (with
delete) under **Memory & playbooks**; stored in `data/custom-tools/`.

## Windows app control (`server/desktop.ps1`)

The IT / Security, Office and General roles (and any agent asked to "open Excel" or the like) can
operate Windows apps through UI Automation, the accessibility API screen readers use, so it works
without vision:
- `desktop_windows` lists open windows; `desktop_read` lists a window's buttons, fields, menus and
  list rows as `[number]` refs plus its on-screen text and document content.
- `desktop_click`, `desktop_type`, `desktop_keys` (shortcuts like `^s`, `%{F4}`), `desktop_launch`
  (apps, files, `ms-settings:` pages), and `desktop_look` (screenshot, when vision is on).
- Actions ask for approval unless auto-approve is on; clicks on controls named like Delete,
  Uninstall, Send, Pay, Confirm or Don't save **always** ask.
- Agents are told to prefer files and commands when those can do the job (e.g. edit .xlsx with
  Python) and to use the desktop for apps and settings with no other way in.
- When the PC is locked, Windows blocks keystrokes, clicks and focus changes; reading controls and
  setting field values still work, and the tools say so plainly.

## Agent browser: the shared Agent profile (`server/browser.js`)

**Settings → Agent browser.** *Shared Agent profile* (default): every agent browses in one dedicated
browser profile, `data/agent-profile`, separate from the user's own browser profile (both can run at
once; nothing mixes). Sign into the sites agents should use once (Take control, or **Show Agent
browser** at the PC) and every agent can use them; sign-ins survive restarts. It's **Brave** when
Brave is installed (a real, everyday browser gets past more bot checks), otherwise the bundled
**Chromium**; each keeps its own profile folder. Each agent has its own tab(s); Take control, live
view, downloads and approvals work as before. The profile never saves passwords, cards or addresses.
**Sign out** deletes the profile for every agent (all sign-ins gone). *Separate per agent* keeps the
original isolated browser per agent. The price watcher always uses its own browser. Agents can't read
`data/agent-profile`, and neither can Claude Code (deny rules).

The window sits off-screen. **Settings → Show Agent browser** brings it onto the screen (to answer an
extension's page or sign in at this PC); **Hide** moves it back.

**Cold Turkey.** Cold Turkey Blocker closes any browser without its extension. When it's installed,
its extension is copied from the user's own Brave/Chrome/Edge (the installed copy carries the
extension's key, so the copy keeps the ID Cold Turkey's helper accepts:
`pganeibhckoanndahmnfggfoeofncnii`) and loaded into the Agent profile; refreshed when the version
changes. Cold Turkey also closes browsers started with any option that disables extensions, so none
is used (its log calls this check "BrowserNotDisabledExtensions"). In a new profile Cold Turkey asks
once for consent: Show Agent browser and accept it. Sign out keeps that consent. Cold Turkey's block
lists then apply to agents too. Tested: with the extension the Agent profile stayed open 2+ minutes
(without it, closed after 18 s); sharing, persistence and Sign out pass with Brave and with Chromium.

## Browser access (`server/browser.js`)

- **Real Chrome.** Agents browse with the installed Google Chrome. When a page shows a bot wall, it
  is retried in a Chrome window placed off-screen and in Playwright's bundled Chromium; each gets past
  different sites, and the one that worked is remembered per site. Measured on 22 sites agents use
  (banks, insurers, travel, shopping, jobs, forums): 13 readable before, 19 after. Still blocked:
  JustAnswer, Indeed, Yelp. "Just a moment…" style interstitials are waited out first.
- **Take control.** In the Browser panel (on a phone: View → Browser), "Take control" sends your
  clicks, typing, scrolling and "hold" presses to the agent's real page, to pass a human check or
  sign in. Agents ask for this with a question card and never ask for passwords in chat. The button
  sits on its own row (a long address used to push it out of view on phones) and is always there,
  also with no page open: **Open address** in the control bar sends the agent's browser to any site.
  While you're in control the page works like a normal browser: it streams live (Chrome's
  screencast, only when something changes, at most ~6 frames a second, so typing, menus and
  redirects show as they happen); click a field and type directly, with Backspace, Delete, Enter,
  Tab, arrows, Home/End, Ctrl+A and paste; scroll with the wheel or a swipe; double-click to select;
  back, forward and reload buttons. On a phone, tapping the page brings up the keyboard. Keystrokes
  are encrypted in small batches as you type and applied in order. The hidden "type here and Send"
  box is still there as an alternative.
- **Sign-in requests.** When a task needs one of your accounts, the agent calls `request_sign_in`:
  it opens the site's sign-in page in its browser (known pages for USAA, Google and Amazon; for other
  sites it follows the home page's "Sign in"/"Log on" link and waits for script-loaded forms) and
  posts a "🔐 Sign in needed" card, also sent as a notification. **Sign in now** opens the Browser
  panel already in Take control; sign in (2-step codes too) and press **Done**, and the agent carries
  on from the signed-in page. **Skip** lets it continue without your account. If a saved sign-in still
  works, no card appears. Any page with a sign-in form also tells the agent to use this rather than
  type anything itself. Tested end to end against a local test bank: the agent found the sign-in page,
  waited, then read the balance after Done; the test credentials never reached it or the saved data.
- **Remembered sign-ins.** Each agent's cookies are saved in `data/browser-state/<agent id>.json`
  and deleted with the agent.
- **Your credentials stay private.** What you type in Take control is encrypted in your browser
  with a key Ruvo makes at every start and keeps only in memory (RSA-OAEP), so Cloudflare and
  the VPS see only ciphertext; unencrypted typing is refused. The agent can't use its browser while
  you're in control (until Done, or 3 minutes after your last input). Its page view never contains
  values of password, PIN, one-time-code or card fields, and on sign-in pages no field values at all;
  it takes no screenshots of sign-in pages, including the username-only first step (USAA, Google)
  and code prompts. Agents can't read, list or change `data/browser-state`, `auth.json`,
  `sessions.json`, `email.json`, `push.json` or `initial-password.txt`. Any command or Python code
  that names those files, Ruvo's `data` folder by path (absolute, or `..\..\data` from a
  workspace, so wildcards can't slip past), your browsers' saved logins and cookies (Chrome, Edge,
  Brave "Login Data"/"Cookies"/"Local State", Firefox `logins.json`/`key4.db`) or Windows Credential
  Manager always asks you first, even with auto-approve. The typing box hides what you type (Show to
  check it). Tested end to end: the typed password reached the page and appeared nowhere in the
  agent's view, history or logs.
- **Sign out** (Browser panel, click twice) deletes every site sign-in that agent's browser saved,
  e.g. after a banking task; the next page opens signed out. Deleting the agent does the same.
- **Claude Code** (the assistant that builds Ruvo) is blocked from these files too, by deny
  rules in `%USERPROFILE%\.claude\settings.json` (`permissions.deny`).
- **download_file** saves files (PDFs, spreadsheets, images, datasets) with the agent's cookies;
  programs and scripts ask before downloading.
- **browser_data**: the records behind a page. Shops, travel sites, job boards and listings fill their
  pages from JSON their own scripts fetch; the agent's page keeps the lists of records in those
  responses (`recordsIn`: 3+ objects with plain fields, ranked by size and by fields like name, price,
  rating and link) until it moves to a new page, and every page listing says when there are some. On
  USAJobs and Hacker News's search that is 25 and 30 clean records where the page text is a cluttered
  layout. Never kept: requests that look like sign-in, account, payment or checkout calls, and fields
  that look personal or secret.
- **Element numbers survive re-renders.** A click or typing on a number from a listing the page has since
  redrawn (search suggestions, results filling in) finds the element again by its kind, label (or
  placeholder) and place among same-named twins, and says so; the approval check and the click use the
  same element. That was the only browser error in lesson runs. Something truly gone still fails.
- **Browser-use score** (`scripts/eval/browse-tasks.mjs`, `node scripts/eval/run.mjs --set browse`): 24
  tasks on live sites done with their own search boxes, forms and filters (Wikipedia, weather.gov, USAJobs,
  arXiv, eBay, Target, Walmart, IRS...). Graded only against what the site showed in that run, never
  against answers written beforehand: the site's controls used, results for the words asked reached,
  every price, number, year, link and name in the answer found in what the browser returned, and the
  number of items with links asked for. Sites that block fail honestly. In INTELLIGENCE.md.

## Resource use

- **Idle browsers close.** An agent's browser unused for 10 minutes while the agent isn't working is
  closed (cookies saved first); a browser with no agents left shuts down. The next browser call
  starts it again in ~2 s. Measured: 8 Chrome processes back to 4 after the idle sweep.
- **Free GPU when idle** (sidebar): the model unloads after 10 min / 30 min (default) / 1 hour with
  nothing running, or never. An idle model holds ~4-5 GB of VRAM and ~4 GB of RAM; the next task
  reloads it in ~20 s.
- **Search cache on disk** (`data/search-cache.json`, 3 hours, 500 queries): restarts don't repeat
  searches, which also keeps the search engines from rate-limiting this connection.
- **Engine RAM.** llama-server loads the model without mapping the file (`--load-mode none`) and caps
  its prompt cache at 2 GB (`--cache-ram 2048`). Measured: resident RAM 5.5 GB → 1.0 GB at load and
  ~2.8 GB after six different conversations (it could reach 13+ GB before), with the same speed and
  the same 4-second return to an agent after its self-check (re-reading would take ~90 s). Override
  with `AGENT_STUDIO_LOAD_MODE` / `AGENT_STUDIO_CACHE_RAM`.
- **Memory watchdog.** Below 3 GB free RAM, browsers idle for a minute are closed at once and no
  extra browser kinds are started; below 1.5 GB you get a warning. The benchmark waits for 4 GB free
  before each task.
- **WSL** is capped at 4 GB in `%USERPROFILE%\.wslconfig` (it uses ~1 GB for SearXNG, WireGuard and
  the relay; uncapped it could take half the RAM), with `autoMemoryReclaim=gradual`.

## Running in the background

On Windows, the **AgentStudio** scheduled task (runs at logon) starts `run-forever.ps1`, which restarts the
server if it exits and writes logs to `data/logs/`. Start or stop it with
`Start-ScheduledTask AgentStudio` / `Stop-ScheduledTask AgentStudio`.

It also keeps WSL running with a hidden idle session: WSL otherwise stops Ubuntu ~30 seconds after
the last WSL window closes, which took down WireGuard, the example.org relay and SearXNG.

## Made for this computer and your work

- **Machine profile.** At startup Ruvo detects the installed command-line tools, apps,
  Python packages, WSL distros, user folders, and whether it runs elevated (it doesn't, so agents
  know admin-only actions like reading the Security event log will fail). This goes into every
  agent's instructions, so agents stop guessing what exists. See `server/environment.js`.
- **Roles.** Pick one when creating an agent (or change it in the agent's header). Each role adds
  focused instructions and a smaller toolset, which a 9B model uses noticeably better than all tools:
  - **General:** every tool
  - **IT / Security:** PowerShell, files, Python, web research, documents, Windows apps (no browser)
  - **Coder:** files, commands, Python, web docs
  - **Researcher:** web search, page reading, browser, documents, helpers
  - **Office:** Word/Excel/PDF reading and creation, Python for numbers, Windows apps
- **Memory** (sidebar → Memory & playbooks): a folder of notes about you, your work and your setup (see
  "Memory notes"); agents add with `remember` and search with `recall`.
- **Playbooks:** written procedures in `playbooks/*.md` that agents look up with the `playbook`
  tool and follow step by step. Included: pc-health-check, research-report, spreadsheet-analysis,
  document-summary, fix-a-script. Add your own: a `# Title` line, a one-line description, then
  numbered steps.
- **Many files at once:** `for_each` does the same reading job on every file in a folder, every row of a spreadsheet, every part
  of one long document, or a list of links. Each item is read on its own in a short call with fixed fields, every amount, date
  and name is checked against that item (one that isn't there is asked again, then marked), and Ruvo adds up the totals and
  saves the table. An interrupted run goes on where it stopped. When an agent starts reading page after page or file after
  file for such a question, Ruvo turns it back once with a ready `for_each` call.
- **Document tools:** `read_document` reads .docx, .xlsx, .pdf, .csv, and through LibreOffice also
  .doc, .xls, .ppt and .pptx. `create_document` writes .docx from markdown and .xlsx from rows,
  where cells starting with `=` become live Excel formulas. `fetch_url` reads PDFs on the web.
- **`run_python`:** for calculations and pandas analysis instead of doing math in the model's
  head. Needs approval, like any code execution.

## How agents work

| Tool | Approval needed? |
| --- | --- |
| `run_command` (PowerShell on Windows, bash on Linux), `run_python` | Always |
| `browser_type` with submit, `browser_click` on a form submit button | Yes |
| `write_file`, `edit_file`, `create_document` outside the workspace | Yes |
| `read_file`, `read_document`, `for_each` (its table goes in the workspace), `list_dir`, `search_files`, `web_search`, `fetch_url`, other browser tools, `browser_look`, `update_plan`, `remember`, `playbook` | No |

These behaviors keep a small local model effective:
- **Think: Auto.** Reasons at the start of a task and after a failed or denied action, and skips
  reasoning on routine steps. Thinking is capped at 1,536 tokens.
- **Holds the agent to its plan.** If it stops with unfinished plan steps, it's asked to continue
  (up to twice per task).
- **Repairs tool calls** written as text instead of through the tool channel, and stops identical
  repeated calls.
- **Cache-friendly memory.** History is compacted in rare batches near the context limit (see Long-running
  tasks): old page listings become one-line stubs, old output is trimmed, old screenshots are dropped,
  and the oldest turns become progress notes. Between compactions the engine's prompt cache stays
  warm, so each step only processes new tokens.
- **Vision on demand.** `browser_look` sends a screenshot when the text listing isn't enough. The
  screenshot is attached to the tool result, not sent as a separate user message, so the prompt
  cache stays valid.
- **Keeps its reasoning within a task.** Thinking from earlier steps is passed back (Qwen3.5's
  template expects it), which also keeps the prompt identical to what was generated, so the cache
  never rolls back.
- **Web search** uses DuckDuckGo's HTML endpoint. Bing returns unrelated results to automated
  browsers, so it's only a fallback.

Approval cards have **Approve**, **Always allow** (turns on auto-approve for that agent) and
**Deny** (with an optional note to the agent). Keep auto-approve off for agents that read untrusted
web pages, because pages can contain prompt-injection text.

## Layout

- `server/index.js`: HTTP + WebSocket server (127.0.0.1 only, rejects cross-origin sockets)
- `server/agent.js`: agent loop: thinking policy, plan nudges, compaction, approvals
- `server/llm.js`: engine selection and fallback, sampling settings
- `server/llamacpp.js`: llama-server process management, VRAM fitting, model discovery, streaming
- `server/gguf.js`: reads GGUF metadata (architecture, context length, chat template)
- `server/ollama.js`: Ollama client
- `server/tools.js`, `server/browser.js`, `server/search.js`: tools
- `server/factcheck.js`, `server/sources.js`: answer checks and source lists
- `public/`: UI (no build step). On phones (under 700 px wide) it shows one screen at a time: the
  agent list, a conversation (← back, Settings, View), or the browser/plan/files/terminal panel; the
  phone's back gesture steps back through them.

## Settings (environment variables)

- `PORT` (4777), `AGENT_STUDIO_WORKSPACES` (`./workspaces`), `AGENT_STUDIO_MODELS` (`./models`)
- `AGENT_STUDIO_OLLAMA_URL` (`http://127.0.0.1:11434`), `OLLAMA_MODELS` (Ollama's model folder)
- `AGENT_STUDIO_LLAMA_SERVER`: path to a different llama-server build
- `AGENT_STUDIO_FLASH_ATTN=on`: for GPUs where flash attention helps (NVIDIA, RDNA3+)
- `AGENT_STUDIO_MMPROJ_OFFLOAD=auto|on|off`: vision encoder placement (default `auto`, see above)
- `AGENT_STUDIO_SPEC`: llama.cpp `--spec-type` (default `ngram-mod`; `none` to disable)
- `AGENT_STUDIO_REASONING_BUDGET` (1536): maximum thinking tokens per step
- `AGENT_STUDIO_HEADED=1`: show the Chromium window
