# Life tasks: can Ruvo do them today?

Goal: Ruvo manages the user's whole life. This is a list of tasks the user would plausibly
hand to it, each rated against what Ruvo can do. First rated 2026-10-09 (commit `55062d3`);
updated the same day after records, transactions, statement downloads and email, and on 2026-10-12
(v0.3.0) after schedules, notifications with the app closed, onboarding and the daily briefing.

| Mark | Meaning |
|---|---|
| ✅ | **Works**: done in a benchmark or a real run (named in brackets) |
| 🟢 | **Likely works**: the needed tools exist, but this task hasn't been run |
| 🟡 | **Partly**: needs you every time (a sign-in, a 2-step code, a final click), or is unreliable |
| 🔴 | **Can't**: a missing capability; the letters say which (see [Gaps](#gaps)) |

Gap letters: **S** schedules/recurring tasks · **P** notifications that reach you when the app is
closed · **E** email · **C** calendar · **R** a structured store of your bills, policies, dates ·
**U** sending a photo or file from your phone · **W** price watches for anything but travel ·
**A** account sign-ins expire (bank, insurer) · **B** site blocks automated browsers ·
**X** outside what software can do here (calls, texts) · **M** too much judgment for a 9B model ·
**D** by design: money moves and submissions stay with you.

## 1. Money and banking

| # | Task | | Why |
|---|---|---|---|
| 1 | Explain USAA joint account options and how to add your wife | ✅ | [real-usaa] public pages |
| 2 | Check balances in your USAA accounts | 🟡 A | Sign-in card each time; sessions expire |
| 3 | Summarize this month's spending by category | ✅ | transactions, from statements or a bank export downloaded after sign-in (tested) |
| 4 | Analyze a statement CSV/PDF you downloaded | ✅ | [real-budget], [csv-stats] |
| 5 | Build a monthly budget spreadsheet with live formulas | ✅ | [real-budget], formula check |
| 6 | Find recurring subscriptions in statements and total them | ✅ | transactions recurring; saved to records (tested) |
| 7 | Suggest which subscriptions to cancel and how | 🟢 | Research per service |
| 8 | Alert on a low balance or a large charge | 🟡 A | A scheduled task can check imported transactions daily; fresh data needs statements or a sign-in |
| 9 | Remind you before bills are due | 🟢 | records keep due dates; a schedule or the daily briefing tells you |
| 10 | Pay a bill | 🟡 D | Can open and fill the page; you confirm the payment |
| 11 | Move money between accounts | 🔴 D | Never automated, by design |
| 12 | Compare high-yield savings and CD rates | 🟢 | Web research |
| 13 | Track net worth month by month | 🔴 D | Balances aren't stored, by design |
| 14 | Draft a charge dispute letter | ✅ | create_document (.docx) |
| 15 | Check credit score / freeze credit | 🟡 A B | Bureau sites block bots; you sign in |
| 16 | Gather tax documents (W-2s, 1099s) from your files | 🟢 | search_my_files |
| 17 | Estimate this year's tax refund | 🟡 M | Arithmetic is fine; tax rules need checking |
| 18 | File taxes | 🔴 D M | |
| 19 | Explain a confusing fee on a statement | 🟢 | Research |
| 20 | Plan a savings goal (trip, car) with a monthly schedule | 🟢 | run_python + spreadsheet |

## 2. Insurance

| # | Task | | Why |
|---|---|---|---|
| 21 | Explain State Farm coverage options (public info) | ✅ | [real-statefarm] |
| 22 | Explain your own policy from its PDF | 🟢 | read_document; [long-doc] shows long PDFs work |
| 23 | Look up your policy details online | 🟡 A | Sign-in card (State Farm sign-in page is detected) |
| 24 | Shop cheaper auto insurance quotes | 🟡 B D | Quote forms ask for personal data and submission; many sites block bots |
| 25 | Check multi-policy / married discounts for you and your wife | 🟢 | Research |
| 26 | Remind you before renewals | 🟢 | renewals in records + a schedule or the briefing |
| 27 | Walk you through filing a claim, fill the form | 🟡 D | You submit |
| 28 | Compare renters/home insurance | 🟢 | Research |
| 29 | Check whether your card covers rental car insurance | 🟢 | Research (card benefits pages) |

