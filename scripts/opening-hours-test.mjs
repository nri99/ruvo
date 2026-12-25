// 21 of these were wrong or unread when the file was written (2026-12-24).
// Trip dates in everyday words and opening hours as OpenStreetMap writes them. Now is Thursday, December 24, 2026.
process.env.TZ = 'America/Chicago';
const D = await import('../server/daytrip.js');
const now = new Date(2026, 11, 24, 15, 0), iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
let failed = 0, cases = 0;
const say = (n, want, got) => { cases++; if (String(want) !== String(got)) { failed++; console.log(`FAIL ${n} (want ${want}; got ${got})`); } };
for (const [w, want] of [['2026-12-26', '2026-12-26'], ['Saturday', '2026-12-26'], ['sat', '2026-12-26'], ['today', '2026-12-24'], ['', '2026-12-24'], ['tomorrow', '2026-12-25'], ['this Saturday', '2026-12-26'], ['next Sunday', '2026-12-27'], ['December 28', '2026-12-28'], ['Dec 28', '2026-12-28'], ['12/28/2026', '2026-12-28'], ['January 2', '2027-01-02'], ['Saturday, December 26', '2026-12-26'], ['Sat Dec 26', '2026-12-26'], ['this weekend', '2026-12-26'], ['in 3 days', '2026-12-27'], ['Thursday', '2026-12-24'], ['2027-02-30', 'ERROR'], ['whenever', 'ERROR']]) {
  let got; try { got = iso(D.tripDate(w, now).date); } catch { got = 'ERROR'; } say(`day "${w}"`, want, got); }
// day (0 = Sunday), from, to in minutes: open for the whole visit?
const h = (x) => { const [a, b = 0] = String(x).split(':').map(Number); return a * 60 + Number(b); };
const O = (text, list) => { const week = D.parseHours(text); for (const [day, from, to, want] of list) say(`"${text}" day ${day} ${from}-${to}`, want, D.openFor(week, day, h(from), h(to))); };
O('Mo-Su 09:00-17:00', [[0, 9, 17, true], [3, 8, 10, false], [3, 16, 18, false]]);
O('Tu-Sa 10:00-17:00; Su 12:00-17:00; Mo off', [[1, 11, 12, false], [0, 11, 13, false], [0, 12, 14, true], [6, 10, 12, true]]);
O('Mo-Fr 11:00-14:00,17:00-22:00; Sa 17:00-23:00', [[2, 12, 13, true], [2, 13, 18, false], [2, 18, 20, true], [0, 18, 19, false], [6, 12, 13, false]]);
O('24/7', [[0, 0, 24, true]]);
O('Mo-Th 11:00-22:00; Fr,Sa 11:00-24:00; Su 12:00-21:00', [[5, 22, 23, true], [4, 22, 23, false], [0, 11, 12, false]]);
O('Mo-Su 17:00-02:00', [[3, 18, 20, true], [3, 23, 24, true], [3, 12, 13, false]]);
O('Fr-Mo 10:00-16:00', [[0, 11, 12, true], [1, 11, 12, true], [2, 11, 12, false], [5, 11, 12, true]]);
O('Mo-Fr 9:00-17:00', [[1, 9, 10, true]]);
O('09:00-17:00', [[0, 9, 10, true]]);
O('Mo-Sa 08:00-20:00; Su,PH 10:00-18:00', [[0, 9, 10, false], [0, 10, 12, true], [1, 8, 9, true]]);
O('Mo-Fr 08:00-18:00; PH off', [[1, 9, 10, true], [6, 9, 10, false]]);
O('Mo-Su,PH 10:00-20:00', [[2, 11, 12, true]]);
O('Mo-Fr 08:00-12:00, 13:00-17:00', [[1, 13, 14, true], [1, 12, 13, false]]);
O('Mo-Fr 08:00-12:00, Sa 09:00-11:00', [[1, 9, 10, true], [6, 9, 10, true], [6, 8, 9, false]]);
O('Mo-Su 10:00+', [[1, 10, 12, null]]);
O('Apr-Oct Mo-Su 09:00-18:00', [[1, 10, 12, null]]);
O('sunrise-sunset', [[1, 10, 12, null]]);
O('Mo-Fr 07:00-19:00 "by appointment"; Sa closed', [[6, 9, 10, false], [1, 9, 10, true]]);
O('Mo - Fr 09:00 - 17:00', [[1, 10, 11, true], [0, 10, 11, false]]);
O('Mo-Fr 09:00-17:00;Sa 10:00-14:00', [[6, 10, 12, true]]);
O('mo-fr 09:00-17:00', [[1, 10, 11, true]]);
O('Monday-Friday 9:00-17:00', [[1, 10, 11, true], [0, 10, 11, false]]);
O('Mo-Fr 9am-5pm', [[1, 10, 11, true], [1, 17, 18, false]]);
O('Mo-Su 00:00-24:00', [[3, 1, 23, true]]);
O('Mo[1] 10:00-12:00; Tu-Su 10:00-17:00', [[2, 11, 12, true]]);
// what a listing says about a special day: undefined = nothing, [] = closed
const x = new Date(2026, 11, 25), y = new Date(2027, 0, 1), show = (v) => (v === undefined ? 'nothing' : JSON.stringify(v));
say('PH off on Christmas', '[]', show(D.hoursOn('Mo-Su 09:00-17:00; PH off', x, 'Christmas Day')));
say('no word about holidays', 'nothing', show(D.hoursOn('Mo-Su 09:00-17:00', x, 'Christmas Day')));
say('Dec 25 off', '[]', show(D.hoursOn('Mo-Su 09:00-17:00; Dec 25 off', x, '')));
say('Dec 24-26 off', '[]', show(D.hoursOn('Mo-Su 09:00-17:00; Dec 24-26 off', x, '')));
say('Dec 24-Jan 2 off on New Year', '[]', show(D.hoursOn('Mo-Su 09:00-17:00; Dec 24-Jan 2 off', y, '')));
say('Jan 1, Dec 25 off', '[]', show(D.hoursOn('Mo-Su 09:00-17:00; Jan 1,Dec 25 off', x, '')));
say('PH 10:00-14:00', '[[600,840]]', show(D.hoursOn('Mo-Su 09:00-17:00; PH 10:00-14:00', x, 'Christmas Day')));
say('Dec 25 off, another day', 'nothing', show(D.hoursOn('Mo-Su 09:00-17:00; Dec 25 off', y, '')));
console.log(`${failed ? 'FAIL' : 'ok  '} ${cases} days and opening hours read`);
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
