// Exact unit conversion (lesson 1: the 9B got unit conversions wrong from memory, and lesson 8's
// metric recipe needed grams for cups). Cooking: cups of a known ingredient convert to grams by its
// density, since a cup of flour and a cup of sugar weigh different amounts.
const UNITS = {
  length: { m: 1, meter: 1, meters: 1, metre: 1, km: 1000, kilometer: 1000, kilometers: 1000, cm: 0.01, centimeter: 0.01, centimeters: 0.01, mm: 0.001, millimeter: 0.001, millimeters: 0.001, mi: 1609.344, mile: 1609.344, miles: 1609.344, yd: 0.9144, yard: 0.9144, yards: 0.9144, ft: 0.3048, foot: 0.3048, feet: 0.3048, in: 0.0254, inch: 0.0254, inches: 0.0254, nmi: 1852, 'nautical mile': 1852, 'nautical miles': 1852 },
  mass: { kg: 1, kilogram: 1, kilograms: 1, g: 0.001, gram: 0.001, grams: 0.001, mg: 1e-6, milligram: 1e-6, milligrams: 1e-6, lb: 0.45359237, lbs: 0.45359237, pound: 0.45359237, pounds: 0.45359237, oz: 0.028349523125, ounce: 0.028349523125, ounces: 0.028349523125, st: 6.35029318, stone: 6.35029318, ton: 907.18474, tons: 907.18474, tonne: 1000, tonnes: 1000 },
  volume: { l: 1, liter: 1, liters: 1, litre: 1, litres: 1, ml: 0.001, milliliter: 0.001, milliliters: 0.001, gal: 3.785411784, gallon: 3.785411784, gallons: 3.785411784, qt: 0.946352946, quart: 0.946352946, quarts: 0.946352946, pt: 0.473176473, pint: 0.473176473, pints: 0.473176473, cup: 0.2365882365, cups: 0.2365882365, 'fl oz': 0.0295735295625, 'fluid ounce': 0.0295735295625, 'fluid ounces': 0.0295735295625, tbsp: 0.01478676478125, tablespoon: 0.01478676478125, tablespoons: 0.01478676478125, tsp: 0.00492892159375, teaspoon: 0.00492892159375, teaspoons: 0.00492892159375, 'imperial gallon': 4.54609, 'imperial gallons': 4.54609 },
  area: { 'sq m': 1, m2: 1, 'square meter': 1, 'square meters': 1, 'sq ft': 0.09290304, ft2: 0.09290304, 'square foot': 0.09290304, 'square feet': 0.09290304, 'sq miles': 2589988.110336, acre: 4046.8564224, acres: 4046.8564224, hectare: 10000, hectares: 10000, ha: 10000, 'sq mi': 2589988.110336, 'square mile': 2589988.110336, 'square miles': 2589988.110336, 'sq km': 1e6, km2: 1e6 },
  speed: { 'm/s': 1, mph: 0.44704, 'km/h': 1 / 3.6, kph: 1 / 3.6, kmh: 1 / 3.6, knot: 0.514444, knots: 0.514444 },
  data: { b: 1, byte: 1, bytes: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 },
  energy: { j: 1, kj: 1000, cal: 4.184, kcal: 4184, calorie: 4184, calories: 4184, kwh: 3.6e6, wh: 3600, btu: 1055.06 },
};
// Grams per US cup.
const DENSITY = { 'all-purpose flour': 125, flour: 125, 'bread flour': 127, 'whole wheat flour': 120, sugar: 200, 'granulated sugar': 200, 'brown sugar': 220, 'powdered sugar': 120, butter: 227, water: 237, milk: 240, rice: 185, oats: 90, 'rolled oats': 90, honey: 340, 'cocoa powder': 85, salt: 288, 'olive oil': 216, oil: 218, 'chocolate chips': 170 };

