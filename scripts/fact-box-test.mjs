// Reading a page by question shows its fact box rows that name the question's word (2026-11-19 tool tour: "population"
// on Springfield's Wikipedia page returned 2000/2010 census paragraphs, never the infobox's "• City | 54,319").
import { factBox, formatPassages } from '../server/search.js';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const top = ['Springfield, Tennessee', 'City', 'Country | United States of America', 'Founder | Don Tristan de Luna', 'Number of employees | n/a',
  'Elevation[6] | 33 ft (10 m)', 'Population (2020)[7]', '• City | 54,319', '• Estimate (2023)[8] | 53,724', '• Metro | 530,090 (US: 107th)',
  'Demonym | Springfielder', '', 'Springfield is a city in the north of Tennessee.'].join('\n');
const census = Array.from({ length: 6 }, (_, i) => `As of the ${2000 - i * 10} census, the population was ${50000 + i}. The population density and population growth of the population...`).join('\n\n');
const page = `${top}\n\n${'Filler text about the history of the city and its people. '.repeat(40)}\n\n${census}`;
const box = factBox(page, 'population');
check('a heading with bullet rows: the current figures', box.includes('Population (2020)[7]\n• City | 54,319\n• Estimate (2023)[8] | 53,724'), box);
check('a one-line row', factBox(page, 'elevation') === 'Elevation[6] | 33 ft (10 m)', factBox(page, 'elevation'));
check('a row without a number ("who founded the city")', factBox(page, 'who founded the city').includes('Founder | Don Tristan de Luna'), factBox(page, 'who founded the city'));
check('generic words ("number") alone don\'t pull rows', !factBox(page, 'number of rooms').includes('employees'), factBox(page, 'number of rooms'));
check('no matching row gives nothing', factBox(page, 'mayor salary') === '');
check('a fact box deep in the page is not the page\'s fact box', factBox(`${'x '.repeat(5000)}\nPopulation (2020)\n• City | 1`, 'population') === '');
const shown = formatPassages('u', 't', page, 'population');
check('the fact box comes before the passages', shown.indexOf('54,319') > 0 && shown.indexOf('54,319') < shown.indexOf('parts of this page'), shown.slice(0, 300));
check('a page without one reads as before', !/Key facts/.test(formatPassages('u', 't', census, 'population')));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
