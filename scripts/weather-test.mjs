// 2026-11-09: a current forecast cannot answer a request for another month's climate.
import {forecast} from '../server/weather.js';
let failed=0;const check=(name,ok)=>{console.log(`${ok?'ok  ':'FAIL'} ${name}`);if(!ok)failed++;};
const saved=globalThis.fetch;let calls=0;
globalThis.fetch=async url=>{calls++;return{ok:true,json:async()=>String(url).includes('geocoding-api')?{results:[{name:'Rio Rancho',admin1:'New Mexico',country_code:'US',latitude:35.23,longitude:-106.66,timezone:'America/Denver'}]}:{timezone:'America/Denver',daily:{time:['2026-11-09','2026-11-10'],temperature_2m_max:[52,47],temperature_2m_min:[34,30],weather_code:[0,1],precipitation_probability_max:[0,1],precipitation_sum:[0,0],wind_speed_10m_max:[4,6],sunrise:['2026-11-09T06:30','2026-11-10T06:31'],sunset:['2026-11-09T17:00','2026-11-10T16:59']}}};};
try{
 const climate=await forecast({location:'Rio Rancho, NM',request:'Typical late-January weather?'});
 check('climate requests cannot accidentally fetch this week\'s forecast',calls===0&&/not typical weather/.test(climate)&&/climatology/.test(climate));
 const out=await forecast({location:'Rio Rancho, NM',request:'Weather tomorrow?',days:2});
 check('normal forecasts still use the two real endpoints',calls===2);
 check('the absolute validity window is explicit',/Forecast period: 2026-11-09 through 2026-11-10/.test(out));
 check('the actual forecast values are unchanged',/high 52°F, low 34°F/.test(out)&&/high 47°F, low 30°F/.test(out));
 check('forecast data is not advertised as climate normals',/not monthly climate normals/.test(out));
}finally{globalThis.fetch=saved;}
// 2026-12-24: the ten biggest places called Springfield hold none in Tennessee, and Missouri's weather was given for it.
{const {findPlace}=await import('../server/weather.js');const town=(admin1,name='Springfield',country_code='US')=>({name,admin1,country_code,latitude:1,longitude:1});
 globalThis.fetch=async url=>{const q=new URL(url).searchParams.get('name');return{ok:true,json:async()=>({results:q==='Springfield, Tennessee'?[town('Tennessee','Springfield Park'),town('Tennessee')]:q==='Toronto'?[town('Ontario','Toronto','CA')]:q.includes(',')?[]:[town('Missouri'),town('Illinois')]})};};
 try{const fl=await findPlace('Springfield, TN');
  check('a town is found in the state given, not in a bigger one elsewhere',fl.admin1==='Tennessee'&&fl.name==='Springfield');
  const none=await findPlace('Springfield, AK').catch(e=>e);
  check('no such town in that state is said, with where there is one',none instanceof Error&&/in Alaska/.test(none.message)&&/Missouri/.test(none.message));
  check('a province that can\'t be compared still finds the city',(await findPlace('Toronto, ON')).admin1==='Ontario'&&(await findPlace('Springfield')).admin1==='Missouri');
  globalThis.fetch=async url=>String(url).includes('%2C')||String(url).includes('%20')?{ok:false,status:503}:{ok:true,json:async()=>({results:[town('Missouri')]})};
  const down=await findPlace('Springfield, TN').catch(e=>e);
  check('a lookup that failed is not told as "no such town"',down instanceof Error&&/service error 503/.test(down.message)&&!/No place/.test(down.message));
 }finally{globalThis.fetch=saved;}}
// 2026-11-12: "Springfield TN 37172" and "Springfield TN" failed ten places calls in a food-deals run.
{const {parseLocation}=await import('../server/weather.js');
 const same=(s,want)=>JSON.stringify(parseLocation(s))===JSON.stringify(want);
 check('a city, state and ZIP without commas is parsed',same('Springfield TN 37172',{name:'Springfield',qualifier:'tn',zip:'37172'}));
 check('a city and state without a comma is parsed',same('Springfield TN',{name:'Springfield',qualifier:'tn',zip:null})&&same('Salt Lake City Utah',{name:'Salt Lake City',qualifier:'utah',zip:null}));
 check('the comma forms still work',same('Springfield, TN 37172',{name:'Springfield',qualifier:'tn',zip:'37172'})&&same('Paris, France',{name:'Paris',qualifier:'france',zip:null}));
 check('a ZIP alone is accepted',same('37172',{name:'',qualifier:'',zip:'37172'}));
 const {withZip}=await import('../server/weather.js');
 const req='Find the best food deals I can get tonight or tomorrow near Springfield, TN 37172: fast-food app deals';
 check('the request\'s ZIP is added when the agent leaves it out',withZip('Springfield TN',req)==='Springfield TN 37172'&&withZip('Springfield, TN',req)==='Springfield, TN 37172');
 check('another city, or a ZIP already given, is left alone',withZip('Mobile, AL',req)==='Mobile, AL'&&withZip('Springfield TN 37080',req)==='Springfield TN 37080');}
const toolsSrc=(await import('node:fs')).readFileSync(new URL('../server/tools/everyday.js',import.meta.url),'utf8'); // the places tool's code (tools split by area, 2026-11-20)
check('the places tool fills in the request\'s ZIP',/findPlaces\(\{ \.\.\.args, location: withZip\(args\.location, agent\.currentRequest/.test(toolsSrc));
console.log(failed?`\n${failed} check(s) failed`:'\nall checks passed');process.exit(failed?1:0);
