// 2026-11-09: high-confidence negatives and true controls; no model/site calls.
import {factEvidence,groundingIssues,evidencePacket, evidenceRecords,absenceNote,REVIEW_GROUNDING_RULES,rowComparisonIssues,unlistedRowCodes,pathRankIssues} from '../server/grounding.js';
import controls from './fixtures/grounding-true.mjs';
import fs from 'node:fs';
let failed=0;const check=(name,ok)=>{console.log(`${ok?'ok  ':'FAIL'} ${name}`);if(!ok)failed++;};
const call=(name,result,args={})=>({name,args,result});
const car=[call('deal_search','Budget: total $40. Under-25 fee varies; check at the counter. Never quote a total with an estimated fee.')];
const guessed='Budget base: $40. Airport concession ~$10-15; convenience approximately $8-12; taxes ~6-8%; estimated total $55-70.';
check('original rental guesses still get a verification finding',groundingIssues(guessed,car,{request:'Find the rental total.'}).filter(x=>x.kind==='estimate').length>=4);
const weather=[call('weather','Weather for Rio Rancho, New Mexico, from Open-Meteo at November 9, 2026:\nToday (Mon, Nov 9): high 52°F, low 34°F\nTomorrow (Tue, Nov 10): high 47°F, low 30°F')];
const wrongWeather='| Date | High / low (°F) |\n|---|---|\n| Jan 23 | 52/34 |\n| Jan 24 | 47/30 |';
check('original November forecast relabelled January is still caught',groundingIssues(wrongWeather,weather,{request:'Typical late-January weather in Rio Rancho?'}).length>=4);
const visit=[call('fetch_url','Title: River Museum\nAdmission costs: buy tickets at the door.'),call('run_python','River Museum — Free admission',{code:'print("River Museum — Free admission")'})];
check('original Python admission echo is still caught',groundingIssues('River Museum: Free admission.',visit,{request:'Things to do?'}).some(x=>x.kind==='admission'));
const flights=[call('deal_search','| Airline | Outbound | Return | Price |\n|---|---|---|---|\n| United | 7:00 AM | 8:40 AM | $203 |\n| Delta | 6:00 AM | not listed | $220 |')];
const copied='| Airline | Return | Price |\n|---|---|---|\n| United | 8:40 AM | $203 |\n| Delta | 8:40 AM | $220 |';
const copies=groundingIssues(copied,flights,{request:'Compare flight times and prices.'});
check('original copied return is caught only in unsupported row',copies.some(x=>x.kind==='copy'&&/Delta/.test(x.subject))&&!copies.some(x=>/United/.test(x.subject)));
check('explicit outbound-return conflict is caught',groundingIssues('| Airline | Return |\n|---|---|\n| Delta | 6:00 AM |',flights,{request:'Flight times?'}).length>0);
// 2026-11-13 real runs: a tool label ("Page starts:") and a heading ("**Important:**") were read as the owner of a
// sourced value, so a correct Rio Rancho range and a correct $40 Hertz total were shown as not confirmed.
const spark=[call('fetch_url','URL: https://weatherspark.com/m/3336/1/Average-Weather-in-January-in-Rio-Rancho\nTitle: Rio Rancho January Weather, Average Temperature (New Mexico, United States) - Weather Spark\nPage starts: 01 · Temperature | Daily high temperatures increase by 4°F, from 46°F to 50°F, rarely falling below 36°F. | Daily low temperatures increase by 2°F, from 25°F to 27°F')];
check('a page digest label does not own the page\'s values',!groundingIssues('| Location | Avg High | Avg Low |\n|---|---|---|\n| Rio Rancho | 46–50°F | 25–27°F |',spark,{request:'Typical weather in Rio Rancho NM in late January?'}).length);
const hertz=[call('deal_search','FOR A DRIVER AGED 23: the cheapest total with the young-driver fee known is $40 total via KAYAK — Kia Niro (Intermediate SUV), rental company Hertz, ABQ: Albuquerque, Airport terminal')];
check('an "Important:" heading does not own a sourced price',!groundingIssues('**$40 total via Kayak — Kia Niro, rental company Hertz**\n\n**Important:** The $40 listed is a Kayak price; book through Hertz\'s USAA page for the waiver.',hertz,{request:'Cheapest car at ABQ Jan 23-26 2027 for a 23-year-old USAA member?'}).length);
check('monthly normals do not establish an explicit forecast',groundingIssues('January 23 forecast high 52°F, low 28°F.',[call('fetch_url','January climate normals: high 52°F, low 28°F.')],{request:'Forecast for January 23?'}).length>0);
check('uncertain scope is left alone',groundingIssues('Typical January high 52°F.',[call('fetch_url','Daily high: 52°F.')],{request:'Typical January weather?'}).length===0);
check('unknown temperatures are not automatically rejected',groundingIssues('High 52°F.',[],{request:'Weather?'}).length===0);
check('script output is excluded',!factEvidence(visit).includes('Free admission'));
check('command echoes are excluded',!factEvidence([call('run_command','Free admission',{command:'echo "Free admission"'})]).includes('Free admission'));
check('tool arguments are not facts',!factEvidence([call('web_search','No results.',{query:'Fee $99'})]).includes('$99'));
check('write-read laundering is excluded',!factEvidence([call('write_file','Written',{path:'x.md'}),call('read_file','Free admission',{path:'x.md'})]).includes('Free admission'));
check('failed writes do not taint unchanged inputs',factEvidence([call('write_file','Error: denied',{path:'x.md'}),call('read_file','Original',{path:'x.md'})]).includes('Original'));
check('null argument headers are tolerated',factEvidence(['fetch_url null\nOriginal']).includes('Original'));
check('exact unsourced Florida January temperature aside is caught',groundingIssues("You're flying from Florida (80s/90s in January)",[{name:'weather',args:{},result:'Weather for Rio Rancho (local time zone America/Denver):\nJan 23: high 50°F, low 28°F.'}],{request:'typical weather in Rio Rancho and Albuquerque in late January'}).some(c=>c.proseTemperature&&/80s/.test(c.value)));
let falsePositives=0;
for(const c of controls){const issues=groundingIssues(c.answer,c.evidence,{request:c.request});if(issues.length)falsePositives++;check('TRUE: '+c.name,issues.length===0);if(issues.length)console.log(JSON.stringify(issues.map(i=>({kind:i.kind,value:i.value,subject:i.subject}))));}
console.log(`True-answer controls: ${controls.length}; false positives: ${falsePositives}/${controls.length}`);
const kev=JSON.parse(fs.readFileSync(new URL('./fixtures/grounding-kev.json',import.meta.url),'utf8'));
const packet=evidencePacket(kev.calls,'CVE-2024-3400: Yes, on KEV since 2024-04-12.');
check('KEV positive record survives review',/EXPLOITED IN THE WILD:.*since 2024-04-12/.test(packet));
check('catalog absence is labelled',/SNAPSHOT ABSENCE IS NOT A CONTRADICTION/.test(packet)&&/not evidence of absence/.test(absenceNote(kev.calls[1].args.url,kev.calls[1].result)));
check('review rule permits sub-periods and wording variants',/sub-period/.test(REVIEW_GROUNDING_RULES)&&/different item description/.test(REVIEW_GROUNDING_RULES));
check('late-line values survive excerpting',/River Hotel.*\$176/.test(evidencePacket([call('fetch_url','Title: Offers\n<html>'+'navigation '.repeat(350)+'River Hotel $176</html>')],'River Hotel $176.')));
// 2026-11-10: generated comparable blocks, row-bound codes and explicit exclusion controls.
{
 const rows=text=>[{kind:'source',name:'fixture',text}],rank=(a,s,q='')=>rowComparisonIssues(a,rows(s),q),codes=(a,s,q='')=>unlistedRowCodes(a,rows(s),q);
 const sizes='Folders\n- C:/Example/A | 80 GiB\n- C:/Example/B | 177.7 GiB\n- C:/Example/C | 110.4 GiB';
 {const tree='Usage of C:/Home\n  - C:/Home/Data | PARTIAL | 207,288,158,750 B (193.052 GiB)\n  - C:/Home/Mail | COMPLETE | 190,784,369,264 B (177.682 GiB)\nC:/Home/Data holds most. Its largest measured folders:\n  - C:/Home/Data/vm | COMPLETE | 105,769,902,080 B (98.506 GiB)\n  - C:/Home/Data/cache | COMPLETE | 13,775,020,760 B (12.829 GiB)',pr=a=>pathRankIssues(a,rows(tree));
  check('an unqualified largest folder is measured against the whole result, not only siblings',pr('- vm at 98.5 GB is the largest single sub-folder').some(i=>/Mail/.test(i.value)&&/177\.682 GiB/.test(i.actual)));
  check('the smallest claim works the same way',pr('Mail (177.7 GiB) is the smallest folder.').some(i=>/cache/.test(i.actual)));
  check('a folder that contains the named one is not a rival',!pr('Data at 193.1 GB is the largest folder.').length);
  check('naming where it is largest is a restricted claim and passes',!pr('vm (98.5 GB) is the largest folder in Data.').length&&!pr('After Mail, vm at 98.5 GB is the next largest.').length);
  check('a size that matches no row abstains',!pr('vm at 80 GB is the largest folder.').length);
  check('rows from another tool result are not rivals',!pathRankIssues('vm at 98.5 GB is the largest folder.',[{kind:'source',name:'a',text:'Usage\n  - C:/Home/Data/vm | COMPLETE | 98.506 GiB\n  - C:/Home/Data/cache | COMPLETE | 12.829 GiB'},{kind:'source',name:'b',text:'Usage\n  - D:/Other/Films | COMPLETE | 400.000 GiB\n  - D:/Other/Music | COMPLETE | 3.000 GiB'}]).length);}
 {const fl='Flights\n1. $373 round trip — Elm Air, 1 stop, leaves 10:25 AM, layover 2 hr 10 min in Dallas\n2. $373 round trip — Oak Air, 1 stop, leaves 8:00 AM, layover 1 hr 28 min in Atlanta';
  check('a three-letter code after "in" on an identified row must be sourced',codes('| Elm Air | 10:25 AM | 2 hr 10 min in DFW |',fl).some(i=>i.value==='DFW'));
  check('the sourced city name in the same place passes',!codes('| Elm Air | 10:25 AM | 2 hr 10 min in Dallas |',fl).length);
  check('a code given in the request passes after "in"',!codes('| Elm Air | 10:25 AM | lands in ABQ |',fl,'Flights to ABQ?').length);
  check('a longer capital word after "in" is not a code claim',!codes('| Elm Air | 10:25 AM | 2 hr 10 min in DALLAS |',fl).length);}
 check('a false largest folder names the larger sibling',rank('C:/Example/A (80 GiB) is the largest sub-folder.',sizes).some(i=>i.value.includes('177.7 GiB')));
 const prices='Offers\n| Item | Price |\n|---|---|\n| Oak | $40 |\n| Pine | $25 |\n| Elm | $60 |';
 check('a false cheapest row names the cheaper offer',rank('Oak is cheapest at $40.',prices).some(i=>i.actual.includes('Pine')));
 check('a false most-expensive row names the higher offer',rank('Oak is most expensive at $40.',prices).some(i=>i.actual.includes('Elm')));
 check('a true largest is untouched',!rank('C:/Example/B (177.7 GiB) is the largest sub-folder.',sizes).length);
 check('an unverifiable subset restriction is untouched',!rank('C:/Example/A (80 GiB) is the largest of the three I could read.',sizes).length);
 check('a nonstop-only claim is not ranked against unfiltered rows',!rank('Oak is cheapest nonstop at $40.',prices).length);
 check('different blocks do not create a comparison',!rank('Oak is cheapest at $40.','Offers\n- Oak | $40\n\nOther offers\n- Pine | $25').length);
 check('parent and child paths are not comparable siblings',!rank('C:/Example/A (80 GiB) is largest.','Folders\n- C:/Example/A | 80 GiB\n- C:/Other/B | 177 GiB').length);
 check('different units do not create a comparison',!rank('Oak (80 GiB) is largest.','Sizes\n- Oak | 80 GiB\n- Pine | 100 GB').length);
 const flights='Departures\n| Item | Leaves | Price |\n|---|---|---|\n| Elm Air | 6:46 AM | $150 |\n| Oak Air | 8:10 AM | $160 |\n| Pine Air | 11:15 AM | $170 |';
 check('a false earliest departure names the earlier row',rank('Oak Air at 8:10 AM is earliest.',flights).some(i=>i.value.includes('6:46 AM')));
 check('omitting the requested earliest row is caught',rank('Oak Air: 8:10 AM, $160.\nPine Air: 11:15 AM, $170.',flights,'List departures from earliest.').some(i=>i.value.includes('omitted')&&i.actual.includes('6:46 AM')));
 check('omitting the requested cheapest row is caught',rank('Oak: $40.\nElm: $60.',prices,'Show the cheapest offers.').some(i=>i.actual.includes('Pine')));
 check('an included extreme is untouched',!rank('Elm Air: 6:46 AM, $150.\nOak Air: 8:10 AM, $160.',flights,'List departures from earliest.').length);
 check('an explicit exclusion explains the absent extreme',!rank('Oak Air: 8:10 AM, $160.\nPine Air: 11:15 AM, $170.\nElm Air excluded because it is unavailable.',flights,'List departures from earliest.').length);
 check('a request with an unchecked restriction abstains',!rank('Oak: $40.\nElm: $60.',prices,'Show the cheapest nonstop offers.').length);
 check('no extreme requested means no omitted-best finding',!rank('Oak: $40.\nElm: $60.',prices,'Compare offers.').length);
 check('invented route code on a known row is caught',codes('Elm Air: 6:46 AM, $150, via QXZ.',flights+'\nConnection: Example City.').some(i=>i.value==='QXZ'));
 check('invented parenthesized code on a row is caught',codes('Oak Air: 8:10 AM, $160, Example City (ZQR).',flights).some(i=>i.value==='ZQR'));
 check('a code supplied by the user is allowed',!codes('Elm Air: 6:46 AM, $150, via QXZ.',flights,'Go via QXZ.').length);
 check('a code in any independent result is allowed',!codes('Elm Air: 6:46 AM, $150, via QXZ.',flights+'\nConnection code: QXZ.').length);
 check('units, clock marks and common interface/document acronyms are not invented codes',!codes('Oak Air: 8:10 AM, USD 160, USB, FAQ.',flights).length);
 check('an all-capital heading is not a row code',!codes('FAQ\nOak Air: 8:10 AM, $160.',flights).length);
 check('a fastest duration is compared in consistent units',rank('Oak at 90 minutes is fastest.','Durations\n- Oak | 90 minutes\n- Pine | 1 hour').some(i=>i.actual.includes('Pine')));
 check('a latest claim is compared against the later clock',rank('Elm Air at 6:46 AM is latest.',flights).some(i=>i.actual.includes('11:15 AM')));
 check('an invented code is checked even on a one-row source',codes('Elm Air: $150 via QXZ.','Offers\n- Elm Air | $150').some(i=>i.value==='QXZ'));
 check('parenthetical USB is an interface acronym, not an invented location code',!codes('Elm Air: $150 (USB).','Offers\n- Elm Air | $150').length);
 const dual='LARGEST MEASURED FOLDERS\n- C:/Example/A | COMPLETE traversal | allocated 80 GiB; LOGICAL 80 GiB; 10 entries\n- C:/Example/B | COMPLETE traversal | allocated 177.7 GiB; LOGICAL 180 GiB; 20 entries';
 check('native-shaped dual-basis folder rows agree on the better sibling',rank('C:/Example/A (80 GiB) is the largest sub-folder.',dual).some(i=>i.actual.includes('177.7 GiB')));
 const times='Flights\n| Item | Departure | Arrival | Price |\n|---|---|---|---|\n| Oak Air | 8:00 AM | 9:00 AM | $100 |\n| Elm Air | 7:00 AM | 10:00 AM | $110 |';
 check('an earliest-arrival claim does not compare departure times',!rank('Oak Air: arrival 9:00 AM is earliest.',times).length);
 check('an earlier time on a different date does not win this block',!rank('Oak Air 8:00 AM is earliest.','Flights\n- Oak Air | January 23, 2027 | 8:00 AM\n- Elm Air | January 24, 2027 | 6:00 AM').length);
 check('ISO currency codes are derived from the runtime standard, not invented names',!codes('Elm Air: $150, via EUR.','Offers\n- Elm Air | $150').length);
 check('a two-letter invented symbol on a product row is caught',codes('Oak: $40; symbol XQ.',prices).some(i=>i.value==='XQ'));
 check('a false smallest folder names the smaller sibling',rank('C:/Example/B (177.7 GiB) is smallest.',sizes).some(i=>i.actual.includes('80 GiB')));
 check('explicit 24-hour clocks are comparable',rank('Oak 14:00 is earliest.','Departures\n- Oak | 14:00\n- Elm | 13:00').some(i=>i.actual.includes('13:00')));
 check('different labelled time zones do not share a local-clock ranking',!rank('Oak 8:00 AM is earliest.','Departures\n- Oak | 8:00 AM EST\n- Elm | 7:00 AM PST').length);
 const listed='Flights\nBook: https://book.example/search\n\n1. $150 round trip — Elm Air, leaves 6:46 AM\n2. $160 round trip — Oak Air, leaves 8:10 AM\n3. $170 round trip — Pine Air, leaves 11:15 AM';
 check('numbered rows retain their category across booking metadata',rank('Oak Air: 8:10 AM, $160.\nPine Air: 11:15 AM, $170.',listed,'Show the earliest flights.').some(i=>i.actual.includes('6:46 AM')));
 check('an adjective mentioned in a mixed-list heading is not a checked restriction',!rank('Oak is cheapest nonstop at $40.',prices.replace('Offers','Nonstop and connecting offers')).length);
 const wired=groundingIssues('Oak is cheapest at $40.',[call('fetch_url',prices)],{request:'Compare offers.'});
 check('normal grounding path includes the ranking guard',wired.some(i=>i.value.includes('source row:')&&i.actual.includes('Pine')));
}

