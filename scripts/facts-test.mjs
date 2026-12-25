// Which saved facts a task gets (server/facts.js factsFor), on real saved facts
// (scripts/fixtures/facts-sample.json, from data/facts.json 2026-11-07). Run: node scripts/facts-test.mjs
import fs from 'node:fs';
import { factsFor } from '../server/facts.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
const facts = JSON.parse(fs.readFileSync(new URL('./fixtures/facts-sample.json', import.meta.url), 'utf8'));
// What the user's memory says (the kind of words that brought every fact in before).
const memory = 'The user is 23, lives in Springfield, Tennessee, has USAA, studies for CompTIA CySA+, takes the bus in Albuquerque (ABQ) sometimes, and searches for deals.';

// An IMDb search got CompTIA, Springfield Lighthouse and ABQ bus facts from the memory's words (2026-11-07).
check('an unrelated browser task gets no facts', factsFor('Open imdb.com in the browser, search for the movie Inception, and list 3 cast members from the results.', 12, memory, facts) === '');
check('"search" and "results" alone don\'t bring in Turo\'s price facts', !/Turo/.test(factsFor('Open pypi.org, search for "pdf", and list 3 packages from the results.', 12, memory, facts)));
// g-car-abq-young: the under-25 fees are what the task needs.
const car = factsFor('I\'m 23. Find the cheapest rental car at the Albuquerque airport (ABQ) from January 23 to January 26, 2027, including the young-driver fee.', 12, memory, facts);
check('a rental car task gets the under-25 fees', /Budget/.test(car) && /Alamo/.test(car), car);
check('a fact named in full in the task comes in', /CompTIA/.test(factsFor('When does the CompTIA CySA+ exam retire?', 12, '', facts)));
check('a city alone doesn\'t bring in every fact about places in it', !/ABQ RIDE/.test(factsFor('Find a cheap hotel in Albuquerque, ABQ, for January 23.', 12, memory, facts)));
// 2026-11-10: a waiver fact that named who it is for was overwritten an hour later by a vaguer sentence
// from another page of the same site. Facts from different pages are kept side by side.
{
  const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-test-'));
  const old = process.env.AGENT_STUDIO_DATA; process.env.AGENT_STUDIO_DATA = dir;
  try {
    const { addFacts, factsAbout, factFor } = await import('../server/facts.js');
    const { bestFee } = await import('../server/deals.js');
    const topic = 'car rental under-25 fee';
    addFacts([{ subject: 'Other Co', topic, fact: 'Fee is $25 per day', source: 'https://example.org/a' }]);
    addFacts([{ subject: 'Rentco', topic, fact: 'Club members aged 18-24 receive a waiver for the young renter fee', source: 'https://www.rentco.com/club' }]);
    addFacts([{ subject: 'Rentco', topic, fact: 'The standard young renter fee applies to renters under 25 unless specifically waived by a partnership', source: 'https://www.rentco.com/offers' }]);
    check('a fact from another page is kept beside the older one, newest first', factsAbout('Rentco', topic).length === 2 && factFor('rentco', topic).source.endsWith('/offers'));
    check('the fee used is the fact that names who the waiver is for', bestFee(factsAbout('Rentco', topic)).fee.condition === 'Club members aged 18-24');
    addFacts([{ subject: 'Rentco', topic, fact: 'Club members aged 18-24 receive a waiver for the young renter fee (re-read)', source: 'https://www.rentco.com/club' }]);
    check('the same page read again replaces its own fact', factsAbout('Rentco', topic).length === 2 && /re-read/.test(factFor('Rentco', topic).fact));
    for (const n of [1, 2, 3]) addFacts([{ subject: 'Rentco', topic, fact: `Page ${n}`, source: `https://www.rentco.com/p${n}` }]);
    check('at most three facts are kept per subject and topic, and other subjects are untouched', factsAbout('Rentco', topic).length === 3 && factsAbout('Other Co', topic).length === 1);
    addFacts([{ subject: 'Oldco', topic, fact: 'Fee is $30 per day', source: 'https://www.oldco.com/a', checked: '2020-01-01' }]);
    addFacts([{ subject: 'Oldco', topic, fact: 'Fee varies', source: 'https://www.oldco.com/b' }]);
    check('a stale fact is not kept beside a new one', factsAbout('Oldco', topic).length === 1);
    addFacts([{ subject: 'Rentco', topic, fact: 'A blog says $99', source: 'https://blog.example.com/x' }]);
    check('a company-site fact is still not replaced from elsewhere', !factsAbout('Rentco', topic).some((f) => /blog/.test(f.source)));
    const both = bestFee([{ fact: 'Young renter fee is $25 per day' }, { fact: 'The young renter fee is waived for club members', source: 'https://x.example' }]);
    check('a named waiver wins and the per-day fee is kept for other drivers', both.fee.waived && both.otherwise?.[0] === 25);
    check('no facts: no fee', bestFee([]).fee === null && bestFee(null).fact === null);
    addFacts([{subject:'Fraco',topic,fact:'Young renter fee varies',source:'https://fraco.example/policy#top'}]);
    addFacts([{subject:'Fraco',topic,fact:'Young renter fee varies by location',source:'https://fraco.example/policy#fees'}]);
    check('two section anchors on the same page use one kept fact slot',factsAbout('Fraco',topic).length===1&&factsAbout('Fraco',topic)[0].source.endsWith('#fees'));
  } finally { if (old === undefined) delete process.env.AGENT_STUDIO_DATA; else process.env.AGENT_STUDIO_DATA = old; fs.rmSync(dir, { recursive: true, force: true }); }
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
