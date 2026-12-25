// Reminders in everyday words: 28 of the first 59 were wrong when this was written (2026-12-24), most of them without a word
// ("every other Friday" every Friday, "the last day of the month" on the 1st). The dates are from a calendar: now is Tuesday, October 27, 2026, 10:00 in Chicago; the clocks go back
// on November 1, 2026 and forward on March 14, 2027.
process.env.TZ = 'America/Chicago';
const { nextRun, parseWhen } = await import('../server/schedules.js');
const now = new Date(2026, 9, 27, 10, 0, 0), show = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : 'never');
let failed = 0;
const t = (words, ...want) => {
  let got = []; try { const spec = parseWhen(words, now); let at = now; for (let i = 0; i < want.length; i++) { at = nextRun(spec, at); got.push(show(at)); if (!at) break; } } catch (e) { got = [`ERROR ${e.message.slice(0, 90)}`]; }
  const ok = want[0] === 'ERROR' ? got[0].startsWith('ERROR') : got.join() === want.join(); if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${words}${ok ? '' : ` (want ${want.join(', ')}; got ${got.join(', ')})`}`);
};
t('every day at 7am', '2026-10-28 07:00', '2026-10-29 07:00');
t('every day at noon', '2026-10-27 12:00', '2026-10-28 12:00');
t('every night at midnight', '2026-10-28 00:00', '2026-10-29 00:00');
t('every day at 12am', '2026-10-28 00:00');
t('daily at 6:30 pm', '2026-10-27 18:30');
t('every day at 18:30', '2026-10-27 18:30');
t('every morning', '2026-10-28 07:00');
t('weekdays at 8:30', '2026-10-28 08:30', '2026-10-29 08:30', '2026-10-30 08:30', '2026-11-02 08:30');
t('weekends at 9am', '2026-10-31 09:00', '2026-11-01 09:00', '2026-11-07 09:00');
t('every Friday at 5pm', '2026-10-30 17:00', '2026-11-06 17:00');
t('every Tuesday at 9am', '2026-11-03 09:00', '2026-11-10 09:00');
t('Mondays and Thursdays at 6pm', '2026-10-29 18:00', '2026-11-02 18:00', '2026-11-05 18:00');
t('every other Friday at 5pm', '2026-10-30 17:00', '2026-11-13 17:00', '2026-11-27 17:00');
t('every two weeks on Friday at 5pm', '2026-10-30 17:00', '2026-11-13 17:00');
t('biweekly on Monday at 9am', '2026-11-02 09:00', '2026-11-16 09:00');
t('every 2 weeks on Monday at 9am', '2026-11-02 09:00', '2026-11-16 09:00');
t('every 3 days at 8am', '2026-10-28 08:00', '2026-10-31 08:00', '2026-11-03 08:00');
t('every other day at 8am', '2026-10-28 08:00', '2026-10-30 08:00', '2026-11-01 08:00');
t('monthly on the 1st at 9am', '2026-11-01 09:00', '2026-12-01 09:00');
t('every month on the 31st at 9am', '2026-10-31 09:00', '2026-11-30 09:00', '2026-12-31 09:00');
t('the last day of every month at 9am', '2026-10-31 09:00', '2026-11-30 09:00', '2026-12-31 09:00', '2027-01-31 09:00', '2027-02-28 09:00');
t('the first Monday of every month at 9am', '2026-11-02 09:00', '2026-12-07 09:00', '2027-01-04 09:00');
t('the last Friday of each month at 4pm', '2026-10-30 16:00', '2026-11-27 16:00', '2026-12-25 16:00');
t('the 2nd Tuesday of every month at 6pm', '2026-11-10 18:00', '2026-12-08 18:00');
t('every 3 months on the 15th at 9am', '2026-11-15 09:00', '2027-02-15 09:00', '2027-05-15 09:00');
t('quarterly on the 15th at 9am', '2026-11-15 09:00', '2027-02-15 09:00');
t('every year on June 5 at 9am', '2027-06-05 09:00', '2028-06-05 09:00');
t('every year on February 29 at 9am', '2027-02-28 09:00', '2028-02-29 09:00', '2029-02-28 09:00');
t('tomorrow at 3pm', '2026-10-28 15:00');
t('today at 5pm', '2026-10-27 17:00');
t('tonight', '2026-10-27 21:00');
t('at 8pm', '2026-10-27 20:00');
t('at 8am', '2026-10-28 08:00');
t('Friday at 2pm', '2026-10-30 14:00');
t('next Friday at 2pm', '2026-10-30 14:00'); // the coming one, as before; the answer names the date
t('this Friday at 2pm', '2026-10-30 14:00');
t('on November 3 at 9am', '2026-11-03 09:00');
t('on December 25th at 9:15am', '2026-12-25 09:15');
t('January 5 at 9am', '2027-01-05 09:00');
t('2026-11-03 at 14:00', '2026-11-03 14:00');
t('11/3/2026 at 2pm', '2026-11-03 14:00');
t('the 15th at 9am', '2026-11-15 09:00');
t('on the 28th at 9am', '2026-10-28 09:00');
t('in 45 minutes', '2026-10-27 10:45');
t('in 2 hours', '2026-10-27 12:00');
t('in an hour', '2026-10-27 11:00');
t('in half an hour', '2026-10-27 10:30');
t('in 3 days', '2026-10-30 10:00');
t('in 6 days at 8am', '2026-11-02 08:00');
t('in 6 days', '2026-11-02 10:00');
t('in 2 weeks', '2026-11-10 10:00');
t('in a week', '2026-11-03 10:00');
t('in 2 months', '2026-12-27 10:00');
t('every 30 minutes', '2026-10-27 10:30', '2026-10-27 11:00');
t('every 2 hours', '2026-10-27 12:00');
t('hourly', '2026-10-27 11:00');
t('every hour', '2026-10-27 11:00');
t('twice a day', 'ERROR');
t('every day at 7am and 7pm', '2026-10-27 19:00', '2026-10-28 07:00', '2026-10-28 19:00');
t('every evening at 6', '2026-10-27 18:00', '2026-10-28 18:00');
t('tomorrow at 3', '2026-10-28 15:00');
t('every morning at 6', '2026-10-28 06:00');
t('tomorrow at 9', '2026-10-28 09:00');
t('tonight at 8', '2026-10-27 20:00');
t('every day except Sunday at 9am', '2026-10-28 09:00', '2026-10-29 09:00', '2026-10-30 09:00', '2026-10-31 09:00', '2026-11-02 09:00');
t('weekdays except Friday at 9am', '2026-10-28 09:00', '2026-10-29 09:00', '2026-11-02 09:00');
t('Monday to Thursday at 9am', '2026-10-28 09:00', '2026-10-29 09:00', '2026-11-02 09:00');
t('every Monday, Wednesday and Friday at 7am', '2026-10-28 07:00', '2026-10-30 07:00', '2026-11-02 07:00');
t('every day at 9am until Friday', '2026-10-28 09:00', '2026-10-29 09:00', '2026-10-30 09:00', 'never');
t('every day at 9pm for 3 days', '2026-10-27 21:00', '2026-10-28 21:00', '2026-10-29 21:00', 'never');
t('every day at 8am, 12pm and 6pm', '2026-10-27 12:00', '2026-10-27 18:00', '2026-10-28 08:00');
t('the day after tomorrow at 10am', '2026-10-29 10:00');
t('on the 1st of each month', '2026-11-01 08:00', '2026-12-01 08:00');
t('at the end of every month', '2026-10-31 08:00', '2026-11-30 08:00');
t('every Sunday at 2:30am', '2026-11-01 02:30', '2026-11-08 02:30');
t('every hour until tomorrow', '2026-10-27 11:00', '2026-10-27 12:00');
// ---- saved before this version, and running for years
{ const say = (name, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`); };
  const runs = (spec, n, from = now) => { const l = []; for (let at = from; l.length < n;) { at = nextRun(spec, at); l.push(show(at)); if (!at) break; } return l.join(); };
  say('schedules saved by earlier versions run as before', runs({ type: 'weekly', days: [1, 5], time: '09:00' }, 2) === '2026-10-30 09:00,2026-11-02 09:00' && runs({ type: 'monthly', dom: 31, time: '09:00' }, 2) === '2026-10-31 09:00,2026-11-30 09:00' && runs({ type: 'daily', time: '09:00' }, 1) === '2026-10-28 09:00' && runs({ type: 'yearly', monthDay: '06-05', time: '09:00' }, 1) === '2027-06-05 09:00');
  // Every other Friday for six years: always a Friday, always 14 days on, also over the clock changes and New Year.
  let at = now, last = null, even = true; const spec = parseWhen('every other Friday at 5pm', now);
  for (let i = 0; i < 160; i++) { at = nextRun(spec, at); if (at.getDay() !== 5 || at.getHours() !== 17 || (last && Math.round((at - last) / 864e5) !== 14)) even = false; last = at; }
  say('every other Friday stays every other Friday for six years', even && last.getFullYear() === 2032, show(last)); }
{ const { dayAfter, localDay } = await import('../server/localday.js'), say = (name, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`); }, evening = new Date(2026, 9, 27, 23, 30);
  say('late in the evening it is still today', localDay(evening) === '2026-10-27' && evening.toISOString().startsWith('2026-10-28') && dayAfter(evening, 5) === '2026-11-01' && dayAfter(evening, 7) === '2026-11-03', localDay(evening)); }
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
