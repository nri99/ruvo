// 2026-11-10: generated row joins, calendar/clock arithmetic and booking terms; no model or network.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'binding-'));
process.env.AGENT_STUDIO_DATA=tmp;
const {groundingIssues,rowBindingIssues,elapsedTimeIssues,evidenceRecords}=await import('../server/grounding.js');
const {withToolStatus,missingBookings}=await import('../server/toolstatus.js');
const {feeFrom,bestFee,bookingRequirement,carDeals}=await import('../server/deals.js');
const {addFacts}=await import('../server/facts.js');
const {withDealLinks}=await import('../server/sources.js');
const {Agent}=await import('../server/agent.js');
let failed=0;const check=(n,ok)=>{console.log(`${ok?'ok  ':'FAIL'} ${n}`);if(!ok)failed++;};
const records=text=>evidenceRecords([{name:'deal_search',args:{kind:'product'},result:text}]);
const catches=(answer,source)=>rowBindingIssues(answer,records(source));
const cars='Hertz | Kia Niro | $40 total\nAvis | Chevrolet Trax | $52 total';
try {
 check('crossed car row reports its actual company/item/price row',catches('Hertz — Chevrolet Trax — $40 total',cars).some(c=>c.kind==='scope'&&c.value.includes('source row: Hertz | Kia Niro | $40')));
 for(const [source,bad,good] of [
  ['| Company | Item | Price |\n|---|---|---|\n| North Hotel | King Suite | $120 |\n| South Hotel | Twin Room | $95 |','North Hotel — Twin Room — $120','North Hotel — King Suite — $120'],
  ['Store | Product | Price\nPine Shop | Widget Pro | $300\nElm Shop | Widget Mini | $200','Pine Shop Widget Mini $300','Pine Shop Widget Pro $300'],
  ['Airline | Flight | Fare\nSkylark | SL100 | $180\nKite | KT200 | $220','Skylark KT200 $180','Skylark SL100 $180'],
  ['Employer | Job | Pay\nAster | Analyst I | $70,000\nBirch | Analyst II | $85,000','Aster Analyst II $70,000','Aster Analyst I $70,000'],
  ['Seller: Oak Co; Item: Data Plan; Price: $50\nSeller: Pine Co; Item: Voice Plan; Price: $30','Oak Co Voice Plan $50','Oak Co Data Plan $50'],
  ['1. $40 total via KAYAK — Kia Niro (SUV), rental company Hertz, Airport\n2. $52 total via Expedia — Chevrolet Trax, rental company Avis, Airport','Hertz Chevrolet Trax $40','Hertz Kia Niro $40'],
  ['- Oak Store: $300.00: Widget Pro https://oak.example/item\n- Elm Store: $200.00: Widget Mini https://elm.example/item','Oak Store Widget Mini $300','Oak Store Widget Pro $300'],
 ]){check('row join catches '+bad,catches(bad,source).length===1);check('true row untouched: '+good,catches(good,source).length===0);}
 check('headerless job rows also work with title before company',catches('Aster Analyst II $70,000','Analyst I | Aster | Remote | $70,000\nAnalyst II | Birch | Remote | $85,000').length===1);
 check('unknown item name abstains',!catches('Hertz Ford Focus $40',cars).length);
 check('a paragraph without rows is not treated as a table',!catches('Hertz Chevrolet Trax $40','Hertz quotes $40 and Avis quotes $52. Kia Niro and Chevrolet Trax are available.').length);
 check('two offers in the same answer line are ambiguous, not a fabricated join',!catches('Hertz Kia Niro $40; Avis Chevrolet Trax $52',cars).length);
 check('negated/warning row is not a positive offer claim',!catches('Do not book Hertz Chevrolet Trax for $40.',cars).length);
 check('rounded true price does not become a crossed-row warning',!catches('Hertz Kia Niro $40',cars.replace('$40 total','$40.49 total')).length);
 check('agent-authored table cannot establish an independent row join',!rowBindingIssues('Hertz Chevrolet Trax $40',evidenceRecords([{name:'run_python',args:{code:'print("table")'},result:cars}])).length);
 const request='The flight lands at 4:20 PM and car pickup is at 5:00 PM.';
 check('pickup versus landing: 30 is corrected to 40 minutes',elapsedTimeIssues('Pickup at 5:00 PM is 30 minutes after landing.',request).some(c=>c.actual.includes('40 minutes')));
 check('implicit endpoints with unique labelled request times are checked',elapsedTimeIssues('Pickup is 30 minutes after landing.',request).length===1);
 // 2026-11-12: the date after a time is its date ("departs at 8:40 AM on Monday, January 26"), not the earlier one.
 const trip='My flight lands in Albuquerque at 4:20 PM on Friday, January 23, 2027, and my return flight departs at 8:40 AM on Monday, January 26. I\'ll pick up a rental car 30 minutes after landing and return it 2 hours before my departure.';
 check('a time followed by its date: "6:40 AM (2 hours before departure)" is not called 70 hours',elapsedTimeIssues('- Drop off: Tuesday, January 26, 2027 at 6:40 AM (2 hours before departure)',trip).length===0);
 // 2026-11-23: a flight's local leave/arrive clocks are in two time zones (BNA 7:00 AM Central to SFO 12:18 PM Pacific is
 // 7 h 18 min, not 5.3 h): not "corrected".
 check('a flight\'s leave and arrive times across time zones are not "corrected"',elapsedTimeIssues('* **United:** Leaves 7:00 AM Wednesday, Sep 15, arrives 12:18 PM (1 stop in Houston, 7 hr 18 min duration; 0 carry-on bags included).','find cheaper options').length===0);
 check('a route line with two times isn\'t either',elapsedTimeIssues('BNA → SFO: 6:00 AM to 11:30 AM, 7 hours 30 minutes from start to end','cheaper').length===0);
 check('control: a wrong offset to that departure is still corrected (5:40 AM is 3 hours before)',elapsedTimeIssues('- Drop off: Tuesday, January 26, 2027 at 5:40 AM (2 hours before departure)',trip).some(c=>c.actual.includes('3 hours')));
 check('unique endpoints elsewhere in the answer are checked too',elapsedTimeIssues('Landing: 4:20 PM.\nPickup: 5:00 PM.\nPickup is 30 minutes after landing.').length===1);
 check('conflicting endpoints elsewhere in the answer stay ambiguous',!elapsedTimeIssues('Landing: 4:20 PM or 4:30 PM.\nPickup: 5:00 PM.\nPickup is 30 minutes after landing.').length);
 check('explicit stay dates elsewhere in the answer supply elapsed nights',elapsedTimeIssues('Check in: January 23, 2027.\nCheck out: January 26, 2027.\nThe stay lasts 2 nights.').length===1);
 for(const answer of ['Pickup at 5:00 PM is 40 minutes after landing.','From 4:20 PM to 5:00 PM: 40 minutes.','From 4:20 PM to 5:00 PM: approximately 30 minutes.','Allow a buffer of 30 minutes after landing.'])check('true or non-exact duration untouched: '+answer,!elapsedTimeIssues(answer,request).length);
 check('partial clock-days can be billed/calendar days, so abstain',!elapsedTimeIssues('From January 23, 2027 5:00 PM to January 24, 2027 7:00 AM: 1 day.').length);
 check('a negated duration is not an unconfirmed positive',!elapsedTimeIssues('Pickup at 5:00 PM is not 30 minutes after landing.',request).length);
 check('a deposit for two nights does not claim that the stay lasts two nights',!elapsedTimeIssues('The deposit covers 2 nights for a stay from January 23, 2027 to January 26, 2027.').length);
 check('identical clock times on different possible dates remain ambiguous',!elapsedTimeIssues('Pickup is 30 minutes after landing.','Landing January 23, 2027 at 4:20 PM or landing January 24, 2027 at 4:20 PM; pickup January 24, 2027 at 5:00 PM.').length);
 check('hour arithmetic is checked',elapsedTimeIssues('From 2:00 PM to 4:00 PM the elapsed duration is 3 hours.').some(c=>c.actual.includes('2 hours')));
 check('compound hours/minutes use one combined duration',!elapsedTimeIssues('From 2:00 PM to 3:30 PM: 1 hour 30 minutes.').length);
 check('explicitly dated overnight clocks are checked',elapsedTimeIssues('From 2027-01-23 11:40 PM to 2027-01-24 12:20 AM: 30 minutes.').some(c=>c.actual.includes('40 minutes')));
 check('ambiguous undated overnight clocks abstain',!elapsedTimeIssues('From 11:40 PM to 12:20 AM: 30 minutes.').length);
 check('ambiguous AM/PM endpoint abstains',!elapsedTimeIssues('From 4:20 to 5:00 PM: 30 minutes.').length);
 check('different time zones abstain',!elapsedTimeIssues('From 4:20 PM EST to 5:00 PM PST: 30 minutes.','Times are EST and PST.').length);
 check('answer-only time zone labels also make endpoints ambiguous',!elapsedTimeIssues('From 4:20 PM EST to 5:00 PM PST: 30 minutes.').length);
 check('unrelated third request time cannot silently supply an endpoint',!elapsedTimeIssues('Pickup is 30 minutes after landing.','Lands at 4:20 PM or 4:30 PM; pickup is 5:00 PM.').length);
 for(const [answer,req] of [
  ['The stay is 2 nights.','Check in January 23, 2027 and check out January 26, 2027.'],
  ['Between 2027-01-23 and 2027-01-26: 2 days.',''],
  ['Between February 28, 2028 and March 1, 2028: 1 day.',''],
 ])check('date arithmetic rejects '+answer,elapsedTimeIssues(answer,req).length===1);
 for(const [answer,req]of [['The stay is 3 nights.','Check in January 23, 2027 and check out January 26, 2027.'],['A 4-day trip, January 23 through January 26.',''],['Between February 28 and March 1: 1 day.','']])check('true/inclusive/leap-ambiguous dates untouched',!elapsedTimeIssues(answer,req).length);
 const a=Object.assign(Object.create(Agent.prototype),{messages:[{role:'user',content:request}],workspace:tmp,taskContext:{},files:[],evidence:[{name:'deal_search',result:cars}],updateEvent(ev,patch){Object.assign(ev,patch);}});
 const answer='Hertz Chevrolet Trax $40. Pickup at 5:00 PM is 30 minutes after landing.',ev={content:answer};a.messages.push({role:'assistant',content:answer});a.annotateFacts(ev,a.factClaims(answer));
 check('live final-check helper appends correct row and elapsed value without rewriting',ev.content.startsWith(answer)&&ev.content.includes('Hertz | Kia Niro | $40')&&ev.content.includes('40 minutes'));
 for(const fact of ['Baggage fee is waived for members','Damage fee is waived for members','The young renter fee is not automatically waived','The young renter fee may sometimes be waived'])check('unrelated or uncertain waiver is not a known young-driver benefit',!feeFrom({fact})?.waived);
 const combined=feeFrom({fact:'The young renter fee is $25 per day; the young renter fee is waived for Club members.',source:'https://club.example/auto'});
 check('same-fact daily amount does not hide a conditional waiver',combined?.waived&&combined.otherwise?.[0]===25);
 check('stale/invalid dated facts cannot supply a checked fee',bestFee([{fact:'The young renter fee is waived for Club members',checked:'2000-01-01'},{fact:'Fee $25 per day',checked:'invalid'}]).fee===null);
 check('an explicit return flight is not a car dropoff alias',groundingIssues('Return flight: 7:00 AM.',[{name:'deal_search',result:'Dropoff: 7:00 AM.'}],{request:'Return flight time?'}).some(c=>c.kind==='scope'));
 check('car return still aliases car dropoff',!groundingIssues('Car return: 7:00 AM.',[{name:'deal_search',result:'Dropoff: 7:00 AM.'}],{request:'Car rental return time?'}).length);
 const book=bookingRequirement('https://club.example/auto','Hertz: under-25 fee waiver for Club members');
 const entry=(line,kind='car')=>'deal_search '+JSON.stringify({kind})+'\nResult\n'+line;
 const wrong='Hertz waives the under-25 fee for Club members. Book at https://other.example/cars.';
 const corrected=withToolStatus(wrong,[entry(book)]);
 check('benefit without its required booking host appends the original BOOK AT line',corrected?.startsWith(wrong)&&corrected.includes(book));
 check('booking appendix is idempotent',withToolStatus(corrected,[entry(book)])===null);
 check('required booking host in a real link is carried',withToolStatus(wrong+' Start at https://club.example/auto.',[entry(book)])===null);
 check('bare required booking host is carried',withToolStatus(wrong+' Start at club.example/auto.',[entry(book)])===null);
 check('a bare booking host with sentence punctuation is carried',withToolStatus(wrong+' Start at club.example, then choose a car.',[entry(book)])===null);
 check('an email address is not a booking-host instruction',missingBookings(wrong+' Email help@club.example.',[entry(book)]).length===1);
 check('lookalike host or query parameter cannot impersonate the partner',missingBookings(wrong+' https://club.example.evil.test/?next=club.example',[entry(book)]).length===1);
 check('no waiver claimed, no booking appendix',withToolStatus('Hertz has no confirmed fee waiver.',[entry(book)])===null);
 check('a question about a benefit is not a benefit claim',withToolStatus('Does Hertz waive the under-25 fee for Club members?',[entry(book)])===null);
 check('free cancellation does not claim the fee waiver',withToolStatus('Hertz fees are extra; free cancellation.',[entry(book)])===null);
 check('another seller is not bound to Hertz conditions',withToolStatus('Avis offers a fee waiver.',[entry(book)])===null);
 check('a later same-kind search without the condition retires its stale line',withToolStatus(wrong,[entry(book),entry('No price found.')])===null);
 check('copied page text cannot invent a booking status',''+withToolStatus(wrong,['fetch_url {}\n'+book])==='null');
 const discount=bookingRequirement('https://members.example/offer','Widget Club: member discount');
 check('booking metadata also covers product discounts',withToolStatus('Widget Club member discount applies. Buy at https://shop.example.',[entry(discount,'product')])?.includes(discount));
 check('non-HTTP or credential-bearing booking URLs are not emitted',bookingRequirement('file:///x','waiver')===''&&bookingRequirement('https://user:pass@example.test','waiver')==='');
 addFacts([{subject:'Hertz',topic:'car rental under-25 fee',fact:'The young renter fee is waived for Club members booking through the partner page at https://club.example/auto',source:'https://policy.example/terms'}]);
 const result=await carDeals({extract:async url=>String(url).includes('kayak')?{items:[{price:40,provider:'KAYAK',agency:'Hertz',car:'Kia Niro',others:[],cheaper:0}]}:{items:[]}}, {where:'AAA',pickup:'2027-01-23 17:00',dropoff:'2027-01-26 07:00',driver_age:23});
 check('actual car producer places the explicit booking-entry URL with the conditional best row',result.includes('BOOK AT: https://club.example/auto (needed for Hertz: under-25 fee waiver'));
 addFacts([{subject:'Avis',topic:'car rental under-25 fee',fact:'The young renter fee is waived for Club members',source:'https://policy.example/terms'}]);
 const policyOnly=await carDeals({extract:async url=>String(url).includes('kayak')?{items:[{price:52,provider:'KAYAK',agency:'Avis',car:'Chevrolet Trax',others:[],cheaper:0}]}:{items:[]}}, {where:'AAA',pickup:'2027-01-23 17:00',dropoff:'2027-01-26 07:00',driver_age:23});
 check('a cited membership policy is not invented as a booking destination',!policyOnly.includes('BOOK AT:'));
} finally {fs.rmSync(tmp,{recursive:true,force:true});}
{const row='deal_search {"kind":"car"}\nCar rentals at AAA\n1. $44 total via Expedia — Chevrolet Trax (Compact SUV), rental company Avis, AAA: Elm, Airport terminal; also KAYAK $44 + Avis under-25 fee (not known yet: check before booking)\n2. $40 total via KAYAK — Kia Niro (Intermediate SUV), rental company Hertz, AAA: Elm, Airport terminal; also Priceline $40 (under-25 fee WAIVED for Club members aged 18-24: no fee to add if that applies to the driver and the car is booked the way https://hertz.example/club-offer says; that rate can differ from this Kayak price)';
 const linked=withDealLinks('Best: $40 total, Hertz Kia Niro (Intermediate SUV) at the airport terminal. Book through Kayak.',[row])||'';
 check('a booking link the tool tied to a waiver says what it is needed for',/\]\(https:\/\/hertz\.example\/club-offer\) — book this way for: under-25 fee waived for Club members aged 18-24\. A price from another booking site may not include it\./.test(linked));
 const plain=withDealLinks('Best: $120 total at Elm Harbor Lodge near the marina, rated very good.',['deal_search {"kind":"hotel"}\n1. $120 total — Elm Harbor Lodge near the marina: rated 8.4, https://stay.example/elm-harbor'])||'';
 check('an ordinary listing link gets no condition text',/\]\(https:\/\/stay\.example\/elm-harbor\)$/.test(plain));
 const other='deal_search {"kind":"car"}\n1. $40 total via KAYAK — Kia Niro (Intermediate SUV), rental company Hertz, AAA: Elm, Airport terminal (see https://hertz.example/terms for terms: the policy page says nothing about booking)';
 check('a link in a parenthesis without a booking condition gets no condition text',!/book this way/.test(withDealLinks('Best: $40 total, Hertz Kia Niro (Intermediate SUV) at the airport terminal.',[other])||''));}
console.log(failed?`\n${failed} check(s) failed`:'\nall checks passed');process.exitCode=failed?1:0;