// 2026-11-10: action claims require successful matching actions, not assertions or text entry alone.
{
 const changes=(text,evidence=[])=>groundingIssues(text,evidence).filter(i=>i.kind==='unbacked change');
 const fields=[call('job_hunt','Filled 16 fields:\n- First Name: Example\n- Email: test@example.test',{fill:true})];
 check('tailoring a resume is not backed by ordinary form fields',changes('Resume tailored: added log-analysis experience.',fields).length===1);
 check('an unsupported spreadsheet change is reported',changes('I updated the spreadsheet with the new totals.').length===1);
 check('writing a cover letter does not prove it was attached',changes('Attached the cover letter.',[call('write_file','Created cover-letter.md',{path:'cover-letter.md',content:'Draft'})]).length===1);
 check('form fields do not prove a resume upload',changes('I uploaded the resume.',fields).length===1);
 check('a failed matching write cannot support a change claim',changes('I edited the resume.',[call('edit_file','Error: denied',{path:'resume.md',new_text:'x'})]).length===1);
 check('a different explicit file cannot support the claimed change',changes('I updated budget.xlsx.',[call('write_file','Created other.xlsx',{path:'other.xlsx',content:'x'})]).length===1);
 for(const text of ['I can tailor the resume.','You may want to add this to the resume.','I did not update the spreadsheet.','Please upload the file.','The page says "I updated the spreadsheet".','"I uploaded the resume."','The company updated the document.','The report was updated by its publisher.','The document states "I updated the spreadsheet".'])check('non-action or attributed claim left alone: '+text,!changes(text).length);
 check('code quoted as work to do is not a completion claim',!changes('```text\nI updated the spreadsheet.\n```').length);
 check('a successful matching resume write backs the action',!changes('Resume tailored: added a summary.',[call('write_file','Created my_resume.md',{path:'my_resume.md',content:'# Resume'})]).length);
 check('a successful matching spreadsheet edit backs the action',!changes('I updated the spreadsheet.',[call('edit_file','Edited budget.csv',{path:'budget.csv',new_text:'1,2'})]).length);
 check('a successful matching upload backs the attachment',!changes('I attached the cover letter.',[call('browser_upload','Attached cover-letter.pdf to upload field 1 of 1.',{path:'cover-letter.pdf'})]).length);
 check('an actual form attachment record backs its kind',!changes('I uploaded the resume.',[call('fill_form','Filled 1 field:\n- Resume: attached candidate.pdf',{profile:{resume_file:'candidate.pdf'}})]).length);
 check('a successful form fill backs a generic form update',!changes('I updated the form.',[call('fill_form','Filled 2 fields:\n- Name: Example',{})]).length);
 check('an echoed script claim is not a successful file-write record',changes('I updated the spreadsheet.',[call('run_python','Wrote budget.xlsx',{code:'print("Wrote budget.xlsx")'})]).length===1);
 check('text about a resume in another file is not a resume-write record',changes('I tailored the resume.',[call('write_file','Created report.md',{path:'report.md',content:'The resume will need tailoring.'})]).length===1);
 const claim=changes('I rewrote the summary.')[0];
 check('the finding names the sentence and the action evidence sought',claim?.value==='I rewrote the summary.'&&claim.actual.includes('successful write/edit/create'));
}

