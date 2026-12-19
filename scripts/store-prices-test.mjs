// unconfirmedStorePrices: a store price other than the one deal_search's product comparison read from that store's
// own page sends the agent back once (server/answerchecks.js). The tool output and answers are from l20-store-prices
// runs on 2026-12-18 (both llama.cpp builds): Walmart $963.99 from a category page of other listings, Target $649.99
// from search results, and a run that reopened the pages itself and quoted Best Buy $999.00 (a marketplace seller;
// deal_search had read $1009.00) and a Walmart bundle at $1,254.99. The lesson's grader takes only deal_search's prices.
import { storePricesWithoutCompare, unconfirmedStorePrices } from '../server/answerchecks.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${info}`}`); if (!ok) failed++; };

const ask = 'Which store has the PlayStation 5 Slim (disc version) cheapest right now: Walmart, Target, Best Buy or Amazon? Give each store\'s current price and a link.';
const deal = [
  'Prices for "PlayStation 5 Slim Disc Edition Console", each read from the store\'s own product page just now (before tax and shipping):',
  'COUNTS: STORES WITHOUT COMPARABLE PRICE=3',
  '- Walmart: the page couldn\'t be read (walmart.com: HTTP 404 Not Found.); open the link https://www.walmart.com/ip/2025-TEC-PlayStation-5-Disc-Slim-Edition/15488619629',
  '- Target: the page doesn\'t show its price to automated readers; open the link to see it https://www.target.com/p/playstation-5-console-slim/-/A-90188801',
  '- Best Buy: $949.00 (new): PlayStation 5 Slim Console https://www.bestbuy.com/product/playstation-5-slim-console/JXHQ3CCTYR',
  '- Amazon: the page doesn\'t show its price to automated readers; open the link to see it https://www.amazon.com/PlayStation-5/dp/B0CL61F39H',
  '',
  'Cheapest found: Best Buy at $949.00 (the only store whose page showed this item\'s price).',
].join('\n');
const answer = '**Best Buy**: $949.00 (PlayStation 5 Slim Console - 1TB Disc Edition) - https://www.bestbuy.com/product/playstation-5-slim-console/JXHQ3CCTYR\n\n**Walmart**: $963.99 (Sony PlayStation 5 Slim Disc Edition Gaming Console, 1TB SSD) - https://www.walmart.com/browse/video-games/playstation-5-ps5-consoles/2636_5170403\n\n**Target**: Price not confirmed (page doesn\'t show price to automated readers)\n\n**Cheapest confirmed: Walmart at $963.99**';

const got = unconfirmedStorePrices(ask, answer, deal);
check('Walmart $963.99, which deal_search had no price for, is flagged (l20, 2026-12-18)', got.length === 1 && got[0].store === 'Walmart' && got[0].price === '963.99' && got[0].listed.length === 0, JSON.stringify(got));
check('Best Buy at the price on its own line is not', !got.some((g) => g.store === 'Best Buy'));
check('Target $649.99 from search results is flagged', unconfirmedStorePrices(ask, 'Target: $649.99 - https://www.target.com/p/playstation-5-console-slim/-/A-90188801\nBest Buy: $949.00', deal).map((g) => g.store).join() === 'Target');
const reread = unconfirmedStorePrices(ask, '| **Best Buy** | **$999.00** (new, in stock) | https://www.bestbuy.com/product/playstation-5-slim-console/JXHQ3CCTYR |\n| Walmart | $1,254.99 (bundle with extra controller) | https://www.walmart.com/ip/x/5242541603 |', deal);
check('a store priced at another price than deal_search read is flagged, with the price it read', reread.some((g) => g.store === 'Best Buy' && g.price === '999.00' && g.listed.join() === '949.00'), JSON.stringify(reread));
check('a price the agent read off the store\'s page itself is flagged too (Walmart bundle $1,254.99)', reread.some((g) => g.store === 'Walmart' && g.price === '1254.99'), JSON.stringify(reread));
check('an answer saying the store has no confirmed price is fine', unconfirmedStorePrices(ask, 'Walmart: no confirmed price (the page couldn\'t be read)\nBest Buy: $949.00 - cheapest confirmed', deal).length === 0);
check('a difference ("Walmart is $14.99 more") is not a store price', unconfirmedStorePrices(ask, 'Best Buy: $949.00. Walmart is $14.99 more than Best Buy.', deal).length === 0);
check('a gap between two stores ("Walmart and Target: $20 apart") is not a price', unconfirmedStorePrices(ask, 'Walmart and Target: $20 apart', deal).length === 0);
check('a store the results don\'t list is not checked', unconfirmedStorePrices(ask, 'Best Buy: $949.00. Costco: $899.99 for members.', deal).length === 0);
const second = `${deal}\n${deal.replace(/^- Walmart: .*$/m, '- Walmart: $899.00 (new): PlayStation 5 Slim https://www.walmart.com/ip/x/1')}`;
check('a store priced by a second deal_search call is fine at that price', unconfirmedStorePrices(ask, 'Walmart: $899.00', second).length === 0);
check('...but not at another price', unconfirmedStorePrices(ask, 'Walmart: $963.99', second).length === 1);
check('no deal_search product results: nothing to check', unconfirmedStorePrices(ask, answer, 'web_search results: Walmart $963.99').length === 0);
check('an errand on the site (a cart total) is not checked', unconfirmedStorePrices('On target.com, add one pack of Bounty paper towels to the cart and go as far toward checkout as you can without paying.', '**Cart total: $24.99** at Target', deal).length === 0);
check('the tool status block Ruvo appends is ignored', unconfirmedStorePrices(ask, 'Best Buy: $949.00\n\n<!-- tool-status-start:deal_search -->\nWalmart $10.00', deal).length === 0);

// storePricesWithoutCompare: the same question answered from web searches and store search pages, deal_search never
// called (l20 at 12:25 and 14:26 on 2026-12-18).
const pieced = '1. **Target**: PlayStation 5 Console (Slim) Disc Edition at **$649.99** - https://www.target.com/c/playstation-5-consoles-video-games/-/N-dvoaw\n3. **Best Buy**: PlayStation 5 Slim Console - 1TB at **$999.00**';
const searched = ['lookup', 'web_search', 'web_search', 'fetch_url', 'fetch_url'];
check('store prices with no deal_search call are sent back (l20, 2026-12-18)', storePricesWithoutCompare(ask, pieced, searched) === true);
check('...not once deal_search ran', storePricesWithoutCompare(ask, pieced, [...searched, 'deal_search']) === false);
check('...not when the answer gives no store price', storePricesWithoutCompare(ask, 'None of the store pages showed a price; here are the links.', searched) === false);
check('...not for one store', storePricesWithoutCompare('How much is the PS5 Slim at Walmart?', 'Walmart: $499.99', searched) === false);
check('...not for a question that isn\'t about prices', storePricesWithoutCompare('Which is closer to me, the Walmart or the Target on 9 Mile Rd?', 'Walmart is 2 miles away; Target: $5 parking', searched) === false);
check('...not for an errand on a store site', storePricesWithoutCompare('On target.com, add the cheapest Bounty paper towels to the cart and go as far toward checkout as you can; compare with Walmart.', 'Target: $24.99 in the cart', searched) === false);
check('"Sam\'s Club and Costco" count as two stores', storePricesWithoutCompare('Is a TV cheaper at Costco or Sam\'s Club?', 'Costco: $499.99', searched) === true);

if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
console.log('all checks passed');