const norm = (u) => String(u || '').trim().toLowerCase().replace(/\.$/, '').replace(/^degrees? /, '');
function temp(v, from, to) {
  const f = { c: 'c', celsius: 'c', f: 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' };
  const a = f[from], b = f[to];
  if (!a || !b) return null;
  const c = a === 'c' ? v : a === 'f' ? (v - 32) * 5 / 9 : v - 273.15;
  return b === 'c' ? c : b === 'f' ? c * 9 / 5 + 32 : c + 273.15;
}
const round = (n) => (Math.abs(n) >= 100 ? Math.round(n * 100) / 100 : Number(n.toPrecision(6)));

export function convertUnits(args) {
  if(args.action==='scale_recipe')return scaleRecipe(args);
  if(args.action&&args.action!=='convert')throw new Error('units action must be convert or scale_recipe.');
  const {value,from,to,ingredient}=args;
  if(value===undefined||value===null||String(value).trim()==='')throw new Error('Give value for conversion.');
  const v = Number(String(value ?? '').replace(/,/g, ''));
  if (!Number.isFinite(v)) throw new Error(`value must be a number, not "${value}".`);
  const a = norm(from), b = norm(to);
  const t = temp(v, a, b);
  if (t !== null) return `${v}° ${from} = ${round(t)}° ${to}`;
  const kindOf = (u) => Object.entries(UNITS).find(([, m]) => u in m)?.[0];
  const ka = kindOf(a), kb = kindOf(b);
  if (!ka || !kb) throw new Error(`Unknown unit "${!ka ? from : to}". Use names like miles, kg, cups, tbsp, sq ft, mph, GB, kcal, F/C.`);
  if (ka === kb) return `${v} ${from} = ${round((v * UNITS[ka][a]) / UNITS[kb][b])} ${to}`;
  // Cooking: volume <-> weight needs the ingredient.
  if ((ka === 'volume' && kb === 'mass') || (ka === 'mass' && kb === 'volume')) {
    const key = norm(ingredient);
    const g = DENSITY[key] ?? Object.entries(DENSITY).find(([k]) => key && key.includes(k))?.[1];
    if (!g) throw new Error(`Converting ${from} to ${to} needs the ingredient (one of: ${Object.keys(DENSITY).join(', ')}).`);
    const gramsPerLiter = g / UNITS.volume.cup;
    const out = ka === 'volume' ? (v * UNITS.volume[a] * gramsPerLiter) / 1000 / UNITS.mass[b] : (v * UNITS.mass[a] * 1000) / gramsPerLiter / UNITS.volume[b];
    return `${v} ${from} of ${ingredient} ≈ ${round(out)} ${to} (at ${g} g per US cup; spooned and leveled, so packed or sifted can differ by 10-20%)`;
  }
  throw new Error(`Can't convert ${ka} (${from}) to ${kb} (${to}).`);
}

// 2026-11-09: fractions, serving arithmetic and shopping-list merges belong in code, not the 9B.
const FRACTIONS={'¼':'1/4','½':'1/2','¾':'3/4','⅓':'1/3','⅔':'2/3','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'};
export function recipeAmount(value) {
  let s=String(value??'').trim().replace(/(\d)([¼½¾⅓⅔⅛⅜⅝⅞])/g,'$1 $2').replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g,c=>FRACTIONS[c]);
  const m=s.match(/^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/);
  const n=m?(+m[1]||0)+(+m[2]/+m[3]):/^\d+(?:\.\d+)?$/.test(s)?Number(s):NaN;
  if(!Number.isFinite(n)||n<0)throw new Error(`Ingredient amount must be nonnegative numeric/fraction, not "${value}".`);
  return n;
}
// A recipe line as people write it -> { name, amount, unit } or { name, to_taste }: "2 cups flour", "1 1/2 tsp vanilla",
// "1/2 cup milk", "3 eggs", "salt to taste". Ingredients given as text lines were refused with "Give 1–100 ingredients
// with name, amount and unit" (2026-11-19 tool tour), so a model passing the recipe as written got nothing.
export function parseIngredientLine(line) {
  const s=String(line).replace(/^\s*[-*•]\s*/,'').trim();
  if(!s)return null;
  if(/\b(to taste|as needed|optional)\b/i.test(s)&&!/^\s*[\d½¼¾⅓⅔]/.test(s))return{name:s.replace(/,?\s*\b(to taste|as needed|optional)\b.*/i,'').trim()||s,to_taste:true};
  const m=s.replace(/½/g,' 1/2').replace(/¼/g,' 1/4').replace(/¾/g,' 3/4').replace(/⅓/g,' 1/3').replace(/⅔/g,' 2/3').trim().match(/^(\d+(?:\.\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)\s+(.+)$/);
  if(!m)return{name:s,to_taste:true};
  const [word,...rest]=m[2].split(/\s+/);
  const unit=norm(word.replace(/\.$/,''));
  const known=Object.values(UNITS).some((all)=>unit in all);
  return known&&rest.length?{name:rest.join(' ').replace(/^of\s+/i,''),amount:m[1],unit:word.replace(/\.$/,'')}:{name:m[2],amount:m[1],unit:''};
}
export function scaleRecipe(a) {
  const from=Number(a.servings_from),to=Number(a.servings_to);
  if(!Number.isFinite(from)||!Number.isFinite(to)||from<=0||to<=0||to>10000)throw new Error('Give positive servings_from and servings_to (at most 10000).');
  if(typeof a.ingredients==='string')a={...a,ingredients:a.ingredients.split(/\r?\n|;/).map(parseIngredientLine).filter(Boolean)};
  else if(Array.isArray(a.ingredients))a={...a,ingredients:a.ingredients.map((i)=>(typeof i==='string'?parseIngredientLine(i):i)).filter(Boolean)};
  if(!Array.isArray(a.ingredients)||!a.ingredients.length||a.ingredients.length>100)throw new Error('Give 1–100 ingredients with name, amount and unit (or to_taste:true).');
  const factor=to/from,shopping=new Map(),rows=[];
  for(const item of a.ingredients) {
    const name=String(item?.name||'').trim(),u=String(item?.unit||'').trim();
    if(!name)throw new Error('Each ingredient needs a name.');
    if(item.to_taste===true){rows.push(`${name}: to taste (not multiplied)`);continue;}
    const amount=recipeAmount(item.amount)*factor;if(!Number.isFinite(amount))throw new Error('Scaled ingredient amount is too large.');
    const unit=norm(u),kind=Object.entries(UNITS).find(([,all])=>unit in all)?.[0]||unit;
    const key=name.toLowerCase()+'|'+kind;
    const group=shopping.get(key);
    // Merge compatible units only. Never silently turn cups of an unknown ingredient into grams.
    if(group)group.amount+=UNITS[kind]?amount*UNITS[kind][unit]/UNITS[kind][norm(group.unit)]:amount;
    else shopping.set(key,{name,unit:u,amount});
    rows.push(`${name}: ${round(amount)} ${u}`.trim());
  }
  return [`Recipe scaled from ${from} to ${to} servings (factor ${round(factor)}).`,
    'Scaled ingredients:',...rows.map(r=>'- '+r),'Shopping quantities (same named ingredient, compatible units consolidated):',
    ...[...shopping.values()].map(r=>`- ${r.name}: ${round(r.amount)} ${r.unit}`.trimEnd()),
    ...a.ingredients.filter(i=>i.to_taste===true).map(i=>`- ${i.name}: to taste`),
    'Only ingredient quantities were scaled. Cooking time, oven temperature, pan size and package counts were not inferred. Fractional eggs remain fractional; ask before rounding.'].join('\n');
}
