// improver.js: real runs the big model's review found problems with become improvement cases (reviewCases).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewCases, teacherModel, parseTriage } from '../server/improver.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rc-')), 'review-log.jsonl');
const now = new Date().toISOString();
const old = new Date(Date.now() - 30 * 86400000).toISOString();
fs.writeFileSync(file, [
  { at: now, step: 'review', request: 'Find 3 pizza places in Springfield, TN with a large pizza under $15', answer: 'East Hill Pizza $19.99', found: [{ claim: 'East Hill $19.99', actual: 'not in any source' }] },
  { at: now, step: 'final', request: 'From weather.gov, find tomorrow\'s high', answer: 'High: 61°F', found: [] },
  { at: old, step: 'review', request: 'Old flight search BNA to ABQ', answer: 'x', found: ['wrong price'] },
  { at: now, step: 'review', request: 'Check my bank balance at USAA', answer: 'x', found: ['made up'] },
].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n');
const c = reviewCases(new Set(), '9B', file);
check('a recent run with review findings becomes a case', c.length === 1 && /pizza/.test(c[0].request) && /East Hill \$19\.99: not in any source/.test(c[0].problems[0]), JSON.stringify(c));
check('clean runs, old runs and personal-account requests are left out', !c.some((x) => /weather|Old flight|bank/.test(x.request)));
check('a case already worked on is skipped', reviewCases(new Set([c[0].key]), '9B', file).length === 0);
check('the everyday model does the practice run', c[0].model === '9B');
check('a missing log gives no cases', reviewCases(new Set(), '9B', file + '.none').length === 0);
check('teacher falls back to the everyday model without a review model', typeof teacherModel('9B') === 'string');
// Lesson review (2026-11-15): one "<id> APPROVE|REJECT" line per lesson; unknown ids and chatter are ignored.
const verdicts = parseTriage('<think>hmm</think>980afc3f APPROVE\nd4d36cb7: reject\nffffffff APPROVE\nthe rest look fine', ['980afc3f', 'd4d36cb7', '0e899aea']);
check('triage: approve/reject lines are read; unknown ids and unanswered lessons are left alone', JSON.stringify(verdicts) === JSON.stringify({ '980afc3f': 'APPROVE', d4d36cb7: 'REJECT' }), JSON.stringify(verdicts));
check('triage: bold, dashes, arrows and -ED forms are read', JSON.stringify(parseTriage('**84efe176**: APPROVE\n1bee022b — REJECT\n`96ccb7ed` -> APPROVED', ['84efe176', '1bee022b', '96ccb7ed'])) === JSON.stringify({ '84efe176': 'APPROVE', '1bee022b': 'REJECT', '96ccb7ed': 'APPROVE' }));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