## 3. Travel

| # | Task | | Why |
|---|---|---|---|
| 30 | Cheapest flights for given dates | ✅ | [real-flight] deal_search, 57 s |
| 31 | Car rental with the under-25 fee included | ✅ | [real-car-rental] fee facts per company |
| 32 | Cheapest hotels | ✅ | deal_search hotels (Booking.com) |
| 33 | Watch a flight/car/hotel price and alert on a drop | ✅ | watch_price; alerts now reach your phone with the app closed |
| 34 | General travel deals right now | ✅ | [real-travel-deals] |
| 35 | Plan the ABQ trip: things to do, food, weather | 🟢 | Research |
| 36 | Packing list from the forecast | 🟢 | |
| 37 | Remind you to check in 24 h before the Southwest flight | ✅ | schedule reminder (reminders tested) |
| 38 | Check in automatically | 🟡 D | A scheduled task can open check-in; submitting needs your OK |
| 39 | Track flight status on travel day | 🟢 | scheduled task on travel day |
| 40 | Southwest Rapid Rewards balance | 🟡 A | |
| 41 | Passport/REAL ID steps and forms | 🟢 | Research; filling 🟡 D |
| 42 | Compare airport vs off-airport rental pickup | 🟢 | |

## 4. Shopping and deals

| # | Task | | Why |
|---|---|---|---|
| 43 | Best price for a product across stores | 🟡 B | Search works; some stores block bots |
| 44 | Watch a product's price | 🟢 | a scheduled task that checks the price (watch_price only covers travel) |
| 45 | Compare products and reviews ("best vacuum under $200") | 🟢 | research-report playbook |
| 46 | Amazon order history and returns | 🟡 A | Sign-in page detected and tested up to sign-in |
| 47 | Track packages | 🟢 | email search for shipping updates (untested on your mailbox) |
| 48 | Find coupon codes | 🟢 | Quality varies |
| 49 | Grocery list and cheapest store | 🟡 B | |
| 50 | Watch Black Friday deals for a list of items | 🟢 | scheduled task searching deals daily |
| 51 | Buy something | 🔴 D | Fill the cart 🟡; you check out |
| 52 | Resell an item: price it from sold listings | 🟢 | eBay sold listings |

## 5. Email and messages

| # | Task | | Why |
|---|---|---|---|
| 53 | Summarize your inbox; flag what matters | 🟢 | email (untested on your mailbox) |
| 54 | Unsubscribe from newsletters | 🟡 D | Finds them; unsubscribe links need your OK |
| 55 | Draft a reply you paste yourself | ✅ | Writing |
| 56 | Send an email for you | 🟢 | email send; you approve every message |
| 57 | Find an email or attachment (a receipt, a confirmation) | 🟢 | email search + save_attachment |
| 58 | Write a formal letter (complaint, dispute) | ✅ | .docx |
| 59 | Call or text someone, make phone appointments | 🔴 X | Can write a script for the call |

## 6. Calendar, reminders, routines

| # | Task | | Why |
|---|---|---|---|
| 60 | What's on your calendar this week | 🔴 C | |
| 61 | Add an event / book an online appointment | 🟡 C D B | Booking forms with your OK |
| 62 | "Remind me Friday to ..." | ✅ | schedule reminder (tested) |
| 63 | Morning briefing: weather, calendar, bills, news, deals | 🟢 | daily-briefing playbook + schedule (no calendar yet) |
| 64 | Weekly review: what's due, what changed | 🟢 | scheduled task from records |
| 65 | Birthday/anniversary reminders with gift ideas | 🟢 | yearly reminders; gift ideas on demand |
| 66 | Countdown and to-dos for the trip | 🟢 | scheduled task |

## 7. Home and car

