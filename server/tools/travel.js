// Trips and deals: itineraries, day trips, the travel agent, deal search and price watches.
// Moved unchanged from tools.js's createToolList (2026-11-20, one area per file); ctx carries the helpers and imports
// these tools share (built in tools.js). Keep each tool's text as it is: its name, description and inputs are what
// the model sees (scripts/tool-list-test.mjs).
import { dayAfter } from '../localday.js';
import os from 'node:os';

import { targetNote } from '../watches.js';

export default function travelTools(ctx) {
  const { BOOKING_STEP, RETURN_TIMES, TRAVEL_COMMANDS, addWatch, agent, asksForSiteControls, buildArgs, cheapestOf, comparePrices, dealKey, drive, driverAge, fn, groceryStoreNote, hotelPlaces, loadWatches, memo, path, readWeb, removeWatch, runDealSearch, runTravelAgent, sizesFrom, travelAgentExe, truncateMiddle, wantsBookingStep, webSearch } = ctx;
  return {
    itinerary: {
      schema: fn('itinerary', 'A day-by-day trip plan built from the flight times: car pick-up, ONE hotel check-in on arrival day and ONE check-out on the last day, the car returned and you at the airport 2 hours before the flight home, and each sight placed on a day with real drive times, all in time order. Use it FIRST for any trip itinerary, then add meals, hours and details around it without changing its order or fixed times.', {
        arrive: { type: 'string', description: 'When the flight lands: "YYYY-MM-DD h:mm AM/PM", e.g. "2027-03-12 1:15 PM"' },
        depart: { type: 'string', description: 'When the flight home leaves: "YYYY-MM-DD h:mm AM/PM"' },
        sights: { type: 'string', description: 'Places to fit in, separated by ";", each optionally with hours there: "Red Rocks Amphitheatre (2); Denver Art Museum (3)"' },
        city: { type: 'string', description: 'Where the user stays, e.g. "Denver, CO" (for drive times)' },
        airport: { type: 'string', description: 'The airport, e.g. "Denver International Airport" (for the drive back)' },
        car: { type: 'boolean', description: 'Rental car (default true); false for transit or rides' },
      }, ['arrive', 'depart']),
      async run(args) {
        const { itinerary, route } = await import('../directions.js'); // here, not at the top: it belongs to this tool
        const sights = String(args.sights || '').split(';').map((s) => s.trim()).filter(Boolean).map((s) => { const m = s.match(/^(.*?)\s*\((\d+(?:\.\d+)?)\s*h?\)\s*$/); return m ? { name: m[1], hours: Number(m[2]) } : { name: s }; });
        return itinerary({ ...args, sights }, route);
      },
    },

    day_trip: {
      schema: fn('day_trip', 'A one-day trip planned in code: the drive there, sights and a lunch spot that are open at their planned times that day, each with its hours and its own link, in time order, and the drive home. Use it FIRST for any day trip, "a day in <city>" or "things to do on <day>" plan, then answer from it (copy its times, hours and links).', {
        to: { type: 'string', description: 'The city or town to visit, e.g. "New Orleans, LA"' },
        from: { type: 'string', description: 'Where the user starts (home city from memory if they don\'t say), e.g. "Springfield, TN"; leave out for a day in the city they are in' },
        date: { type: 'string', description: '"YYYY-MM-DD", or a weekday like "Saturday" (the next one)' },
        stops: { type: 'number', description: 'How many places to visit, not counting lunch (default 3)' },
        lunch: { type: 'boolean', description: 'Add a lunch spot (default true)' },
        start: { type: 'string', description: 'When to leave, e.g. "8:00 AM" (default)' },
        interests: { type: 'string', description: 'What they like, e.g. "museums, jazz, history" (optional)' },
      }, ['to']),
      async run(args) {
        const { dayTrip } = await import('../daytrip.js'); // here, not at the top: it belongs to this tool
        return dayTrip(args);
      },
    },

    // The user's own travel tool (travelagent.js), offered only while it's installed.
    travel_agent: {
      schema: fn('travel_agent', 'The user\'s own travel deal tool: checks many booking sites with true totals. Slower than deal_search (1-7 minutes) but thorough; use it to plan a trip or find the cheapest option for sure. command: plan (whole trip: dates, flight, hotel, car), flight, car (rental car), stay (hotel, plus car if car=true, when the flight is booked), deals (where to stay), trip (cheapest flight + hotel).', {
        command: { type: 'string', enum: TRAVEL_COMMANDS },
        from: { type: 'string', description: 'Home/departure airport code, e.g. CMH (plan, flight, trip); for flight/trip several, comma-separated (BNA,MEM), are scanned together and ranked' },
        to: { type: 'string', description: 'Destination: city or "anywhere" (plan), airport code (flight, trip; several comma-separated, e.g. SFO,OAK,SJC, are scanned together, 2 at a time, and ranked: one call instead of one per airport), rental car pick-up airport (car), or city (stay, deals)' },
        depart: { type: 'string', description: 'Departure, pick-up or check-in date' },
        return: { type: 'string', description: 'Return, drop-off or check-out date' },
        flight_lands: { type: 'string', description: 'car/stay: when the user\'s flight lands, e.g. 4:20 PM (the car is priced from 1 hour later)' },
        flight_leaves: { type: 'string', description: 'car/stay: when the user\'s flight home takes off, e.g. 8:40 AM (the car is returned 2 hours before)' },
        pickup_time: { type: 'string', description: 'car/stay: exact car pick-up time, only if the user gave one instead of flight times' },
        dropoff_time: { type: 'string', description: 'car/stay: exact car return time, only if the user gave one instead of flight times' },
        travelers: { type: 'number', description: 'Number of travelers/guests' },
        month: { type: 'string', description: 'plan/trip/flight without fixed dates: YYYY-MM (finds the cheapest dates in that month)' },
        nights: { type: 'string', description: 'With month: trip length in nights, e.g. 3 or 2-4. deals: nights when only a check-in date is given' },
        flex_days: { type: 'number', description: 'flight/trip: also try dates up to N days earlier or later' },
        weekends: { type: 'boolean', description: 'flight/trip: weekend trips only (leave Thu/Fri, back Sun/Mon)' },
        max_price: { type: 'number', description: 'flight: highest fare to show' },
        budget: { type: 'number', description: 'trip: highest total for flight + hotel' },
        car: { type: 'boolean', description: 'stay: also price a rental car' },
        nonstop: { type: 'boolean', description: 'flight/trip: nonstop only' },
        quick: { type: 'boolean', description: 'plan: faster, fewer checks' },
      }, ['command']),
      available: () => !!travelAgentExe(),
      async run(fields, ctx) {
        let command = String(fields.command || '');
        const { inferRegionDestination, repairTravelFields } = await import('../travelagent.js');
        if (['flight', 'trip'].includes(command) && !String(fields.to || '').trim()) {
          const inferred = inferRegionDestination(agent.currentRequest?.() || '');
          if (inferred) fields = { ...fields, to: inferred };
        }
        fields = repairTravelFields(command, fields);
        if (command === 'trip' && (!fields.to || /^any(where)?$/i.test(String(fields.to).trim()))) command = 'plan'; // see buildArgs
        // The travel agent's "anywhere" plan took 30 minutes even in quick mode (past this tool's
        // 15-minute limit) and paired a Fort Lauderdale trip with a Springfield hotel: don't run it.
        if (command === 'plan' && (!fields.to || /^any(where)?$/i.test(String(fields.to).trim()))) {
          return 'Not run: the travel agent\'s "anywhere" search takes 30+ minutes. Instead run deal_search once: kind "trip" (flight + hotel totals for the cheapest places, ranked) or kind "anywhere" (flights only), with from (the home airport), travelers, and either month and nights or depart and return. Answer with the 3 cheapest, giving the dates used.';
        }
        // Several airports or months in one call: each pair×month combination scanned (at most 2 at a time, max 6), then ranked.
        if (['flight', 'trip'].includes(command)) {
          const { places, runAll, sweepSummary, keepForFactCheck } = await import('../dealsweep.js');
          const froms = places(fields.from), tos = places(fields.to);
          const months = String(fields.month || '').split(',').map((s) => s.trim()).filter((s) => /^\d{4}-\d\d$/.test(s));
          if (froms.length > 1 || tos.length > 1 || months.length > 1) {
            const routePairs = froms.flatMap((from) => tos.map((to) => ({ from, to })));
            const targetMonths = months.length ? months : [fields.month].filter(Boolean);
            let combos = [];
            if (targetMonths.length > 1) {
              const perMonth = Math.max(1, Math.floor(6 / targetMonths.length));
              for (const month of targetMonths) {
                for (const p of routePairs.slice(0, perMonth)) combos.push({ ...fields, command, from: p.from, to: p.to, month });
              }
              for (let i = perMonth; combos.length < 6 && i < routePairs.length; i++) {
                for (const month of targetMonths) {
                  if (combos.length >= 6) break;
                  combos.push({ ...fields, command, from: routePairs[i].from, to: routePairs[i].to, month });
                }
              }
              combos = combos.slice(0, 6);
            } else {
              combos = routePairs.map((p) => ({ ...fields, command, from: p.from, to: p.to })).slice(0, 6);
            }
            // 6 minutes per airport/month scan (a single scan usually takes 1-3): a stuck one is stopped and skipped.
            const runs = await runAll(combos, (one, stop) => this.run(one, { ...ctx, signal: ctx?.signal ? AbortSignal.any([ctx.signal, stop]) : stop }), { freeMem: os.freemem(), each: 6 * 60000, total: 9 * 60000 });
            keepForFactCheck(agent, 'travel_agent', runs);
            return sweepSummary(runs);
          }
        }
        const args = buildArgs(command, command === 'plan' && !fields.to ? { ...fields, to: 'anywhere' } : fields);
        // The same search again within 15 minutes returns the last result: an overnight deal hunt ran
        // an identical 1.5-minute search twice in a row, driving several browsers for nothing.
        const runs = (memo().travel ||= new Map());
        const key = JSON.stringify([command, args]);
        const prev = runs.get(key);
        if (prev && Date.now() - prev.at < 15 * 60000) {
          const ago = Math.max(1, Math.round((Date.now() - prev.at) / 60000));
          return `(You already ran this exact search ${ago} minute${ago > 1 ? 's' : ''} ago; prices rarely change that fast, so here is that result again. To re-check prices later, use wait first${agent.workBudget > 0 ? '' : ' (with a work budget)'}, or change the search: dates, times or command.)\n${prev.text}`;
        }
        const { code, out, version } = await runTravelAgent(command, args, { signal: ctx.signal, onOutput: ctx.onOutput });
        const text = truncateMiddle(out || '(no output)', 9000);
        if (code !== 0 && code !== 3) throw new Error(`travel agent ${version} ${command} exited with code ${code}:\n${text}`);
        // Its booking links are on a page it writes; the answer needs that page, not "(link)".
        const linksPage = (text.match(/Booking links, clickable:\s*(\S+\.html)/i) || [])[1];
        let extra = linksPage ? `\n\nBooking links for the user: ${linksPage} (give this path in the answer; the hotels' booking links are on that page, and copy any URL above exactly).` : '';
        // The travel agent can't take the driver's age, so its car prices leave out young-driver fees:
        // for a 23-year-old it called a Payless car "$183 all-in". When the driver is under 25 (from
        // the request or memory), the age-aware search runs too and its result is added here.
        const age = driverAge(`${agent.currentRequest()}\n${agent.taskContext?.memory || ''}`);
        const pick = text.match(/Rental car at ([A-Z]{3})[^\n]*\n[\s\S]*?Pick up \w+ (\w+ \d+) (\d+(?::\d\d)?\s*[ap]m), return \w+ (\w+ \d+) (\d+(?::\d\d)?\s*[ap]m)/i);
        if (age && age < 25 && pick) {
          const year = String(fields.depart || fields.dates || '').match(/\d{4}/)?.[0] || new Date().getFullYear();
          // "Jan 23" + "5pm" -> "2027-01-23 17:00"
          const when = (d, t) => {
            const mo = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(d.slice(0, 3).toLowerCase());
            const tm = t.match(/(\d+)(?::(\d\d))?\s*([ap])/i);
            if (mo < 0 || !tm) return null;
            const h = (Number(tm[1]) % 12) + (/p/i.test(tm[3]) ? 12 : 0);
            return `${year}-${String(mo + 1).padStart(2, '0')}-${String(d.match(/\d+/)[0]).padStart(2, '0')} ${String(h).padStart(2, '0')}:${tm[2] || '00'}`;
          };
          const [pickup, dropoff] = [when(pick[2], pick[3]), when(pick[4], pick[5])];
          if (pickup && dropoff) {
            const carArgs = { where: pick[1], pickup, dropoff, driver_age: age };
            const young = await runDealSearch(agent.browser, 'car', carArgs).catch((e) => `(failed: ${e.message})`);
            // The agent asking deal_search for the same car again gets this at once: l9-young-booked
            // re-ran it right after (a minute) and went over its time (2026-10-29).
            if (!young.startsWith('(failed')) (memo().deals ||= new Map()).set(dealKey({ kind: 'car', ...carArgs }), young);
            extra += `\n\nThe driver is ${age}: the travel agent's car prices above leave out the young-driver fee (it can't take an age). Fee-aware prices for the same rental, from deal_search with driver_age ${age}; use these for the car:\n${young}`;
          }
        }
        runs.set(key, { at: Date.now(), text: `travel agent ${version} ${command}:\n${text}${extra}` });
        return `travel agent ${version} ${command}:\n${text}${extra}`;
      },
    },

    deal_search: {
      schema: fn('deal_search', 'Find car rental, flight, hotel, grocery, gas, store prices, eBay sold comps or Craigslist/eBay Buy-It-Now listings fast (product: one item\'s current price at each big store; comps: recent eBay sold listings with conservative P25 comp, median, shipping avg and sell-through pace; listing: live Craigslist and/or eBay newly-listed Buy-It-Now items, cheapest first with junk/parts filtered). Use this before browsing travel or store sites yourself.', {
        kind: { type: 'string', enum: ['car', 'flight', 'anywhere', 'trip', 'hotel', 'rental', 'stay', 'grocery', 'product', 'size', 'gas', 'comps', 'listing'], description: 'car, flight, anywhere ("where can I go cheaply": about 40 places from the home airport with their cheapest dates, in one search), trip (flight + hotel totals for the cheapest places, or the ones in to, ranked), hotel, rental, stay, grocery, product, size, gas, comps (eBay Sold/Completed comps + sell-through pace), or listing (Craigslist and/or eBay newly-listed Buy-It-Now scanner for underpriced flips)' },
        zip: { type: 'string', description: 'Grocery or gas: the 5-digit ZIP code' },
        stores: { type: 'string', description: 'Product: stores to check, comma-separated (walmart, target, bestbuy, amazon, costco, homedepot, lowes); default the first four. Grocery: the store whose weekly ad the user asked for (aldi)' },
        query: { type: 'string', description: 'Product/comps/listing: the item, as specific as the user said it ("Sony WH-1000XM5"). Grocery: one item ("chicken", "eggs")' },
        source: { type: 'string', enum: ['craigslist', 'ebay_bin', 'both', 'ebay_typo', 'shopgoodwill', 'mercari', 'fb_marketplace', 'all'], description: 'Listing: marketplace(s) to scan (or comma-separated / "all")' },
        city: { type: 'string', description: 'Listing (craigslist): local city or Craigslist area (e.g. "denver", "boise", "austin")' },
        condition: { type: 'string', enum: ['new', 'open_box', 'used', 'refurbished'], description: 'Comps or listing (eBay): optional item condition filter' },
        where: { type: 'string', description: 'Car: pick-up airport code (ABQ) or city. Hotel: city or area; several, comma-separated, to compare them' },
        pickup: { type: 'string', description: 'Car: pick-up as "YYYY-MM-DD HH:MM", 24-hour (5 PM = 17:00)' },
        dropoff: { type: 'string', description: 'Car: drop-off as "YYYY-MM-DD HH:MM", 24-hour (6 AM = 06:00)' },
        driver_age: { type: 'number', description: 'Car: the driver\'s age, if known (from the request or memory)' },
        from: { type: 'string', description: 'Flight: origin airport code or city; several, comma-separated ("BNA,MEM,MSY"), to compare them in one call. Anywhere or trip: up to 3, home first' },
        to: { type: 'string', description: 'Flight: destination airport code or city; several, comma-separated ("SFO,OAK,SJC")' },
        depart: { type: 'string', description: 'Flight: departure date YYYY-MM-DD, or a range "YYYY-MM-DD..YYYY-MM-DD" with nights to find the cheapest dates (every day in the range compared at once, up to about 6 months)' },
        return: { type: 'string', description: 'Flight: return date YYYY-MM-DD (leave out for one way)' },
        month: { type: 'string', description: 'Anywhere or trip: the month to travel, "March" or "2027-03" (within 6 months), with nights; leave out for any time. For exact dates give depart and return' },
        car: { type: 'boolean', description: 'Trip: true to add a rental car to each total (give driver_age if under 25)' },
        carry_on: { type: 'boolean', description: 'Trip: true when each traveler brings a carry-on; the cheapest airlines charge extra for it, so the order can change' },
        gas_price: { type: 'number', description: 'Trip with several home airports: dollars a gallon, for the drive to the farther ones' },
        mpg: { type: 'number', description: 'Trip with several home airports: the user\'s car\'s miles per gallon' },
        leave_on: { type: 'string', description: 'Flight with a date range: only these departure weekdays, "Thu, Fri"' },
        travelers: { type: 'number', description: 'Flight, anywhere or trip: number of travelers (default 1); each result then shows the total for everyone' },
        checkin: { type: 'string', description: 'Hotel: check-in date YYYY-MM-DD, or a range "YYYY-MM-DD..YYYY-MM-DD" with nights' },
        nights: { type: 'number', description: 'With a date range: the trip length (flight) or nights to stay (hotel)' },
        every_days: { type: 'number', description: 'With a date range: check every Nth day (default every day, thinned to 8 searches)' },
        checkout: { type: 'string', description: 'Hotel: check-out date YYYY-MM-DD' },
        adults: { type: 'number', description: 'Hotel or rental: number of adults (default 2)' },
        max_price: { type: 'number', description: 'Anywhere, trip (fare per person), rental or listing: highest price to show' },
        min_rating: { type: 'number', description: 'Hotel: only stays rated at least this on Booking.com\'s 10-point scale (7 = good, 8 = very good); use 7 when the user wants good reviews' },
        gender: { type: 'string', description: 'Size: women or men (it changes what width D means: women\'s D is wide, men\'s D is regular)' },
        sizes: { type: 'string', description: 'Size: the sizes to accept, comma-separated ("7,7.5")' },
        width: { type: 'string', enum: ['wide', 'regular'], description: 'Size: wide or regular; leave out for any width' },
        exclude: { type: 'string', description: 'Size: model names to skip, comma-separated ("lone peak,olympus" for no trail shoes)' },
      }, ['kind']),
      async run(args) {
        // Other words for the same thing: "sold" prices, "resale" listings, a "store" price.
        const alias = { sold: 'comps', sold_comps: 'comps', comp: 'comps', resale: 'listing', listings: 'listing', used: 'listing', store: 'product', stores: 'product', price: 'product', prices: 'product', groceries: 'grocery', flights: 'flight', hotels: 'hotel', cars: 'car' }[String(args?.kind || '').toLowerCase()];
        if (alias) args = { ...args, kind: alias };
        // "Flights to anywhere" is the Explore page's question (tripfinder.js), whichever kind was named.
        if (/^flight$/i.test(args?.kind || '') && /^\W*(any|anywhere|everywhere)\W*$/i.test(String(args.to || ''))) args = { ...args, kind: 'anywhere' };
        // Flights with a month or a trip length and no destination: the same question (an agent's first try, 2026-12-23).
        if (/^flight$/i.test(args?.kind || '') && args.from && !args.to && (args.month || args.nights)) args = { ...args, kind: 'anywhere' };
        if (/^(anywhere|trip)$/i.test(args?.kind || '')) {
          const { wantsHotelToo, peopleIn } = await import('../tripfinder.js'), asked = agent.currentRequest?.() || '', people = peopleIn(asked);
          args = { ...args, kind: String(args.kind).toLowerCase(), ...(people && !args.travelers && !args.adults ? { travelers: people } : {}) };
          if (args.kind === 'anywhere' && wantsHotelToo(asked) && (args.nights || (args.depart && args.return))) args.kind = 'trip';
        }
        if (String(args?.kind || '').toLowerCase() === 'flight') {
          const { expandTravelDestination } = await import('../travelagent.js');
          args = { ...args };
          if (args.to) args.to = expandTravelDestination(args.to);
          const ym = String(args.depart || '').trim().match(/^(\d{4})-(\d{2})$/);
          if (ym) {
            args.depart = `${ym[1]}-${ym[2]}-05..${ym[1]}-${ym[2]}-26`;
            args.nights = Number(args.nights) || 3;
            if (!args.return || /^\d{4}-\d{2}$/.test(String(args.return).trim())) delete args.return;
          }
        }
        // The same search again in one task gets the same results at once: l7-car-young re-ran its
        // identical car search (a minute) to re-check it after a review (2026-10-23).
        // Several places or a date range in one call: each combination searched, then ranked (dealsweep.js).
        const { expandDealSweep, runAll, sweepSummary, keepForFactCheck } = await import('../dealsweep.js');
        // A date range with a trip length: Google's calendar has every day's price at once (tripfinder.js).
        const span = String(args.depart || '').match(/^(\d{4}-\d\d-\d\d)\s*\.\.\s*(\d{4}-\d\d-\d\d)$/);
        if (String(args.kind).toLowerCase() === 'flight' && span && Number(args.nights) > 0 && args.from && args.to) {
          const { cheapestDates, leaveDays } = await import('../tripfinder.js'); // here, not at the top: it belongs to this tool
          const { places } = await import('../dealsweep.js');
          const dates = await cheapestDates(agent.browser, { from: places(args.from), to: places(args.to), start: span[1], end: span[2], nights: Number(args.nights), leave: leaveDays(args.leave_on), travelers: args.travelers }, { flight: (a) => runDealSearch(agent.browser, 'flight', a) });
          if (dates) return dates;
        }
        const sweep = expandDealSweep(args);
        const few = span && sweep ? `Google's price calendar could not be read, so only the ${new Set(sweep.map((x) => x.depart)).size} departure days below were checked: another day may be cheaper.\n` : '';
        if (sweep) {
          const runs = await runAll(sweep, (one) => this.run(one), { freeMem: os.freemem(), each: 4 * 60000, total: 6 * 60000 }); // a stuck search is skipped
          keepForFactCheck(agent, 'deal_search', runs);
          return few + sweepSummary(runs);
        }
        const key = dealKey(args);
        const done = (memo().deals ||= new Map());
        if (done.has(key)) return `(You already ran this exact search in this task; the same results are below. Answer from them, or change the dates, place or item if you need different results.)\n${done.get(key)}`;
        const out = await this.search(args);
        if (typeof out === 'string' && out.length > 80) done.set(key, out);
        return out;
      },
      async search(args) {
        if (args.kind === 'car' && Number(args.driver_age) > 0 && Number(args.driver_age) < 25) memo().youngCar = true;
        // Exact size and width in stock, from stores' own stock data (sizescan.js).
        // Airbnb stays (stays.js).
        if (args.kind === 'rental') {
          const { rentalDeals } = await import('../stays.js'); // here, not at the top: it belongs to this tool
          return rentalDeals(agent.browser, args);
        }
        if (args.kind === 'anywhere' || args.kind === 'trip') {
          const { anywhereDeals, tripDeals, carFor } = await import('../tripfinder.js'); // here, not at the top: it belongs to this tool
          if (args.kind === 'anywhere') return anywhereDeals(agent.browser, args);
          const { places } = await import('../dealsweep.js');
          return tripDeals(agent.browser, args, { places, hotel: (a) => runDealSearch(agent.browser, 'hotel', a), flight: (a) => runDealSearch(agent.browser, 'flight', a), route: (await import('../directions.js')).route, car: args.car ? async (r) => carFor(await runDealSearch(agent.browser, 'car', { where: r.to, pickup: `${r.depart} 12:00`, dropoff: `${r.return} 12:00`, driver_age: args.driver_age }), { young: Number(args.driver_age) > 0 && Number(args.driver_age) < 25, days: Math.max(1, Math.round((new Date(r.return) - new Date(r.depart)) / 86400000)) }) : null });
        }
        // Hotels and Airbnb together, with one verdict on the whole stay (stays.js).
        if (args.kind === 'stay') {
          const { stayDeals } = await import('../stays.js'); // here, not at the top: it belongs to this tool
          return stayDeals(args, (kind, a) => this.search({ ...a, kind }));
        }
        if (args.kind === 'size') {
          if (!String(args.sizes || '').trim()) args = { ...args, sizes: sizesFrom(agent.currentRequest()) };
          if (!String(args.query || '').trim() || !String(args.sizes || '').trim()) throw new Error('size needs query (brand or model, "hoka clifton") and sizes ("7,7.5").');
          const { sizeScan, formatSizeScan } = await import('../sizescan.js'); // here, not at the top: it belongs to this tool
          const scan = await sizeScan({ query: args.query, gender: args.gender, sizes: String(args.sizes).split(/[,\s]+/), width: args.width, exclude: args.exclude, search: (q) => webSearch(q, agent.browser) });
          return formatSizeScan(scan, { query: args.query, gender: args.gender, sizes: String(args.sizes).split(/[,\s]+/), width: args.width });
        }
        // Gas stations near a place, cheapest first (gas.js).
        if (args.kind === 'gas') {
          const { gasPrices } = await import('../gas.js'); // here, not at the top: it belongs to this tool
          const fuel = String(args.query || '').trim();
          return gasPrices({ where: args.zip || args.where, fuel: /^(regular|midgrade|mid|plus|premium|diesel)$/i.test(fuel) ? fuel : 'regular' }, { read: (url) => readWeb(url), search: (q) => webSearch(q, agent.browser), render: async (url) => {
            await agent.browser.open(url);
            const page = await agent.browser.getPage();
            // A station's report time ("2 Hours Ago"), not just a price: the page's frame shows the state's
            // average price before the list comes.
            await page.waitForFunction(() => /\b(Minutes?|Hours?|Days?) Ago\b/i.test(document.body?.innerText || ''), null, { timeout: 8000 }).catch(() => {});
            return `URL: ${url}\n${await page.evaluate(() => document.body.innerText)}`;
          } });
        }
        if (args.kind === 'comps') {
          if (!String(args.query || '').trim()) throw new Error('comps needs query: the item to check eBay sold comps for.');
          const { soldComps } = await import('../resale.js'); // here, not at the top: it belongs to this tool
          return soldComps(agent.browser, { query: args.query, condition: args.condition });
        }
        if (args.kind === 'listing') {
          if (!String(args.query || '').trim()) throw new Error('listing needs query: the item to scan Craigslist / eBay BIN for.');
          const { searchListings } = await import('../resale.js'); // here, not at the top: it belongs to this tool
          return searchListings(agent.browser, { query: args.query, source: args.source || 'both', city: args.city || args.where || '', max_price: args.max_price, condition: args.condition });
        }
        if (args.kind === 'product') {
          if (!String(args.query || '').trim()) throw new Error('product needs query: the item to price ("PS5 Slim disc").');
          // Asked to use each site's own search, the agent priced both stores here in one step and
          // never touched either site (browse-hard-7's paper towels, 2026-11-01).
          if (asksForSiteControls(agent.currentRequest?.() || '')) throw new Error('Not run: the user asked you to use each site\'s own search. Open each site with browser_open, type the item into its search box with browser_type, and read the price from its results or product page.');
          // Food is priced from this week's grocery ads (kind grocery), not store product pages: a
          // meal plan "under $40" priced rice, eggs and chicken one store page at a time, found few
          // prices, and ran out of time (l18-budget-dinners, 2026-10-22). See shopping.js isFood.
          // Food at stores the user named is priced on those stores' own pages: "the cheapest milk at
          // Walmart" got only other stores' weekly ads and a CSV of Winn-Dixie and Dollar General (goal-3).
          const { isFood, userNamedStores } = await import('../shopping.js'); // here, not at the top: it belongs to this tool
          const named = String(args.stores || '').split(',').map((s) => s.trim().toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
          // Only stores the user named count: stores the agent picked itself get the weekly-ad price (userNamedStores).
          if (isFood(args.query) && !userNamedStores(named, agent.currentRequest?.() || '').length) {
            const zip = String(args.zip || '').match(/\b\d{5}\b/)?.[0] || String(agent.currentRequest?.() || '').match(/\b\d{5}\b/)?.[0];
            if (!zip) return `"${args.query}" is food: price it with deal_search kind "grocery" (this week's weekly-ad prices at nearby stores) and the user's 5-digit ZIP, not kind "product".`;
            return `(Food is priced from this week's grocery ads near ${zip}, not store product pages: here is deal_search kind "grocery" for "${args.query}". Use kind "grocery" for other foods too.)\n${await runDealSearch(agent.browser, 'grocery', { zip, query: String(args.query).replace(/\b\d+(\.\d+)?\s*(lb|lbs|oz|ct|pack|pk|dozen|doz|gallon|gal)\b/gi, '').trim() })}`;
          }
          return comparePrices(agent.browser, String(args.query), { stores: named, request: agent.currentRequest?.() || '' });
        }
        // Hotels: every place asked for, each with its own list (hotelPlaces).
        if (args.kind === 'hotel') {
          const places = hotelPlaces(args.where, agent.currentRequest?.() || '');
          if (places.length > 1) {
            // Each place once per task (deals.js hotelsForPlaces), loaded here: it belongs to this tool.
            const { hotelsForPlaces } = await import('../deals.js');
            const parts = await hotelsForPlaces(places, args, (where) => runDealSearch(agent.browser, 'hotel', { ...args, where }), (memo().hotelPlaces ||= new Map()));
            return `Hotels searched in each place asked for (${places.join('; ')}). Answer with each place's own options; only say a place has no hotels if its list below says so.\n\n${parts.join('\n\n')}`;
          }
        }
        // A store the user named: its own ad only (groceries.js storeAds). Stores the agent picked itself don't narrow the search.
        const mine = args.kind === 'grocery' ? await (async () => {
          const { storesInQuestion } = await import('../groceries.js'), { userNamedStores } = await import('../shopping.js'), asked = agent.currentRequest?.() || '';
          return [...new Set([...userNamedStores(args.stores, asked), ...storesInQuestion(asked)])];
        })() : [];
        const out = await runDealSearch(agent.browser, args.kind, args.kind === 'grocery' ? { ...args, stores: mine } : args);
        if (args.kind === 'grocery') return mine.length ? out : out + groceryStoreNote(out, args.stores, args.query);
        // Asked to go on to a booking page, the flight table isn't the answer: act-p4's a-flight-booking-page
        // read it, offered "Would you like me to open the booking page?" and never opened Google Flights;
        // the table's own note says to answer with the link (2026-11-08).
        if (args.kind === 'flight' && wantsBookingStep(agent.currentRequest?.() || '')) return out.replace(RETURN_TIMES, BOOKING_STEP);
        return out;
      },
    },

    watch_price: {
      schema: fn('watch_price', 'Watch a car rental, flight, hotel, product or Craigslist/eBay Buy-It-Now listing search and alert the user when the cheapest price drops, a new underpriced listing appears, or a resale flip profit target is hit (checked automatically on schedule without you). action "add" with the same fields as deal_search (for product: query, optional stores; for listing: query, source [craigslist|ebay_bin|both], optional city, max_price, condition, every_hours down to 0.25; plus optional below = target buy price and optional resale_price + min_profit + platform/fee_percent/buy_tax_percent/sell_shipping for flip alerts); "list" to see watches; "remove" with id.', {
        action: { type: 'string', enum: ['add', 'list', 'remove'], description: 'add, list or remove' },
        kind: { type: 'string', enum: ['car', 'flight', 'anywhere', 'hotel', 'product', 'listing'], description: 'add: car, flight, anywhere (the cheapest place to fly from home: from, and month + nights or depart + return; use below for "tell me when I can fly somewhere for under $100"), hotel, product, or listing (Craigslist / eBay newly-listed BIN sniping)' },
        query: { type: 'string', description: 'add (product/listing): the exact item to watch ("Sony WH-1000XM5")' },
        stores: { type: 'string', description: 'add (product): comma-separated stores (walmart, target, bestbuy, amazon, costco, homedepot, lowes); default the first four' },
        source: { type: 'string', enum: ['craigslist', 'ebay_bin', 'both', 'ebay_typo', 'shopgoodwill', 'mercari', 'fb_marketplace', 'all'], description: 'add (listing): craigslist, ebay_bin, both, ebay_typo, shopgoodwill, mercari, fb_marketplace, or all' },
        city: { type: 'string', description: 'add (listing/craigslist): local city or Craigslist area (e.g. "denver", "boise")' },
        max_price: { type: 'number', description: 'add (listing): max listing price to scan' },
        condition: { type: 'string', enum: ['new', 'open_box', 'used', 'refurbished'], description: 'add (listing/eBay): optional item condition' },
        where: { type: 'string', description: 'add: as in deal_search' },
        pickup: { type: 'string', description: 'add (car): "YYYY-MM-DD HH:MM"' },
        dropoff: { type: 'string', description: 'add (car): "YYYY-MM-DD HH:MM"' },
        driver_age: { type: 'number', description: 'add (car): driver age' },
        from: { type: 'string', description: 'add (flight): origin' },
        to: { type: 'string', description: 'add (flight): destination' },
        month: { type: 'string', description: 'add (anywhere): "March" or "2027-03"; leave out for any time' },
        nights: { type: 'number', description: 'add (anywhere): trip length' },
        depart: { type: 'string', description: 'add (flight): YYYY-MM-DD' },
        return: { type: 'string', description: 'add (flight): YYYY-MM-DD' },
        checkin: { type: 'string', description: 'add (hotel): YYYY-MM-DD' },
        checkout: { type: 'string', description: 'add (hotel): YYYY-MM-DD' },
        adults: { type: 'number', description: 'add (hotel): adults' },
        below: { type: 'number', description: 'add: also alert when the cheapest total is at or below this price' },
        resale_price: { type: 'number', description: 'add (product/listing flip alert): expected resale price to compute live net profit' },
        min_profit: { type: 'number', description: 'add (product/listing flip alert): minimum net profit in dollars to trigger a Flip alert' },
        platform: { type: 'string', description: 'add (product/listing flip alert): resale platform preset (ebay, mercari, poshmark, facebook_shipped, stockx, local)' },
        fee_percent: { type: 'number', description: 'add (product/listing flip alert): custom selling fee percent' },
        fixed_fee: { type: 'number', description: 'add (product/listing flip alert): custom fixed selling fee in dollars' },
        buy_tax_percent: { type: 'number', description: 'add (product/listing flip alert): sales tax percent paid when buying' },
        buy_shipping: { type: 'number', description: 'add (product/listing flip alert): inbound shipping cost when buying' },
        sell_shipping: { type: 'number', description: 'add (product/listing flip alert): outbound shipping/packing cost when selling' },
        every_hours: { type: 'number', description: 'add: how often to check (default 12; listing snipes default 0.5 and allow down to 0.25 = 15 min)' },
        auto_comps: { type: 'boolean', description: 'add (flip): weekly refresh eBay sold P25 comps automatically' },
        expires_days: { type: 'number', description: 'add: auto-stop watch after N days (e.g. 30 for post-purchase window)' },
        id: { type: 'string', description: 'remove: the watch id' },
      }, ['action']),
      async run(args) {
        const action = String(args.action || '').toLowerCase();
        if (action === 'list') {
          const mine = loadWatches();
          return mine.length ? mine.map((w) => `- ${w.id}: ${w.title}; cheapest so far ${w.best ? `$${w.best.price}` : 'unknown'}; checked every ${w.everyHours} h${w.below ? `; target $${w.below}` : ''}${w.flip ? `; flip resale $${w.flip.sell_price}, min profit $${w.flip.min_profit}${w.flip.platform ? ` (${w.flip.platform})` : ''}` : ''}`).join('\n') : 'No price watches.';
        }
        if (action === 'remove') return removeWatch(String(args.id || '')) ? `Stopped watch ${args.id}.` : `No watch with id ${args.id}.`;
        if (action !== 'add') throw new Error('action must be add, list or remove.');
        const {
          action: _a, below, every_hours: everyHours, auto_comps: autoComps, expires_days: expiresDays, id: _i,
          resale_price: resalePrice, min_profit: minProfit, platform, fee_percent: feePercent, fixed_fee: fixedFee,
          buy_tax_percent: buyTaxPercent, buy_shipping: buyShipping, sell_shipping: sellShipping,
          ...search
        } = args;
        const expiresAt = Number(expiresDays) > 0 ? dayAfter(Date.now(), Number(expiresDays)) : '';
        const kind = String(search.kind || '').toLowerCase();
        const flip = Number(resalePrice) > 0 // a filler 0 or "" means no flip target, not a $0 resale
          ? { sell_price: resalePrice, min_profit: minProfit, platform, fee_percent: feePercent, fixed_fee: fixedFee, buy_tax_percent: buyTaxPercent, buy_shipping: buyShipping, sell_shipping: sellShipping }
          : null;
        if (kind === 'listing') {
          const query = String(search.query || '').trim();
          if (!query) throw new Error('listing watch needs query: the item to watch ("RTX 4070").');
          const listingArgs = {
            query,
            source: String(search.source || 'both').toLowerCase(),
            ...(search.city || search.where ? { city: String(search.city || search.where).trim() } : {}),
            ...(search.max_price ? { max_price: Number(search.max_price) } : {}),
            ...(search.condition ? { condition: String(search.condition) } : {}),
          };
          const { searchListings, parseListingResults } = await import('../resale.js');
          const table = await searchListings(agent.browser, listingArgs);
          const items = parseListingResults(table);
          const best = items[0] || null;
          const w = addWatch({ agentId: agent.id, kind: 'listing', args: listingArgs, everyHours, below, flip, best, seenUrls: items.map((it) => it.url), expiresAt, autoComps: !!autoComps });
          let flipNote = '';
          if (w.flip) {
            const { flipMetrics } = await import('../money.js');
            const m = best ? flipMetrics({ ...w.flip, buy_price: best.price }) : flipMetrics({ ...w.flip, buy_price: 0 });
            flipNote = ` Flip snipe target: >= $${w.flip.min_profit.toFixed(2)} net profit at $${w.flip.sell_price.toFixed(2)} resale (max pre-tax buy $${m.maxBuyPreTax.toFixed(2)}).`;
          }
          return `Sniping ${w.title} (id ${w.id}), checked every ${w.everyHours} hours (${items.length} existing listings baselined). Cheapest now: ${best ? best.line : 'none found'}.${targetNote(best, w.below)}${flipNote} New qualifying listings push-alert immediately.`;
        }
        if (kind === 'product') {
          const query = String(search.query || '').trim();
          if (!query) throw new Error('product watch needs query: the item to watch ("Sony WH-1000XM5").');
          const stores = String(search.stores || '').split(',').map((s) => s.trim().toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
          const { cheapestProductOf } = await import('../watches.js');
          const { recordPrice } = await import('../pricehistory.js');
          const table = await comparePrices(agent.browser, query, { stores });
          const best = cheapestProductOf(table);
          if (best) recordPrice(`product ${query.toLowerCase()}`, best.price, best.store || 'store');
          const w = addWatch({ agentId: agent.id, kind: 'product', args: { query, ...(stores.length ? { stores } : {}) }, everyHours, below, flip, best, expiresAt, autoComps: !!autoComps });
          let flipNote = '';
          if (w.flip) {
            const { flipMetrics } = await import('../money.js');
            const m = best ? flipMetrics({ ...w.flip, buy_price: best.price }) : flipMetrics({ ...w.flip, buy_price: 0 });
            flipNote = best
              ? ` Flip target: >= $${w.flip.min_profit.toFixed(2)} net profit at $${w.flip.sell_price.toFixed(2)} resale (now $${m.netProfit.toFixed(2)} net, max pre-tax buy $${m.maxBuyPreTax.toFixed(2)}).`
              : ` Flip target: >= $${w.flip.min_profit.toFixed(2)} net profit at $${w.flip.sell_price.toFixed(2)} resale (max pre-tax buy $${m.maxBuyPreTax.toFixed(2)}).`;
          }
          return `Watching ${w.title} (id ${w.id}), checked every ${w.everyHours} hours. Cheapest now: ${best ? best.line : 'unknown'}.${targetNote(best, w.below)}${flipNote} The user gets a push alert here when it triggers.`;
        }
        const table = await runDealSearch(agent.browser, search.kind, search); // validates the fields and sets the baseline
        const best = cheapestOf(table);
        const w = addWatch({ agentId: agent.id, kind, args: search, everyHours, below, flip, best, expiresAt });
        return `Watching ${w.title} (id ${w.id}), checked every ${w.everyHours} hours until the date. Cheapest now: ${best ? best.line : 'unknown'}.${targetNote(best, w.below)} The user gets an alert here when it drops.`;
      },
    },
  };
}
