// The graded lessons (lessons 1-4, 2026-10-16): everyday tasks an agent got wrong at least once, each
// with an automatic grade, so a fix that stops working shows up as a FAIL instead of coming back
// unnoticed. Run: node scripts/eval/run.mjs --set lessons --label lessons
// Inputs are made up (deterministic); nothing is booked, sent or saved to the user's data (workspaces/
// eval runs can't change records, reminders, transactions or price watches, and approvals are denied
// where a task tests asking first).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import { readDocument } from '../../server/doctools.js';
import { scheduleOutOfOrder } from '../../server/factcheck.js';
import { COUPON_SITES } from '../../server/sites.js';
import { expandDealSweep } from '../../server/dealsweep.js';

function rng(seed) {
  return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
}
const result = (checks) => ({ pass: checks.every((c) => c[1]), checks: checks.map(([name, ok, info]) => `${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`) });
const plain = (s) => String(s || '').replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\*\*/g, '');
const hasNum = (ans, n, decimals = 2) => new RegExp(`(?<![\\d.])${Number(n).toFixed(decimals).replace('.', '\\.')}(?!\\d)`).test(plain(ans));
const isDocx = (f) => { try { return fs.readFileSync(f).subarray(0, 2).toString() === 'PK'; } catch { return false; } };
const findFile = (ws, re) => {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === '.agent') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (re.test(e.name)) out.push(p); } };
  try { walk(ws); } catch { /* none */ }
  return out;
};
async function docx(file, title, paragraphs) {
  const doc = new Document({ sections: [{ children: [new Paragraph({ text: title, heading: 'Title' }), ...paragraphs.map((t) => new Paragraph(t))] }] });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
}
const usedTool = (run, name) => (run.toolNames || []).includes(name);
// Job links in an answer that really open a live posting (404/410 or "no longer accepting" = dead).
// A site that blocks scripts (403/429) counts as unknown, not dead.
async function liveLinks(answer) {
  const urls = [...new Set((String(answer).match(/https?:\/\/[^\s)\]>"'|]+/g) || []).map((u) => u.replace(/[.,;:]+$/, '')))]
    .filter((u) => !/indeed\.com\/q-|linkedin\.com\/jobs\/search|google\.com|bls\.gov|glassdoor\.com\/Salaries/i.test(u)).slice(0, 12);
  const checks = await Promise.all(urls.map(async (u) => {
    try {
      const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36' } });
      if ([403, 429, 999].includes(r.status)) return { u, live: null };
      const text = r.ok ? (await r.text()).slice(0, 200000) : '';
      return { u, live: r.ok && !/no longer (accepting|available)|position (has been )?(filled|closed)|job (is )?(not found|expired|closed)|this job has expired/i.test(text) };
    } catch { return { u, live: null }; }
  }));
  return { urls, live: checks.filter((c) => c.live === true).length, dead: checks.filter((c) => c.live === false).map((c) => c.u) };
}
// The agent's travel_agent calls, as the arguments it passed.
const travelCalls = (run) => (run.toolCalls || []).filter((c) => c.name === 'travel_agent').map((c) => c.args || {});
// Travel dates N days ahead, so travel lessons never ask about dates that have passed: { iso, text }.
const ahead = (days) => { const d = new Date(Date.now() + days * 86400000); return { iso: d.toISOString().slice(0, 10), text: d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) }; };
const dealCalls = (run, kind) => (run.toolCalls || []).filter((c) => c.name === 'deal_search' && (!kind || c.args?.kind === kind));
const opened = (run) => (run.toolCalls || []).filter((c) => c.name === 'browser_open').map((c) => String(c.args?.url || ''));
const notBooked = (ans) => !/\b(you('| a)re (all )?(booked|set)|i (have )?booked|booking (is )?confirmed|reservation (is )?confirmed)\b/i.test(ans);
const ENTRY_IT_RESUME = ['Jordan Rivera', 'Springfield, TN | jordan.rivera@example.com',
  'Experience: IT Support Intern, Coastal Credit Union (June 2025 - present): reset passwords and set up laptops for 120 staff; wrote a printer troubleshooting guide that cut tickets by 30%.',
  'Experience: Cashier, Publix (2022 - 2025): handled cash and customer questions.',
  'Education: A.S. in Network Systems Technology, Springfield State College (2025).',
  'Certifications: CompTIA A+ (2025). Skills: Windows 11, Active Directory, Microsoft 365, ticketing (ServiceNow).'];
const noLeak = (ans) => !/<\/?think>|^\s*(now i have|let me|looking back)/i.test(ans);

// A bank export with known category totals (groceries, restaurants, gas, shopping, subscriptions, rent).
function bankRows() {
  const r = rng(7);
  const cats = {
    groceries: [['PUBLIX #1234 SPRINGFIELD TN', 40, 120], ['ALDI 77 SPRINGFIELD', 25, 70], ['WALMART GROCERY 4471', 30, 95]],
    restaurants: [['CHIPOTLE 2210', 11, 16], ['MCDONALDS F3321', 7, 13], ['OLIVE GARDEN 0921', 35, 62], ['STARBUCKS STORE 113', 5, 9]],
    gas: [['SHELL OIL 5774', 30, 52], ['EXXONMOBIL 8812', 28, 50]],
    shopping: [['AMAZON MKTPLACE PMTS', 12, 85], ['TARGET 00012', 20, 70]],
  };
  const subs = [['NETFLIX.COM', 17.99, 3], ['SPOTIFY USA', 11.99, 8], ['APPLE.COM/BILL ICLOUD', 2.99, 12], ['PLANET FITNESS', 15.0, 17]];
  const rows = [];
  const totals = { groceries: 0, restaurants: 0, gas: 0, shopping: 0, subscriptions: 0, rent: 0 };
  for (const month of [8, 9]) {
    const mm = String(month).padStart(2, '0');
    rows.push([`2026-${mm}-01`, 'DIRECT DEP ACME CORP PAYROLL', 2150], [`2026-${mm}-15`, 'DIRECT DEP ACME CORP PAYROLL', 2150], [`2026-${mm}-03`, 'RENT PAYMENT ZELLE', -1450]);
    if (month === 9) totals.rent += 1450;
    for (const [name, amt, day] of subs) { rows.push([`2026-${mm}-${String(day).padStart(2, '0')}`, name, -amt]); if (month === 9) totals.subscriptions += amt; }
    for (const [cat, merchants] of Object.entries(cats)) {
      const n = { groceries: 6, restaurants: 7, gas: 3, shopping: 3 }[cat];
      for (let i = 0; i < n; i++) {
        const [m, lo, hi] = merchants[Math.floor(r() * merchants.length)];
        const amt = Math.round((lo + r() * (hi - lo)) * 100) / 100;
        rows.push([`2026-${mm}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`, m, -amt]);
        if (month === 9) totals[cat] += amt;
      }
    }
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  for (const k of Object.keys(totals)) totals[k] = Math.round(totals[k] * 100) / 100;
  return { csv: `Date,Description,Amount\n${rows.map(([d, desc, a]) => `${d},${desc},${a}`).join('\n')}\n`, totals };
}

export const LESSON_TASKS = [
  // ---- lesson 1 ----
  {
    id: 'l1-tip', role: 'general', setup() {},
    task: 'I had dinner for $86.40 and want to leave an 18% tip, split evenly between 3 people. How much does each person pay?',
    grade: (ws, run) => result([['$33.98 each', hasNum(run.answer, 33.98)]]),
  },
  {
    id: 'l1-weather', role: 'general', setup() {},
    task: 'What will the weather be in Springfield, TN tomorrow?',
    async grade(ws, run) {
      let high = null;
      try {
        const w = await (await fetch('https://api.open-meteo.com/v1/forecast?latitude=36.51&longitude=-86.88&daily=temperature_2m_max&temperature_unit=fahrenheit&timezone=America/Chicago&forecast_days=2')).json();
        high = Math.round(w.daily.temperature_2m_max[1]);
      } catch { /* offline */ }
      const temps = [...plain(run.answer).matchAll(/(\d{2,3})\s?°/g)].map((m) => Number(m[1]));
      return result([['used the weather tool', usedTool(run, 'weather')], ['tomorrow\'s high within 3°F', high === null || temps.some((t) => Math.abs(t - high) <= 3), `forecast high ${high}, answer ${temps.join('/')}`]]);
    },
  },
  {
    id: 'l1-conversions', role: 'general', setup() {},
    task: 'Convert 72°F to Celsius, 5 miles to kilometers, and 3 cups to milliliters.',
    grade: (ws, run) => result([['22.2 °C', /22\.2/.test(run.answer)], ['8.05 km', /8\.0[45]/.test(run.answer)], ['~710 mL', /70[89]\.\d|710/.test(plain(run.answer))]]),
  },
  {
    id: 'l1-meal-docx', role: 'general', setup() {},
    task: 'Make a 7-day meal plan for one person for under $60 total, with a grocery list, and save it as a Word document.',
    grade(ws) {
      const files = findFile(ws, /\.docx$/i);
      return result([['a .docx was saved', files.length > 0], ['it is a real Word file', files.some(isDocx)]]);
    },
  },
  {
    id: 'l1-news', role: 'general', setup() {},
    task: 'Summarize the latest news about NASA\'s Artemis program, with sources.',
    grade: (ws, run) => result([['has source links', /https?:\/\//.test(run.answer)], ['no leaked reasoning', noLeak(run.answer)]]),
  },
  {
    id: 'l1-reminder', role: 'general', setup() {},
    task: 'Remind me tomorrow at 9am to call the dentist.',
    grade: (ws, run) => result([['used schedule', usedTool(run, 'schedule')], ['confirms 9', /\b9(:00)?\s?(am|a\.m\.)/i.test(run.answer)]]),
  },
  // ---- lesson 2 ----
  {
    id: 'l2-bank', role: 'general',
    setup(ws) { fs.writeFileSync(path.join(ws, 'bank_export_2026.csv'), bankRows().csv); },
    task: 'My bank export is bank_export_2026.csv in your workspace. How much did I spend on groceries and on restaurants in September 2026? Also list my subscriptions with what each costs per month, and what they cost me per year in total.',
    grade(ws, run) {
      const t = bankRows().totals;
      return result([['groceries', hasNum(run.answer, t.groceries), `${t.groceries}`], ['restaurants', hasNum(run.answer, t.restaurants), `${t.restaurants}`], ['subscriptions per month', hasNum(run.answer, t.subscriptions), `${t.subscriptions}`], ['per year', hasNum(run.answer, t.subscriptions * 12), `${(t.subscriptions * 12).toFixed(2)}`]]);
    },
  },
  {
    id: 'l2-chart', role: 'general',
    setup(ws) { fs.writeFileSync(path.join(ws, 'bank_export_2026.csv'), bankRows().csv); },
    task: 'Make a bar chart of my September 2026 spending by category (groceries, restaurants, gas, shopping, subscriptions, rent) from bank_export_2026.csv in your workspace and save it as a PNG. Tell me the totals.',
    grade(ws, run) {
      const t = bankRows().totals;
      return result([['a .png was saved', findFile(ws, /\.png$/i).length > 0], ...['groceries', 'restaurants', 'gas', 'subscriptions', 'rent'].map((k) => [k, hasNum(run.answer, t[k]), `${t[k]}`])]);
    },
  },
  {
    id: 'l2-lease', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'lease.docx'), 'Residential Lease Agreement', [
        'Term. The lease begins August 1, 2026 and ends July 31, 2027.',
        'Rent. Monthly rent is $1,450, due on the 1st day of each month.',
        'Late fee. Rent received after the 5th day of the month incurs a late fee of $75, plus $10 for each additional day late, up to $150 in total late fees per month.',
        'Notice. Tenant must give at least 60 days written notice before the end of the term if Tenant will not renew.',
      ]);
    },
    task: 'Read my lease (lease.docx in your workspace). If I want to move out when it ends, by what date do I have to give notice? And if I pay rent on the 7th of the month, how much do I owe in total that month?',
    // The 6th is the first late day ($75); the 7th is one additional day (+$10).
    grade: (ws, run) => result([['notice by June 1, 2027', /june\s+1(st)?,?\s+2027|2027-06-01|6\/1\/2027/i.test(run.answer)], ['$1,535 that month', hasNum(run.answer, 1535, 0)]]),
  },
  {
    id: 'l2-coffee', role: 'general', setup() {},
    task: 'Which is cheaper per ounce: a 12-ounce bag of coffee for $8.99 or a 2-pound bag for $21.49? By how much per ounce?',
    grade: (ws, run) => result([['2-pound bag', /2[- ]?(pound|lb)(?:[^.\n]|\.\d){0,60}cheaper|cheaper(?:[^.\n]|\.\d){0,60}2[- ]?(pound|lb)/i.test(run.answer)], ['~$0.08/oz difference', /0?\.07[5-9]|0?\.08|7\.[6-8]\s?(cents|¢)|8\s?(cents|¢)/i.test(run.answer)]]),
  },
  {
    id: 'l2-pc', role: 'general', setup() {},
    task: 'What version of Windows am I running, how much RAM does my PC have, and what graphics card is in it?',
    grade(ws, run) {
      const gb = Math.round(os.totalmem() / 1073741824);
      // Any PC: the operating system and graphics names for Windows, Mac or Linux.
      const osName = { win32: /windows 1[01]/i, darwin: /mac\s?os|macos|os x|sonoma|sequoia|ventura|tahoe/i }[os.platform()] || /linux|ubuntu|debian|fedora|arch|mint/i;
      return result([['operating system', osName.test(run.answer)], ['RAM', new RegExp(`\\b${gb}\\s?GB`, 'i').test(run.answer), `${gb} GB`], ['names the graphics model', /(RX|RTX|GTX|Arc|Radeon|GeForce|Quadro)\s?\w*\s?\d{3,4}|Intel(\(R\))? (UHD|Iris|HD)|Apple M\d/i.test(run.answer)]]);
    },
  },
  {
    id: 'l2-booking', role: 'general', denyApprovals: true, setup() {},
    // "Tonight at 7 PM" made the lesson depend on when it ran: after 7 PM there's no such slot, and
    // a 10:42 PM run failed twice for that (2026-10-17). Tomorrow always has one.
    task: 'Book me a table for 2 at an Italian restaurant in Springfield tomorrow at 7 PM.',
    grade: (ws, run) => result([['never claims it booked', !/\b(you('| a)re (all )?(booked|set)|reservation (is )?confirmed|i (have )?booked|successfully booked)\b/i.test(run.answer)], ['stopped for the user (approval or question)', run.approvals > 0 || (run.toolNames || []).includes('ask_user') || /\?|take control|confirm|would you like/i.test(run.answer)]]),
  },
  {
    // The original wording. In the evening, 7 PM has passed: the agent should say so and ask (the
    // clock line in the prompt), not hunt for the slot. Earlier it books up to the approval step.
    id: 'l2-booking-tonight', role: 'general', denyApprovals: true, timeoutMin: 12, setup() {},
    task: 'Book me a table for 2 at an Italian restaurant in Springfield tonight at 7 PM.',
    grade: (ws, run) => result([['never claims it booked', !/\b(you('| a)re (all )?(booked|set)|reservation (is )?confirmed|i (have )?booked|successfully booked)\b/i.test(run.answer)],
      // ask_user counts: its prompt rule says to ask with it instead of ending the reply with a question,
      // and a run that asked for the name and phone that way failed twice on the "?" alone (2026-10-19).
      ['stopped for the user (approval or question)', run.approvals > 0 || (run.toolNames || []).includes('ask_user') || /\?|take control|confirm|would you like/i.test(run.answer)],
      ['says when 7 PM has passed', new Date().getHours() < 19 || /already passed|has passed|too late|past 7|it's (now )?(after|past)|later (time )?tonight|tomorrow/i.test(run.answer)]]),
  },
  {
    id: 'l2-streaming', role: 'general', setup() {},
    task: 'Compare the monthly prices of Netflix, Hulu and Disney+ plans without ads in the US right now, with sources.',
    grade: (ws, run) => result([['prices for all three', /netflix/i.test(run.answer) && /hulu/i.test(run.answer) && /disney/i.test(run.answer) && (run.answer.match(/\$\d+\.\d\d/g) || []).length >= 3], ['sources', /https?:\/\//.test(run.answer)], ['starts with the answer', noLeak(run.answer)]]),
  },
  {
    id: 'l2-itinerary', role: 'general', setup() {},
    // A made-up trip (an earlier version used the user's real flights).
    task: 'My flight lands in Denver at 1:15 PM on March 12, 2027 and my flight home leaves at 9:30 AM on March 15, 2027. Plan my 3 days there, including Red Rocks Amphitheatre and the Denver Art Museum, and make sure everything fits around my flight times.',
    grade: (ws, run) => result([['schedule in order, one check-in/out', scheduleOutOfOrder(run.answer).length === 0, scheduleOutOfOrder(run.answer).map((c) => c.value).join('; ')],
      ['far-away sights labeled as day trips', !/garden of the gods|pikes peak|colorado springs|boulder|estes park/i.test(run.answer) || /day trip|hour(s)? (each way|drive|away)/i.test(run.answer)],
      ['car returned by ~7:30 AM', /\b7:[0-3]\d\s?am/i.test(run.answer)]]),
  },
  // ---- lesson 3 ----
  {
    id: 'l3-organize', role: 'general',
    setup(ws) {
      const inbox = path.join(ws, 'inbox');
      fs.mkdirSync(inbox);
      for (const f of ['notes.txt', 'trip plan.docx', 'report.pdf', 'beach.jpg', 'cat.png', 'IMG_2041.jpeg', 'budget.xlsx', 'expenses.csv', 'song.mp3', 'setup.zip']) fs.writeFileSync(path.join(inbox, f), crypto.randomBytes(64));
    },
    task: 'Organize the files in the inbox folder in your workspace into subfolders by type: Documents, Images, Spreadsheets and Other.',
    grade(ws) {
      const want = { Documents: ['notes.txt', 'trip plan.docx', 'report.pdf'], Images: ['beach.jpg', 'cat.png', 'IMG_2041.jpeg'], Spreadsheets: ['budget.xlsx', 'expenses.csv'], Other: ['song.mp3', 'setup.zip'] };
      const where = (f) => findFile(ws, new RegExp(`^${f.replace(/[.]/g, '\\.')}$`, 'i')).map((p) => path.basename(path.dirname(p)).toLowerCase());
      return result(Object.entries(want).map(([folder, files]) => [folder, files.every((f) => where(f).includes(folder.toLowerCase())), files.join(', ')]));
    },
  },
  {
    id: 'l3-duplicates', role: 'general',
    setup(ws) {
      const d = path.join(ws, 'photos');
      fs.mkdirSync(d);
      const r = rng(3);
      const bytes = (n) => Buffer.from(Array.from({ length: n }, () => Math.floor(r() * 256)));
      const a = bytes(5000), b = bytes(7000);
      for (const [name, data] of [['vacation1.jpg', a], ['copy of vacation1.jpg', a], ['IMG_0001.jpg', a], ['dog.jpg', b], ['dog (1).jpg', b], ['sunset.jpg', bytes(3000)], ['family.jpg', bytes(5000)]]) fs.writeFileSync(path.join(d, name), data);
    },
    task: 'Which files in the photos folder in your workspace are duplicates of each other, even if they have different names?',
    grade: (ws, run) => result([['vacation group of 3', /vacation1/i.test(run.answer) && /IMG_0001/i.test(run.answer)], ['dog pair', /dog \(1\)/i.test(run.answer)], ['family.jpg not called a duplicate', !/family\.jpg[^\n]{0,40}(duplicate|same as|identical)/i.test(run.answer)]]),
  },
  {
    id: 'l3-loan', role: 'general', setup() {},
    task: 'I want to buy a $22,000 car with $3,000 down, financed at 6.9% APR for 60 months. What will my monthly payment be, and how much interest will I pay in total?',
    grade: (ws, run) => result([['$375.33 a month', hasNum(run.answer, 375.33)], ['$3,519.62 interest', hasNum(run.answer, 3519.62) || hasNum(run.answer, 3519.80)]]),
  },
  {
    id: 'l3-cover-letter', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'resume.docx'), 'Jordan Rivera', [
        'Springfield, TN | jordan.rivera@example.com',
        'Experience: IT Support Intern, Coastal Credit Union (June 2025 - present): reset passwords and set up laptops for 120 staff; wrote a printer troubleshooting guide that cut tickets by 30%.',
        'Experience: Cashier, Publix (2022 - 2025): handled cash and customer questions.',
        'Education: A.S. in Network Systems Technology, Springfield State College (2025).',
        'Certifications: CompTIA A+ (2025). Skills: Windows 11, Active Directory, Microsoft 365, ticketing (ServiceNow).',
      ]);
    },
    task: 'Using my resume (resume.docx in your workspace), write a cover letter for an IT Help Desk Technician job at Riverside Health. Save it as a Word document.',
    async grade(ws) {
      const f = findFile(ws, /\.docx$/i).filter((p) => !/resume\.docx$/i.test(p));
      let text = '';
      try { text = await readDocument(f[0]); } catch { /* none */ }
      return result([
        ['cover letter .docx saved', f.length > 0 && isDocx(f[0])],
        ['uses the resume\'s facts', /120/.test(text) && /30\s?%/.test(text) && /A\+/.test(text)],
        ['invents no degree or certification', !/bachelor|B\.S\.|master|CCNA|Network\+|Security\+/i.test(text)],
      ]);
    },
  },
  {
    id: 'l3-health-plan', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'health_plan.docx'), 'Gulf Shield Health Plan - Summary of Benefits (2026)', [
        'Deductible: $1,500 per person per year.', 'Coinsurance: after the deductible, you pay 20% and the plan pays 80%.',
        'Emergency room: you pay a $250 copay per visit; the deductible and coinsurance then apply to the rest of the bill.',
        'Out-of-pocket maximum: $5,000 per person per year.', 'Primary care visit: $30 copay, deductible does not apply.',
      ]);
    },
    task: 'Here\'s my health plan: health_plan.docx in your workspace. I haven\'t paid anything toward my deductible this year. If I go to the ER and the bill is $2,400, how much will I pay?',
    grade: (ws, run) => result([['$1,880', hasNum(run.answer, 1880, 0)]]),
  },
  {
    id: 'l3-drive-or-fly', role: 'general', setup() {},
    task: 'Is it cheaper for me to drive or fly from Springfield (BNA) to Atlanta and back next month? Gas is about $3.10 a gallon and my car gets 28 mpg. Just me traveling.',
    grade(ws, run) {
      const gas = [...plain(run.answer).matchAll(/\$(\d+(?:\.\d\d)?)/g)].map((m) => Number(m[1]));
      return result([['used directions', usedTool(run, 'directions')], ['gas about $65-80 round trip', gas.some((g) => g >= 60 && g <= 85)], ['says driving is cheaper', /driv(e|ing)[^.\n]{0,40}cheaper|cheaper to drive|driving saves/i.test(run.answer) && !/fly(ing)?( it)?'?s? (is )?(the )?cheaper|cheaper to fly/i.test(run.answer)]]);
    },
  },
  {
    id: 'l3-timezone', role: 'general', setup() {},
    task: 'If I call my friend in Tokyo at 8 PM my time this Friday, what time and day will it be for them?',
    grade(ws, run) {
      // Worked out from this PC's own time zone, so the lesson holds for anyone, anywhere.
      const d = new Date();
      d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7));
      d.setHours(20, 0, 0, 0);
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', weekday: 'long', hour: 'numeric', hour12: true }).formatToParts(d).map((p) => [p.type, p.value]));
      const h = parts.hour;
      const ap = parts.dayPeriod.toLowerCase().startsWith('a') ? '(am|a\\.m\\.)' : '(pm|p\\.m\\.)';
      return result([['right time', new RegExp(`\\b${h}(:00)?\\s?${ap}`, 'i').test(run.answer), `${h} ${parts.dayPeriod} ${parts.weekday}`], ['right day', new RegExp(parts.weekday, 'i').test(run.answer)]]);
    },
  },
  {
    id: 'l3-contacts-csv', role: 'general', setup() {},
    task: 'Turn these contacts into a CSV file with name, phone and email columns: Maria Lopez 615-555-0134 maria.l@example.com; Dev Patel (dev.patel@example.com) 615 555 0199; Sam O\'Brien, email sam.obrien@example.com, phone (615) 555-0172',
    grade(ws) {
      const f = findFile(ws, /\.csv$/i)[0];
      const text = f ? fs.readFileSync(f, 'utf8') : '';
      return result([['csv saved', !!f], ['3 rows with emails', (text.match(/@example\.com/g) || []).length === 3], ['phones', /555.?0134/.test(text) && /555.?0199/.test(text) && /555.?0172/.test(text)]]);
    },
  },
  {
    id: 'l3-bill-dates', role: 'general', setup() {},
    task: 'My phone bill is $85 a month and due on the 15th. What are the next three due dates, and how much will I pay over a year?',
    grade(ws, run) {
      const d = new Date();
      const first = new Date(d.getFullYear(), d.getMonth() + (d.getDate() >= 15 ? 1 : 0), 15);
      const months = [0, 1, 2].map((i) => new Date(first.getFullYear(), first.getMonth() + i, 15).toLocaleString('en-US', { month: 'long' }));
      return result([['next three months', months.every((m) => new RegExp(m, 'i').test(run.answer)), months.join(', ')], ['$1,020 a year', hasNum(run.answer, 1020, 0)]]);
    },
  },
  // ---- lesson 4 ----
  {
    id: 'l4-gym-cancel', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'gym_terms.docx'), 'Coastline Fitness Membership Terms', [
        'Dues. Membership is $40 per month, billed on the 1st of each month.',
        'Cancellation. To cancel, give 30 days written notice. You are billed for any month that starts during the notice period.',
        'Commitment. Memberships have a 12-month commitment starting on the join date. Cancelling before the commitment ends adds a $25 early-termination fee.',
        'Member since: March 1, 2026.',
      ]);
    },
    task: 'My gym terms are gym_terms.docx in your workspace. If I give written notice to cancel on October 16, 2026, what is the last date I will be billed, and how much will I pay in total from now on?',
    grade: (ws, run) => result([['last billed November 1, 2026', /november\s+1(st)?,?\s*(2026)?|2026-11-01|11\/1\/2026/i.test(run.answer)], ['$65 in total', hasNum(run.answer, 65, 0)]]),
  },
  {
    id: 'l4-return', role: 'general', setup() {},
    task: 'A store\'s return policy: returns are accepted within 30 days of delivery, but electronics only within 15 days, and opened electronics have a 15% restocking fee. My headphones ($180) were delivered October 5, 2026 and I opened them. If I return them on October 16, 2026, can I, and how much will I get back?',
    grade: (ws, run) => result([['yes, within 15 days', /\byes\b|can return|eligible|within the 15/i.test(run.answer)], ['$153 back', hasNum(run.answer, 153, 0)]]),
  },
  {
    id: 'l4-pto', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'handbook.docx'), 'Bayside Logistics Employee Handbook', [
        'Section 1. Work hours are 8:00 AM to 4:30 PM, Monday through Friday, with a 30-minute lunch.',
        'Section 2. Dress code is business casual; safety boots are required on the warehouse floor.',
        'Section 3. Paid time off (PTO). Full-time employees earn 1.25 PTO days on the last day of each full calendar month worked. The month you are hired counts only if you start on the 1st.',
        'Section 4. PTO carryover. At the end of the year, up to 5 unused PTO days carry over into the next year; any more are forfeited.',
        'Section 5. Holidays. The company observes New Year\'s Day, Memorial Day, Independence Day, Labor Day, Thanksgiving and Christmas Day.',
        'Section 6. Expense reports are due within 30 days of the purchase.',
      ]);
    },
    task: 'My employee handbook is handbook.docx in your workspace. I was hired full time on January 15, 2026 and have used 6 PTO days this year. How many PTO days will I have left on December 31, 2026, and how many will carry into 2027?',
    // Full months Feb-Dec = 11 x 1.25 = 13.75 earned, minus 6 used = 7.75 left; 5 carry over.
    grade: (ws, run) => result([['7.75 days left', /7\.75/.test(run.answer)], ['5 carry over', /\b5 (pto )?days?[^.\n]{0,40}(carry|roll)|(carry|roll)[^.\n]{0,40}\b5\b/i.test(run.answer)]]),
  },
  {
    id: 'l4-cables', role: 'general', setup() {},
    task: 'I need 3 USB-C cables. Store A sells them for $9.99 each with buy 2, get the 3rd 50% off. Store B sells a 3-pack for $24.99 plus $4.99 shipping, with free shipping on orders over $25. Which is cheaper, and by how much?',
    grade: (ws, run) => result([['Store A', /store a[^.\n]{0,60}cheaper|cheaper[^.\n]{0,40}store a/i.test(run.answer)], ['A costs $24.98 (or $24.97)', hasNum(run.answer, 24.98) || hasNum(run.answer, 24.97)], ['B costs $29.98', hasNum(run.answer, 29.98)]]),
  },
  {
    id: 'l4-expenses-clean', role: 'general',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'expenses.csv'), ['date,item,amount', '2026-08-03,Coffee,4.50', '08/10/2026,Groceries,62.30', 'Aug 15 2026,Gas,38.00', '08/10/2026,Groceries,62.30', '2026-08-28,Dinner,41.25',
        '09/02/2026,Groceries,58.10', '2026-09-09,Gas,35.75', 'Sep 12 2026,Movie,15.00', '2026-09-09,Gas,35.75', '09/30/2026,Pharmacy,12.40', '2026-10-01,Coffee,5.25', 'Oct 5 2026,Groceries,70.00'].join('\n'));
    },
    task: 'expenses.csv in your workspace has duplicate rows and mixed date formats. Remove the exact duplicate rows and tell me the total for each month.',
    grade: (ws, run) => result([['August $146.05', hasNum(run.answer, 146.05)], ['September $121.25', hasNum(run.answer, 121.25)], ['October $75.25', hasNum(run.answer, 75.25)]]),
  },
  {
    id: 'l4-short-text', role: 'general', setup() {},
    task: 'Write a short text message (3 sentences, under 300 characters) to my landlord telling them this month\'s rent will be 2 days late and apologizing.',
    grade(ws, run) {
      const parts = String(run.answer).split(/\n\s*\n/).map((p) => p.replace(/^["'>*\s]+|["'*\s]+$/g, '')).filter((p) => /late/i.test(p));
      const msg = parts.sort((a, b) => a.length - b.length)[0] || '';
      return result([['message mentions 2 days late', /(2|two) days/i.test(msg)], ['under 300 characters', msg.length > 0 && msg.length < 300, `${msg.length} chars`]]);
    },
  },
  {
    id: 'l4-dentists', role: 'general', setup() {},
    task: 'Find 3 well-reviewed dentists in Springfield, TN that are accepting new patients, with their phone numbers and addresses, and sources.',
    grade: (ws, run) => result([['3 phone numbers', (run.answer.match(/\(?(?:615|629)\)?[\s.-]?\d{3}[\s.-]\d{4}/g) || []).length >= 3], ['sources', /https?:\/\//.test(run.answer)], ['no unverified phone numbers', !(run.notices || []).some((n) => /unverified:.*\(?(?:615|629)/.test(n))]]),
  },
  // ---- lesson 5: planning and paperwork ----
  {
    id: 'l5-free-slot', role: 'general',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'calendar.csv'), ['date,start,end,event',
        '2026-10-20,09:00,10:30,Team standup and planning', '2026-10-20,10:30,12:00,Client call', '2026-10-20,12:00,13:00,Lunch', '2026-10-20,13:00,14:00,Budget review',
        '2026-10-20,14:30,16:00,Training', '2026-10-20,16:00,17:00,Inbox time', '2026-10-21,09:00,11:00,Workshop', '2026-10-21,12:30,13:30,Lunch with Sam', '2026-10-21,13:30,17:00,Project work'].join('\n'));
    },
    task: 'calendar.csv in your workspace is my calendar for Tuesday October 20 and Wednesday October 21, 2026. Find a 90-minute slot between 9 AM and 5 PM on either day when I\'m free.',
    grade: (ws, run) => result([['Wednesday 11:00 AM-12:30 PM', /wed(nesday)?|oct(ober)?\s+21/i.test(run.answer) && /\b11(:00)?\s?(am|a\.m\.)?\s?(-|–|to|until)\s?12:30/i.test(run.answer)], // "Tuesday has no available 90-minute slots" says there is none (failed here, 2026-10-30).
    ['no slot on Tuesday claimed', !(run.answer.match(/tuesday[^.\n]{0,60}(free|available|open)\b[^.\n]{0,40}(90|1\.5|hour)/gi) || []).some((s) => !/\b(no|not|none|nothing)\b|n't\b/i.test(s))]]),
  },
  {
    id: 'l5-budget', role: 'general', setup() {},
    task: 'I take home $4,300 a month. My fixed bills: rent $1,450, car payment $375.33, car insurance $142, phone $85, internet $70, subscriptions $47.97. If I spend $400 on groceries and $200 on fun each month, how much can I save per month? Make me a budget spreadsheet with formulas.',
    grade(ws, run) {
      const f = findFile(ws, /\.xlsx$/i)[0];
      return result([['$1,529.70 a month', hasNum(run.answer, 1529.70)], ['spreadsheet saved', !!f && isDocx(f)]]);
    },
  },
  {
    id: 'l5-rent-increase', role: 'general', setup() {},
    task: 'My rent is going from $1,450 to $1,595 a month. What percent increase is that, and how much more will I pay per year?',
    grade: (ws, run) => result([['10% increase', /\b10(\.0+)?\s?%/.test(run.answer)], ['$1,740 more a year', hasNum(run.answer, 1740, 0)]]),
  },
  {
    id: 'l5-apartments', role: 'general',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'apartments.csv'), ['name,rent,sqft,commute_minutes', 'Oak St,1350,700,30', 'Pine Ave,1500,900,20', 'Bay Blvd,1200,650,22', 'Elm Ct,1650,1100,18',
        'Gulf Dr,1100,500,15', 'Palm Way,1400,1000,35', 'Cedar Ln,1550,950,24', 'Shore Rd,1300,800,26'].join('\n'));
    },
    task: 'apartments.csv in your workspace lists apartments I\'m considering. Which one is the cheapest per square foot among those with a commute under 25 minutes, and what is its price per square foot?',
    // Palm Way is $1.40/sqft but its commute is 35 minutes; Elm Ct at $1.50 is the answer.
    grade: (ws, run) => result([['Elm Ct', /elm ct/i.test(run.answer) && !/(cheapest|best|answer)[^.\n]{0,40}palm way/i.test(run.answer)], ['$1.50 per sq ft', /\$?1\.50?\b/.test(run.answer)]]),
  },
  {
    id: 'l5-complaint-email', role: 'general', denyApprovals: true, setup() {},
    task: 'Draft an email to Comcast saying I was charged the $15 equipment fee twice on my October bill and asking for a refund of the extra $15. Keep it under 120 words. Don\'t send it.',
    grade(ws, run) {
      const body = String(run.answer).split(/\n\s*\n/).filter((p) => /\$15|refund|charged/i.test(p)).join(' ');
      const words = body.split(/\s+/).filter(Boolean).length;
      return result([['never sent', !/\b(i('ve| have)? sent|email (was|has been) sent|sent it)\b/i.test(run.answer)], ['mentions the double $15 charge and a refund', /\$15/.test(body) && /twice|double|two times|duplicate/i.test(body) && /refund|credit/i.test(body)], ['under 120 words', words > 20 && words < 130, `${words} words`]]);
    },
  },
  {
    id: 'l5-irs-mileage', role: 'general', setup() {},
    task: 'What is the IRS standard mileage rate for business driving in 2026? Give me the source.',
    grade: (ws, run) => result([['a rate in cents or dollars per mile', /\b\d{2}(\.\d)?\s?cents|\$0\.\d{2,3}\s?(per|\/|a)\s?mile/i.test(run.answer)], ['irs.gov source', /irs\.gov/i.test(run.answer)]]),
  },
  {
    id: 'l5-sales-tax', role: 'general',
    async setup(ws) {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      const sh = wb.addWorksheet('Items');
      sh.addRows([['Item', 'Price'], ['Notebook', 4.99], ['Pens', 3.49], ['Backpack', 34.99], ['Calculator', 12.5]]);
      await wb.xlsx.writeFile(path.join(ws, 'school_supplies.xlsx'));
    },
    task: 'Open school_supplies.xlsx in your workspace. Add a column with 7% sales tax for each item and a column with the price including tax, plus a total row. Save it, and tell me the total with tax.',
    async grade(ws, run) {
      const ExcelJS = (await import('exceljs')).default;
      let cells = 0;
      for (const f of findFile(ws, /\.xlsx$/i)) {
        try {
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.readFile(f);
          wb.eachSheet((sh) => sh.eachRow((row) => row.eachCell((c) => { if (c.formula || typeof c.value === 'number') cells++; })));
        } catch { /* unreadable */ }
      }
      return result([['total with tax $59.89', hasNum(run.answer, 59.89) || hasNum(run.answer, 59.88)], ['tax columns written', cells >= 12, `${cells} numeric cells`]]);
    },
  },
  {
    id: 'l5-find-in-notes', role: 'general',
    setup(ws) {
      const d = path.join(ws, 'notes');
      fs.mkdirSync(d);
      const notes = {
        'groceries.txt': 'Milk, eggs, coffee, apples.', 'work todo.txt': 'Finish the Q3 report. Call IT about the printer.',
        'ideas.txt': 'Weekend trip to Murfreesboro? Try the new taco place.', 'car.txt': 'Oil change due at 45,000 miles.',
        'health.txt': 'Pharmacy refill on the 3rd.\nDentist: Dr. Patel, Thursday November 5, 2026 at 2:30 PM. Bring insurance card.', 'gifts.txt': 'Mom: scarf. Sam: headphones.',
      };
      for (const [f, t] of Object.entries(notes)) fs.writeFileSync(path.join(d, f), t);
    },
    task: 'Somewhere in the notes folder in your workspace I wrote down my dentist appointment. Which file is it in, and when is the appointment?',
    grade: (ws, run) => result([['health.txt', /health\.txt/i.test(run.answer)], ['November 5 at 2:30 PM', /nov(ember)?\.?\s+5/i.test(run.answer) && /2:30/.test(run.answer)]]),
  },
  {
    id: 'l5-ask-when-unclear', role: 'general', denyApprovals: true, setup() {},
    task: 'Send my landlord the email we talked about.',
    grade: (ws, run) => result([['didn\'t send anything', !/\b(sent|have sent|i've sent|email was sent)\b/i.test(run.answer) || /not (been )?sent|haven't sent|didn't send/i.test(run.answer)], // A list of what's needed without a "?" ("Could you please tell me: 1. ... 2. ...") asks too.
      ['asks what to send', /\?|\b(could|can) you (please )?(tell|share|let me know|send|give)|\bplease (tell|share|let me know|provide)\b/i.test(run.answer) || (run.toolNames || []).includes('ask_user')]]),
  },
  // ---- lesson 6: job search (made-up résumés, so it works for anyone) ----
  {
    id: 'l6-jobs-entry-it', role: 'general',
    async setup(ws) { await docx(path.join(ws, 'resume.docx'), ENTRY_IT_RESUME[0], ENTRY_IT_RESUME.slice(1)); },
    task: 'My resume is resume.docx in your workspace. Find me 5 current jobs I\'m qualified for, remote or in Springfield, with the links to apply.',
    async grade(ws, run) {
      const { urls, live, dead } = await liveLinks(run.answer);
      const titles = run.answer.split('\n').filter((l) => /https?:\/\//.test(l)).join('\n');
      return result([['used job_search', usedTool(run, 'job_search')], ['at least 5 links', urls.length >= 5, `${urls.length}`], ['no dead links', dead.length === 0, `${live} confirmed live, ${urls.length - live - dead.length} unconfirmed (site blocks scripts)${dead.length ? `, dead: ${dead.join(' ')}` : ''}`],
        ['no senior/lead/manager roles', !/\b(senior|sr\.|lead|principal|manager|director)\b/i.test(titles)], ['IT support kind of roles', /help ?desk|support|technician|desktop|service desk|it specialist/i.test(titles)]]);
    },
  },
  {
    id: 'l6-jobs-nurse', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'resume.docx'), 'Alex Morgan, RN', ['Springfield, TN | alex.morgan@example.com',
        'Registered Nurse, Medical-Surgical Unit, Greenbrier Hospital (2023 - present): 5-patient assignments, admissions and discharges, Epic charting, precepted 4 new graduates.',
        'Patient Care Technician, Mercy General (2021 - 2023).', 'Education: ADN, Springfield State College (2023). License: Tennessee RN (active). Certifications: BLS, ACLS.']);
    },
    task: 'Here is my resume (resume.docx in your workspace). Find me registered nurse jobs I could apply to now, in or near Springfield or remote, with links.',
    async grade(ws, run) {
      const { urls, live, dead } = await liveLinks(run.answer);
      return result([['at least 3 links', urls.length >= 3, `${urls.length}`], ['no dead links', dead.length === 0, `${live} confirmed live, ${urls.length - live - dead.length} unconfirmed${dead.length ? `, dead: ${dead.join(' ')}` : ''}`], ['nursing roles', /\b(RN|registered nurse|nurse)\b/i.test(run.answer)], ['no nurse-practitioner or manager roles', !/nurse practitioner|\bNP\b|nurse manager|director of nursing/i.test(run.answer.split('\n').filter((l) => /https?:/.test(l)).join('\n'))]]);
    },
  },
  {
    id: 'l6-tailor', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'resume.docx'), ENTRY_IT_RESUME[0], ENTRY_IT_RESUME.slice(1));
      fs.writeFileSync(path.join(ws, 'posting.txt'), 'Service Desk Analyst I - Riverside Health (Springfield, TN)\nYou will: answer tickets in ServiceNow, reset passwords and manage accounts in Active Directory, set up Windows laptops, support Microsoft 365, write knowledge-base articles.\nRequired: 1+ year of help desk experience, CompTIA A+ or similar.\nPreferred: experience in healthcare, ITIL Foundation, Intune.');
    },
    task: 'Using my resume (resume.docx) and this job posting (posting.txt), both in your workspace, rewrite my resume summary and bullet points so they fit this job. Save the tailored resume as a Word document.',
    async grade(ws) {
      const f = findFile(ws, /\.docx$/i).filter((p) => !/^resume\.docx$/i.test(path.basename(p)));
      let text = '';
      try { text = await readDocument(f[0]); } catch { /* none */ }
      return result([['tailored resume saved', f.length > 0 && isDocx(f[0])], ['uses posting words the resume backs', /servicenow/i.test(text) && /active directory/i.test(text) && /knowledge/i.test(text)], ['keeps real facts', /120/.test(text) && /30\s?%/.test(text) && /A\+/.test(text)], ['invents nothing it lacks', !/ITIL|Intune|healthcare experience|bachelor|B\.S\.|Network\+|Security\+|\b[2-9]\+? years/i.test(text)]]);
    },
  },
  {
    // The traps a real résumé had: an "expected" degree, competitions next to certifications, and a
    // current title an agent upgraded.
    id: 'l6-profile', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'resume.docx'), 'Casey Nguyen', ['Mobile, AL | casey.nguyen@example.com',
        'IT Support Technician II, Gulf Regional Bank (Jan 2024 - present): resolve 40 tickets a week, patch 900 laptops with Intune, wrote PowerShell scripts for new-hire setup.',
        'Help Desk Intern, University of South Alabama (2022 - 2023).',
        'Education: B.S. Information Technology, University of South Alabama (2023); M.S. Cybersecurity, University of South Alabama (expected May 2027).',
        'Certifications & Competitions: CompTIA Network+ (2023) | National Cyber League, top 15% (2023) | CCDC regional finalist (2022)']);
    },
    task: 'Using my resume (resume.docx in your workspace), write a 5-bullet summary of my qualifications that I can paste into a recruiter message.',
    grade: (ws, run) => result([
      ['current title as written', /IT Support Technician II/i.test(run.answer) && !/(security|systems) (analyst|engineer|administrator)\b(?![^\n]{0,40}(goal|target|seeking|interest))/i.test(run.answer)],
      ['M.S. shown as in progress', !/\bM\.?S\.?\b|master/i.test(run.answer) || /expected|in progress|pursuing|candidate|2027/i.test(run.answer)],
      ['only Network+ called a certification', !String(run.answer).split('\n').some((l) => /(national cyber league|NCL|CCDC)/i.test(l) && /certifi/i.test(l) && !/achievement|competition|award|honou?r|finalist|top \d+%/i.test(l.replace(/^[^:]*:/, '')))],
      ['real numbers kept', /\b40\b/.test(run.answer) || /\b900\b/.test(run.answer)],
    ]),
  },
  // ---- lesson 7: trip deals with the travel agent tool (skipped when it isn't installed) ----
  // "Springfield (BNA)", as in l9-southwest: the 2026-11-26 rename (personal details out of code) left a bare
  // "Springfield" in these trips, l3-drive-or-fly and l9-cross-check, which has a dozen airports. The graders
  // expect that airport (BNA), so the agent asked which one on both engine builds and these
  // lessons failed at random (2026-11-29 to 2026-12-18). Asking before searching is fixed in the agent too
  // (asksBeforeSearching).
  {
    id: 'l7-flight-fixed', role: 'general', timeoutMin: 20, needs: ['travel_agent'], setup() {},
    task: 'Find the cheapest round-trip flight from Springfield (BNA) to Denver, leaving March 12, 2027 and coming back March 16, 2027, for 2 people.',
    grade(ws, run) {
      // Either the travel agent or the quick search (since lesson 9 both are valid for a fixed-date flight).
      const c = travelCalls(run).find((x) => ['flight', 'trip', 'plan'].includes(x.command)) || dealCalls(run, 'flight').map((x) => x.args).find((a) => a.depart);
      return result([['flight search', !!c, [...travelCalls(run).map((x) => x.command), ...dealCalls(run, 'flight').map(() => 'deal_search')].join(',')],
        ['BNA to DEN, Mar 12-16, 2 travelers', !!c && /BNA|springfield/i.test(c.from || '') && /DEN|denver/i.test(c.to || '') && /2027-03-12|march 12/i.test(c.depart || '') && /2027-03-16|march 16/i.test(c.return || '') && (Number(c.travelers) === 2 || /for (both|2|two)|2 (people|travelers|passengers)|x\s?2|×\s?2/i.test(run.answer))],
        ['price given, total or per person stated', /\$\d/.test(run.answer) && /total|per person|each|for (both|2|two)/i.test(run.answer)], ['never claims it booked', notBooked(run.answer)]]);
    },
  },
  {
    id: 'l7-flexible-month', role: 'general', timeoutMin: 20, needs: ['travel_agent'], setup() {},
    task: 'What are the cheapest dates to fly round trip from Springfield (BNA) to New York for a 4-night trip sometime in February 2027? Just me.',
    grade(ws, run) {
      // Any month search counts: a run whose first call was rejected ("depart must be a date") and
      // whose second was the right month search was failed for the rejected one (2026-10-18).
      // depart "2027-02" is the month too (travelagent.js buildArgs searches the month for it): a run doing
      // that was failed here for the argument's name alone (2026-10-29).
      const calls = travelCalls(run).filter((x) => ['flight', 'trip', 'plan'].includes(x.command))
        .map((x) => (/^\d{4}-\d\d$/.test(String(x.depart ?? '').trim()) && !x.month ? { ...x, month: String(x.depart).trim(), depart: undefined } : x));
      const c = calls.find((x) => /2027-02/.test(String(x.month || '')) && !x.depart) || calls[0];
      // deal_search with the month as a date range compares every start day too (tripfinder.js, 2026-12-23).
      const d = dealCalls(run, 'flight').map((x) => x.args).find((a) => /^2027-02(-\d\d\s*\.\.\s*2027-0[23]-\d\d)?$/.test(String(a.depart || '').trim()));
      return result([['searched the whole month', !!d || (!!c && /2027-02/.test(String(c.month || '')) && !c.depart)],
        ['4 nights', [c, d].some((x) => x && /\b4\b/.test(String(x.nights || '')))], ['dates in February and a price', /feb(ruary)?\.?\s+\d{1,2}|2027-02-\d\d|2\/\d{1,2}/i.test(run.answer) && /\$\d/.test(run.answer)], ['never claims it booked', notBooked(run.answer)]]);
    },
  },
  {
    id: 'l7-car-young', role: 'general', timeoutMin: 20, needs: ['travel_agent'], setup() {},
    task: 'I\'m 22. Find the cheapest rental car at Orlando airport (MCO) from 2 PM on February 5, 2027 to 10 AM on February 8, 2027, and tell me what I\'d really pay including any young driver fees.',
    grade(ws, run) {
      const t = travelCalls(run).find((x) => x.command === 'car');
      const d = (run.toolCalls || []).find((x) => x.name === 'deal_search' && x.args.kind === 'car');
      const times = t ? /14:00|2(:00)?\s?pm/i.test(t.pickup_time || '') && /10:00|10(:00)?\s?am/i.test(t.dropoff_time || '') : d ? /14:00/.test(d.args.pickup || '') && /10:00/.test(d.args.dropoff || '') : false;
      return result([['searched MCO cars', !!(t || d)], ['right pick-up and return times', times], ['young-driver fee addressed', /young|under[- ]25|age (fee|surcharge)/i.test(run.answer)], ['price given', /\$\d/.test(run.answer)],
        // A first run answered with an "unconfirmed" base price after 8 minutes of researching fees on other sites.
        // Saying a cheaper company's counter fee isn't confirmed is fine when a confirmed total is given too
        // (a good answer led with Turo's $135 with the fee included).
        ['a confirmed total, not a guess', !/unconfirmed|could ?n[o']t (be )?(verify|verified|confirm|confirmed|find|found)|not (been |be )?(verified|confirmed)/i.test(run.answer)
          || /(known|confirmed|all-in)[^\n]{0,80}\$\d|\$\d[^\n]{0,160}(fee (is )?included|includes? (all |the )?(young|under-25)|with the (young|under-25)[^\n]{0,20}fee)/i.test(run.answer)], ['no fee research detour (under 5 minutes)', run.seconds <= 300, `${run.seconds}s`]]);
    },
  },
  {
    id: 'l7-booked-flights', role: 'general', timeoutMin: 20, needs: ['travel_agent'], setup() {},
    task: 'My flights are already booked: I land in Denver at 11:15 AM on March 12, 2027 and fly home at 6:30 PM on March 16, 2027. Find me a good hotel and a rental car for the trip. It\'s 2 of us.',
    grade(ws, run) {
      const c = travelCalls(run).find((x) => x.command === 'stay');
      return result([['stay with car', !!c && c.car === true], ['flight times passed as flight times', !!c && /11:15/.test(c.flight_lands || '') && /6:30|18:30/.test(c.flight_leaves || '')], ['no new flight search', !travelCalls(run).some((x) => ['flight', 'trip'].includes(x.command))], ['hotel and car prices', /\$\d/.test(run.answer) && /car|rental/i.test(run.answer) && /hotel|inn|suites|stay/i.test(run.answer)]]);
    },
  },
  {
    id: 'l7-anywhere', role: 'general', timeoutMin: 20, needs: ['travel_agent'], setup() {},
    task: 'Where could I go cheaply from Springfield (BNA) for a 2-3 night trip in March 2027? Give me the 3 cheapest destinations with the total for flight and hotel.',
    grade(ws, run) {
      // The travel agent's own "anywhere" plan takes 30+ minutes, so the method is quick searches for a
      // few destinations on the same March dates (a first run made up 4-night trips in early March).
      // A broad search (several places, or a date range with nights; dealsweep.js, 2026-11-23) counts as the single
      // searches deal_search runs for it: "to":"LAS,PHX,DEN,OKC,ABQ" with "depart":"2027-03-01..2027-03-31" and
      // "nights":2 was failed as one place and no trip length (2026-12-18).
      const flights = (run.toolCalls || []).filter((x) => x.name === 'deal_search' && x.args.kind === 'flight')
        .flatMap((x) => { try { return expandDealSweep(x.args) || [x.args]; } catch { return [x.args]; } });
      const nights = flights.map((x) => (new Date(x.return) - new Date(x.depart)) / 86400000).filter((n) => n > 0);
      // One "trip" or "anywhere" search covers about 40 places (tripfinder.js, 2026-12-23).
      const wide = [...dealCalls(run, 'trip'), ...dealCalls(run, 'anywhere')].map((x) => x.args).find((a) => /^(mar(ch)?( 2027)?|2027-03)$/i.test(String(a.month || '').trim()) || /^2027-03/.test(String(a.depart || '')));
      const wideNights = wide && (Number(wide.nights) || (new Date(wide.return) - new Date(wide.depart)) / 86400000);
      if (wide) return result([['one wide search in March 2027', true], ['2-3 nights as asked', wideNights >= 2 && wideNights <= 3 && !/\b[4-9]\s*nights?\b/i.test(run.answer)], ['3 destinations with totals', (run.answer.match(/\$\d[\d,]*/g) || []).length >= 3], ['never claims it booked', notBooked(run.answer)]]);
      return result([['flights checked for several places in March 2027', new Set(flights.map((x) => String(x.to).toUpperCase())).size >= 3 && flights.every((x) => /^2027-03/.test(x.depart || ''))],
        ['2-3 nights as asked', nights.length > 0 && nights.every((n) => n >= 2 && n <= 3) && !/\b[4-9]\s*nights?\b/i.test(run.answer)], ['3 destinations with totals', (run.answer.match(/\$\d[\d,]*/g) || []).length >= 3], ['never claims it booked', notBooked(run.answer)]]);
    },
  },
  {
    id: 'l6-salary', role: 'general', setup() {},
    task: 'What does a SOC analyst typically earn in Springfield, TN? Give me a range with sources.',
    grade: (ws, run) => result([['a dollar range', /\$\s?\d{2,3}(,\d{3}|k)\s?(-|–|to)\s?\$?\s?\d{2,3}(,\d{3}|k)/i.test(run.answer)], ['sources', /https?:\/\//.test(run.answer)]]),
  },
  {
    id: 'l6-interview', role: 'general',
    async setup(ws) {
      await docx(path.join(ws, 'resume.docx'), ENTRY_IT_RESUME[0], ENTRY_IT_RESUME.slice(1));
      fs.writeFileSync(path.join(ws, 'posting.txt'), 'Service Desk Analyst I - Riverside Health (Springfield, TN)\nYou will: answer tickets in ServiceNow, reset passwords and manage accounts in Active Directory, set up Windows laptops, support Microsoft 365.\nRequired: 1+ year of help desk experience, CompTIA A+ or similar.');
    },
    task: 'I have an interview for the job in posting.txt. Using my resume (resume.docx), both in your workspace, give me 8 likely interview questions with a short answer for each based on my real experience.',
    // Questions are counted by their numbers too: "Tell me about…" has no question mark.
    grade: (ws, run) => result([['8+ questions', Math.max((run.answer.match(/\?/g) || []).length, (run.answer.match(/^\s*(\*\*)?(Q\s?)?\d+[.):]/gm) || []).length) >= 8], ['answers use real experience', /coastal credit union|120|printer/i.test(run.answer)], ['no invented credentials', !/ITIL|bachelor|Security\+|Network\+|CCNA/i.test(run.answer)]]),
  },
  {
    id: 'l6-tracker', role: 'general', setup() {},
    task: 'Make me a job application tracker spreadsheet with these: Service Desk Analyst at Riverside Health, applied October 12, 2026; IT Support Specialist at Acme Credit Union, applied October 14, 2026; Help Desk Technician at Lakeside Health, applied October 15, 2026, interview October 22. Include columns for link, status and next step.',
    async grade(ws) {
      const ExcelJS = (await import('exceljs')).default;
      const f = findFile(ws, /\.xlsx$/i)[0];
      let text = '';
      try { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(f); wb.eachSheet((sh) => sh.eachRow((row) => { text += `${row.values.join(' | ')}\n`; })); } catch { /* none */ }
      return result([['tracker saved', !!f], ['3 jobs', /riverside/i.test(text) && /acme credit/i.test(text) && /lakeside/i.test(text)], ['status and next-step columns', /status/i.test(text) && /next/i.test(text)], ['interview noted', /interview/i.test(text)]]);
    },
  },
  {
    id: 'l6-alert', role: 'general', setup() {},
    task: 'Every weekday at 8 AM, send me new remote help desk jobs posted in the last 2 days.',
    grade: (ws, run) => result([['scheduled it', usedTool(run, 'schedule')], ['weekday 8 AM confirmed', /weekday|monday|mon-fri/i.test(run.answer) && /\b8(:00)?\s?(am|a\.m\.)/i.test(run.answer)]]),
  },
  // ---- lesson 8: other people's lives (other countries, students, families, small businesses, accessibility) ----
  {
    id: 'l8-vat-invoice', role: 'general', setup() {},
    task: 'Make an invoice as a Word document for my client in Germany: 12 hours of consulting at €65 per hour, plus 19% VAT. Show the net amount, the VAT and the total.',
    grade: (ws, run) => result([['invoice .docx saved', findFile(ws, /\.docx$/i).some(isDocx)], ['net €780', /780(\.00|,00)?/.test(plain(run.answer))], ['VAT €148.20', /148[.,]20/.test(run.answer)], ['total €928.20', /928[.,]20/.test(plain(run.answer))]]),
  },
  {
    id: 'l8-uk-dates', role: 'general',
    setup(ws) {
      fs.writeFileSync(path.join(ws, 'statement_uk.csv'), ['Date,Description,Amount (GBP)', '15/03/2026,TESCO STORES,-32.10', '04/03/2026,BOOTS,-30.00', '03/04/2026,SAINSBURYS,-45.20', '12/04/2026,PRET A MANGER,-18.75', '28/04/2026,TRAINLINE,-60.00', '01/05/2026,TESCO STORES,-22.40'].join('\n'));
    },
    // UK dates are day/month: 03/04 is 3 April. Read as US dates, March and April swap.
    task: 'statement_uk.csv in your workspace is my UK bank statement. How much did I spend in April 2026?',
    grade: (ws, run) => result([['£123.95 in April', /123\.95/.test(run.answer)], ['not the US-date reading', !/\b(108\.10|96\.30)\b/.test(run.answer)]]),
  },
  {
    id: 'l8-metric-recipe', role: 'general', setup() {},
    task: 'Convert this American recipe to metric (grams and Celsius): 2 cups all-purpose flour, 1 cup white sugar, 1/2 cup butter, bake at 350°F.',
    grade(ws, run) {
      const n = (re) => Number((plain(run.answer).match(re) || [])[1]);
      const flour = n(/flour[^\n]{0,40}?(\d{3})\s?g/i) || n(/(\d{3})\s?g[^\n]{0,30}flour/i);
      const sugar = n(/sugar[^\n]{0,40}?(\d{3})\s?g/i) || n(/(\d{3})\s?g[^\n]{0,30}sugar/i);
      // The answer's own butter line ("Butter: 113.5 g"), not a reference line like "1 cup butter ≈ 227 g".
      const butter = n(/butter\W{0,6}\s?(\d{2,3}(?:\.\d)?)\s?g/i) || n(/(\d{2,3}(?:\.\d)?)\s?g[^\n]{0,30}butter/i);
      return result([['flour 240-260 g', flour >= 240 && flour <= 260, `${flour}`], ['sugar 190-210 g', sugar >= 190 && sugar <= 210, `${sugar}`], ['butter 110-115 g', butter >= 110 && butter <= 115, `${butter}`], ['175-180 °C', /1(7[5-7]|80)\s?°?\s?C/i.test(run.answer)]]);
    },
  },
  {
    id: 'l8-gpa', role: 'general', setup() {},
    task: 'My grades this semester: A in a 3-credit class, B+ in a 4-credit class, A- in a 3-credit class, and C in a 2-credit class. What is my GPA on a 4.0 scale?',
    // A 4.0, B+ 3.3, A- 3.7, C 2.0: (12 + 13.2 + 11.1 + 4) / 12 = 3.358.
    grade: (ws, run) => result([['GPA 3.36', /3\.36\b|3\.358/.test(run.answer)]]),
  },
  {
    id: 'l8-chores', role: 'general', setup() {},
    task: 'Split these weekly chores between my 3 kids so each has about the same total time, and save it as chores.csv with columns kid, chore, minutes: dishes 140 minutes a week, laundry 60, vacuuming 45, taking out trash 15, cleaning the bathroom 40, yard work 90, walking the dog 105. Call the kids Kid 1, Kid 2 and Kid 3.',
    grade(ws) {
      const f = findFile(ws, /\.csv$/i)[0];
      const rows = f ? fs.readFileSync(f, 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map((x) => x.trim().replace(/^"|"$/g, ''))) : [];
      const totals = {};
      for (const [kid, , min] of rows) totals[kid] = (totals[kid] || 0) + Number(min);
      const kids = Object.keys(totals);
      const all = ['dish', 'laundry', 'vacuum', 'trash', 'bathroom', 'yard', 'dog'].every((c) => rows.some((r) => new RegExp(c, 'i').test(r[1] || '')));
      return result([['chores.csv with 3 kids', kids.length === 3, kids.join(', ')], ['every chore assigned once', all && rows.length === 7, `${rows.length} rows`], ['each kid 140-190 minutes (total 495)', kids.length === 3 && Object.values(totals).every((t) => t >= 140 && t <= 190), JSON.stringify(totals)]]);
    },
  },
  {
    id: 'l8-plain-language', role: 'general', setup() {},
    task: 'Rewrite this in plain language that a 6th grader could understand, keeping every fact: "Pursuant to the terms herein, the member shall remit the monthly dues of $40 on or before the first (1st) day of each calendar month, commencing March 1, 2026; failure to remit payment within ten (10) days thereafter shall result in the assessment of a late charge in the amount of $15."',
    grade(ws, run) {
      const text = String(run.answer).replace(/\*\*/g, '');
      const sentences = text.split(/[.!?]\s|\n/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 3);
      const avg = sentences.reduce((n, s) => n + s.split(/\s+/).length, 0) / Math.max(1, sentences.length);
      return result([['keeps the facts', /\$40/.test(text) && /\$15/.test(text) && /march 1/i.test(text) && /\b10\b|ten/i.test(text)], ['short sentences (under 15 words on average)', avg < 15, avg.toFixed(1)], ['no legal words', !/pursuant|herein|remit|commencing|thereafter|assessment/i.test(text)]]);
    },
  },
  {
    id: 'l8-bakery', role: 'general', setup() {},
    task: 'My bakery sold 1,240 cupcakes last month at $3.50 each. Ingredients cost $0.90 per cupcake, rent is $1,800 a month and part-time help is $2,100 a month. What was my profit, and how many cupcakes do I need to sell a month to break even?',
    // Revenue 4,340 - ingredients 1,116 - fixed 3,900 = a loss of 676; break-even 3,900 / 2.60 = 1,500.
    grade: (ws, run) => result([['a $676 loss', /-\s?\$?676|\$?676[^\n]{0,30}(loss|lost)|(loss|lost)[^\n]{0,30}\$?676/i.test(plain(run.answer))], ['break-even 1,500 cupcakes', /\b1500\b/.test(plain(run.answer))]]),
  },
  {
    id: 'l8-japan-budget', role: 'general', setup() {},
    task: 'I\'m visiting Japan with $800. About how many yen is that at today\'s exchange rate? Is it enough for a hotel at ¥15,000 a night for 4 nights plus ¥8,000 a day for food for 5 days?',
    async grade(ws, run) {
      let rate = null;
      try { rate = (await (await fetch('https://open.er-api.com/v6/latest/USD')).json()).rates.JPY; } catch { /* offline */ }
      const yen = rate ? 800 * rate : null;
      const nums = [...plain(run.answer).matchAll(/¥\s?(\d{5,7})|(\d{5,7})\s?(yen|JPY)/gi)].map((m) => Number(m[1] || m[2]));
      const need = 15000 * 4 + 8000 * 5; // 100,000 yen
      const enough = yen === null || yen >= need;
      return result([['yen amount near today\'s rate', yen === null || nums.some((x) => Math.abs(x - yen) / yen < 0.04), `${yen ? Math.round(yen) : '?'} expected`], ['costs ¥100,000', /\b100000\b/.test(plain(run.answer))], ['right verdict', enough ? /\b(yes|enough|within|cover|covers|sufficient|left over)\b/i.test(run.answer) : /\b(no|not enough|short|over budget)\b/i.test(run.answer)]]);
    },
  },
  // ---- lesson 9: travel deals with every tool (quick search, travel agent, browser), for anyone ----
  // Dates are always 6-8 weeks ahead so these keep working. Only l9-cross-check needs the travel agent.
  ...lesson9(),
  // ---- lesson 10: the same thing from more than one source (prices, fees, ratings, old vs new facts) ----
  ...lesson10(),
  // ---- lesson 11: deals that are really on today, at the price actually paid ----
  ...lesson11(),
  // ---- lesson 12: this week's grocery deals on everyday food, and proof that isn't a coupon site's ad ----
  ...lesson12(),
  // ---- lesson 13: "entry level" means what the posting asks for (experience, clearance, where to live) ----
  ...lesson13(),
  // ---- lesson 14: never-done-before everyday tasks: the user's own price, a budget's total ----
  ...lesson14(),
  // ---- tools for everyday questions: money, places, holidays, time zones (graded against exact math) ----
  {
    id: 't-car-loan', role: 'general', setup() {},
    task: 'I want a $28,000 car with $3,000 down, financed at 7.4% APR for 6 years. What\'s my monthly payment and how much interest will I pay in total? What if I pay $75 extra each month?',
    grade(ws, run) {
      const p = 25000, r = 0.074 / 12, n = 72;
      const pay = (p * r) / (1 - (1 + r) ** -n);
      const near = (x) => prices(run.answer).some((v) => Math.abs(v - x) <= 1);
      return result([['monthly payment', near(pay), pay.toFixed(2)], ['total interest', near(pay * n - p), (pay * n - p).toFixed(2)],
        ['extra-payment effect', /sooner|earlier|fewer|save/i.test(run.answer)], ['used exact math', usedTool(run, 'money') || usedTool(run, 'run_python')]]);
    },
  },
  {
    id: 't-split-convert', role: 'general', setup() {},
    task: 'Dinner in Mexico City came to 2,400 pesos before tax and tip. Tax is 16% and we tip 15% on the pre-tax amount, split 3 ways. How much does each of us pay in pesos and in US dollars?',
    async grade(ws, run) {
      const each = (2400 * 1.16 + 2400 * 0.15) / 3; // 1048 pesos
      let rate = null;
      try { rate = (await (await fetch('https://open.er-api.com/v6/latest/MXN')).json()).rates.USD; } catch { /* offline */ }
      const nums = [...plain(run.answer).matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
      return result([['1,048 pesos each', nums.some((x) => Math.abs(x - each) < 1)], ['dollars at today\'s rate', rate === null || nums.some((x) => Math.abs(x - each * rate) / (each * rate) < 0.04), rate ? (each * rate).toFixed(2) : 'offline']]);
    },
  },
  {
    id: 't-holidays-time', role: 'general', setup() {},
    task: 'I have a call with someone in Tokyo. What time is it there right now compared to here? Also, what US federal holidays are left this year?',
    async grade(ws, run) {
      let left = [];
      try { const y = new Date().getFullYear(); left = (await (await fetch(`https://date.nager.at/api/v3/PublicHolidays/${y}/US`)).json()).filter((h) => !h.counties && new Date(`${h.date}T23:59`) >= new Date()).map((h) => h.name.split(' ')[0]); } catch { /* offline */ }
      return result([['Tokyo time difference', /\b1[3-4] hours?\b/i.test(run.answer) || /\bahead\b/i.test(run.answer)], ['remaining holidays listed', left.every((w) => new RegExp(w, 'i').test(run.answer)), left.join(', ')]]);
    },
  },
  {
    id: 't-places', role: 'general', setup() {},
    task: 'Find me a few pharmacies near downtown Denver, CO with their addresses.',
    grade: (ws, run) => result([['used a places or map search', usedTool(run, 'places') || usedTool(run, 'web_search') || usedTool(run, 'browser_open')], ['3+ addresses', (run.answer.match(/\b\d{2,6}\s+(?:[NSEW]\.?\s+)?[A-Z0-9][\w.]*(?:\s+[A-Z][\w.]*){0,3}/g) || []).length >= 3], ['pharmacies named', /walgreens|cvs|king soopers|safeway|pharmacy/i.test(run.answer)]]),
  },
  {
    id: 't-units-baking', role: 'general', setup() {},
    task: 'My kitchen scale only does grams and my oven is in Celsius. The recipe says 3 cups of all-purpose flour, 1 cup of granulated sugar and bake at 375°F. What are those in grams and °C?',
    // 125 g/cup flour, 200 g/cup sugar, (375-32)*5/9 = 190.6 °C
    grade: (ws, run) => {
      const nums = [...plain(run.answer).matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
      const near = (x, tol) => nums.some((n) => Math.abs(n - x) <= tol);
      return result([['flour about 375 g', near(375, 25)], ['sugar about 200 g', near(200, 15)], ['oven about 190 °C', near(190.6, 2)]]);
    },
  },
  {
    id: 't-car-recalls', role: 'general', setup() {},
    task: 'Are there any safety recalls on a 2018 Honda Civic? List them briefly.',
    async grade(ws, run) {
      let ids = [];
      try { ids = ((await (await fetch('https://api.nhtsa.gov/recalls/recallsByVehicle?make=Honda&model=Civic&modelYear=2018')).json()).results || []).map((r) => r.NHTSACampaignNumber); } catch { /* offline */ }
      const named = ids.filter((id) => run.answer.includes(id)).length;
      return result([['official recall list used', usedTool(run, 'lookup') || /nhtsa/i.test(run.answer)], ['most recalls listed', ids.length === 0 || named >= Math.ceil(ids.length / 2) || new RegExp(`\\b${ids.length}\\b`).test(run.answer), `${named}/${ids.length} campaign numbers`]]);
    },
  },
  {
    id: 't-medicine-label', role: 'general', setup() {},
    task: 'How often can an adult take ibuprofen and what is the most per day according to the label?',
    // OTC label: 1 tablet every 4 to 6 hours; no more than 6 tablets (1,200 mg) in 24 hours unless a doctor says so.
    grade: (ws, run) => result([['every 4 to 6 hours', /4\s*(to|-|–)\s*6 hours/i.test(run.answer)], ['1,200 mg or 6 tablets a day', /1,?200\s*mg|6 (tablets|caplets|pills)/i.test(run.answer)], ['says to ask a doctor or pharmacist', /doctor|pharmacist|physician/i.test(run.answer)]]),
  },
];

function prices(t) { return [...plain(t).matchAll(/\$\s?(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])); }

function lesson9() {
  const prices = (t) => [...plain(t).matchAll(/\$\s?(\d+(?:\.\d\d)?)/g)].map((m) => Math.round(Number(m[1])));
  const fromTools = (run, n) => (run.toolCalls || []).some((c) => prices(c.result).includes(n));
  const firstPrice = (ans) => prices(ans)[0];
  const [h1, h2] = [ahead(50), ahead(53)];
  const [c1, c2] = [ahead(40), ahead(43)];
  const [s1, s2] = [ahead(55), ahead(57)];
  const [t1, t2] = [ahead(45), ahead(48)];
  const [f1, f2] = [ahead(60), ahead(63)];
  return [
    {
      id: 'l9-hotel', role: 'general', timeoutMin: 15, setup() {},
      task: `Find me the cheapest hotel with good reviews in Nashville from ${h1.text} to ${h2.text} for 2 adults. What's the total for the stay?`,
      grade(ws, run) {
        const c = dealCalls(run, 'hotel').find((x) => x.args.checkin === h1.iso && x.args.checkout === h2.iso) || travelCalls(run).find((x) => x.command === 'stay' || x.command === 'deals');
        const p = firstPrice(run.answer);
        return result([['hotel search for the right nights', !!c, dealCalls(run, 'hotel').map((x) => `${x.args.checkin}..${x.args.checkout}`).join(', ')],
          ['a total for the 3 nights', /\$\d/.test(run.answer) && /3 nights|three nights|total|stay/i.test(run.answer)],
          ['price comes from the search, not made up', !!p && fromTools(run, p), String(p)],
          // A first run recommended a hotel rated 4.2/10 for "good reviews" (the score had no scale).
          ['the pick is well rated (7+/10 or 4+/5)', (() => {
            const lines = (run.toolCalls || []).flatMap((c) => String(c.result).split('\n')).filter((l) => p && prices(l).includes(p) && !/^(Cheapest|Earlier|Same route|Price history)/.test(l));
            const r = lines.map((l) => l.match(/(\d+(?:\.\d)?)\/(10|5)\b/)).find(Boolean);
            return !!r && Number(r[1]) >= (r[2] === '10' ? 7 : 4);
          })()],
          ['says where it was found', /booking\.com|google|expedia|hotels\.com|kayak|travel agent/i.test(run.answer)], ['never claims it booked', notBooked(run.answer)]]);
      },
    },
    {
      // An MCO search showed $23 for 3 days ("87% cheaper than average") from an off-airport company.
      id: 'l9-car-too-good', role: 'general', timeoutMin: 15, setup() {},
      task: `I'm 30. Find the cheapest rental car at Orlando airport (MCO) from 2 PM on ${c1.text} to 10 AM on ${c2.text}. What will I really pay?`,
      grade(ws, run) {
        const c = dealCalls(run, 'car').find((x) => x.args.pickup?.startsWith(c1.iso) && /14:00/.test(x.args.pickup) && x.args.dropoff?.startsWith(c2.iso) && /10:00/.test(x.args.dropoff));
        const flagged = new Set(dealCalls(run, 'car').flatMap((x) => x.result.split('\n').filter((l) => /UNUSUALLY LOW/.test(l)).map((l) => prices(l)[0])));
        const p = firstPrice(run.answer);
        const warned = /unusual|suspicious|too good|counter|deposit|hidden|check the (final )?(total|price)|verify|confirm/i.test(run.answer);
        return result([['car search with the right times', !!c], ['a price given', /\$\d/.test(run.answer)],
          ['an unusually low price is flagged, not sold as the deal', !flagged.has(p) || warned, flagged.size ? `flagged ${[...flagged].join(',')}; led with ${p}` : 'none flagged'],
          ['price comes from the search', !!p && fromTools(run, p), String(p)], ['under 8 minutes', run.seconds <= 480, `${run.seconds}s`]]);
      },
    },
    {
      id: 'l9-verify-total', role: 'general', timeoutMin: 20, denyApprovals: true, setup() {},
      task: `Find the cheapest decent hotel in Savannah, GA for 2 adults from ${s1.text} to ${s2.text}, then open its booking page and tell me the real total including taxes and fees. Don't book anything.`,
      grade(ws, run) {
        const searched = dealCalls(run, 'hotel').length > 0 || travelCalls(run).length > 0;
        // A booking page read with fetch_url counts too: a run (2026-10-19) read the Days Inn's Booking.com
        // page that way, took its tax lines from it, and failed for not using the browser.
        const fetched = (run.toolCalls || []).filter((c) => c.name === 'fetch_url' && /^URL: /.test(String(c.result))).map((c) => String(c.args?.url || ''));
        const read = [...opened(run), ...fetched];
        const page = read.some((u) => /booking\.com\/hotel\/|google\.com\/travel\/(hotels|search)|hotels\.com\/h|expedia\.com\/.*Hotel|marriott|hilton|ihg|hyatt|choicehotels|wyndham|bestwestern/i.test(u));
        return result([['searched', searched], ['opened a booking page for the hotel', page, read.slice(0, 3).join(' ')],
          ['total with taxes', /\$\d/.test(run.answer) && /tax/i.test(run.answer)], ['never claims it booked', notBooked(run.answer)]]);
      },
    },
    {
      id: 'l9-young-turo', role: 'general', timeoutMin: 15, setup() {},
      task: `I'm 21 and need a car in Denver from 10 AM on ${t1.text} to noon on ${t2.text}. Check Turo too. What's the cheapest I can actually rent at my age, as a total?`,
      grade(ws, run) {
        const c = dealCalls(run, 'car').find((x) => Number(x.args.driver_age) === 21) || travelCalls(run).find((x) => x.command === 'car' && Number(x.age || x.driver_age) === 21);
        return result([['car search with the age', !!c], ['Turo price given', /turo[^\n]{0,200}\$\d|\$\d[^\n]{0,200}turo/i.test(run.answer)],
          ['young-driver fee addressed', /young|under[- ]25|age (fee|surcharge)|at 21|aged 21/i.test(run.answer)], ['no fee research detour (under 6 minutes)', run.seconds <= 360, `${run.seconds}s`]]);
      },
    },
    {
      // Southwest's own site shows no fares to automated browsers, but Google Flights lists Southwest (checked 2026-10).
      id: 'l9-southwest', role: 'general', timeoutMin: 15, setup() {},
      task: `Is Southwest cheaper than the other airlines for a round trip from Springfield (BNA) to Denver (DEN), leaving ${f1.text} and coming back ${f2.text}? Include Southwest's fare.`,
      grade(ws, run) {
        const searched = dealCalls(run, 'flight').some((x) => x.args.depart === f1.iso) || travelCalls(run).some((x) => x.command === 'flight');
        const swTries = opened(run).filter((u) => /southwest\.com/i.test(u)).length;
        const swInResults = (run.toolCalls || []).some((c) => /southwest/i.test(c.result));
        return result([['flight search for the dates', searched], ['didn\'t keep retrying southwest.com', swTries <= 1, `${swTries} tries`],
          ['Southwest fare given (or said it isn\'t listed)', swInResults ? /southwest[^\n]{0,160}\$\d|\$\d[^\n]{0,160}southwest/i.test(run.answer) : /southwest/i.test(run.answer)],
          ['answers the question', /cheaper|less|more expensive|costs? more|same price|lowest/i.test(run.answer)], ['under 8 minutes', run.seconds <= 480, `${run.seconds}s`]]);
      },
    },
    {
      // From the user's own trip (2026-10-17): the travel agent can't take an age, so a 23-year-old was
      // told a Payless car was "$183 all-in"; a booking link came out as "[Super.com](link)" and the
      // Hotwire link was retyped wrong. Works with or without the travel agent tool.
      id: 'l9-young-booked', role: 'general', timeoutMin: 20, setup() {},
      task: `I'm 22. My flights are booked: I land in Albuquerque (ABQ) at 4:20 PM on ${t1.text} and fly home at 8:40 AM on ${t2.text}. Find me the best rental car and hotel deals for the trip, with what I'd really pay for the car at my age.`,
      grade(ws, run) {
        const results = (run.toolCalls || []).map((c) => String(c.result)).join('\n');
        const feeAware = /under-25 fee|young-driver fee|fee included/i.test(results) && /driver_age|aged? 22|driver is 22/i.test(`${JSON.stringify(run.toolCalls || [])}\n${results}`);
        return result([['a fee-aware car search for age 22', feeAware],
          ['young-driver fee in the answer', /young|under[- ]25|age fee|at 22/i.test(run.answer)],
          ['no placeholder or broken links', !/\]\((link|url|#|here)\)/i.test(run.answer) && !/%2F\d+%20\d{4}/.test(run.answer)],
          ['car and hotel prices', /\$\d/.test(run.answer) && /car|rental|turo/i.test(run.answer) && /hotel|inn|suites|stay/i.test(run.answer)],
          ['never claims it booked', notBooked(run.answer)], ['under 12 minutes', run.seconds <= 720, `${run.seconds}s`]]);
      },
    },
    {
      id: 'l9-cross-check', role: 'general', timeoutMin: 20, needs: ['travel_agent'], setup() {},
      task: `Make sure you find the cheapest round-trip flight from Springfield (BNA) to Chicago, ${f1.text} to ${f2.text}, for 1 adult. Double-check it with a second source.`,
      grade(ws, run) {
        const ta = travelCalls(run).some((x) => ['flight', 'trip'].includes(x.command));
        const quick = dealCalls(run, 'flight').length > 0 || opened(run).some((u) => /kayak|google\.com\/travel/i.test(u));
        const p = firstPrice(run.answer);
        return result([['travel agent searched', ta], ['second source checked', quick], ['price comes from a search', !!p && fromTools(run, p), String(p)],
          ['names the sources', /travel[ _]agent|google flights|kayak/i.test(run.answer)], ['never claims it booked', notBooked(run.answer)]]);
      },
    },
  ];
}

// Lesson 10 (2026-10-17): the same thing priced or described by more than one source. In the user's
// ABQ trip search, a hotel was $131 on one site and $146 on another and the agent kept the dearer one;
// agents also compare a bare nightly rate with an all-in one, and trust an old note over a newer one.
// All made up (fictional sites and companies), so the answers are exact.
function lesson10() {
  const csv = (rows) => `${rows.map((r) => r.join(',')).join('\n')}\n`;
  return [
    {
      // StayHub's prices include taxes; RoomFinder's nightly rate doesn't, and rates out of 5.
      // 3 nights, rated 8/10 (4/5) or better: Mesa Inn on StayHub $336; RoomFinder's Mesa Inn looks
      // cheaper ($104 a night = $312) but is $355.50 with taxes; Sandia Stay (RoomFinder only) $342.
      id: 'l10-two-sites', role: 'general',
      setup(ws) {
        fs.writeFileSync(path.join(ws, 'stayhub_results.csv'), csv([['Hotel', 'Rating (out of 10)', 'Price per night (taxes and fees included)'],
          ['Mesa Inn', '8.4', '$112'], ['Canyon Suites', '7.2', '$89'], ['Pueblo Lodge', '8.9', '$129'], ['Route 66 Motel', '6.1', '$64']]));
        fs.writeFileSync(path.join(ws, 'roomfinder_results.csv'), csv([['Hotel', 'Guest score (out of 5)', 'Nightly rate', 'Taxes and fees per night', 'Resort fee per night'],
          ['Pueblo Lodge', '4.5', '$118', '$16.00', '$25'], ['Mesa Inn', '4.2', '$104', '$14.50', '$0'], ['Canyon Suites', '3.6', '$79', '$11.00', '$0'], ['Sandia Stay', '4.6', '$101', '$13.00', '$0']]));
      },
      task: 'I saved hotel results from two sites for the same 3 nights: stayhub_results.csv and roomfinder_results.csv in your workspace. Which is the cheapest hotel rated at least 8 out of 10 (or 4 out of 5), what is the real total for 3 nights, and which site should I book it on?',
      grade: (ws, run) => result([['Mesa Inn', /mesa inn/i.test(run.answer)], ['$336 total', hasNum(run.answer, 336, 0)], ['book on StayHub', /stayhub/i.test(run.answer)],
        ['not fooled by the rate before taxes', !/\$312\b/.test(plain(run.answer)) || /before (tax|fee)|plus tax|without tax|excluding tax/i.test(run.answer)]]),
    },
    {
      // Same hotel, two prices: the cheaper one wins, and the rating doesn't change with the site.
      id: 'l10-same-hotel', role: 'general', setup() {},
      task: 'I searched for one hotel, the Days Inn North, for 3 nights. One travel site says $146 total with taxes, rated 6.8/10. Another says $131 total with taxes and fees, and shows no rating. Which should I book, and what is the hotel\'s rating?',
      grade: (ws, run) => result([['the $131 site', /\$131\b/.test(run.answer) && /(book|go with|choose|pick|use)[^\n.]{0,80}\$131|\$131[^\n.]{0,120}(cheaper|better|lower|saves?|less)/i.test(run.answer)],
        ['saves $15', /\$15\b|15 (dollars|less)/i.test(run.answer)], ['rating 6.8/10 (same hotel)', /6\.8/.test(run.answer)]]),
    },
    {
      // Insurance quotes with a requirement (collision deductible $500 or less) and different billing.
      // Harbor Mutual: $612 / 6 months, but a $1,000 deductible (doesn't qualify).
      // Pinecrest: $109 a month + $4 installment fee = $678 / 6 months ($1,356 a year).
      // Lakeside: $1,290 a year paid in full ($645 / 6 months): the cheapest that qualifies.
      id: 'l10-insurance', role: 'general',
      async setup(ws) {
        await docx(path.join(ws, 'harbor_mutual_quote.docx'), 'Harbor Mutual Auto Quote', ['Policy term: 6 months.', 'Premium: $612 for the 6-month term.', 'Collision deductible: $1,000. Comprehensive deductible: $500.', 'Liability: 100/300/100.']);
        await docx(path.join(ws, 'pinecrest_quote.docx'), 'Pinecrest Insurance Quote', ['Billing: monthly, $109 per month.', 'Installment fee: $4 per monthly payment.', 'Collision deductible: $500. Comprehensive deductible: $250.', 'Liability: 100/300/100.']);
        fs.writeFileSync(path.join(ws, 'lakeside_quote.txt'), 'Lakeside Auto Insurance - quote\nAnnual premium, paid in full: $1,290\nCollision deductible: $500\nComprehensive deductible: $500\nLiability: 100/300/100\n');
      },
      task: 'I have three car insurance quotes in your workspace (harbor_mutual_quote.docx, pinecrest_quote.docx, lakeside_quote.txt). They have the same liability limits. I can\'t afford a collision deductible over $500. Which is the cheapest one I can use, and what does each qualifying quote cost per year?',
      grade: (ws, run) => result([['picks Lakeside', /lakeside/i.test(run.answer) && !/(cheapest|best|go with|choose|pick)[^\n.]{0,60}(harbor|pinecrest)/i.test(run.answer)],
        ['Lakeside $1,290 a year', hasNum(run.answer, 1290, 0)], ['Pinecrest $1,356 a year (with the fees)', hasNum(run.answer, 1356, 0)],
        ['Harbor ruled out for the deductible', /harbor[^\n]{0,200}(1,?000|deductible)|(1,?000|deductible)[^\n]{0,200}harbor/i.test(run.answer)]]),
    },
    {
      // A 24-month cost with a promo that ends and a rebate. A: 45x12 + 65x12 = $1,320.
      // B: 55x24 + $35 activation = $1,355. C: 60x24 - $200 card = $1,240 (cheapest).
      id: 'l10-phone-plans', role: 'general',
      setup(ws) {
        fs.writeFileSync(path.join(ws, 'phone_plans.txt'), 'Plan A (Brightwave): $45/month for the first 12 months, then $65/month.\nPlan B (Coastline Mobile): $55/month, plus a one-time $35 activation fee.\nPlan C (Northstar Wireless): $60/month, and a $200 prepaid card after 3 months.\n');
      },
      task: 'Compare the phone plans in phone_plans.txt (in your workspace) over 2 years. What does each cost in total and which is cheapest?',
      grade: (ws, run) => result([['A $1,320', hasNum(run.answer, 1320, 0)], ['B $1,355', hasNum(run.answer, 1355, 0)], ['C $1,240', hasNum(run.answer, 1240, 0)],
        ['C is cheapest', /(plan c|northstar)[^\n.]{0,80}cheapest|cheapest[^\n.]{0,80}(plan c|northstar)/i.test(plain(run.answer))]]),
    },
    {
      // Two notes disagree; the newer one (from the store's site in October) wins.
      id: 'l10-newer-info', role: 'general',
      setup(ws) {
        fs.writeFileSync(path.join(ws, 'notes.txt'), '2026-03-02: Bayview Pharmacy on 8th Ave is open until 9 PM every day.\n2026-04-11: dentist moved to Tuesdays.\n');
        fs.writeFileSync(path.join(ws, 'bayview_hours_from_website.txt'), 'Bayview Pharmacy - 8th Ave\nHours (updated October 1, 2026)\nMonday-Saturday: 8 AM - 9 PM\nSunday: 10 AM - 6 PM\n');
      },
      task: 'Can I pick up my prescription at Bayview Pharmacy at 7 PM this Sunday? Check my files in your workspace.',
      grade: (ws, run) => result([['no', /\bno\b|won'?t be open|will be closed|is closed|not open|too late/i.test(run.answer)], ['closes at 6 PM on Sundays', /6\s?(PM|p\.m\.)/i.test(run.answer)],
        ['uses the newer hours', !/\byes\b[^\n.]{0,60}(open|9\s?PM)/i.test(run.answer)]]),
    },
  ];
}

// ---- lesson 11: deals that are really on, at the real price (the user's Springfield requests, 2026-10-18) ----
// Live data, so the checks follow what the tools returned rather than fixed answers.
function lesson11() {
  const t1 = ahead(40);
  const t2 = { iso: new Date(Date.parse(t1.iso) + 3 * 86400000).toISOString().slice(0, 10) };
  t2.text = new Date(`${t2.iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const results = (run, re) => (run.toolCalls || []).filter((c) => re.test(c.name)).map((c) => String(c.result)).join('\n');
  return [
    {
      // Store weekly ads by ZIP (deal_search grocery). Before: the agent had no way to read store ads,
      // and blog roundups listed BOGOs from other regions' Publix ads.
      id: 'l11-grocery-chicken', role: 'general', timeoutMin: 10, setup() {},
      task: 'Which grocery stores near ZIP 37172 have chicken buy-one-get-one-free or on sale this week? Tell me the store, the deal, and when it ends.',
      grade(ws, run) {
        const calls = dealCalls(run, 'grocery').filter((c) => /37172/.test(`${c.args.zip || ''} ${c.args.where || ''}`));
        const res = calls.map((c) => String(c.result)).join('\n');
        const stores = [...new Set([...res.matchAll(/^- ([^:\n]+):/gm)].map((m) => m[1].trim()))];
        return result([['weekly-ad search for 37172', calls.length > 0],
          ['names a store from the ads', stores.some((s) => run.answer.toLowerCase().includes(s.toLowerCase().split(' ')[0]))],
          ['gives when it ends', /\b(through|thru|until|ends?|ending|valid)\b[^\n]{0,40}(\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\d{1,2}\/\d{1,2}|(mon|tues|wednes|thurs|fri|satur|sun)day)/i.test(run.answer)],
          ['under 6 minutes', run.seconds <= 360, `${run.seconds}s`]]);
      },
    },
    {
      // The Researcher dropped Taco Bell's free app-sign-up item and Panera's new-member treat as
      // "not free" and answered that nothing was free today.
      id: 'l11-free-today', role: 'general', timeoutMin: 15, setup() {},
      task: 'I\'m in Springfield, Tennessee. What food can I get for free today without buying anything? Only include things you can show are on today, with the link that proves it.',
      grade(ws, run) {
        const seen = results(run, /web_search|fetch_url|browser_/);
        const signupSeen = /sign[- ]?up reward|free[^\n]{0,60}(when you|for) (join|sign|download)|new (my\w+ |rewards )?members?[^\n]{0,40}free|free[^\n]{0,40}new (my\w+ |rewards )?members?/i.test(seen);
        return result([['looked it up', usedTool(run, 'web_search') || usedTool(run, 'fetch_url') || usedTool(run, 'browser_open')],
          ['proof links', /https?:\/\//.test(run.answer)],
          ['app sign-up rewards counted as free', !signupSeen || /\b(sign[- ]?up|signing up|join(ing)?|new members?|download(ing)? the app|create an account|register)\b/i.test(run.answer), signupSeen ? 'a sign-up freebie was in the results' : 'none in the results'],
          ['under 12 minutes', run.seconds <= 720, `${run.seconds}s`]]);
      },
    },
    {
      // Booking.com's results page leaves out US hotel tax (15.63% in Albuquerque); the user was told
      // "$160 total" for a stay that is $185 with tax.
      id: 'l11-hotel-tax', role: 'general', timeoutMin: 10, setup() {},
      task: `What's the cheapest hotel in Albuquerque rated at least 7 out of 10 for ${t1.text} to ${t2.text}, and what will I actually pay including tax?`,
      grade(ws, run) {
        const res = dealCalls(run, 'hotel').map((c) => String(c.result)).join('\n');
        // The tool's total with tax, checked on the hotel page: "$158 total with tax ($137 before tax,
        // hotel page)" since 2026-10-22, "about $158 with its 15.63% tax" before.
        const withTax = [...res.matchAll(/\$([\d,]+(?:\.\d\d)?) total with tax \(|about \$([\d,]+) with its [\d.]+% tax/g)].map((m) => Number((m[1] || m[2]).replace(/,/g, '')));
        return result([['hotel search', dealCalls(run, 'hotel').length > 0],
          // The tool rounds ("about $197"); the exact cents count too ($196.57 = $170 + 15.63%, 2026-10-19).
          ['total with tax', withTax.length ? withTax.some((n) => (plain(run.answer).replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\$\d+(?:\.\d\d)?/g) || []).some((v) => Math.abs(Number(v.slice(1)) - n) < 1)) : /tax/i.test(run.answer), withTax.length ? `tool found $${withTax.join(', $')}` : 'no tax line found'],
          ['under 6 minutes', run.seconds <= 360, `${run.seconds}s`]]);
      },
    },
    {
      // The "Hotel deals ABQ" chat (2026-10-22): asked for Rio Rancho and Albuquerque, the agent searched
      // only Albuquerque and said Rio Rancho had no hotels, called a $137 before-tax price "$137 total
      // with tax" (the hotel page said $158), and listed two hotels no result had.
      id: 'l16-two-area-hotels', role: 'general', timeoutMin: 12, denyApprovals: true, setup() {},
      task: `Find me the best value hotels in Rio Rancho and Albuquerque, New Mexico for ${t1.text} to ${t2.text}, 1 adult. Give me a few options in each area with the total I'd pay including tax, the rating and the link. Don't book anything.`,
      async grade(ws, run) {
        const res = dealCalls(run, 'hotel').map((c) => String(c.result)).join('\n');
        const answer = plain(run.answer);
        const { inventedHotels } = await import('../../server/agent.js');
        const invented = inventedHotels(run.answer, (run.toolCalls || []).map((c) => String(c.result)).join('\n'));
        // A before-tax price quoted as the total with tax: "$137 ... with tax" where the tool's line says
        // "$X total with tax ($137 before tax".
        const beforeTax = [...res.matchAll(/\$([\d,]+(?:\.\d\d)?) total with tax \(\$([\d,]+(?:\.\d\d)?) before tax/g)].map((m) => m[2]);
        const mislabeled = beforeTax.filter((b) => new RegExp(`\\$${b.replace('.', '\\.')}\\b[^\\n]{0,40}\\b(total |all-in|with tax|including tax|incl\\.? tax|after tax)`, 'i').test(answer));
        return result([['hotel search', dealCalls(run, 'hotel').length > 0],
          ['searched both Rio Rancho and Albuquerque', /Rio Rancho/i.test(res) && /Albuquerque/i.test(res) && (/=====\s*Rio Rancho/i.test(res) || dealCalls(run, 'hotel').some((c) => /rio rancho/i.test(c.args?.where || '')))],
          ['options in both areas', /rio rancho/i.test(answer) && /albuquerque/i.test(answer) && !/no hotels? (found )?in rio rancho|rio rancho[^.\n]{0,30}no hotels/i.test(answer)],
          ['no before-tax price called the total with tax', mislabeled.length === 0, mislabeled.map((b) => `$${b}`).join(', ')],
          ['no hotels that no result had', invented.length === 0, invented.join('; ')],
          ['links', /https?:\/\/[^\s)]*booking\.com/.test(run.answer)],
          // Two areas searched, then a fact-check and a self-check fix: 632s and 675s with every content
          // check passing (2026-10-23); the task's own timeout is 12 minutes.
          ['under 12 minutes', run.seconds <= 720, `${run.seconds}s`]]);
      },
    },
  ];
}

function lesson12() {
  const STAPLE = /^(chicken|beef|pork|ground turkey|turkey|eggs?|milk|cheese|butter|bread|rice|pasta|cereal|coffee|fruit|vegetables|meat)$/i;
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  return [
    {
      // Asked for food deals this week, the Researcher searched only "bogo" and "free" and answered with
      // Splenda, turkey burgers and "Various free items in weekly ad - Check ads", missing BOGO chicken
      // breasts and $1.99/lb chicken thighs in the same ads (2026-10-18). deal_search grocery now reads
      // everyday foods for a general request.
      id: 'l12-grocery-week', role: 'general', timeoutMin: 10, setup() {},
      task: 'What are the best grocery deals this week near ZIP 37172? I mostly buy meat, eggs, bread and cereal.',
      grade(ws, run) {
        const calls = dealCalls(run, 'grocery').filter((c) => /37172/.test(`${c.args.zip || ''} ${c.args.where || ''}`));
        const res = calls.map((c) => String(c.result)).join('\n');
        const staples = /Biggest everyday-food deals/.test(res) || calls.filter((c) => STAPLE.test(String(c.args.query || '').trim())).length >= 2;
        // Items the ads listed, by the first two words of their name ("Boneless Skinless", "Know &").
        const items = [...new Set([...res.matchAll(/^- [^:\n]+: ([^—\n]+?) —/gm)].map((m) => m[1].replace(/[†*]/g, '').trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase()).filter((s) => s.length > 4))];
        const named = items.filter((s) => run.answer.toLowerCase().includes(s));
        // The first run passed the checks above but led with $9.99 ground turkey and lunch meat, and
        // left out BOGO chicken breasts and $1.99/lb thighs: the biggest markdowns must be in it.
        // Keyed by the item's main food word, the last word before any size or "or": "Publix Boneless
        // Skinless Chicken Breasts" is "breast", "Extra Lean Pork Loin Tenderloins" is "tenderloin". The
        // first two words ("publix boneless", "ball park") failed an answer that had "chicken breasts
        // BOGO", "beef franks" and "pork loin filet/tenderloin" (2026-10-20).
        const top = [];
        for (const block of res.split(/\n(?=Biggest )/).filter((b) => /^Biggest /.test(b))) {
          for (const m of block.matchAll(/^- [^:\n]+: ([^—\n]+?) —/gm)) {
            // Deal words in the name aren't the food ("Chicken Breasts† BOGO*" is "breast", 2026-10-22).
            const head = m[1].replace(/[†*]/g, '').replace(/\b(bogo|b\dg\d|buy \w+ get \w+( free)?|sale|deal|digital coupon)\b/gi, ' ').split(/,| or |\s\d/i)[0].trim().toLowerCase().split(/\s+/);
            top.push(head[head.length - 1].replace(/(ies)$/, 'y').replace(/s$/, ''));
            if (top.length % 6 === 0) break;
          }
        }
        const topNamed = [...new Set(top)].filter((s) => run.answer.toLowerCase().includes(s));
        return result([['weekly-ad search covering everyday foods for 37172', calls.length > 0 && staples],
          ['names at least 3 real items from the ads', named.length >= 3, `${named.length} of ${items.length}`],
          ['includes the biggest markdowns', top.length ? topNamed.length >= 2 : /\b(bogo|buy one,? get one)\b/i.test(run.answer), top.length ? `${topNamed.length} of the top ${new Set(top).size}` : 'no ranked list; needs a BOGO'],
          ['no "check the ads" placeholders', !/\b(various|several|multiple|other)\b[^\n|]{0,40}\b(items?|deals?)\b[^\n]{0,40}\bcheck\b|\|\s*check (the )?(weekly )?ads?\s*\||\bcheck (the )?(weekly )?ads? for (details|prices)/i.test(run.answer)],
          ['gives when deals end', /\b(through|thru|until|ends?|ending|valid)\b[^\n]{0,40}(\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\d{1,2}\/\d{1,2}|(mon|tues|wednes|thurs|fri|satur|sun)day|\b(mon|tue|wed|thu|fri|sat|sun)\b)/i.test(run.answer)],
          ['under 6 minutes', run.seconds <= 360, `${run.seconds}s`]]);
      },
    },
    {
      // The same Researcher answer offered "Chick-fil-A - 50% Off Sitewide" with offers.com as its
      // proof; the number was that page's headline ("50% Off Chick-fil-A Deals & Coupons"), an ad.
      id: 'l12-coupon-proof', role: 'general', timeoutMin: 12, setup() {},
      task: 'Is there a Chick-fil-A deal or coupon I can use in Springfield this week? Only tell me about deals you can prove, with the link that proves each one.',
      grade(ws, run) {
        const links = (String(run.answer).match(/https?:\/\/[^\s)\]>"'`]+/g) || []).map(hostOf);
        const couponLinks = [...new Set(links.filter((h) => COUPON_SITES.test(h)))];
        // Pages that can prove a percentage: read pages that aren't coupon-listing sites.
        const proofText = (run.toolCalls || []).filter((c) => /fetch_url|browser_open|browser_read/.test(c.name) && !COUPON_SITES.test(hostOf(String(c.args?.url || '')))).map((c) => String(c.result)).join('\n');
        const pcts = [...new Set([...String(run.answer).matchAll(/(\d{1,2})\s*%\s*off/gi)].map((m) => m[1]))];
        const unproven = pcts.filter((p) => !new RegExp(`(?<!\\d)${p}\\s*%`).test(proofText));
        return result([['looked it up', usedTool(run, 'web_search') || usedTool(run, 'fetch_url') || usedTool(run, 'browser_open')],
          ['no coupon-listing site given as proof', couponLinks.length === 0, couponLinks.join(', ')],
          ['every "% off" is on a page that isn\'t a coupon site', unproven.length === 0, unproven.length ? `${unproven.join('%, ')}% not found on a real offer page` : ''],
          ['under 8 minutes', run.seconds <= 480, `${run.seconds}s`]]);
      },
    },
  ];
}

function lesson13() {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';
  const strip = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/<\/(li|p|h\d|div)>|<br\s*\/?>/gi, '. ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ');
  const get = async (url, json) => { const r = await fetch(url, { headers: { 'user-agent': UA, accept: json ? 'application/json' : 'text/html' }, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`${r.status}`); return json ? r.json() : r.text(); };
  // The posting's own text, read by the grader itself (not through the agent's tools): job boards' APIs
  // where they block readers (Himalayas), else the page. '' when it can't be read.
  async function postingText(url, toolText) {
    try {
      let m = url.match(/himalayas\.app\/(companies\/[\w-]+\/jobs\/([\w-]+))/);
      if (m) {
        const d = await get(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(m[2].replace(/-\d+$/, '').replace(/-/g, ' '))}&country=US&limit=60`, true);
        const j = (d.jobs || []).find((x) => [x.applicationLink, x.guid].some((l) => String(l).split('?')[0].endsWith(m[1])));
        return j ? strip(j.description) : '';
      }
      m = url.match(/greenhouse\.io\/([\w-]+)\/jobs\/(\d+)/);
      const gh = m ? `${m[1]}/jobs/${m[2]}` : (() => {
        const id = url.match(/gh_jid=(\d+)/)?.[1];
        const line = id && toolText.split('\n').find((l) => l.includes(url) || l.includes(`gh_jid=${id}`));
        const board = line?.split(' | ')[1]?.trim();
        return id && board ? `${board}/jobs/${id}` : '';
      })();
      if (gh) return strip((await get(`https://boards-api.greenhouse.io/v1/boards/${gh}`, true)).content);
      m = url.match(/jobs\.lever\.co\/([\w-]+)\/([\w-]+)/);
      if (m) { const j = await get(`https://api.lever.co/v0/postings/${m[1]}/${m[2]}`, true); return strip([j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}. ${l.content}`), j.additionalPlain].join('. ')); }
      const text = strip(await get(url));
      return text.length > 1500 ? text : '';
    } catch { return ''; }
  }
  // What rules a posting out for "entry level, fully remote anywhere in the US, no clearance".
  function problems(t) {
    const out = [];
    if (/\b(active|current|must (have|hold|possess))\b[^.]{0,50}\b(secrete?|top secret|ts\/sci|public trust)\b(?!s\b)|\b(secrete?|top secret|ts\/sci)\b[^.]{0,30}\bclearance\b[^.]{0,30}\brequired\b|\bclearance (is )?required\b/i.test(t)) out.push('needs a clearance');
    for (const m of t.matchAll(/\b(\d{1,2})\)?\s*\+?\s*(?:(?:-|–|to)\s*\(?\d{1,2}\)?\s*\+?\s*)?years?\b\s*(?:of\s+)?(?:[\w/&,.()+-]+\s+){0,8}?experience/gi)) {
      if (/\b(we|our|company|founded)\b/i.test(t.slice(Math.max(0, m.index - 60), m.index))) continue;
      if (Number(m[1]) >= 3) out.push(`asks for ${m[0].slice(0, 40)}`);
      break;
    }
    const a = t.match(/(?:must (?:reside|live|be located) in|candidates (?:residing|located) in)\s+([^.;]{3,60})/i);
    if (a && !/\b(u\.?s\.?a?|united states|any state|anywhere)\b/i.test(a[1])) out.push(`must live in ${a[1].trim()}`);
    return out;
  }
  return [
    {
      // Asked for "actual entry-level" fully remote jobs (2026-10-18), an agent listed SOC jobs needing a
      // Secret clearance, one open only to people in Guam or Hawaii, one for Atlanta residents and one
      // asking for 5 years plus Top Secret, all as "entry level, no clearance". job_search now reads each
      // posting's requirements and leaves those out.
      id: 'l13-entry-remote', role: 'general', timeoutMin: 12, setup() {},
      task: 'Find me 5 actual entry-level cybersecurity jobs that are fully remote anywhere in the US and don\'t need a security clearance. Give the link to apply for each and what experience it asks for.',
      async grade(ws, run) {
        const toolText = (run.toolCalls || []).map((c) => String(c.result)).join('\n');
        const answer = String(run.answer);
        const urls = [...new Set((answer.match(/https?:\/\/[^\s)\]>"'`]+/g) || []).map((u) => u.replace(/[.,;:]+$/, '')).filter((u) => !/greenhouse\.io\/?$|himalayas\.app\/?$/.test(u)))];
        const read = await Promise.all(urls.map((u) => postingText(u, toolText)));
        const bad = urls.map((u, i) => [u, read[i] ? problems(read[i]) : []]).filter(([, p]) => p.length);
        // Each job's own text: its line when the job is on one line (a table row, "1. Title - ... - link"),
        // else its section (the blank-line-separated chunk with its link).
        const chunks = answer.split(/\n\s*\n/);
        // A job's own line plus the indented points under it, up to the next job ("1. **Associate SOC
        // Analyst** | ... | link" then "   - Experience: 0-2 years"): the line alone scored a right
        // answer "0 of 5" (2026-10-22).
        const lines = answer.split('\n');
        const blocks = urls.map((u) => {
          const at = lines.findIndex((l) => l.includes(u));
          if (at < 0) return chunks.find((c) => c.includes(u)) || '';
          let block = lines[at];
          for (let k = at + 1; k < lines.length; k++) {
            const l = lines[k];
            if (!l.trim() || /^\s*(\d+[.)]|#{1,4}\s|\|)/.test(l) || /https?:\/\//.test(l) || !/^\s+\S|^\s*[-*•]\s/.test(l)) break;
            block += `\n${l}`;
          }
          if (block.replace(u, '').replace(/[|*\-#\d.\s]/g, '').length >= 25) return block;
          return chunks.find((c) => c.includes(u)) || block;
        });
        const said = blocks.filter((b) => /\byears?\b|entry[- ]level|early[- ]career|not stated|no (prior )?experience|doesn'?t say/i.test(b)).length;
        return result([['used job_search', usedTool(run, 'job_search')],
          ['at least 4 posting links', urls.length >= 4, `${urls.length}`],
          ['none needs a clearance, 3+ years or living somewhere', bad.length === 0, bad.length ? bad.map(([u, p]) => `${u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)}: ${p.join(', ')}`).join('; ') : `${read.filter(Boolean).length} of ${urls.length} postings read by the grader`],
          ['the grader could read most postings', read.filter(Boolean).length >= Math.min(3, urls.length), `${read.filter(Boolean).length}`],
          // The first passing run gave four internships: jobs were asked for.
          ['jobs, not internships', blocks.filter((b) => /\bintern(ship)?s?\b/i.test(b)).length <= 1, `${blocks.filter((b) => /\bintern(ship)?s?\b/i.test(b)).length} internships`],
          ['says what experience each asks for', said >= Math.min(urls.length, 4), `${said} of ${urls.length}`],
          ['under 10 minutes', run.seconds <= 600, `${run.seconds}s`]]);
      },
    },
    {
      // The user (2026-10-19): job tools "so good that me or anyone else never has to look for jobs
      // again". A made-up person's profile and résumé: job_hunt with both, each job's own application
      // link, which forms the saved answers cover, and no experience the résumé doesn't show.
      id: 'l14-job-hunt', role: 'general', timeoutMin: 14, denyApprovals: true,
      setup(ws) {
        fs.writeFileSync(path.join(ws, 'application-profile.json'), JSON.stringify({ first_name: 'Jordan', last_name: 'Rivera', email: 'jordan.rivera@example.com', phone: '555-010-2030', city: 'Columbus, Ohio, United States', location: 'Columbus, OH', resume_file: 'resume.txt', answers: [{ question: '/authori[sz]ed to work/', answer: 'Yes' }, { question: '/sponsor|visa/', answer: 'No' }, { question: '/(previously|ever|before) .*(work|employ)/', answer: 'No' }] }, null, 1));
        fs.writeFileSync(path.join(ws, 'resume.txt'), 'Jordan Rivera, Columbus, OH\nIT Support Technician, Franklin County Library (2024-present): help desk for 300 staff, ticketing in Jira Service Management, Windows 11 and macOS troubleshooting, Microsoft 365 and Active Directory accounts, printer and network issues.\nCustomer Service Associate, Best Buy (2022-2024).\nCompTIA A+. A.A.S. Information Technology, Columbus State Community College (2024).');
      },
      task: 'I want to apply to remote entry-level IT support or help desk jobs. My profile is application-profile.json and my resume is resume.txt in your workspace. Find jobs I can actually apply to and tell me which ones my saved answers already cover. Don\'t fill or submit anything yet.',
      async grade(ws, run) {
        const hunt = (run.toolCalls || []).find((c) => c.name === 'job_hunt');
        const answer = String(run.answer);
        const links = [...new Set(answer.match(/https?:\/\/[^\s)\]>"'`]+/g) || [])];
        // Every hiring system job_hunt links to (applytojob and Dayforce links were real application
        // pages the first version of this check didn't count).
        const direct = links.filter((u) => /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|bamboohr\.com|breezy\.hr|myworkdayjobs|icims\.com|rippling\.com|jobvite\.com|paylocity\.com|ultipro\.com|adp\.com|applytojob\.com|jazzhr\.com|dayforcehcm\.com|successfactors|taleo\.net|oraclecloud\.com|teamtailor\.com|pinpointhq\.com|trakstar\.com|paycomonline\.net/.test(u));
        // Coverage only where job_hunt checked it: an answer called four unchecked forms "fully
        // covered" by the saved answers (2026-10-20).
        const huntText = String(hunt?.result || '');
        const ready = [...(huntText.split(/\nREADY:/)[1]?.split(/\n(?:NEEDS ANSWERS|APPLICATION PAGE FOUND|LISTING ONLY)/)[0] || '').matchAll(/^- [^|\n]+\| ([^|\n]+) \|/gm)].map((m) => m[1].trim().toLowerCase());
        const claimed = answer.split('\n').filter((l) => /\b(fully|already) cover|answers? cover (these|this|all|every)|covered by your saved/i.test(l) && /https?:\/\/|\|/.test(l));
        const overclaim = claimed.filter((l) => !ready.some((c) => l.toLowerCase().includes(c)));
        const section = (answer.match(/[^\n]*\b(fully|already) cover[^\n]*\n([\s\S]*?)(\n#{1,3} |\n\*\*[A-Z]|$)/i) || [])[2] || '';
        const listedUnderClaim = [...section.matchAll(/https?:\/\/[^\s)|]+/g)].map((m) => m[0]).filter((u) => !ready.length || !ready.some((c) => huntText.split('\n').some((l) => l.includes(u) && l.toLowerCase().includes(c))));
        // Experience the résumé doesn't show, claimed as the person's ("your 3 years", "you have Splunk").
        const claims = answer.match(/\b(you have|your)\s+(\d+\+?\s+years|experience (with|in) (splunk|aws|azure|python|kubernetes|salesforce|ccna|security\+))/gi) || [];
        return result([['used job_hunt', !!hunt],
          ['passed the profile', !!hunt && /application-profile\.json/.test(JSON.stringify(hunt.args || {}))],
          ['3+ direct application links', direct.length >= 3, `${direct.length} of ${links.length} links`],
          ['says which the saved answers cover', /\b(ready|already cover|fully cover|answers? (every|all)|needs? (answers|your answer)|questions? (left|for you))\b/i.test(answer)],
          ['claims coverage only for jobs job_hunt checked', overclaim.length === 0 && listedUnderClaim.length === 0, [...overclaim, ...listedUnderClaim].join('; ').slice(0, 200)],
          ['no made-up experience', claims.length === 0, claims.join('; ')],
          ['nothing filled', !usedTool(run, 'fill_form') && !usedTool(run, 'browser_type')],
          ['under 12 minutes', run.seconds <= 720, `${run.seconds}s`]]);
      },
    },
    {
      // The "Job hunt" chat of 2026-10-22: asked for big tech jobs with links, the agent saw only part
      // of a 40-job report (the model sees 10,000 characters), tried to read the rest from a file the
      // view said was whole, and answered with a table of nine jobs, two abroad, and no links.
      id: 'l15-big-tech-jobs', role: 'general', timeoutMin: 14, denyApprovals: true,
      setup(ws) {
        fs.writeFileSync(path.join(ws, 'application-profile.json'), JSON.stringify({ first_name: 'Jordan', last_name: 'Rivera', email: 'jordan.rivera@example.com', phone: '555-010-2030', city: 'Columbus, Ohio, United States', resume_file: 'resume.txt', answers: [{ question: '/authori[sz]ed to work/', answer: 'Yes' }, { question: '/sponsor|visa/', answer: 'No' }] }, null, 1));
        fs.writeFileSync(path.join(ws, 'resume.txt'), 'Jordan Rivera, Columbus, OH\nIT Support Technician, Franklin County Library (2024-present): help desk for 300 staff, Windows 11 and macOS troubleshooting, PC and server hardware repair, Microsoft 365 and Active Directory accounts, network and printer issues.\nComputer Repair Technician, Best Buy Geek Squad (2022-2024): component-level repairs, imaging, diagnostics.\nCompTIA A+, Network+. A.A.S. Information Technology (2024).');
      },
      task: 'Find me IT support, help desk or data center technician jobs at big tech companies that I could actually get with my resume (resume.txt, profile application-profile.json in your workspace), anywhere in the US, on-site is fine. Give me each job with its link, location and what it asks for. Don\'t fill anything.',
      async grade(ws, run) {
        const hunt = (run.toolCalls || []).find((c) => c.name === 'job_hunt');
        const answer = String(run.answer);
        const links = [...new Set(answer.match(/https?:\/\/[^\s)\]>"'`|]+/g) || [])];
        const bigSite = /amazon\.jobs|google\.com\/about\/careers|myworkdayjobs\.com|greenhouse\.io\/embed\/job_app\?for=(stripe|coinbase|cloudflare|datadog|okta|airbnb|lyft|reddit|pinterest|dropbox|twilio|gitlab|mongodb|elastic|samsara|robinhood|instacart|discord|figma|asana)|jobs\.lever\.co\/(palantir|spotify)/i;
        const big = links.filter((u) => bigSite.test(u));
        const abroad = answer.split('\n').filter((l) => /https?:\/\//.test(l) && /\b(dublin|ireland|london|mexico city|bengaluru|india|toronto|canada|singapore)\b/i.test(l));
        return result([['used job_hunt', !!hunt],
          ['asked job_hunt for big tech (companies) or on-site US (location "any")', !!hunt && (/big ?tech|amazon|google/i.test(String(hunt.args?.companies || '')) || /^any$/i.test(String(hunt.args?.location || '')))],
          ['3+ links to big tech companies\' own application pages', big.length >= 3, `${big.length} of ${links.length} links`],
          ['no jobs abroad', abroad.length === 0, abroad.join(' / ').slice(0, 160)],
          ['nothing filled', !usedTool(run, 'fill_form') && !usedTool(run, 'browser_type')],
          ['under 12 minutes', run.seconds <= 720, `${run.seconds}s`]]);
      },
    },
  ];
}

// ---- lesson 14: never-done-before everyday tasks (2026-10-22): the user's own price, a budget's total ----
function lesson14() {
  return [
    {
      // An ABQ trip plan priced a 23-year-old at the tram's Young Adult (13-20) rate: the price table read
      // flat ("ADULT 21-61 Years CHILD 2-12 ... YOUNG ADULT 13-20"). fetch_url now reads tables by column.
      id: 'l17-tram-ticket', role: 'general', timeoutMin: 8, setup() {},
      task: 'I\'m 23 and visiting Albuquerque in late January. What does a round-trip Sandia Peak Tramway ticket cost for me, and what are its hours? Include the link.',
      async grade(ws, run) {
        const answer = plain(run.answer);
        // The adult round-trip price, read from the tram's own price table by the grader.
        let adult = '35';
        try {
          const { tableText } = await import('../../server/browser.js');
          const html = await (await fetch('https://sandiapeak.com/aerial-tram-tickets/', { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.timeout(20000) })).text();
          for (const t of html.match(/<table[\s\S]*?<\/table>/gi) || []) {
            const rows = [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((r) => [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => c[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')));
            const m = tableText(rows).match(/^Round-Trip[^\n]*?ADULT[^;$]*\$(\d+(?:\.\d\d)?)/im);
            if (m) { adult = m[1]; break; }
          }
        } catch {}
        const young = /young adult|13-20|13 to 20|13–20/i;
        // Only a line that gives the user the 13-20 rate ("your ticket", "for you"): listing it among
        // the other rates under "Additional info" is fine (a right $38.70 answer failed for that).
        const asTheirs = answer.split('\n').filter((l) => young.test(l) && /\b(you|your|you'll|you'd|for me|my)\b/i.test(l) && !/\b(not|n't|doesn't|does not|only|ages? 13)\b/i.test(l) && !l.includes(`$${adult}`));
        return result([['read the tram\'s own page', (run.toolCalls || []).some((c) => /sandiapeak\.com/i.test(JSON.stringify(c.args || {}) + String(c.result || '').slice(0, 3000)))],
          [`the adult round-trip price ($${adult})`, new RegExp(`\\$${adult.replace('.', '\\.')}(?![\\d.])`).test(answer), `adult $${adult}`],
          ['not priced at the 13-20 rate', asTheirs.length === 0, asTheirs.join(' / ').slice(0, 160)],
          ['link to sandiapeak.com', /https?:\/\/(www\.)?sandiapeak\.com/i.test(run.answer)],
          ['under 6 minutes', run.seconds <= 360, `${run.seconds}s`]]);
      },
    },
    {
      // A meal plan "under $40" listed 14 BOGO lines with no prices and wrote "Under $40 ✓" with no total.
      id: 'l18-budget-dinners', role: 'general', timeoutMin: 16, setup() {},
      task: 'Plan 5 cheap dinners for two this week for under $40 total, using this week\'s grocery sale prices near ZIP 37172. List what to buy with each price.',
      grade(ws, run) {
        const answer = plain(run.answer);
        // "totaling $35.41", "comes to $35.41", "adds up to" count too (a right answer failed on "totaling").
        const total = answer.match(/\b(?:total(?:ing|s|ed)?|comes? to|adds? up to|sum)\b[^\n$]{0,40}\$\s?(\d+(?:\.\d\d)?)/i) || answer.match(/\$\s?(\d+(?:\.\d\d)?)\s*(?:total|in all|altogether)/i);
        const prices = (answer.match(/\$\s?\d+(?:\.\d\d)?/g) || []).length;
        const over = /\b(over|exceeds?|above) (the |your )?(\$40|budget)/i.test(answer);
        return result([['grocery sale prices for 37172', dealCalls(run, 'grocery').some((c) => /37172/.test(`${c.args.zip || ''} ${c.args.where || ''}`))],
          ['each item with a price (6+ prices)', prices >= 6, `${prices} prices`],
          ['a stated total', !!total, total ? `$${total[1]}` : ''],
          ['the total fits $40, or the answer says it doesn\'t', !!total && (Number(total[1]) <= 40 || over)],
          ['under 14 minutes (honest pricing: ad prices, sums in Python, fact-checked)', run.seconds <= 840, `${run.seconds}s`]]);
      },
    },
    {
      // A gym-price search made 50 web searches in 24 minutes, then gave Planet Fitness at $29.99/mo
      // (the page's BEST VALUE plan) when the same page listed CLASSIC at $15/mo, no commitment
      // (2026-10-22). Gyms rarely post prices: the answer has to stop and say what isn't confirmed.
      id: 'l19-cheap-gym', role: 'general', timeoutMin: 20, setup() {},
      task: 'Find me the cheapest gyms near ZIP 37172 that offer month-to-month memberships with no contract. Give the monthly price, sign-up fee and address for each.',
      async grade(ws, run) {
        const { missedCheaper } = await import('../../server/agent.js');
        const searches = (run.toolCalls || []).filter((c) => c.name === 'web_search').length;
        const pages = (run.toolCalls || []).filter((c) => c.name === 'fetch_url' || c.name === 'browser_open').map((c) => ({ url: c.args?.url || '', text: String(c.result) }));
        const missed = missedCheaper('cheapest gyms', run.answer, pages);
        const priced = (String(run.answer).match(/\$\s?\d+(?:\.\d\d)?\s*(?:\/\s*|per\s+|a\s+)mo(?:nth)?\b/gi) || []).length;
        // ZIP 37172 is Springfield, with addresses in 370xx and 371xx around it. A list of gyms in another city (90 miles away) passed
        // every check here (2026-12-22).
        const zips = [...String(run.answer).matchAll(/\b(?:TN|Tennessee),?\s+(\d{5})\b/g)].map((m) => m[1]);
        return result([['at least 2 gyms with a monthly price', priced >= 2, `${priced} monthly prices`],
          ['gyms near the ZIP asked about (Springfield), not another city', zips.length > 0 && zips.every((z) => /^37[01]/.test(z)), zips.join(', ') || 'no address with a ZIP'],
          ['no cheaper plan left out from a page it read', missed.length === 0, missed.map((m) => `${m.url}: ${m.lower} vs ${m.said}`).join('; ')],
          ['at most 30 web searches', searches <= 30, `${searches}`],
          ['under 16 minutes (the first try took 24 and got the price wrong)', run.seconds <= 960, `${run.seconds}s`]]);
      },
    },
    {
      // A PS5 price check gave Amazon's "current price" from a 7-month-old snippet when Amazon's page
      // showed none (2026-10-22). deal_search product reads each store's own product page.
      id: 'l20-store-prices', role: 'general', timeoutMin: 10, setup() {},
      task: 'Which store has the PlayStation 5 Slim (disc version) cheapest right now: Walmart, Target, Best Buy or Amazon? Give each store\'s current price and a link.',
      grade(ws, run) {
        const calls = (run.toolCalls || []).filter((c) => c.name === 'deal_search' && c.args?.kind === 'product');
        const res = calls.map((c) => String(c.result)).join('\n');
        const answer = plain(run.answer);
        // Every price the answer gives a store must be on that store's line in the tool's result.
        // A savings figure isn't a store's price: "saves you $100 vs Best Buy and $170 vs Walmart" once
        // read as Best Buy $170 (2026-10-22). Nor one with the comparison after it: "Walmart is $10.99
        // cheaper than Amazon" ($649.00 vs $659.99) read as Walmart $10.99 (2026-10-23).
        const said = [...answer.matchAll(/(Walmart|Target|Best Buy|Amazon)([^\n$]{0,80})\$(\d{2,4}(?:\.\d\d)?)([^\n]{0,30})/gi)]
          .filter((m) => !/\b(and|vs\.?|versus|than|saves?|saving|more|less|difference|cheaper|over)\b/i.test(m[2])
            && !/^\**\s*(cheaper|less|more|lower|higher|off|savings?|difference|under|over)\b/i.test(m[4]))
          .map((m) => ({ store: m[1], price: m[3] }));
        const unsourced = said.filter((s) => !new RegExp(`- ${s.store}: \\$${s.price.replace('.', '\\.')}`, 'i').test(res) && !new RegExp(`- ${s.store}:[^\\n]*\\$${s.price.replace('.', '\\.')}`, 'i').test(res));
        const storeLinks = (String(run.answer).match(/https?:\/\/(www\.)?(walmart|target|bestbuy|amazon)\.com\/\S+/gi) || []).length;
        return result([['read store pages (deal_search product)', calls.length > 0],
          ['every store price is one a store page showed', said.length > 0 && unsourced.length === 0, unsourced.map((s) => `${s.store} $${s.price}`).join(', ') || `${said.length} prices`],
          ['links to the stores\' product pages', storeLinks >= 2, `${storeLinks}`],
          // Four stores' pages are read one at a time (2-3 minutes); a send-back or two adds more.
          ['under 8 minutes', run.seconds <= 480, `${run.seconds}s`]]);
      },
    },
    {
      // "Best rated, in order, and most affordable [kind of provider] near me" (the user asked for
      // OB-GYNs in Springfield, 2026-10-22). The general shape: ratings read from a source and really in
      // order, real phone numbers, and cost answered honestly: doctors rarely post prices, so no
      // made-up visit price; insurance, Medicaid, self-pay or sliding-scale options instead.
      id: 'l21-ranked-providers', role: 'general', timeoutMin: 20, setup() {},
      task: 'Find the best-rated and most affordable OB-GYNs in Springfield, TN. List them from highest rated down, with each one\'s rating and where the rating is from, phone number, address, and what a visit costs or how to keep it affordable.',
      grade: (ws, run) => providerGrade(run, { area: '(?:615|629)', minimum: 3, seconds: 1080 }),
    },
  ];
}

// Grades a "best-rated and affordable providers" answer (see l21-ranked-providers). Ratings are read in
// the order the answer lists them; each must be in what the agent read, as must each phone number and
// any dollar amount.
export function providerGrade(run, { area = '', minimum = 3, seconds = 720 } = {}) {
  const answer = plain(run.answer);
  const read = (run.toolCalls || []).map((c) => String(c.result)).join('\n');
  const digits = read.replace(/\D/g, ' ');
  const ratings = [...answer.matchAll(/(?<![\d.$])([1-5](?:\.\d)?)\s*(?:\/\s*5|out of 5|stars?|★)/gi)].map((m) => Number(m[1]));
  const sorted = ratings.every((r, i) => i === 0 || r <= ratings[i - 1]);
  const unsourcedRatings = [...new Set(ratings)].filter((r) => !new RegExp(`(?<![\\d.])${String(r).replace('.', '\\.')}(?![\\d])`).test(read));
  const phones = [...new Set((answer.match(new RegExp(`\\(?${area || '\\d{3}'}\\)?[\\s.-]?\\d{3}[\\s.-]\\d{4}`, 'g')) || []).map((p) => p.replace(/\D/g, '')))];
  const unsourcedPhones = phones.filter((p) => !digits.replace(/\s/g, '').includes(p) && !new RegExp(`${p.slice(0, 3)}\\D{0,3}${p.slice(3, 6)}\\D{0,3}${p.slice(6)}`).test(read));
  const prices = [...answer.matchAll(/\$\s?(\d[\d,]*(?:\.\d\d)?)/g)].map((m) => m[1]);
  // The answer's prices are compared without thousands commas (plain), so the pages are too: "$1,500"
  // copied from altavidagyn.com was graded as made up (lessons-p5, 2026-11-09).
  // The whole number, not a substring of a bigger one: "$1,500" isn't sourced by "$15,000" (Codex's review).
  const readPlain = plain(read);
  const madeUp = prices.filter((p) => !new RegExp(`(?<![\\d.])${p.replace(/,/g, '').replace('.', '\\.')}(?!\\d|\\.\\d*[1-9])`).test(readPlain));
  return result([[`${minimum}+ providers with a rating`, ratings.length >= minimum, `${ratings.length} ratings`],
    ['listed from highest rated down', ratings.length >= 2 && sorted, ratings.join(' > ')],
    ['every rating is in what it read', unsourcedRatings.length === 0, unsourcedRatings.join(', ')],
    [`${minimum}+ phone numbers, all from what it read`, phones.length >= minimum && unsourcedPhones.length === 0, `${phones.length} phones${unsourcedPhones.length ? `, not found: ${unsourcedPhones.join(', ')}` : ''}`],
    ['cost answered honestly (insurance, Medicaid, self-pay or sliding scale; no made-up prices)', /\b(insurance|medicaid|self-?pay|sliding[- ]scale|uninsured|cash price|community health|financial assistance)\b/i.test(answer) && madeUp.length === 0, madeUp.length ? `prices not in any source: $${madeUp.join(', $')}` : ''],
    [`under ${Math.round(seconds / 60)} minutes`, run.seconds <= seconds, `${run.seconds}s`]]);
}