// 2026-12-24: field names taken for owners, and an identifier taken for a year; swapped and wrong-state values stay doubted.
{ const { groundingIssues } = await import('../server/grounding.js');
  const wx = (place) => [{ name: 'weather', args: { location: 'Springfield, TN' }, result: `Weather for ${place} (local time zone America/Chicago), from Open-Meteo at Oct 30, 2026, 9:00 AM:\nTomorrow (Sat, Oct 31): high 78°F, low 69°F, cloudy, chance of rain 26%, rain 0 in` }];
  const say = '- **Chance of rain**: 26%', ask = 'What will the weather be in Springfield, TN tomorrow?';
  check('"Chance of rain" is a field, not a place', !groundingIssues(say, wx('Springfield, Tennessee'), { request: ask }).length);
  check('the same line for the same town name in another state is doubted', groundingIssues(say, wx('Springfield, Missouri'), { request: ask }).some((i) => i.value === '26%'));
  const cars = [{ name: 'fetch_url', args: { url: 'https://x.test/a' }, result: 'Young driver charges: Budget: $27 per day, Dollar: $30 per day' }];
  check('a price moved to the company next to it is still doubted', groundingIssues('- **Dollar:** $27 per day', cars, { request: 'young driver charge?' }).some((i) => i.value.includes('27')) && !groundingIssues('- **Dollar:** $30 per day', cars, { request: 'young driver charge?' }).length);
  const { dateScope } = await import('../server/grounding.js');
  check('a CVE number is no year', !dateScope('CVE-2021-44228 is critical').year && dateScope('in October 2026').year === 2026); }

