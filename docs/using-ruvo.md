# Using Ruvo and its tools

A guide for using Ruvo: three ways to run tasks, from most hands-off to most direct.

| Way | Uses the AI model? | Best for |
|---|---|---|
| [1. The app](#1-the-app) | Yes | Everyday tasks, anything that needs you (sign-ins, approvals) |
| [2. `ask.mjs`](#2-asking-from-a-terminal-askmjs) | Yes | Handing a task to an agent from a terminal, with a verdict |
| [3. `tool.mjs`](#3-running-a-tool-directly-toolmjs) | **No** | Running one tool yourself: instant, exact, no model, no GPU |

All commands run from the repo folder (for example `cd C:\Users\you\ruvo`, or `cd ~/ruvo` on Linux).
They work in PowerShell 7, Git Bash and Linux shells.

---

## 1. The app

**Open it:** double-click `start.bat` on Windows or run `./start.sh` on Linux (or `npm start` on either), then go to **http://localhost:4777** on this PC. Remote access (for example from your phone through Cloudflare Access on your own domain) is optional and off by default; see "Login and remote access" in the [full guide](guide.md).

**Use it:** type a task in plain words, e.g. *"Find the cheapest hotel in Rio Rancho for January 23 to 26"*. An agent picks the tools and works through the task step by step, and you can watch each step.

**Buttons you'll meet:**
- **Approve / Deny:** anything that sends, books, pays, submits, or types your personal details into a site stops and asks first. Nothing goes out without your click.
- **Sign in now / Take control:** when a site needs your account, or shows a "press and hold" check, you take over the agent's browser, do it yourself, and press **Done**. The agent never types passwords or solves CAPTCHAs.
- **Email** (sidebar): connect accounts with an app password (Gmail requires one). Then agents can triage, search and draft. Sending always asks.
- **Settings:** memory folder, models, auto-apply for job applications (off unless you turn it on), autopilot.

**Memory:** tell an agent a lasting fact ("I'm 23", "my car is a 2019 Civic") and it saves it. Notes live in `data/memory` as Markdown files you can edit, and they work as an Obsidian vault.

---

## 2. Asking from a terminal (`ask.mjs`)

The same agents as the app, without the window. You get the answer, a verdict (clean, self-corrected, or problem), and anything that went wrong. Ruvo must be running.

```powershell
node scripts/ask.mjs "What's the weather in Springfield tomorrow?"
node scripts/ask.mjs "Find 3 remote help desk jobs" --timeout 15
node scripts/ask.mjs "..." --workspace C:\path\to\folder   # work on files in that folder
node scripts/ask.mjs --show <run file>                     # the whole run: every tool call and result
node scripts/ask.mjs --report --days 7                     # how well Ruvo has been doing
```

Approvals are **denied** here unless you add `--allow-approvals`, so a terminal task can't send or book anything by accident. Every run is saved in `data/ask-runs/`.

---

## 3. Running a tool directly (`tool.mjs`)

**No AI involved:** this runs the same code the agents call, with the arguments you give. It's the fastest and most exact way when you already know which tool you want. It needs neither the model nor the GPU, and the app doesn't have to be running.

```powershell
node scripts/tool.mjs --list                       # every tool and what it does
node scripts/tool.mjs <tool> '<json arguments>'
```

Put the arguments in single quotes as JSON, like the examples below. Tools that send, book, pay, or write outside a workspace are **refused** here; use the app for those. `tool.mjs` uses its own separate browser, never your signed-in Agent profile.

### Cybersecurity and OSINT: `security`

Passive lookups from official free sources: NIST NVD, CISA's Known Exploited list, FIRST EPSS, RDAP/WHOIS and crt.sh. No accounts or API keys.

```powershell
# A CVE: CVSS, whether CISA lists it as exploited in the wild (ransomware use, due date), EPSS, advisories
node scripts/tool.mjs security '{"action":"cve","id":"CVE-2024-3400"}'
# CVEs for a product, newest first, with exploited ones marked
node scripts/tool.mjs security '{"action":"cve","query":"ivanti connect secure"}'
# Who registered a domain or owns an IP (falls back to classic WHOIS for .edu and others without RDAP)
node scripts/tool.mjs security '{"action":"whois","target":"school.edu"}'
node scripts/tool.mjs security '{"action":"whois","target":"8.8.8.8"}'
# DNS records plus email-spoofing defenses: SPF, DMARC policy, DKIM, and the weak spots
node scripts/tool.mjs security '{"action":"dns","target":"school.edu"}'
# Subdomains seen in certificate transparency logs
node scripts/tool.mjs security '{"action":"subdomains","target":"school.edu"}'
# A website's security headers (graded A-F), version leaks, TLS certificate and expiry
node scripts/tool.mjs security '{"action":"site","target":"https://school.edu"}'
# Phishing signs in an email's headers (Gmail: More > Show original). Save the headers as headers.txt, then (PowerShell):
node scripts/tool.mjs security ('{"action":"email_headers","raw":' + (Get-Content headers.txt -Raw | ConvertTo-Json) + '}')
# Or paste the headers into the app: "Is this email phishing? <headers>"
```

`ports` (which common ports answer on this PC or your home network) asks for approval, so run it from the app: *"Check which ports are open on 192.168.1.1"*. It refuses any address outside your own network, and agents can't get around that with nmap or other scanners through `run_command`. There's no people-search: these tools look up infrastructure, not individuals.

### Travel and prices: `deal_search`, `travel_agent`, `watch_price`, `itinerary`

```powershell
node scripts/tool.mjs deal_search '{"kind":"flight","from":"BNA","to":"DEN","depart":"2027-01-23","return":"2027-01-26"}'
node scripts/tool.mjs deal_search '{"kind":"hotel","where":"Rio Rancho, NM","checkin":"2027-01-23","checkout":"2027-01-26","adults":1}'
node scripts/tool.mjs deal_search '{"kind":"car","where":"ABQ","pickup":"2027-01-23 15:00","dropoff":"2027-01-26 08:00","driver_age":23}'
node scripts/tool.mjs deal_search '{"kind":"stay","where":"Rio Rancho, NM","checkin":"2027-01-23","checkout":"2027-01-26"}'   # hotels vs Airbnb
node scripts/tool.mjs deal_search '{"kind":"product","query":"PS5 Slim disc"}'                # one item at the big stores
node scripts/tool.mjs deal_search '{"kind":"grocery","zip":"37172","query":"chicken"}'          # weekly ads
node scripts/tool.mjs deal_search '{"kind":"gas","zip":"37172"}'                            # gas nearby, cheapest first (query: diesel, premium...)
node scripts/tool.mjs deal_search '{"kind":"size","query":"hoka clifton 9","gender":"men","sizes":"10","width":"wide"}'
node scripts/tool.mjs travel_agent '{"command":"trip","from":"BNA","to":"ABQ","depart":"2027-01-23","return":"2027-01-26"}'  # slower, thorough
```

`watch_price` (alerts when a price drops) saves a watch, so set it up from the app.

### Exact math and facts: `money`, `dates`, `units`, `lookup`, `weather`, `places`, `directions`

```powershell
node scripts/tool.mjs money '{"action":"loan","amount":25000,"rate":6.9,"years":5}'
node scripts/tool.mjs money '{"action":"split","amount":86.40,"tip_percent":18,"people":3}'
node scripts/tool.mjs money '{"action":"convert","amount":100,"from":"USD","to":"EUR"}'
node scripts/tool.mjs dates '{"action":"between","start":"2026-10-31","end":"2027-01-23"}'
node scripts/tool.mjs dates '{"action":"holidays","year":2027,"country":"US"}'
node scripts/tool.mjs units '{"value":5,"from":"miles","to":"km"}'
node scripts/tool.mjs lookup '{"kind":"recalls","year":2019,"make":"Honda","model":"Civic"}'
node scripts/tool.mjs lookup '{"kind":"drug","query":"ibuprofen"}'
node scripts/tool.mjs weather '{"location":"Springfield, TN","days":3}'
node scripts/tool.mjs places '{"what":"urgent care","location":"Springfield, TN"}'
node scripts/tool.mjs directions '{"from":"Springfield, TN","to":"New Orleans, LA"}'
```

### Research and the web: `research`, `web_search`, `fetch_url`

```powershell
node scripts/tool.mjs research '{"question":"What is the 2026 HSA contribution limit?"}'
node scripts/tool.mjs web_search '{"query":"CompTIA CySA+ exam cost 2026"}'
node scripts/tool.mjs fetch_url '{"url":"https://www.cisa.gov/known-exploited-vulnerabilities-catalog","find":"Ivanti"}'
```

### Jobs: `job_search`, `job_hunt`, `job_applications`

```powershell
node scripts/tool.mjs job_search '{"query":"SOC analyst, security analyst","level":"entry","location":"remote"}'
# Which postings your saved answers fully cover (READY) and which need answers
node scripts/tool.mjs job_hunt '{"titles":"help desk, IT support","location":"remote","profile_file":"C:/Users/you/Documents/Job Applications 2026-10/application-profile.json"}'
node scripts/tool.mjs job_applications '{"action":"list"}'
```

Filling in and submitting applications happens in the app (`fill_form`, with your Approve).

### Your files and data: `search_my_files`, `read_document`, `for_each`, `create_document`, `records`, `transactions`

```powershell
node scripts/tool.mjs search_my_files '{"query":"lease move-out notice"}'
node scripts/tool.mjs read_document '{"path":"C:/Users/you/Documents/lease.docx"}'
node scripts/tool.mjs records '{"action":"upcoming","days":30}'           # bills, renewals, appointments
node scripts/tool.mjs transactions '{"action":"summary","from":"2026-09-01","to":"2026-09-30"}'
node scripts/tool.mjs transactions '{"action":"recurring"}'                # subscriptions found in statements
```

`for_each` reads with the agent's own model, so it runs inside a task. Ask in plain words, in the app or from the terminal:

```powershell
node scripts/ask.mjs "How much did I spend in total and per category on the receipts in the receipts folder?" --workspace C:/Users/you/Documents/2026
node scripts/ask.mjs "List every fee and deadline in lease.pdf, with the page" --workspace C:/Users/you/Documents
```

It reads every file, row or page on its own, checks each value against it, adds up the totals itself and saves the table
next to your files. `node scripts/eval/many-items.mjs` measures it on your PC with answers known in advance.

Adding records, importing statements and reminders (`schedule`) change your data: do those from the app.

### This PC: `pc_health`, `model_scout`, `backup`

```powershell
node scripts/tool.mjs pc_health      # disk, memory, CPU and GPU temperatures, updates, startup programs, errors
node scripts/tool.mjs model_scout    # better local AI models that would fit this PC
```

`backup` copies Ruvo's data (never sign-ins or financial records) to your configured backup folder (`backupDir` in Settings). It's also `node scripts/backup-drive.mjs`.

### Tools only agents use

The browser tools (`browser_open`, `browser_click`, `fill_form`...), desktop control (`desktop_*`), `run_python`, `delegate`, `remember`/`recall` and `update_plan` only make sense inside an agent's step-by-step work. Ask for those in the app.

---

## Checking how well it's doing

```powershell
node scripts/eval/intelligence.mjs --goal              # the Summit goal: which of its lines are met
node scripts/ask.mjs --report                          # recent real tasks: verdicts and speed
node scripts/eval/run.mjs --set security --label sec-1  # a benchmark set (lessons, webqa, browse, browse-hard, goal, act, apply, security)
node scripts/eval/unit.mjs                             # all quick tests (about a minute, no model)
```

Benchmark runs use the GPU for hours. They stop on their own at high GPU or CPU temperatures.

---

## Safety rules built in

- Sending, booking, paying, submitting, and typing your personal details into a site **always ask first**.
- Agents **never type passwords**: sign-ins go to you with **Take control**.
- **CAPTCHAs are never solved by the agent**: you do them, or the site is skipped.
- Test runs (`workspaces/eval`) **never change your real data**: no real reminders, records, imports or email.
- **Local models by default.** Cloud models are off until you turn them on in **Settings → Cloud models**, and each
  provider receives nothing until you tick **Allow … to receive my data** (you can untick it any time; it applies to
  the next call). To add one: in Settings add the provider with its https address and the models you want, and paste its API key
  there (stored encrypted; agents can't read it). An environment variable works too: give its **name** (for example
  `OPENROUTER_API_KEY`) instead. Add the models you want (for example `anthropic/claude-sonnet-5.5`). Cloud models then appear in the model list as
  `cloud:<provider>/<model>`. Agents can't change these permissions.
- **MCP, both ways, off by default** (Settings → MCP).
  - *Other AI apps using Ruvo:* tick **Let other AI apps use these Ruvo tools** and choose which public
    lookups to offer (web search, page reading, weather, deals...). Your email, files, memory, browser and commands can
    never be offered, local and home-network addresses are refused, and calls are logged in `data/mcp-log.jsonl`.
    Settings shows the command to connect Claude Code. What the tools return goes to that app.
  - *Agents using MCP servers:* add a server (the program, its arguments one per line, and the names of any environment
    variables it may see, such as `GITHUB_TOKEN`). It starts with no permission: tick **Allow agents to use it**. Every
    call then asks you first unless you tick **Run without asking**. Changing a server's program removes its
    permission. Agents can't add or allow servers.
- **Auto-apply** for jobs is off unless you turn it on in Settings.
- Data stays on this PC: the AI model runs locally, and only the searches and lookups themselves go out.
