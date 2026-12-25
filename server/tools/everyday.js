// Everyday answers: weather, dates, money math, units, places and directions.
// Moved unchanged from tools.js's createToolList (2026-11-20, one area per file); ctx carries the helpers and imports
// these tools share (built in tools.js). Keep each tool's text as it is: its name, description and inputs are what
// the model sees (scripts/tool-list-test.mjs).
export default function everydayTools(ctx) {
  const { agent, convertUnits, dateMath, drive, findPlaces, fn, forecast, fs, moneyMath, path, resolve, withZip } = ctx;
  return {
    weather: {
      schema: fn('weather', 'Weather now and the daily forecast (high, low, conditions, chance of rain, wind) for a place, up to 16 days ahead. Not climate normals or typical weather in another month: research an authoritative climatology source for that.', {
        location: { type: 'string', description: 'City, e.g. "Columbus, OH" or "Paris, France" (the user\'s home city from memory if they don\'t say)' },
        days: { type: 'number', description: 'Days of forecast including today (default 3, max 16)' },
      }, ['location']),
      run: (args) => forecast({ ...args, request: agent.currentRequest?.() || '' }),
    },

    dates: {
      schema: fn('dates', 'Exact calendar math; use it instead of writing date code. Actions: add (date + amount days/weeks/months/years; negative goes back, e.g. 60 days before a lease ends), between (days and the full calendar months between two dates, e.g. months of PTO earned), occurrences (the next dates on a day of the month or a weekday after a date, optionally up to an end date, e.g. bill due dates or billing dates during a notice period), holidays (public holidays for a year and country, optionally after a date), time_in (the time now in a city and the hour difference from here; with time and date, converts a time here to that city exactly), free (free time between appointments: path = a calendar CSV in the workspace with date,start,end, or busy = lines "YYYY-MM-DD,HH:MM,HH:MM"; from/to = the hours to look in, minutes = how long a slot must be; use it for "when am I free" instead of reading the calendar yourself). Dates like 2026-10-16, "October 16, 2026" or today.', {
        action: { type: 'string', enum: ['add', 'between', 'occurrences', 'holidays', 'time_in', 'free'] },
        path: { type: 'string', description: 'free: a calendar file in the workspace (CSV with date, start and end columns)' },
        busy: { type: 'string', description: 'free: appointments, one per line: "2026-10-21,09:00,11:00"' },
        from: { type: 'string', description: 'free: earliest time, e.g. 09:00 (default 9 AM)' },
        to: { type: 'string', description: 'free: latest time, e.g. 17:00 (default 5 PM)' },
        minutes: { type: 'number', description: 'free: how long the slot must be, e.g. 90' },
        days: { type: 'string', description: 'free: dates to include even with nothing booked, e.g. "2026-10-22 2026-10-23"' },
        year: { type: 'number', description: 'holidays: the year (default this year)' },
        country: { type: 'string', description: 'holidays: 2-letter country code (default US)' },
        location: { type: 'string', description: 'time_in: a city, e.g. "Tokyo, Japan"' },
        time: { type: 'string', description: 'time_in: a time here to convert, e.g. "8 PM" (gives the exact time and day there; use it instead of adding hours yourself)' },
        date: { type: 'string', description: 'add: the starting date. time_in with time: the day here, e.g. "this Friday", "tomorrow" or 2026-10-23 (default today)' },
        amount: { type: 'number', description: 'add: how many units (negative to go back)' },
        unit: { type: 'string', enum: ['days', 'weeks', 'months', 'years'], description: 'add: the unit' },
        start: { type: 'string', description: 'between: first date' },
        end: { type: 'string', description: 'between: last date' },
        day_of_month: { type: 'number', description: 'occurrences: e.g. 15 for "due on the 15th", 1 for "billed on the 1st"' },
        weekday: { type: 'string', description: 'occurrences: e.g. Friday' },
        after: { type: 'string', description: 'occurrences: list dates after this one (usually today)' },
        until: { type: 'string', description: 'occurrences: optional last date to include' },
        count: { type: 'number', description: 'occurrences: how many (default 3)' },
      }, ['action']),
      // A time with no day ("8 PM") takes the day from the request ("this Friday"): an agent left it
      // out, the tool used today, and the answer landed on the wrong day.
      async run(args) {
        let note = '';
        if (args.action === 'free') {
          const { freeSlots } = await import('../datetools.js'); // here, not at the top: it belongs to this tool
          let busy = String(args.busy || '');
          if (args.path) busy += `\n${await fs.readFile(resolve(String(args.path)), 'utf8')}`;
          return freeSlots({ busy, from: args.from, to: args.to, minutes: args.minutes, days: args.days });
        }
        if (args.action === 'time_in' && args.time && !args.date) {
          const day = String(agent.currentRequest()).toLowerCase().match(/\b((?:this |next |coming )?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|tomorrow|\d{4}-\d{2}-\d{2})\b/);
          if (day) { args = { ...args, date: day[1] }; note = ` (day taken from the request: "${day[1]}")`; }
        }
        return `${await dateMath(args)}${note}`;
      },
    },

    money: {
      schema: fn('money', 'Exact money math; use it instead of computing in your head or writing code. Actions: amortize (exact monthly payoff ledger with interest/principal/balance and smaller final payment; amount, rate, extra_payment plus monthly_payment OR months/years; paginate rows with offset), loan (monthly payment, total interest, and with extra_payment the months and interest saved), savings (ending balance with monthly deposits, or with goal the monthly deposit needed), split (bill with tax and tip, per person), percent (percent change from one number to another), convert (currency at the current market rate), late_fee (what a late payment costs under a lease or bill\'s rules: amount, due_day, late_after_day, paid_day, fee, per_day, cap; use it instead of counting late days yourself), compare (2+ options priced different ways, e.g. gyms with sign-up and yearly fees, phone or insurance plans, hotels with resort fees, flights with bag fees: each one\'s true total over the same months or nights, cheapest first, with the cheapest, best rated and best value named; use it whenever you compare prices instead of adding them up yourself), share (divide whole items between people as evenly as possible, each item to exactly one person: chores by minutes, shared costs, gear by weight; use it instead of balancing by hand, and never split an item into parts), flip (resale/arbitrage net profit, ROI, platform fees and max buy price: buy_price, sell_price, optional platform [ebay|mercari|poshmark|facebook_shipped|stockx|local], fee_percent, fixed_fee, buy_tax_percent, buy_shipping, sell_shipping, min_profit).', {
        action: { type: 'string', enum: ['loan', 'amortize', 'savings', 'split', 'percent', 'convert', 'late_fee', 'compare', 'share', 'flip'] },
        items: { type: 'array', description: 'share: the items, each { name, amount } (minutes, dollars, pounds...)', items: { type: 'object' } },
        names: { type: 'array', description: 'share: the people\'s names (or give people, a count)', items: { type: 'string' } },
        records: {type:'array',items:{type:'object'},description:'compare sourced offers: {name,identity,quantity,period,price_basis:total|per_unit,price,currency,intro_months,regular_price,location,rating,rating_scale,reviews,sources:{field:{url,quote}}}. Missing fields stay missing; incompatible scopes stay separate.'},
        options: { type: 'array', description: 'compare: the options, each { name, price, per: once|day|night|week|month|year, fees: [{ name, amount, per }], rating, reviews, url }', items: { type: 'object' } },
        nights: { type: 'number', description: 'compare: nights (or days) for prices per night or per day' },
        due_day: { type: 'number', description: 'late_fee: the day of the month it is due (1 for "due on the 1st")' },
        late_after_day: { type: 'number', description: 'late_fee: fees start after this day ("received after the 5th" is 5)' },
        paid_day: { type: 'number', description: 'late_fee: the day of the month it is paid' },
        fee: { type: 'number', description: 'late_fee: the first late fee' },
        per_day: { type: 'number', description: 'late_fee: added for each additional day late' },
        cap: { type: 'number', description: 'late_fee: the most late fees can total in a month' },
        buy_price: { type: 'number', description: 'flip: purchase price before tax and shipping' },
        sell_price: { type: 'number', description: 'flip: expected resale price' },
        platform: { type: 'string', description: 'flip: resale platform fee preset (ebay, mercari, poshmark, facebook_shipped, stockx, local)' },
        fee_percent: { type: 'number', description: 'flip: custom selling fee percent (overrides platform preset)' },
        fixed_fee: { type: 'number', description: 'flip: custom fixed selling fee in dollars' },
        buy_tax_percent: { type: 'number', description: 'flip: sales tax percent paid when buying (default 0)' },
        buy_shipping: { type: 'number', description: 'flip: inbound shipping cost when buying (default 0)' },
        sell_shipping: { type: 'number', description: 'flip: outbound shipping/packing cost when selling (default 0)' },
        min_profit: { type: 'number', description: 'flip: minimum target net profit in dollars (returns PASS/SKIP and max pre-tax buy price)' },
        amount: { type: 'number', description: 'loan: price or amount borrowed; savings: starting balance; split: the bill before tax and tip; convert: the amount; late_fee: the rent or bill' },
        rate: { type: 'number', description: 'loan: APR in percent (6.9 for 6.9%); savings: yearly interest in percent' },
        years: { type: 'number', description: 'loan/savings: length in years (or use months)' },
        months: { type: 'number', description: 'loan/savings: length in months' },
        down_payment: { type: 'number', description: 'loan: money paid up front (subtracted from amount)' },
        extra_payment: { type: 'number', description: 'loan: extra paid each month' },
        monthly: { type: 'number', description: 'savings: deposit each month' },
        monthly_payment: {type:'number',description:'amortize: existing regular monthly payment; otherwise compute from months/years. extra_payment is added.'},
        offset: {type:'number',description:'amortize: zero-based row offset (default 0)'},
        limit: {type:'number',description:'amortize: rows to return (default 24, max 60)'},
        goal: { type: 'number', description: 'savings: target balance (returns the monthly deposit needed)' },
        people: { type: 'number', description: 'split/share: number of people' },
        tax_percent: { type: 'number', description: 'split: sales tax percent' },
        tip_percent: { type: 'number', description: 'split: tip percent' },
        tip_on_total: { type: 'boolean', description: 'split: tip on the bill with tax (default: on the pre-tax bill)' },
        from: { type: 'string', description: 'convert: currency code like USD; percent: the old number' },
        to: { type: 'string', description: 'convert: currency code like JPY; percent: the new number' },
      }, ['action']),
      run: (args) => moneyMath(args),
    },

    units: {
      schema: fn('units', 'Exact unit conversion: length, weight, volume, area, speed, data size, energy/calories and temperature, plus cooking cups/tablespoons to grams for a named ingredient (flour, sugar, butter, milk...). Cups to mL, liters or ounces is plain volume and needs no ingredient (3 cups = 709.8 mL); only volume to weight (cups to grams) needs one. Use it instead of converting from memory.', {
        action: {type:'string',enum:['convert','scale_recipe'],description:'Default convert. scale_recipe makes scaled ingredient quantities and a consolidated shopping list.'},
        servings_from: {type:'number',description:'scale_recipe: original servings'},
        servings_to: {type:'number',description:'scale_recipe: desired servings'},
        ingredients: {type:'array',items:{type:'object'},description:'scale_recipe: [{name,amount,unit}], amount numeric or fraction like 1 1/2. For salt to taste use {name,to_taste:true}. Do not pass oven temperatures or cooking times as ingredients.'},
        value: { type: 'number', description: 'convert: the amount' },
        from: { type: 'string', description: 'Unit, e.g. miles, lb, cups, tbsp, sq ft, mph, GB, kcal, F' },
        to: { type: 'string', description: 'Unit, e.g. km, kg, ml, grams, sq m, km/h, MB, kJ, C' },
        ingredient: { type: 'string', description: 'Cooking volume<->weight only: the ingredient, e.g. all-purpose flour' },
      }),
      run: (args) => convertUnits(args),
    },

    places: {
      schema: fn('places', 'Find nearby places (dentist, pharmacy, urgent care, mechanic, grocery, gym, vet, gas, laundromat, coffee, a chain by name like "Walgreens") in a city, nearest first, with address, phone, website and opening hours from OpenStreetMap. Use before browsing maps sites; it has no ratings, so use web_search for reviews.', {
        what: { type: 'string', description: 'The kind of place or a business name' },
        location: { type: 'string', description: 'City, with the ZIP code when known ("Springfield, TN 37172"): distances count from the ZIP\'s center. The user\'s home city from memory if they don\'t say.' },
        radius_miles: { type: 'number', description: 'Search radius (default 5, max 25)' },
        limit: { type: 'number', description: 'How many results (default 10)' },
      }, ['what', 'location']),
      // The ZIP from the request when the agent leaves it out (see withZip).
      run: (args) => findPlaces({ ...args, location: withZip(args.location, agent.currentRequest?.() || '') }),
    },

    directions: {
      schema: fn('directions', 'Driving distance and time between two places (city centers). Use it for drive-vs-fly costs (gas = miles / mpg x price per gallon), road trips and drive times in itineraries, instead of guessing distances.', {
        from: { type: 'string', description: 'Starting place, e.g. "Columbus, OH"' },
        to: { type: 'string', description: 'Destination, e.g. "Atlanta, GA"' },
        round_trip: { type: 'boolean', description: 'Also give the round-trip total' },
      }, ['from', 'to']),
      run: (args) => drive(args),
    },
  };
}
