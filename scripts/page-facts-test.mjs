// The facts pages publish for search engines (schema.org JSON-LD), as fetch_url shows them.
// Run: node scripts/page-facts-test.mjs
import { pageFacts, parseLd } from '../server/browser.js';

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
const soon = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);

const product = pageFacts([{ '@context': 'https://schema.org', '@type': 'Product', name: 'PlayStation 5 Console (Slim)', brand: { '@type': 'Brand', name: 'Sony' }, offers: { '@type': 'Offer', price: '649.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock', seller: { name: 'Walmart.com' } }, aggregateRating: { ratingValue: 4.7, reviewCount: 1714 } }]);
check('a product: price, stock, seller, rating', /PlayStation 5 Console \(Slim\) · by Sony · \$649\.00, in stock, sold by Walmart\.com · rated 4\.7 \(1714 reviews\)/.test(product));
check('a price range (AggregateOffer)', /\$499-\$649 \(3 offers\)/.test(pageFacts([{ '@type': 'Product', name: 'PS5', offers: { '@type': 'AggregateOffer', lowPrice: 499, highPrice: 649, offerCount: 3 } }])));

const gym = pageFacts([{ '@graph': [{ '@type': 'WebSite', name: 'Planet Fitness' }, { '@type': 'ExerciseGym', name: 'Planet Fitness Springfield North', address: { streetAddress: '312 E Ten Mile Rd', addressLocality: 'Springfield', addressRegion: 'FL', postalCode: '37172' }, telephone: '(615) 555-0134', openingHoursSpecification: [{ dayOfWeek: ['Monday', 'Tuesday'], opens: '05:00', closes: '22:00' }] }] }]);
check('a business inside @graph: address, phone, hours', /ExerciseGym: Planet Fitness Springfield North · 312 E Ten Mile Rd, Springfield, TN, 37172 · \(615\) 555-0134 · hours Mon,Tue 05:00-22:00/.test(gym));
check('the site itself (WebSite) is left out', !/WebSite/.test(gym));

// Main Market's page published its series' first date (Jan 3, 2026) in October (2026-10-22).
const past = pageFacts([{ '@type': 'Event', name: 'Main Market', startDate: '2026-01-03T09:00', endDate: '2026-01-03T14:00', location: { '@type': 'Place', name: '' } }, { '@type': 'TouristInformationCenter', name: 'Visit Springfield', telephone: '800-874-1234', address: '1401 East Gregory Street' }]);
check('a past event date is left out (a series start, not the next date)', !/2026-01-03/.test(past));
check('the publisher\'s office phone isn\'t shown as the event\'s', !/800-874-1234/.test(past));
const event = pageFacts([{ '@type': 'Event', name: 'Springfield Hippie Festival', startDate: `${soon}T10:00`, location: { name: 'Seville Square', address: '331 E Garden St, Springfield' }, isAccessibleForFree: true }]);
check('an upcoming event: date, place, free', new RegExp(`Springfield Hippie Festival · starts ${soon} 10:00 · at Seville Square, 331 E Garden St, Springfield · free`).test(event));

const job = pageFacts([{ '@type': 'JobPosting', title: 'IT Support Specialist', hiringOrganization: { name: 'Zillow' }, jobLocationType: 'TELECOMMUTE', baseSalary: { currency: 'USD', value: { minValue: 55000, maxValue: 70000, unitText: 'YEAR' } }, employmentType: 'FULL_TIME', datePosted: '2026-10-15', validThrough: '2026-11-15T00:00' }]);
check('a job posting: company, remote, pay, dates', /IT Support Specialist · at Zillow · remote · pay \$55000-\$70000\/year · full_time · posted 2026-10-15 · closes 2026-11-15/.test(job));

// Best Buy's PS5 page: four prices, no condition on them (2026-10-22).
const bb = pageFacts([{ '@type': 'Product', name: 'PlayStation 5 Slim Console – 1TB', offers: [649.99, 616.99, 597.99, 577.99].map((p) => ({ '@type': 'Offer', price: p, priceCurrency: 'USD', availability: 'InStock' })) }]);
check('several prices with no condition: flagged, not quoted as new', /\$649\.99, in stock; \$616\.99/.test(bb) && /doesn't say which is new/.test(bb));
const cond = pageFacts([{ '@type': 'Product', name: 'PS5', offers: [{ price: 649.99, itemCondition: 'https://schema.org/NewCondition' }, { price: 577.99, itemCondition: 'https://schema.org/RefurbishedCondition' }] }]);
check('conditions given: each price says new or refurbished, no warning', /\$649\.99, new; \$577\.99, refurbished/.test(cond) && !/doesn't say/.test(cond));
check('bad JSON is skipped, nothing invented', pageFacts(parseLd(['{not json', ''])) === '');
check('a page with no structured data: nothing', pageFacts([]) === '');

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