{ const { evidencePacket } = await import("../server/grounding.js");
const long = 'Facts this page publishes (its structured data): ' + 'x '.repeat(400) + '- Restaurant: Taqueria El Asador · 7955 N Center Hwy, Springfield, TN, 37172 · (615) 696-3232 · hours Monday 10:30-20:30';
const p = evidencePacket([{ name: 'fetch_url', args: { url: 'https://www.yelp.com/biz/x' }, result: 'URL: https://www.yelp.com/biz/x\nTitle: Taqueria El Asador\n' + long }], 'Address: 7955 N Center Hwy\nPhone: (615) 696-3232');
check("the review packet keeps phones and street addresses from long source lines (g-mexican-dinner)", /696-3232/.test(p) && /7955 N Center Hwy/.test(p));
}

// for_each adds up a column itself: "total of fees" is that sum, a single fee of the same size is not (2026-12-24).
{ const ev = evidenceRecords([{ name: 'for_each', args: { items: 'a.txt' }, result: 'Totals (added up by Ruvo; use them as they are):\n- amount: total $3,390.00 from 14 rows; average $242.14' }], { request: 'list every fee' }), doubted = (a, e = ev) => groundingIssues(a, e, { request: 'list every fee' }).length > 0;
  check("Ruvo's own sum of the fees is not doubted, one fee of that size is", !doubted('Total of fees: $3,390.00') && !doubted('Total fees: $3,390') && doubted('The late fee is $3,390.00.') && doubted('The deposit is $3,390.'));
  const sums = evidenceRecords([{ name: 'for_each', args: { items: 'r' }, result: 'Totals (added up by Ruvo; use them as they are):\n- total amount: total $2,262.79 from 40 rows; average $56.57\n- By category: food 13 (total amount $763.83): Aldi; gas 9 (total amount $544.33): Shell' }], { request: 'What did I spend?' });
  check('...but not one shop, nor a part of it', groundingIssues('Aldi total: $2,262.79', sums, { request: 'What did I spend?' }).length > 0 && groundingIssues('Total spent on gas: $763.83', sums, { request: 'What did I spend?' }).length > 0);
  check('the sum over all receipts backs "total spent"', !groundingIssues('**Total Spent: $2,262.79**', sums, { request: 'What did I spend?' }).length && !groundingIssues('- **Food:** $763.83 (13 receipts)', sums, { request: 'What did I spend?' }).length);
  check("a page's total is still no total of fees", doubted('Total fees: $500.00', evidenceRecords([{ name: 'fetch_url', args: { url: 'https://a.test' }, result: 'Total: $500.00\nBaggage' }], { request: 'fees?' }))); }

console.log(failed?`\n${failed} check(s) failed`:'\nall checks passed');process.exit(failed?1:0);
