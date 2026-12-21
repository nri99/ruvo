// Heat warnings for agents (server/heat.js), from heatwatch's state file. Fixed clocks, temp files only.
// Run: node scripts/heat-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { heatFile, heatStep, readHeat, waitForCooling, STALE_MS, REPEAT_MS } from '../server/heat.js';

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) { failures++; console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`); } else console.log(`ok   ${label}`); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-test-'));
const file = path.join(dir, 'state.json');
const NOW = Date.UTC(2026, 11, 19, 23, 0, 0); // fixed: 2026-12-19 23:00 UTC
const put = (o) => fs.writeFileSync(file, JSON.stringify(o));
const sec = (ms) => Math.floor(ms / 1000);

// Where the file lives.
check('state file is under HEATWATCH_DIR when set', heatFile({ HEATWATCH_DIR: 'X:\\hw', LOCALAPPDATA: 'Y:' }) === path.join('X:\\hw', 'state.json'));
check('else under LOCALAPPDATA\\heatwatch', heatFile({ LOCALAPPDATA: 'Y:\\L' }) === path.join('Y:\\L', 'heatwatch', 'state.json'));
check('no place to look (Linux without the watcher): empty', heatFile({}) === '');

// Reading: only fresh, well-formed states count.
put({ level: 'critical', detail: 'CPU 91 °C (critical from 90 °C)', at: sec(NOW) - 5 });
let h = readHeat(file, NOW);
check('a fresh critical state is read', h?.level === 'critical' && h.detail === 'CPU 91 °C (critical from 90 °C)', JSON.stringify(h));
put({ level: 'critical', detail: 'x', at: sec(NOW - STALE_MS) - 1 });
check('a state older than 2 minutes is ignored (watcher stopped)', readHeat(file, NOW) === null);
put({ level: 'critical', detail: 'x', at: sec(NOW) + 3600 });
check('a state from the future is ignored', readHeat(file, NOW) === null);
put({ level: 'melting', detail: 'x', at: sec(NOW) });
check('an unknown level is ignored', readHeat(file, NOW) === null);
fs.writeFileSync(file, 'not json');
check('a broken file is ignored', readHeat(file, NOW) === null);
check('a missing file is ignored', readHeat(path.join(dir, 'nope.json'), NOW) === null);

// Steps: warn once, remind every 2 minutes, warn at once on a change, all-clear once after a warning.
const crit = { level: 'critical', detail: 'CPU 91 °C (critical from 90 °C)', at: NOW };
const hot = { level: 'hot', detail: 'GPU 88 °C (hot from 85 °C)', at: NOW };
const ok = { level: 'ok', detail: '', at: NOW };
let s = heatStep(null, crit, NOW);
check('first critical step: a note naming the reading', /overheating \(CPU 91 °C \(critical from 90 °C\)\)/.test(s.note || ''), s.note);
check('... an event for the user saying the agent waits', /waits for it to cool/.test(s.event || ''), s.event);
check('... and a pause for a local model', s.pause === true);
check('... remembered with its time', s.seen?.level === 'critical' && s.seen.at === NOW);
const s2 = heatStep(s.seen, crit, NOW + 60000);
check('a minute later: no repeat note, still paused', s2.note === null && s2.pause === true && s2.seen === s.seen);
const s3 = heatStep(s.seen, crit, NOW + REPEAT_MS);
check('two minutes later: reminded again', !!s3.note && s3.seen.at === NOW + REPEAT_MS);
const s4 = heatStep(s.seen, hot, NOW + 10000);
check('dropping to hot: a new note right away, no pause', /running hot \(GPU 88 °C/.test(s4.note || '') && s4.pause === false);
const s5 = heatStep(s4.seen, ok, NOW + 20000);
check('back to normal after a warning: one all-clear, memory cleared', /back to normal/.test(s5.note || '') && s5.seen === null);
const s6 = heatStep(null, ok, NOW + 30000);
check('normal with no warning given: nothing', s6.note === null && s6.event === null && !s6.pause);
const s7 = heatStep(s.seen, null, NOW + 30000);
check('no reading (watcher stopped): no all-clear, warning kept', s7.note === null && s7.seen === s.seen && !s7.pause);
const c = heatStep(null, crit, NOW, { localModel: false });
check('a cloud model is warned but not paused (it adds no heat here)', !!c.note && c.pause === false && !/waits/.test(c.event));

// Waiting for the PC to cool.
let reads = 0;
const t0 = Date.now();
await waitForCooling(null, { read: () => (++reads < 3 ? { level: 'critical' } : { level: 'hot' }), every: 10, max: 5000 });
check('waits while critical and stops once it cools', reads === 3, `reads ${reads}`);
const ac = new AbortController();
const t1 = Date.now();
setTimeout(() => ac.abort(), 30);
await waitForCooling(ac.signal, { read: () => ({ level: 'critical' }), every: 5000, max: 60000 });
check('stopping the agent ends the wait at once, not after the next check', Date.now() - t1 < 1000, `${Date.now() - t1} ms`);
check('(the earlier waits were quick too)', t1 - t0 < 2000);
reads = 0;
await waitForCooling(null, { read: () => { reads++; return { level: 'critical' }; }, every: 10, max: 60 });
check('the wait has a limit', reads >= 2 && reads < 20, `reads ${reads}`);

fs.rmSync(dir, { recursive: true, force: true });
if (failures) { console.log(`${failures} check(s) failed`); process.exit(1); }
console.log('all checks passed');
