// places leaves out map entries named only by a house number or their street (2026-11-19 tool tour: "8105" and
// "Chestnut Road" were listed as urgent care), and keeps real names that contain a number or a road.
import { addressName } from '../server/places.js';
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
check('a bare house number is not a name', addressName({ name: '8105', street: 'Scenic Highway' }));
check('a number with a letter ("12B") is not a name', addressName({ name: '12B', street: '' }));
check('the street itself is not a name', addressName({ name: 'Chestnut Road', street: 'Chestnut Road' }));
check('...in any letter case', addressName({ name: 'chestnut road', street: 'Chestnut Road' }));
check('a business with a number in it is kept ("7-Eleven")', !addressName({ name: '7-Eleven', street: 'Ten Mile Road' }));
check('a business named after its road is kept ("Chestnut Road Urgent Care")', !addressName({ name: 'Chestnut Road Urgent Care', street: 'Chestnut Road' }));
check('no street on file: a normal name is kept', !addressName({ name: 'Graf Clinic', street: '' }));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