| # | Task | | Why |
|---|---|---|---|
| 67 | Maintenance schedule for your car | 🟢 | Research |
| 68 | Remind you of oil changes / registration | 🟢 | reminders (registration in records) |
| 69 | Recall check by VIN | 🟢 | NHTSA site |
| 70 | Find a mechanic/plumber with good reviews | 🟡 B | Yelp blocks bots |
| 71 | Compare electricity/internet plans | 🟢 | |
| 72 | Answer questions from your lease | ✅ | [my-lease] |
| 73 | Track warranties and receipts | 🟡 U | records + email receipts; phone photos can't be sent yet |
| 74 | Moving checklist | 🟢 | |
| 75 | Car buying: fair price, loan math | 🟢 | Research + run_python |

## 8. Health

| # | Task | | Why |
|---|---|---|---|
| 76 | Find an in-network doctor | 🟡 A B | Insurer portals |
| 77 | Book an appointment online | 🟡 D B | |
| 78 | Medication/appointment reminders | 🟢 | reminders (health details aren't saved to records, by design) |
| 79 | Explain a lab report in plain words | 🟡 M | Reads it; needs a doctor's view |
| 80 | Compare health plans at open enrollment | 🟡 M | |

## 9. PC, phone and home lab

| # | Task | | Why |
|---|---|---|---|
| 81 | PC health check | ✅ | [real-pc-health] pc_health, 110 s |
| 82 | Find large files, free disk space | ✅ | [largest-files]; deletes ask first |
| 83 | Security advisories for your software | ✅ | [cve] |
| 84 | Check Windows updates and versions | 🟢 | Read-only commands |
| 85 | Back up important folders | 🟢 | Commands ask first |
| 86 | Organize Downloads | 🟢 | Moves ask first |
| 87 | Change a Windows setting through the app | 🟢 | Desktop tools; [desktop-read] |
| 88 | Fix or write a script | ✅ | [bugfix] [refactor] [hidden-bug] |
| 89 | Check WireGuard/VPS/example.org status | 🟢 | IT role, WSL commands |
| 90 | Watch example.org uptime and tell you when it's down | 🟢 | scheduled task every hour |
| 91 | Save a reusable tool (price checker, log parser) | ✅ | [save-tool] [use-tool] |

## 10. Work and career

| # | Task | | Why |
|---|---|---|---|
| 92 | Update your resume | 🟢 | search_my_files finds it; .docx out |
| 93 | Find jobs that fit your resume | 🟡 B A | Indeed blocks bots; LinkedIn needs sign-in |
| 94 | Write a cover letter | 🟢 | |
| 95 | Salary research | 🟢 | |
| 96 | Certification study plan | 🟢 | |
| 97 | Weekly new-jobs digest | 🟡 B | scheduled task; Indeed blocks bots |

## 11. News and learning

| # | Task | | Why |
|---|---|---|---|
| 98 | AI news and rumors, checked | ✅ | [real-ai-rumors] |
| 99 | Research any question with sources | ✅ | [research-fact] [multi-hop], fact check |
| 100 | Summarize a long PDF or document | ✅ | [long-doc], playbook |
| 101 | Summarize a YouTube video | 🟡 | No transcript tool; works from descriptions only |
| 102 | Daily AI news digest | 🟢 | scheduled task |
| 103 | Learning plan for a new skill | 🟢 | |

## 12. Family and home life

| # | Task | | Why |
|---|---|---|---|
| 104 | Joint finances overview with your wife | 🟡 A | |
| 105 | Date night: restaurants, availability | 🟡 B D | Reservation forms with your OK |
| 106 | Plan a weekend trip within a budget | 🟢 | deal_search + research |
| 107 | Meal plan and grocery list | 🟢 | |
| 108 | Shared to-do list you both see | 🔴 R | |

## 13. Documents and admin

| # | Task | | Why |
|---|---|---|---|
| 109 | Find a document on your PC/Drive (title, lease, policy) | ✅ | search_my_files, 15,600 files |
| 110 | Convert or combine documents (docx → xlsx etc.) | ✅ | [docx-to-xlsx] |
| 111 | Fill in a PDF form | 🔴 | No PDF form tool (run_python could, untested) |
| 112 | Turn a phone photo of a document into a file | 🔴 U | No upload from the app |
| 113 | Read a receipt photo | 🔴 U | Vision exists, but you can't send it a photo |
| 114 | Renew your car registration / license | 🟡 A D | |
| 115 | Organize your Drive folders | 🟢 | Moves ask first |

## 14. Using Ruvo itself

| # | Task | | Why |
|---|---|---|---|
| 116 | Give a task from your phone and get the result | ✅ | example.org |
| 117 | Get told when an agent needs you while the app is closed | 🟢 | Web Push (tested against a local push service; turn on per device) |
| 118 | Sign in to a site for an agent from your phone | ✅ | Sign-in card + Take control, tested on USAA |
| 119 | Run several tasks at once | 🟡 | One model; tasks queue (one at a time keeps full context) |
| 120 | Long tasks that run unattended for hours | ✅ | Work budget, resume after restart |

## Totals

| | Count | Share |
|---|---|---|
| ✅ Works | 30 | 25% |
| 🟢 Likely works (untested) | 52 | 43% |
| 🟡 Partly (needs you each time) | 28 | 23% |
| 🔴 Can't | 10 | 8% |

First rating (v0.1): 26 ✅, 35 🟢, 24 🟡, 35 🔴. After records, transactions and email (v0.2):
28 ✅, 38 🟢, 25 🟡, 29 🔴. After schedules and notifications (v0.3): the table above. Four of the
remaining 🔴 are by design (moving money, buying, filing taxes, storing balances); the others need
a calendar, photo/file upload from the phone, a PDF form tool, a shared to-do list, or phone calls.

## Gaps

Ranked by how many of the 120 tasks each one holds back (a task can have several).

1. **S: schedules and recurring tasks** (18 tasks). ✅ Done in v0.3.0 (`schedule`). Nothing runs on its own except price watches.
   Needed: "every morning", "every Friday", "on Jan 22 at 8:20 AM" tasks that start an agent, plus a
   morning briefing built on it.
2. **P: notifications when the app is closed** (14 tasks, and every scheduled task needs it). ✅ Done in v0.3.0 (Web Push).
   Alerts reach you only while a Ruvo tab is open. Web Push through the service worker
   (payload encrypted end to end) would reach the phone with the app closed.
3. **R: a life records store** (8 tasks). ✅ Done: `records` (see README). Bills, due dates, policies, renewals, subscriptions,
   warranties, birthdays as structured records agents read and update. Memory is free text today.
4. **E and C: email and calendar** (8 tasks). ✅ Email done (`email`); calendar still missing. Gmail over IMAP with an app password and Google
   Calendar's private calendar address keep everything local, with no browser sign-in that Google
   may block.
5. **U: files and photos from your phone** (3 tasks). Attach a receipt, a bill, a letter in chat;
   the vision model or read_document takes it from there.
6. **W: price watches for any product** (2 tasks). Extend watch_price beyond flights, cars and hotels.
7. **A: expiring sign-ins** (11 tasks). Eased: spending comes from imported statements and bank exports (`transactions`), and the sign-in card asks for "Remember this device". Banks end sessions quickly by design, so the
   sign-in card will come up for most balance checks. Monthly statement downloads (CSV) avoid it for
   spending analysis.
8. **B: bot walls** (10 tasks: Yelp, Indeed, credit bureaus, some stores): unchanged; sources around them.
9. **M: judgment-heavy work** (4 tasks: taxes, health): the 9B model can gather and compute but its
   conclusions need checking.
10. **D: money moves and submissions** stay with you on purpose (11 tasks).

## Next steps

- Run the 35 🟢 tasks through Ruvo agents as a benchmark set, so each becomes ✅ or a
  fix.
- Build S + P first (schedules, the morning briefing, push notifications), then R, then E/C.
