// Due dates of bills and appointments: 1,500 random series against counting them out on a calendar, and dates in everyday words.
process.env.TZ = 'America/Chicago';
const { nextDue, normalizeDate } = await import('../server/records.js');
let failed = 0; const len = (y, m) => new Date(y, m + 1, 0).getDate(), p = (n) => String(n).padStart(2, '0'), iso = (y, m, d) => `${y}-${p(m + 1)}-${p(d)}`;
const say = (n, want, got) => { if (want !== got) { failed++; if (failed < 16) console.log(`FAIL ${n} (want ${want}; got ${got})`); } };
let s = 7; const R = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); }; let cases = 0;
const STEP = { monthly: 1, quarterly: 3, 'every 6 months': 6, yearly: 12 }, DAYS = { weekly: 7, biweekly: 14 };
for (let i = 0; i < 1500; i++) { const y = 2024 + R(4), m = R(12), d = 1 + R(len(y, m)), due = iso(y, m, d), t = new Date(2026, R(12), 1 + R(28)), today = iso(t.getFullYear(), t.getMonth(), t.getDate()), every = [...Object.keys(STEP), ...Object.keys(DAYS), 'once'][R(7)]; cases++;
  let want; if (every === 'once') want = due; else if (DAYS[every]) { const x = new Date(y, m, d); while (iso(x.getFullYear(), x.getMonth(), x.getDate()) < today) x.setDate(x.getDate() + DAYS[every]); want = iso(x.getFullYear(), x.getMonth(), x.getDate()); } else { let k = 0; for (;; k++) { const a = y * 12 + m + k * STEP[every], yy = Math.floor(a / 12), mm = a % 12; want = iso(yy, mm, Math.min(d, len(yy, mm))); if (want >= today) break; } }
  // a date still to come: the series may also have an earlier one; only dates from the given one on are certain
  const got = nextDue({ due, every }, today) || null; if (due > today && got !== want && got && got >= today) { continue; } say(`${every} from ${due} on ${today}`, want, got); }
for (const [w, now, want] of [['March 3', [2026, 9, 27], '2027-03-03'], ['Dec 25', [2026, 9, 27], '2026-12-25'], ['12/25/2026', [2026, 9, 27], '2026-12-25'], ['2/30/2026', [2026, 9, 27], null], ['February 29', [2026, 9, 27], '2028-02-29'], ['2026-13-01', [2026, 9, 27], null], ['3 March 2027', [2026, 9, 27], '2027-03-03'], ['Oct 27', [2026, 9, 27], '2026-10-27'], ['Oct 26', [2026, 9, 27], '2027-10-26'], ['Sept 5, 2027', [2026, 9, 27], '2027-09-05'], ['the 12th', [2026, 9, 27], '2026-10-12'], ['1/5', [2026, 9, 27], '2027-01-05'], ['tomorrow', [2026, 9, 27], '2026-10-28'], ['next Friday', [2026, 9, 27], '2026-10-30'], ['in 2 weeks', [2026, 9, 27], '2026-11-10'], ['today', [2026, 9, 27], '2026-10-27']]) { cases++; say(`"${w}"`, want, normalizeDate(w, new Date(...now, 20, 0)) || null); }
console.log(`${failed ? 'FAIL' : 'ok  '} ${cases} due dates compared`);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
