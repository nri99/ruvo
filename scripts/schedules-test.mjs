// Offline unit + planted-bug tests for server/schedules.js (natural-language schedule parsing & nextRun).
// Run: node scripts/schedules-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedules-'));
process.env.AGENT_STUDIO_DATA = dir; // before the import: never the user's own schedules
const { parseWhen, nextRun, describeSchedule, resolveScheduledRun, addSchedule, loadSchedules, pauseSchedule, updateSchedule, runDue } = await import('../server/schedules.js');

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`); if (!ok) failed++; };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

// Fixed Friday Jan 15, 2027 10:00:00 local time.
const now = new Date(2027, 0, 15, 10, 0, 0);
const localYmdHm = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// Relative durations (2027 calendar: Jan 15 = Fri, Jan 18 = Mon, Jan 22 = Fri)
check('in 30 minutes computes 2027-01-15 10:30',
  localYmdHm(new Date(parseWhen('in 30 minutes', now).at)) === '2027-01-15 10:30');
check('in 2 hours computes 2027-01-15 12:00',
  localYmdHm(new Date(parseWhen('in 2 hours', now).at)) === '2027-01-15 12:00');
check('in 3 days computes 2027-01-18 10:00',
  localYmdHm(new Date(parseWhen('in 3 days', now).at)) === '2027-01-18 10:00');
check('in 1 week computes 2027-01-22 10:00',
  localYmdHm(new Date(parseWhen('in 1 week', now).at)) === '2027-01-22 10:00');

// Intervals
check('every 15 minutes allowed (minimum boundary)',
  parseWhen('every 15 minutes', now).minutes === 15);
check('every 1 hour formats singular label',
  parseWhen('every 1 hour', now).label === 'every 1 hour');
check('every 2 hours computes 120 minutes plural',
  parseWhen('every 2 hours', now).minutes === 120 && parseWhen('every 2 hours', now).label === 'every 2 hours');
check('every 10 minutes is rejected (<15 min)',
  throws(() => parseWhen('every 10 minutes', now)));

// Daily + time parsing edges (12am, 12pm, noon, midnight, evening/afternoon/night/morning)
check('daily at 7:30am', parseWhen('every day at 7:30am', now).time === '07:30');
check('daily at noon', parseWhen('daily at noon', now).time === '12:00');
check('daily at midnight', parseWhen('daily at midnight', now).time === '00:00');
check('daily at 12am -> 00:00', parseWhen('daily at 12am', now).time === '00:00');
check('daily at 12pm -> 12:00', parseWhen('daily at 12pm', now).time === '12:00');
check('daily at 5pm -> 17:00', parseWhen('daily at 5pm', now).time === '17:00');
check('daily at 23:59 succeeds while invalid hours/minutes are rejected',
  parseWhen('daily at 23:59', now).time === '23:59'
  && throws(() => parseWhen('at 24:00', now))
  && throws(() => parseWhen('at 12:60', now)));
check('bare 5pm without "at" parses 2027-01-16 17:00',
  localYmdHm(new Date(parseWhen('tomorrow 5pm', now).at)) === '2027-01-16 17:00');
check('every evening defaults 18:00', parseWhen('every evening', now).time === '18:00');
check('every afternoon defaults 13:00', parseWhen('every afternoon', now).time === '13:00');
check('every night defaults 21:00', parseWhen('every night', now).time === '21:00');

// Weekly
{
  const wd = parseWhen('weekdays at 8:30', now);
  check('weekdays parses Mon-Fri at 08:30', wd.type === 'weekly' && wd.days.join(',') === '1,2,3,4,5' && wd.time === '08:30');
  const we = parseWhen('weekends at 9am', now);
  check('weekends parses Sun/Sat at 09:00', we.type === 'weekly' && we.days.join(',') === '0,6' && we.time === '09:00');
  const mf = parseWhen('every Monday and Friday at 5pm', now);
  check('every Monday and Friday parses [1,5] at 17:00', mf.type === 'weekly' && mf.days.join(',') === '1,5' && mf.time === '17:00');
  const oneFri = parseWhen('this Friday at 5pm', now);
  check('"this Friday" is one-time on 2027-01-22 17:00, not weekly',
    oneFri.type === 'once' && localYmdHm(new Date(oneFri.at)) === '2027-01-22 17:00');
}

// Monthly & yearly
check('monthly on the 15th at 9am', (() => { const s = parseWhen('monthly on the 15th at 9am', now); return s.type === 'monthly' && s.dom === 15 && s.time === '09:00'; })());
check('monthly defaults to day 1', parseWhen('monthly at 9am', now).dom === 1);
check('monthly rejects day 32', throws(() => parseWhen('monthly on the 32nd at 9am', now)));
check('every year on June 5 at 9am', (() => { const s = parseWhen('every year on June 5 at 9am', now); return s.type === 'yearly' && s.monthDay === '06-05' && s.time === '09:00'; })());
check('every year without a date throws', throws(() => parseWhen('yearly at 9am', now)));

// One-time parsing & time-only rollover
{
  const tom = new Date(parseWhen('tomorrow at 9am', now).at);
  check('tomorrow at 9am -> Jan 16 09:00', tom.getDate() === 16 && tom.getHours() === 9 && tom.getMinutes() === 0);
  const tod = new Date(parseWhen('today at 14:00', now).at);
  check('today at 14:00 -> Jan 15 14:00', tod.getDate() === 15 && tod.getHours() === 14);
  const nextFri = new Date(parseWhen('Friday at 5pm', now).at);
  check('Friday when today is Friday advances +7 days', nextFri.getDate() === 22 && nextFri.getHours() === 17);
  const iso = new Date(parseWhen('on 2027-02-01 at 08:20', now).at);
  check('explicit ISO date parses Feb 1 08:20', iso.getMonth() === 1 && iso.getDate() === 1 && iso.getHours() === 8 && iso.getMinutes() === 20);
  const pastTime = new Date(parseWhen('at 09:00', now).at);
  const laterTime = new Date(parseWhen('at 11:00', now).at);
  check('bare time earlier than now rolls to tomorrow; later stays today', pastTime.getDate() === 16 && laterTime.getDate() === 15);
  check('unparseable text throws', throws(() => parseWhen('whenever you feel like it', now)));
}

// nextRun
{
  const after = new Date(2027, 0, 15, 10, 0, 0); // Fri Jan 15 2027 10:00
  check('nextRun once: future returns Date, past/equal returns null',
    nextRun({ type: 'once', at: new Date(2027, 0, 15, 10, 5, 0).toISOString() }, after)?.getMinutes() === 5
    && nextRun({ type: 'once', at: new Date(2027, 0, 15, 9, 55, 0).toISOString() }, after) === null
    && nextRun({ type: 'once', at: after.toISOString() }, after) === null);
  check('nextRun interval adds spec.minutes',
    Math.round((nextRun({ type: 'interval', minutes: 45 }, after) - after) / 60000) === 45);
  check('nextRun daily skips today when time <= after',
    nextRun({ type: 'daily', time: '09:00' }, after).getDate() === 16
    && nextRun({ type: 'daily', time: '10:00' }, after).getDate() === 16
    && nextRun({ type: 'daily', time: '10:01' }, after).getDate() === 15);
  check('nextRun weekly skips non-matching weekdays (Fri -> 2027-01-18 09:00 Mon)',
    localYmdHm(nextRun({ type: 'weekly', days: [1], time: '09:00' }, after)) === '2027-01-18 09:00');
  check('nextRun monthly clamps 31st to Feb 28 in 2027 and Apr 30',
    (() => {
      const feb = nextRun({ type: 'monthly', dom: 31, time: '09:00' }, new Date(2027, 1, 1, 8, 0, 0));
      const apr = nextRun({ type: 'monthly', dom: 31, time: '09:00' }, new Date(2027, 3, 1, 8, 0, 0));
      return feb.getMonth() === 1 && feb.getDate() === 28 && apr.getMonth() === 3 && apr.getDate() === 30;
    })());
  check('nextRun yearly rolls to next year if date already passed',
    (() => {
      const y = nextRun({ type: 'yearly', monthDay: '01-10', time: '09:00' }, after);
      return y.getFullYear() === 2028 && y.getMonth() === 0 && y.getDate() === 10;
    })());
}

// describeSchedule
{
  const dTask = describeSchedule({ id: 'abc', kind: 'task', title: 'Daily News', text: 'Check headlines', spec: { label: 'every day at 08:00' }, next: now.toISOString() });
  const dRem = describeSchedule({ id: 'def', kind: 'reminder', title: 'Dentist', text: '', spec: { label: 'once' }, next: null });
  check('describeSchedule formats tasks and reminders with/without next',
    dTask.includes('[abc] task: Daily News') && dTask.includes('Check headlines') && dRem.includes('[def] reminder: Dentist') && dRem.includes('next none'));
}

// resolveScheduledRun: pinned blocked cloud model vs unpinned local fallback
{
  const blockFn = (m) => (m.startsWith('cloud:chatgpt/') ? 'Not signed in with ChatGPT: use Continue with ChatGPT in Settings → Cloud models.' : '');
  const pinnedBlocked = resolveScheduledRun?.({
    schedule: { title: 'Daily Bounty & Paid Gig Scout' },
    agentModel: 'cloud:chatgpt/gpt-6.1-terra',
    fallbackModel: 'Qwen3.5-9B-IQ4_XS',
    cloudBlock: blockFn,
    models: [{ name: 'Qwen3.5-9B-IQ4_XS', tools: true }, { name: 'cloud:google/gemini-3.8-flash', tools: true }],
    tiers: { everyday: 'Qwen3.5-9B-IQ4_XS' },
  });
  check('pinned blocked cloud:chatgpt schedule fails clearly without switching cloud providers',
    pinnedBlocked?.ok === false
    && pinnedBlocked.model === 'cloud:chatgpt/gpt-6.1-terra'
    && /Daily Bounty & Paid Gig Scout/.test(pinnedBlocked.error)
    && /cloud:chatgpt\/gpt-6\.1-terra/.test(pinnedBlocked.error)
    && /Not signed in with ChatGPT/.test(pinnedBlocked.error)
    && /Settings → Cloud models/.test(pinnedBlocked.error),
    JSON.stringify(pinnedBlocked));

  const unpinnedLocalFallback = resolveScheduledRun?.({
    schedule: { title: 'Morning Brief' },
    agentModel: '',
    fallbackModel: 'cloud:chatgpt/gpt-6.1-terra',
    cloudBlock: blockFn,
    models: [{ name: 'cloud:google/gemini-3.8-flash', tools: true }, { name: 'Qwen3.5-9B-IQ4_XS', tools: true }],
    tiers: { everyday: 'Qwen3.5-9B-IQ4_XS' },
  });
  check('unpinned new schedule falls back to local model (never another cloud model) when last agent is blocked cloud',
    unpinnedLocalFallback?.ok === true && unpinnedLocalFallback.model === 'Qwen3.5-9B-IQ4_XS',
    JSON.stringify(unpinnedLocalFallback));

  const unpinnedNoModels = resolveScheduledRun?.({
    schedule: { title: 'Morning Brief' },
    agentModel: '',
    fallbackModel: 'cloud:chatgpt/gpt-6.1-terra',
    cloudBlock: blockFn,
    models: [{ name: 'cloud:google/gemini-3.8-flash', tools: true }],
    tiers: {},
  });
  check('unpinned schedule with blocked cloud and no local model fails clearly',
    unpinnedNoModels?.ok === false && /no usable model/i.test(unpinnedNoModels.error),
    JSON.stringify(unpinnedNoModels));

  const readyCloud = resolveScheduledRun?.({
    schedule: { title: 'Ready Scout' },
    agentModel: 'cloud:google/gemini-3.8-flash',
    cloudBlock: blockFn,
    models: [{ name: 'Qwen3.5-9B-IQ4_XS', tools: true }],
  });
  check('ready pinned cloud model runs as configured',
    readyCloud?.ok === true && readyCloud.model === 'cloud:google/gemini-3.8-flash',
    JSON.stringify(readyCloud));
}

// Pausing (2026-12-23: three daily tasks failed every morning and could only be deleted, not stopped).
{
  const ran = [], does = { remind: async (s) => { ran.push(s.title); }, runTask: async (s) => { ran.push(s.title); } };
  const a = addSchedule({ kind: 'task', title: 'Brief', text: 'Give me a briefing', when: 'every day at 8am' }), b = addSchedule({ kind: 'reminder', title: 'Pills', when: 'every day at 8am' });
  const due = () => { for (const x of [a, b]) updateSchedule(x.id, { next: new Date(2027, 0, 15, 8, 0, 0).toISOString() }); };
  const at = new Date(2027, 0, 15, 8, 0, 30), of = (id) => loadSchedules().find((x) => x.id === id);
  due(); pauseSchedule(a.id, true);
  runDue(does, at);
  check('a paused schedule does not run, one beside it does', ran.join() === 'Pills', ran.join());
  check('it stays in the list, shown as paused', loadSchedules().length === 2 && /; paused\)/.test(describeSchedule(of(a.id))) && !/paused/.test(describeSchedule(of(b.id))), describeSchedule(of(a.id)));
  pauseSchedule(a.id, false, new Date(2027, 0, 18, 9, 0, 0));
  check('resumed three days later it goes on tomorrow at 8, and missed days are not made up', localYmdHm(new Date(of(a.id).next)) === '2027-01-19 08:00' && !of(a.id).paused, of(a.id).next);
  runDue(does, new Date(2027, 0, 19, 8, 0, 30));
  check('and it runs again', ran.filter((x) => x === 'Brief').length === 1, ran.join());
  check('pausing one that does not exist says so', pauseSchedule('nope', true) === null);
  const once = addSchedule({ kind: 'reminder', title: 'Once', when: 'in 30 minutes' });
  pauseSchedule(once.id, true);
  check('a one-time schedule whose time has passed is not turned on again', throws(() => pauseSchedule(once.id, false, new Date(Date.now() + 3600000))) && of(once.id).paused);
  const file = path.join(dir, 'schedules.json'), cut = fs.readFileSync(file, 'utf8').slice(0, 60);
  fs.writeFileSync(file, cut);
  check('a damaged file is not wiped by the next change', throws(() => addSchedule({ kind: 'reminder', title: 'New', when: 'every day at 9am' })) && fs.readFileSync(file, 'utf8') === cut);
}
fs.rmSync(dir, { recursive: true, force: true });

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
