// 2026-11-09: facts need a source about the same subject/period/property, not a bag of matching digits.
// This is a conservative guard for concrete claims, not an entailment model for arbitrary prose.
import path from 'node:path';
import {isMeasurementCommand} from './readcommands.js';
import {authoredFile,fileSearchResult} from './provenance.js';
import {skippedJobsClaims,unverifiedJobClaims} from './jobstatus.js';
import {feeInclusionClaims} from './offerchecks.js';
import {networkScopeClaims} from './localnetwork.js';
import { STATES } from './weather.js';
const AUTHORED = new Set(['run_python','run_command','write_file','edit_file','create_document','update_plan','remember','delegate','save_tool','recall']);
const STRUCTURED = new Set(['security','weather','places','deal_search','travel_agent','transactions','records','pc_health','watch_price']);
const clean = s => String(s||'').replace(/\*\*|__/g,'').trim();
const fold = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const absolute = (p,ws='C:/workspace') => path.win32.resolve(ws,String(p||'')).toLowerCase();
const words = s => fold(s).split(' ').filter(w=>w.length>1&&!/^(the|and|for|with|from|at|on|in|of|a|an|airline|airlines|hotel|hotels|inn|suites|price|total|base|cost|fee|fees|return|outbound|arrival|departure|high|low|value|metric|date|day|typical|average|january|february|march|april|may|june|july|august|september|october|november|december)$/.test(w));
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const statedContext = context => String(context||'');
export function dateScope(s) {
  // An identifier is no date: CVE-2021-44228 made a line about 2026 one about 2021.
  s=String(s||'').replace(/\b[A-Z]{2,}-\d{4}-\d+\b/g,' ');
  const iso=String(s).match(/\b(20\d\d)-(\d\d)-(\d\d)\b/);
  if(iso)return {year:+iso[1],month:+iso[2],day:+iso[3]};
  // 2026-11-09: "Cancellation fees may apply" on a real car listing was read as the month of May, so a
  // true January price was flagged as belonging to another period. May/March need calendar
  // neighbours: capitalisation alone also mistakes company names and sentence-initial verbs for dates.
  const text=String(s);
  // 2026-11-09: case alone misses "in may" and accepts "March in formation". Explicit calendar
  // neighbours disambiguate those words; an otherwise ambiguous modal/verb remains unknown.
  const calendar=x=>{
    if(!/^(?:may|march)$/i.test(x[1])||x[2]||x[3])return true;
    const before=text.slice(0,x.index),after=text.slice(x.index+x[1].length);
    return /^\s*,?\s*20\d\d\b/.test(after)||/\b(?:in|during|early|late|mid|through|until|from|of)\s*$/i.test(before)||/[-–—]\s*$/.test(before)||
      /^\s*(?:[-–—]|temperatures?|weather|climate|normals?|highs?|lows?|rainfall|hours|rates|prices|fees)\b/i.test(after)||
      /^[A-Z]/.test(x[1])&&/^\s*(?:$|[.,;:|)\]])/.test(after);
  };
  const m=[...text.matchAll(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s*(\d{1,2})?(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?\b/gi)]
    .find(calendar);
  if(!m)return {};
  const yearOnly=text.slice(m.index+m[1].length).match(/^\.?\s*,?\s*(20\d\d)\b/);
  const date={month:MONTHS.indexOf(m[1].slice(0,3).toLowerCase())+1,day:yearOnly?null:m[2]?+m[2]:null,year:yearOnly?+yearOnly[1]:m[3]?+m[3]:null};
  const month='(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  const range=text.match(new RegExp('\\b('+month+')\\s*[-–—]\\s*('+month+')\\b','i'));
  if(range&&m.index>=range.index&&m.index<range.index+range[0].length){const a=MONTHS.indexOf(range[1].slice(0,3).toLowerCase())+1,b=MONTHS.indexOf(range[2].slice(0,3).toLowerCase())+1;date.months=Array.from({length:(b-a+12)%12+1},(_,i)=>(a+i-1)%12+1);}
  return date;
}
const mergeDate=(old,next)=>{const prior={...old};if(next.month)delete prior.months;return {...prior,...next};};
function historyCalls(messages) {
  const pending=new Map(),out=[];
  for(const m of messages) {
    for(const c of m.tool_calls||[]) {
      const name=c.function?.name;let args=c.function?.arguments||{};
      if(typeof args==='string'){try{args=JSON.parse(args);}catch{args={};}}
      if(!pending.has(name))pending.set(name,[]);pending.get(name).push(args);
    }
    if(m.role==='tool'&&m.tool_name) {
      const args=pending.get(m.tool_name)?.shift();
      // Without a retained call, a local file's provenance cannot be resolved after compaction.
      if(args||!['read_file','read_document'].includes(m.tool_name))out.push({name:m.tool_name,args:args||{},result:m.content});
    }
  }
  return out;
}
// 2026-11-09: decode typed time fields, never arbitrary URL numbers (ids are not prices).
function urlTimeFacts(result) {
  const out=[];
  for(const match of String(result).matchAll(/https?:\/\/[^\s<>"'|)]+/g)) {
    let u;try{u=new URL(match[0]);}catch{continue;}
    const dated=[...u.pathname.matchAll(/\b(20\d\d-\d\d-\d\d)-(\d{2})h\b/g)];
    for(const [i,m] of dated.entries())if(+m[2]<24)out.push(`${dated.length>1?(i===0?'Pickup':'Dropoff'):'Requested time'} ${m[1]}: ${m[2]}:00 (typed URL time)`);
    for(const [k,v] of u.searchParams) {
      if(!/^(?:pickup|pick_up|dropoff|drop_off|departure|return|arrival)_?time$/i.test(k))continue;
      const t=v.match(/^(\d{1,2})(?::|h)(\d\d)(?:\s*([ap]m))?$/i);if(!t||+t[1]>23||+t[2]>59)continue;
      out.push(`${k.replace(/_?time$/i,'')}: ${t[1]}:${t[2]}${t[3]||''} (typed URL time)`);
    }
  }
  return out.join('\n');
}
// 2026-11-16 c-trace-pricing-bugs: the coder ran `cd C:\...\proj; node test.js`; the leading cd hid the run from the
// program-run rule, so the review was told nothing proved the tests passed and sent a correct fix back.
export const withoutCd=(command)=>String(command||'').replace(/^\s*(?:(?:cd|chdir|Set-Location|sl|pushd)\s+(?:"[^"]*"|'[^']*'|[^;&\s]+)\s*(?:;|&&)\s*)+/i,'');
export function evidenceRecords(input, {workspace,authoredPaths=[],history=[],request=''}={}) {
  const raw=Array.isArray(input)?input:[{name:'source',result:String(input||'')}];
  const entries=[...historyCalls(history),...raw];
  const written=new Set(authoredPaths.map(p=>absolute(p,workspace))),out=[],seen=new Set();
  for(const [index,entry] of entries.entries()) {
    let name,args,result;
    if(typeof entry==='string') {const n=entry.indexOf('\n'),h=n<0?'':entry.slice(0,n),m=h.match(/^([a-z_]+)\s/);name=m?.[1]||'source';try{args=JSON.parse(h.slice(name.length).trim());}catch{args={};}result=m?entry.slice(n+1):entry;}
    else {name=entry.name||entry.tool_name||'source';args=entry.args||{};result=String(entry.result??entry.text??'');}
    if(!args||typeof args!=='object')args={};
    if(['read_document','read_file'].includes(name)) {
      // 2026-11-10: locations remain visible in the tool, but are not prices, temperatures or clock times.
      const media=/timestamp|timecode|minute mark/i.test(request),metadata=/coverage|how many pages|page count|pixel|bounding box|coordinates?|which (?:page|line)|line (?:position|number|count)|character count/i.test(request);
      result=result.split('\n').map(line=>{
        if(!metadata)line=line.replace(/^\[Page \d+, line \d+; pixels [^\]]+\]\s*/,'');
        if(!media&&!metadata)line=line.replace(/^\[cue \d+; file line \d+; [^\]]+\]\s*/,'');
        if(!media&&!metadata&&/^(?:COMPLETE|PARTIAL) (?:VTT|SRT) caption-file parse:/.test(line))return line.startsWith('PARTIAL')?'PARTIAL caption parse; full video coverage is unknown.':'Caption file parsed; full video coverage is unknown.';
        if(!metadata&&/^(?:COMPLETE|PARTIAL) (?:OCR coverage|PDF text extraction):/.test(line))return line.startsWith('PARTIAL')?'PARTIAL text extraction; some pages were not recognized/read.':'Text extraction completed; OCR can misread figures.';
        if(!metadata&&/^Characters \d+-\d+ of \d+$/.test(line))return '';
        if(!metadata&&/^COUNTS:/.test(line))return '';
        if(!media&&/^Untimed gap:/.test(line))return '';
        return line;
      }).join('\n');
    }
    // for_each names the values that are not in their item: those lines prove nothing.
    if(name==='for_each')result=result.replace(/^NOT CONFIRMED[^\n]*$/gm,'');
    if(['search_files','search_my_files'].includes(name))result=fileSearchResult(name,result,{workspace,root:args.path});
    const key=name+'\n'+JSON.stringify(args)+'\n'+result.slice(0,10000);if(seen.has(key))continue;seen.add(key);
    const failed=/^(?:Error:|Not run:|\[(?:exit code [1-9]\d*|killed|stopped))/i.test(result.trim());
    if(!failed&&['write_file','edit_file','create_document'].includes(name)&&args.path)written.add(absolute(args.path,workspace));
    let kind=AUTHORED.has(name)?'derived':'source';
    // 2026-11-14 c-python-script: asked to write a script and report what it prints, the agent's answer quoted
    // the script's own output ("Gadget: $30.00") and was sent back as unsourced. For a coding request, a successful
    // run of a program file is a measurement of that program, like reading a file; an echo or inline code is not.
    if(!failed&&name==='run_command'&&/\b(script|program|code|function|test|tests|cli|app)\b/i.test(request)&&/^\s*(?:node|python3?|py|npm (?:test|run)|npx|pytest|cargo (?:run|test)|go (?:run|test)|deno run|bun)\b[^|;&]*\.(?:js|mjs|cjs|ts|py|rs|go)\b|^\s*(?:npm test|pytest|cargo test|go test)\b/i.test(withoutCd(args.command)))kind='inspection';
    // 2026-11-15 c-write-tests: the answer described its own test cases ("$45 subtotal, $54.14 total") and was sent back as
    // unsourced. In a coding request the code files the agent wrote are the subject of the answer, so their contents
    // back what it says about them. Only code files: notes, reports and documents still never certify facts.
    if(!failed&&['write_file','edit_file'].includes(name)&&/\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|rb|java|cs|cpp|c|php|sh)$/i.test(String(args.path||''))&&/\b(script|program|code|function|test|tests|cli|app)\b|\.(?:js|mjs|ts|py)\b/i.test(request)){kind='inspection';result=`${result}\n${String(args.content??args.new_text??'')}`;}
    const recordMath=name==='money'&&args.action==='compare'&&(Array.isArray(args.records)||Array.isArray(args.options)&&args.options.some(o=>o&&(o.identity!==undefined||o.sources!==undefined||o.quantity!==undefined)));
    // 2026-11-10: supplied reference quotes are agent arguments, not newly read sources.
    if(recordMath)kind='inspection';
    // Keep actual simple filesystem/process measurements, never arbitrary echoed/formatted strings.
    if(name==='run_command'&&isMeasurementCommand(args.command))kind='inspection';
    // 2026-11-17: triage and subscriptions quote the user's real mail; only draft and send are the agent's writing.
    if((name==='email'&&['draft','send'].includes(String(args.action||'').toLowerCase()))||((name==='read_file'||name==='read_document')&&(written.has(absolute(args.path,workspace))||authoredFile(args.path,{workspace}))))kind='artifact';
    if(failed)kind='error';
    // Reader diagnostics repeat the model's find/query verbatim; that echoed query is not a fact.
    const factualResult=recordMath?'[Arithmetic on supplied offer inputs; not independent external facts]\n'+result.split('\n').filter(line=>/^(?:(?:COMPLETE|PARTIAL) supplied-record metadata\.|INCOMPATIBLE GROUPS:|Compatibility group \d+:|  (?:Quoted-price total:|Quoted-price ranking:|Missing:|Not ranked:|Rating ranking unavailable:))/.test(line)).join('\n'):result;
    const text=factualResult.slice(0,10000).split('\n').filter(line=>!/^Nothing on this page .* matches|^No results for:|^The \d+ parts of this page .*best match|^\[\d+ more characters/i.test(line)).join('\n')+(kind==='source'?'\n'+urlTimeFacts(result):'');
    out.push({id:'S'+(index+1),name,args,text,kind,absence:/Nothing on this page|No matching excerpt|No results for:/i.test(result)});
  }
  return out;
}
const PY_NET_RE = /\b(?:requests|urllib\.request|urlopen|http\.client|socket|aiohttp|httpx)\b/;
const PY_WRITE_RE = /\.(?:write|writelines|write_text|write_bytes|to_csv|to_excel|to_json|to_parquet|savefig|save|savetxt|tofile)\s*\(|\bopen\s*\([^,()]+,\s*f?['"][^'"]*[wax+]/;
export function computedPythonNumbers(records) {
  const trimNum = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  const out = new Set();
  for (const r of records) {
    if (r.name !== 'run_python' || r.kind === 'error') continue;
    const code = String(r.args?.code || '').replace(/#[^\n]*/g, '');
    if (!code.trim() || PY_NET_RE.test(code) || PY_WRITE_RE.test(code)) continue;
    const codeNums = new Set();
    for (const m of code.matchAll(/\d[\d_]*(?:\.\d+)?/g)) {
      const n = m[0].replace(/_/g, '');
      codeNums.add(n);
      codeNums.add(trimNum(n));
    }
    const body = String(r.text || '')
      .replace(/^\[exit code 0\]\s*/i, '')
      .replace(/https?:\/\/[^\s)\]>"'`|*]+/g, ' ')
      .replace(/(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}(?!\d)/g, ' ');
    for (const m of body.matchAll(/(?<![\w.$\-:/£€]|\d,)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{3,}(?:\.\d+)?|\d+\.\d+)(?![\w%,]|\.\d|:\d)/g)) {
      const norm = m[1].replace(/,/g, '');
      if (/^(19|20)\d\d$/.test(norm)) continue;
      if (codeNums.has(norm) || codeNums.has(trimNum(norm))) continue;
      out.add(norm);
      if (out.size >= 60) return [...out];
    }
  }
  return [...out];
}
// Amounts a script worked out from the user's own file. 2026-12-22 l4-expenses-clean: the right monthly totals of
// expenses.csv were shown as "Not confirmed by a source", because a price a script prints never counts (it could be
// made up). It counts here only when nothing in it can be: every file the script reads was read as the user's own
// (or was made from one by such a script), and the script holds no amount, no list of numbers and no web call.
// Amounts only: what a number means is still for the review.
const baseName=(p)=>String(p||'').trim().split(/[\\/]+/).pop().toLowerCase();
const PY_STRING=/(['"])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
const PY_COMMENT=/(['"])(?:(?!\1)[^\\\n]|\\.)*\1|#[^\n]*/g; // strings are matched first, so a # inside one stays
function scriptFiles(code) {
  const strings=[...code.matchAll(PY_STRING)].map(m=>m[2]),reads=new Set(),writes=new Set();
  const calls=[...code.matchAll(/\b(read_(?:csv|excel|json|table)|to_(?:csv|excel|json|parquet)|open)\(\s*([rf]?(['"])((?:(?!\3).)+)\3)?(\s*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+])?/g)];
  // A file named through a variable could be any file, so such a script vouches for nothing.
  const named=calls.every(m=>m[4]&&!/^f/.test(m[2]));
  for(const m of calls)if(m[4])(m[1].startsWith('to_')||m[5]?writes:reads).add(baseName(m[4]));
  return {strings,named,reads,writes};
}
function inventsNothing(code,strings,request) {
  if(/"""|'''|StringIO|\b(?:input|eval|exec|system|loads|literal_eval|random\w*)\s*[.(]|\bimport\s+(?:random|subprocess)\b/.test(code)||PY_NET_RE.test(code))return false;
  const words=strings.filter(s=>!/\.(?:csv|tsv|xlsx?|json|txt)$/i.test(s));
  if(words.some(s=>/^\s*\d+\s*$|\$\s?\d|\d\.\d|\{[^{}]*[*+\/-]\s*\d|(?:^|\D)\d+\s*,\s*\d/.test(s)))return false;
  const bare=code.replace(PY_STRING,"''");
  if(/[[({,]\s*-?\d+(?:\.\d+)?\s*,\s*-?\d/.test(bare))return false; // a list of numbers typed in
  const asked=new Set((String(request).match(/\d+(?:\.\d+)?/g)||[]).map(Number));
  return [...bare.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?![\w.])/g)].every(m=>{
    const n=Number(m[1]);if(asked.has(n))return true;
    if(/(?:[<>]=?|==)\s*$/.test(bare.slice(0,m.index)))return true; // a limit rows are compared with, not an amount
    return Number.isInteger(n)&&n<=2; // an index, a rounding
  });
}
export function fileTotals(records,request='') {
  const own=new Set(),made=new Set(),out=new Set();
  for(const r of records) {
    if(['write_file','edit_file','create_document'].includes(r.name)){made.add(baseName(r.args?.path));own.delete(baseName(r.args?.path));continue;}
    if(['read_file','read_document'].includes(r.name)&&r.kind==='source'&&!made.has(baseName(r.args?.path))){own.add(baseName(r.args?.path));continue;}
    if(r.name==='run_command'){for(const f of own)if(String(r.args?.command||'').toLowerCase().includes(f)&&/>|\b(?:set-content|add-content|out-file|sed|tee|copy|move|cp|mv|python|node)\b/i.test(r.args.command)){made.add(f);own.delete(f);}continue;}
    if(r.name!=='run_python')continue;
    const code=String(r.args?.code||'').replace(PY_COMMENT,(m)=>m[0]==='#'?'':m),{strings,named,reads,writes}=scriptFiles(code);
    const clean=named&&reads.size>0&&[...reads].every(f=>own.has(f))&&inventsNothing(code,strings,request);
    // A file it writes is as good as the script: made from the user's file only, or not to be trusted from here on.
    for(const f of writes)if(clean&&!made.has(f))own.add(f);else {made.add(f);own.delete(f);}
    if(!clean){if(!named)own.clear();continue;}
    if(r.kind==='error')continue;
    for(const m of String(r.text||'').matchAll(/(?<![\w.,:/-])(?:\$\s?(?=\d)|(?=[\d,]+\.\d))(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\w%:]|[\/-]\d|\.\d|,\d)/g))out.add(Number(m[1].replace(/,/g,'')));
  }
  return out;
}
export function factEvidence(input, options) {
  const records = evidenceRecords(input, options);
  const base = records.filter(r => r.kind === 'source' || r.kind === 'inspection').map(r => r.text).join('\n\n');
  const computed = computedPythonNumbers(records);
  return computed.length ? `${base}${base ? '\n\n' : ''}[Computed numbers: ${computed.join(', ')}]` : base;
}
export const REVIEW_GROUNDING_RULES = 'A page that does not show a fact is not an explicit contradiction of a source that states it. A no-match, an empty search/listing snapshot, pagination, or missing script-loaded results never outweighs an explicit statement about the same entity and date from an authoritative structured source. Only an explicit contradiction about that same claim warrants treating the sources as conflicting. Agent-written code, files, progress notes, tool arguments and echoed text are work products, never independent factual evidence. A calculation can establish a derived result from read inputs; it cannot establish an admission policy, fee, timetable or forecast. Every price/time/temperature must belong to its own entity, date/period, place, role and unit; never copy a value into another row. Unknown fees, admission prices and opening hours stay not listed; do not invent an estimated range. A monthly climate range can describe normal conditions for a sub-period within that month. Missing scope metadata is uncertainty, not a contradiction. A quoted company price stays supported when the answer uses a slightly different item description; do not demand identical wording.';
export function absenceNote(url,text='') {
  return /search|catalog|catalogue|listing|directory|\/browse|\/results/i.test(String(url))||/search (all|by)|showing \d+ to \d+|items per page|filters/i.test(text)
    ? 'This is a search/listing snapshot: a missing match is not evidence of absence. Results may require the site search, pagination or JavaScript. Prefer an explicit record or structured source (for example the security tool\'s KEV feed) over absence from this snapshot.\n' : '';
}
// 2026-11-09: scope is three-valued. Missing metadata is unknown, not a contradiction.
function role(s) {
  const t=fold(s);
  if(/\b(pickup|pick up)\b/.test(t))return 'pickup';
  if(/\b(dropoff|drop off)\b/.test(t))return 'dropoff';
  if(/\b(return|inbound|flight home)\b/.test(t))return 'return';
  if(/\b(outbound|outward)\b/.test(t))return 'outbound';
  if(/\b(arrivals?|arrives|lands|landing)\b/.test(t))return 'arrival';
  if(/\b(depart|departures?|departs)\b/.test(t))return 'departure';
  if(/\b(opens|opening)\b/.test(t))return 'opening';
  if(/\b(closes|closing)\b/.test(t))return 'closing';
  if(/\b(admission|entry|tickets)\b/.test(t))return 'admission';
  if(/\b(tax|taxes)\b/.test(t))return 'tax';
  if(/\b(deposit|security hold|authorization hold)\b/.test(t))return 'deposit';
  if(/\b(concession|convenience|surcharge|fee|fees)\b/.test(t))return 'fee';
  if(/\bhighs?\b/.test(t)&&!/\blows?\b/.test(t))return 'high';
  if(/\blows?\b/.test(t)&&!/\bhighs?\b/.test(t))return 'low';
  if(/\b(my|your|maximum) budget|budget (limit|of|is)\b/.test(t))return 'budget';
  if(/\btotal\b/.test(t))return 'total';
  if(/\bbase\b/.test(t))return 'base';
  return '';
}
const unit=s=>String(s).match(/°\s*([FC])\b/i)?.[1]?.toUpperCase()||String(s).match(/(?:\bper\s+|\/)(night|day|person|hour|month|year)\b/i)?.[1]?.toLowerCase()||'';
const ownerWords=s=>words(s).filter(w=>!/^\d+$/.test(w)&&!/^(cheapest|option|options|compact|intermediate|suv|crossover|rental|company|car|cars|via|kayak|expedia|daily|temperatures|temperature|weather|climate|normals|forecast|snow|chance|per|day|late|early|mid|highs|lows|return|total|base|costs|pickup|pick|up|dropoff|drop|off|requested|included|including|known)$/.test(w));
const subjectMatches=(a,b)=>!ownerWords(a).length||!ownerWords(b).length||ownerWords(a).some(w=>ownerWords(b).includes(w));
// 2026-11-17: a weekly-ad row "Rouses Supermarkets: Chicken Drumsticks or Thighs — $1.29 lb" names the store before the
// colon and the item after it; an answer's "Chicken drumsticks: 2 lbs @ $1.29/lb" names the item. Either side's item
// may match the other's owner. A price moved to another store ("Publix: chicken $1.29") still matches neither.
const itemMatches=(a,b)=>[[a.subject,b.item],[a.item,b.subject]].some(([x,y])=>ownerWords(x||'').length&&ownerWords(y||'').length&&ownerWords(x).some(w=>ownerWords(y).includes(w)));
function values(s,ctx) {
  const out=[],add=(raw,type,a,b=null,u='',at=0)=>{
    const before=s.slice(0,at),after=s.slice(at+raw.length);
    // A fee mentioned after a quoted base/total must not relabel the preceding price as that fee.
    let property=ctx.table?(ctx.role||''):role(before);
    const local=[...before.matchAll(/\b(highs?|lows?|opens|opening|closes|closing|return|outbound|arrival|departure|taxes?|fees?)\b/gi)].at(-1)?.[1];
    if(local)property=role(local);
    if(type==='time'&&!['pickup','dropoff','return','outbound','arrival','departure','opening','closing'].includes(property))property='';
    if(type==='temperature'&&!['high','low','change'].includes(property))property='';
    // 2026-11-13: deal_search's "the cheapest total with the young-driver fee known is $40 total" is a total that
    // includes the fee, not a fee: tagged 'fee', it made the answer's "$40 total" look like a copied value.
    const feeIncluded=/\b(?:with|including|incl|plus)\b[^$]{0,40}\bfees?\b(?:\s+(?:known|included|added))?[^$\d]{0,20}$/i.test(before);
    if(type==='price'&&/^\s*(?:total|all[- ]in)\b/i.test(after)&&(!['fee','tax','deposit','budget'].includes(property)||(property==='fee'&&feeIncluded)))property='total';
    if(type==='price'&&!property&&u&&u!=='total')property='base';
    if(type==='temperature'&&/\b(?:increase|decrease|change)[sd]? by\s*$/i.test(before))property='change';
    const approx=/[~≈]/.test(raw)||/(?:\bapproximately|\bapprox\.?|\bestimated?|\broughly|\babout|\baround)\s*(?:total\s*)?$/i.test(before.slice(-40));
    out.push({...ctx,type,a,b,unit:u||ctx.unit||'',raw,role:property,approx,fragment:s,context:s});
  };
  for(const m of s.matchAll(/(?:[~≈]\s*)?\$\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*\$?\s*(\d[\d,]*(?:\.\d+)?))?/g)) {
    const after=s.slice(m.index+m[0].length);
    const directRate=after.match(/^\s*(?:(?:total|all[- ]in)\s*)?(?:per\s+|\/)(night|day|person|hour|month|year)\b/i)?.[1]?.toLowerCase();
    const basis=directRate||(/^\s*(?:total|all[- ]in)\b/i.test(after)?'total':(ctx.table?ctx.unit:unit(s.slice(0,m.index))));
    add(m[0],'price',+m[1].replace(/,/g,''),m[2]?+m[2].replace(/,/g,''):null,basis,m.index);
  }
  for(const m of s.matchAll(/(?:[~≈]\s*)?\b(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(?:%|percent\b)/gi))add(m[0],'percentage',+m[1],m[2]?+m[2]:null,'%',m.index);
  for(const m of s.matchAll(/\b(?:probability|chance|fraction|rate)\s*(?:(?:is|of)\s+|[:=]\s*)?(0\.\d+)(?!\d|\s*%|\s*percent)/gi))add(m[0],'percentage',+m[1]*100,null,'%',m.index);
  for(const m of s.matchAll(/(?<![\d:])(\d{1,2})(?::(\d\d)\s*([ap]\.?\s*m\.?)?|\s*([ap]\.?\s*m\.?))(?!\w)/gi)) {
    if(!ctx.role&&!ctx.userGiven&&!/flight|opens|closes|hours|depart|return|arriv|pick.?up|drop.?off/i.test(s))continue;
    const ap=m[3]||m[4];add(m[0],'time',ap?(+m[1]%12)+(/p/i.test(ap)?12:0):+m[1],+(m[2]||0),'',m.index);
  }
  const ranges=[];
  for(const m of s.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:°\s*([FC]))?\s*(?:to|[-–—])\s*(-?\d+(?:\.\d+)?)\s*°\s*([FC])\b/gi)) {
    if(m[2]&&m[2].toUpperCase()!==m[4].toUpperCase())continue;
    add(m[0],'temperature',+m[1],+m[3],m[4].toUpperCase(),m.index);ranges.push([m.index,m.index+m[0].length]);
  }
  for(const m of s.matchAll(/(-?\d+(?:\.\d+)?)\s*°\s*([FC])\b/gi))if(!ranges.some(([a,b])=>m.index>=a&&m.index<b))add(m[0],'temperature',+m[1],null,m[2].toUpperCase(),m.index);
  // Bare numbers are temperatures only in an entire numeric temperature-table cell. Never scan prose/dates.
  if(ctx.table&&ctx.weather&&/highs?|lows?/i.test(ctx.header)&&!out.some(x=>x.type==='temperature')) {
    const both=/highs?/i.test(ctx.header)&&/lows?/i.test(ctx.header),parts=both?s.split('/'): [s];
    for(const [i,p] of parts.entries()) {
      const m=p.trim().match(/^([~≈]?\s*-?\d+(?:\.\d+)?)(?:\s*(?:to|[-–—])\s*(-?\d+(?:\.\d+)?))?$/);if(!m)continue;
      add(p.trim(),'temperature',+m[1].replace(/[~≈\s]/g,''),m[2]?+m[2]:null,ctx.unit);
      out.at(-1).role=both?(i===0?'high':'low'):role(ctx.header);
    }
  }
  for(const m of s.matchAll(/\bfree (?:general )?admission\b|\badmission(?:\s+is)?\s*:?\s*(?:free|no charge)\b|\bfree entry\b|\bno (?:entry|admission) fee\b/gi)){add(m[0],'admission',0,null,'',m.index);out.at(-1).role='admission';}
  return out;
}
function frames(text,{request='',source=false,name=''}={}) {
  text=String(text);const out=[];const userGiven=name==='user';let headers=null,title='',current='',knownOwner=false,inFence=false;
  const climateText=(source?text:request+'\n'+text).replace(/not (?:monthly )?climate normals/gi,'');
  const climate=name==='weather'?false:/\b(climate|normals|typical|average)\b|daily (?:high|low) temperatures (?:increase|decrease)|rarely falling below/i.test(climateText)?true:null;
  // A navigation link or "not a forecast" in a climate page is not forecast provenance.
  const forecast=name==='weather'||(source?/^(?:Title:[^\n]*\bforecast\b|Forecast (?:period|for)\b)/im.test(climateText):/\bforecast\b/i.test(request));
  const weather=name==='weather'||/weather|climate|forecast|temperature|highs?\s*\/\s*lows?/i.test(request+'\n'+text.slice(0,250));
  const asked=source?'':stateIn(request);
  let period=source?dateScope(text.match(/Forecast period:[^\n]+/)?.[0]||''):dateScope(request);
  const requestedPlace=!source&&weather?request.match(/\b(?:in|for)\s+([A-Z][A-Za-z .'-]+?)(?=\s+(?:in|on|during|for|late|early|January|February|March|April|May|June|July|August|September|October|November|December)\b|[?,;\n]|$)/)?.[1]?.trim():'';
  if(requestedPlace&&!/\band\b/i.test(requestedPlace)){current=requestedPlace;knownOwner=true;}
  for(const whole of text.split('\n')) {
    if(/^URL:|^Source:|^https?:\/\//i.test(whole.trim()))continue;
    // 2026-11-10: a link inside a line is an address, not values: "…on%202027-01-23%20returning…" in a
    // table cell was read as the percentage "01-23%". URL dates and times come in through urlTimeFacts.
    const line=whole.replace(/https?:\/\/[^\s<>"'|)\]]+/g,' ');
    if(/^\s*```|^\s*~~~/.test(line)){inFence=!inFence;continue;}if(inFence)continue;
    if(/^Title:/.test(line)){title=clean(line.slice(6));period=mergeDate(period,dateScope(title));continue;}
    if(/^Weather for /i.test(line)){current=line.match(/^Weather for (.+?)(?:,? from | \(local)/i)?.[1]||'';knownOwner=!!current;period=mergeDate(period,dateScope(line));continue;}
    const lineDate=dateScope(line),date=mergeDate(period,lineDate);
    if(/^\s*\|.*\|\s*$/.test(line)) {
      const cells=[...line.matchAll(/(?<=\|)([^|]*)(?=\|)/g)].map(c=>c[1]);
      if(cells.every(c=>/^\s*:?-+:?\s*$/.test(c)))continue;
      if(!headers){headers=cells.map(clean);continue;}
      const first=clean(cells[0]||''),rowDate=dateScope(first),dated=!!rowDate.month;
      const subject=dated?current:first;
      for(let i=1;i<cells.length;i++)out.push(...values(cells[i],{subject,knownOwner:dated?knownOwner:!!ownerWords(first).length,date:dated?mergeDate(period,rowDate):date,role:role(headers[i]),header:headers[i]||'',unit:unit(headers[i]||''),table:true,weather,climate,forecast,asked,source,userGiven,explicitDate:dated}));
      continue;
    }
    if(line.trim())headers=null;
    // "rental company Hertz**" (bold in an answer) names Hertz, not "Hertz**".
    const company=line.match(/\brental company\s+([^,;.+*]+?)(?=\s+(?:at|via)\b|[,;.+*]|$)/i)?.[1]?.trim();
    const prefix=line.match(/^\s*(?:[-*](?!\*)\s*|\d+[.)]\s*)?(?:\*\*)?([^:$|]{2,65}?)(?:\*\*)?:(?!\d{2}\b)\s*/)?.[1];
    const label=clean(prefix||'').replace(/\b(total|base|price|costs?|fees?|taxes|admission|entry|return|outbound|arrival|departure|highs?|lows?|opening|closing|pickup|pick up|dropoff|drop off)\b/gi,'').trim();
    // 2026-11-09: a heading such as "**Important Note:**" or "Recommendation:" names no company or place.
    // The figures after it belong to whatever the answer already named, never to an entity called "Note".
    const generic=/^(?:(?:an?|the|my|our|one|quick|important|key|final|overall|bottom|next|please|also|further|additional|other) )*(?:notes?|recommendations?|recommended|summary|tips?|warnings?|caveats?|caution|reminders?|disclaimers?|conclusions?|verdict|takeaways?|line|steps?|details?|results?|answer|why|heads up|fyi|in short|tl dr|update|status|context|reason|reasoning|explanation|what to do|what this means|important|attention|note well|nb|catch(?:es)?|keep in mind|good to know|bonus)$/.test(fold(label));
    // 2026-11-13: fetch_url's digest line "Page starts: 01 · Temperature | Daily high temperatures … from 46°F to
    // 50°F" (search.js) made "Page starts" the owner of Weatherspark's Rio Rancho normals, so the answer's correct
    // "Rio Rancho | 46–50°F" was shown as not confirmed. Tool labels name no place; the page title does.
    const toolLabel=/^(?:page starts|page text|page|url|snippet|excerpt|matched text|source|sources)$/.test(fold(label));
    const labelled=!generic&&!toolLabel&&!!ownerWords(label).length&&!dateScope(prefix).month&&!/^(now|forecast period)$/i.test(label);
    const subject=company||(labelled?label:current||title);
    // The item between the label's colon and the first price ("Chicken Drumsticks or Thighs"), see itemMatches.
    const item=labelled&&prefix?clean(line.slice(line.indexOf(prefix)+prefix.length).replace(/^\**\s*:\s*/,'').split(/\$\s?\d/)[0].replace(/\s[—–-]\s.*$|[—–]/g,' ')).trim():'';
    const owner=!!company||labelled||knownOwner,start=out.length;
    for(const part of line.split(/;\s*|,(?=\s*[A-Za-z])|\.(?=\s+[A-Z])/))out.push(...values(part,{subject,item,knownOwner:owner,date,role:role(part),header:part,unit:unit(part),table:false,weather,climate,forecast,asked,source,userGiven,explicitDate:!!lineDate.month}));
    // 2026-11-10: "picking up January 23, 2027 at 5:00 PM and returning January 26, 2027 at 7:00 AM" gave
    // both times the first date, so the user's own 7:00 AM return was shown as not confirmed. On a line
    // with several dates, a time belongs to the date written last before it. Times only: a price after
    // "Jan 23 to Jan 26" is for the whole stay.
    const days=[...line.matchAll(/\b20\d\d-\d\d-\d\d\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s*\d{1,2}(?:st|nd|rd|th)?(?:,?\s+20\d\d)?\b/gi)];
    if(days.length>1){let cursor=0;for(const f of out.slice(start)){if(f.type!=='time')continue;const at=line.indexOf(f.raw,cursor);if(at<0)continue;cursor=at+1;const d=days.filter(x=>x.index<at).at(-1);if(d)f.date={...f.date,...Object.fromEntries(Object.entries(dateScope(d[0])).filter(([,v])=>v))};}}
    // 2026-12-22 l7-flight-fixed: "$330 round trip — American, … — for 2 travelers: $660 total" gave the $330 the basis
    // "total" (see below), so the answer's correct "$330 per person" was shown as not confirmed. A price that times
    // the travelers makes that total is each person's.
    if(source) {
      const group=line.match(/\bfor (\d+) (?:travell?ers|people|persons|passengers|adults|guests)\b[^$\n]{0,20}\$\s*(\d[\d,]*(?:\.\d+)?)\s*total\b/i);
      if(group&&+group[1]>1)for(const f of out.slice(start))if(f.type==='price'&&!f.unit&&!f.role&&Math.abs(f.a*+group[1]-Number(group[2].replace(/,/g,'')))<=0.01*+group[1])f.unit='person';
    }
    // 2026-11-09: "$38 total via A …; also B $38, C $38" is one offer repeated per site. The repeats carry
    // no unit of their own, so a "$38 per day" claim matched them. On a source line with exactly one price
    // basis, the other prices of that line (not fees/taxes) share it.
    if(source) {
      const mine=out.slice(start).filter(f=>f.type==='price'),bases=[...new Set(mine.map(f=>f.unit).filter(Boolean))];
      if(bases.length===1)for(const f of mine)if(!f.unit&&!['fee','tax','deposit','budget'].includes(f.role)&&!/(?:\b(?:was|previously|originally|regular price|list price|optional insurance|budget))\s*[:=]?\s*$/i.test(f.fragment.slice(0,f.fragment.indexOf(f.raw))))f.unit=bases[0];
    }
  }
  // Explicit place + month + temperature prose is a concrete claim, including colloquial 80s/90s.
  for(const clause of text.split(/\n|(?<=[.!?])\s+/)) {
    const date=dateScope(clause);if(!date.month||/\?|\b(?:music|nostalgia|fashion|born|era)\b/i.test(clause))continue;
    const named=[...clause.matchAll(/\b(?:from|in|for|at)\s+([A-Z][A-Za-z]*(?:\s+[A-Z][A-Za-z]*){0,3})/g)].map(m=>m[1]).find(p=>!MONTHS.includes(p.slice(0,3).toLowerCase()));
    const initial=clause.match(/^\s*([A-Z][A-Za-z]*(?:\s+[A-Z][A-Za-z]*){0,3})\s*\(/)?.[1];
    const place=(named||initial||'').split(/\s+/).filter(w=>!MONTHS.includes(w.slice(0,3).toLowerCase())&&!/^(Title|Typical|Weather|Forecast|Highs?|Lows?|Daily|Daytime|Nighttime|Temps?|Temperatures?|Late|Early|Mid|You|It|We|They|This|That|These|Those|Here|There|Expect|The|In|During)$/i.test(w)).join(' ');
    if(!place)continue;
    const ctx={subject:place,knownOwner:true,date,role:'',unit:'',table:false,weather:true,climate,forecast,source,proseTemperature:true};
    if(weather||/temperature|weather|highs?|lows?|degrees|climate|normals|typical|average/i.test(clause)) {
      for(const m of clause.matchAll(/\b([1-9]\d)s(?:\s*(?:\/|to|and|[-–—])\s*([1-9]\d)s)?(?:\s*°?\s*([FC]))?\b/g))out.push({...ctx,type:'temperature',a:+m[1],b:+(m[2]||m[1])+9,unit:m[3]||'',raw:m[0],decades:true,context:clause});
      out.push(...values(clause,ctx).filter(c=>c.type==='temperature'));
    }
  }
  return out;
}
function valueMatches(a,b) {
  if(a.type==='admission'&&b.type==='price'&&b.a===0&&b.b===null&&b.role==='admission')return true;
  if(a.type!==b.type)return false;
  let x=b.a,y=b.b;
  if(a.type==='temperature'&&a.unit&&b.unit&&a.unit!==b.unit){const convert=v=>a.unit==='F'?v*9/5+32:(v-32)*5/9;x=convert(x);if(y!==null)y=convert(y);}
  else if(a.unit&&b.unit&&a.unit!==b.unit)return false;
  const decimals=(String(a.a).split('.')[1]||'').length;
  const tolerance=a.type==='temperature'?0.5:a.type==='price'||a.type==='percentage'?0.5*10**-decimals+1e-8:1e-8;
  if(a.decades) {
    const candidates=[{x,y}];
    // An unlabelled "90s" has uncertain units; accept a legitimate conversion instead of assuming locale.
    if(!a.unit&&b.unit){const convert=v=>b.unit==='C'?v*9/5+32:(v-32)*5/9;candidates.push({x:convert(x),y:y===null?null:convert(y)});}
    return candidates.some(v=>v.x>=a.a-tolerance&&v.x<=a.b+tolerance||(v.y!==null&&v.x<=a.a&&v.y>=a.b));
  }
  if(a.b!==null&&a.type!=='time')return y!==null&&Math.abs(a.a-x)<=tolerance&&Math.abs(a.b-y)<=tolerance;
  // A range endpoint may be quoted on its own; an interior value is not an exact daily prediction.
  return Math.abs(a.a-x)<=tolerance&&(a.type!=='time'||a.b===b.b)||(a.type!=='time'&&y!==null&&Math.abs(a.a-y)<=tolerance);
}
// 2026-11-10, real car answer: "**Best Option (if USAA waiver applies):** $40 total via Hertz (Kia Niro" was
// reported as "not confirmed" and sent back for ten minutes: the label was read as the owner although the
// line names the company the source gives $40 to. A line that names the source's owner is about that owner.
const namesOwner=(claim,fact)=>{const line=words(claim.header||'');return ownerWords(fact.subject).some(w=>line.includes(w));};
// 2026-12-24: "Chance of rain: 26%" was read as a place called "Chance of rain", and "EPSS 99.999%" under a CVE as another
// owner, so right values straight from a tool's own line were sent back. A label whose words all stand in the part of the
// source line that holds the value names a field; so does a source label right beside the value in the answer. Only that part
// counts: in "Budget $27 a day, Dollar $30 a day" the label Dollar still doesn't get Budget's $27.
// "Springfield, FL" asked, "Weather for Springfield, Missouri" read: the same town name, another state.
const stateIn=s=>{const t=String(s||'').match(/,\s*([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/)?.[1]||'';return STATES[t]||Object.values(STATES).find(x=>x===t)||'';};
const otherState=(a,b)=>!!a.asked&&!!stateIn(b.subject)&&stateIn(b.subject)!==a.asked;
const partWith=(text,raw)=>{const n=String(raw).match(/\d[\d,.]*/)?.[0]||String(raw);return String(text||'').split(/[;|]|,(?!\d)|\s(?:and|vs\.?|versus|than|but|while)\s/i).find(p=>p.includes(n))||'';};
const escaped=s=>String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function fieldLabel(a,b) {
  const label=ownerWords(a.subject),part=words(partWith(b.fragment,b.raw));
  if(label.length&&label.every(w=>part.includes(w)))return !otherState(a,b);
  const name=String(b.subject||'').trim();if(name.length<2)return false;
  const text=String(a.context||'').replace(/[*_`]/g,''),raw=escaped(String(a.raw).replace(/[*_`]/g,''));
  return new RegExp(`(?<!\\w)${escaped(name)}\\W{0,4}${raw}|${raw}\\W{0,4}${escaped(name)}(?!\\w)`,'i').test(text);
}
// "Total of fees: $3,390" is Ruvo's own sum of the amount column (for_each: "total $3,390.00 from 14 rows"), whatever the column
// holds; a single fee of that size is still another thing (2026-12-24). In "Total Spent" and "Total expenses" nobody is named,
// in "Aldi total" somebody is.
const ownSum=f=>/\btotal \S+ from \d+(?: of \d+)? rows\b/i.test(String(f.fragment||'')),summed=f=>/\b(?:total|sum|altogether|together|combined|in all)\b/i.test(String(f.fragment||''));
const GRAND=new Set('total totals sum overall grand all amount amounts spent spend spending cost costs paid pay payment payments expense expenses expenditure receipt receipts bill bills invoice invoices purchase purchases value combined'.split(' '));
const grandTotal=(claim,fact)=>ownSum(fact)&&summed(claim)&&ownerWords(claim.subject).every(w=>GRAND.has(w));
function compatible(a,b) {
  if(a.knownOwner&&b.knownOwner&&!subjectMatches(a.subject,b.subject)&&!namesOwner(a,b)&&!itemMatches(a,b)&&!fieldLabel(a,b)&&!grandTotal(a,b)&&!grandTotal(b,a))return false;
  // 2026-11-10: a car is "returned" at its "drop-off" time: one moment under two names.
  const flightReturn=f=>f.role==='return'&&/\b(?:return|inbound)\s+flight[^.;,\n]{0,30}$/i.test(String(f.fragment||'').split(f.raw)[0]);
  const alike=(x,y)=>[x,y].every(r=>['base','total'].includes(r))||(a.type==='time'&&[x,y].every(r=>['return','dropoff'].includes(r))&&!flightReturn(a)&&!flightReturn(b));
  if(a.role&&b.role&&a.role!==b.role&&!alike(a.role,b.role)&&!((ownSum(a)&&summed(b))||(ownSum(b)&&summed(a))))return false;
  if((a.type!=='time'||a.explicitDate)&&a.date.month&&b.date.month&&!(a.date.months||[a.date.month]).some(m=>(b.date.months||[b.date.month]).includes(m)))return false;
  if((a.type!=='time'||a.explicitDate)&&a.date.year&&b.date.year&&a.date.year!==b.date.year&&!(a.climate===true&&!b.forecast))return false;
  if((a.type!=='time'||a.explicitDate)&&a.date.day&&b.date.day&&a.date.day!==b.date.day&&!(a.climate===true&&!b.forecast))return false;
  if(a.type==='temperature'&&a.table&&a.date.day&&a.b===null&&b.climate===true&&!b.date.day)return false;
  if(a.type==='temperature'&&((a.climate===true&&b.forecast)||(a.forecast&&a.climate!==true&&b.climate===true)))return false;
  return true;
}
const scopeMatches=(a,b)=>compatible(a,b);

// 2026-11-10: individually sourced fields can still be a fabricated offer when joined across rows.
// Require explicit rows, known names and an unambiguous single pair; prose/unknown model names abstain.
const rowName=s=>fold(String(s).replace(/https?:\/\/\S+/g,'').replace(/^\s*(?:[-*]|\d+[.)])\s*/,''));
const hasName=(text,name)=>name.length>=2&&(' '+rowName(text)+' ').includes(' '+rowName(name)+' ');
function rowPrices(text) {
  return [...String(text).matchAll(/([$£€])\s*(\d[\d,]*(?:\.\d+)?)([kK])?|\b(USD|CAD|EUR|GBP)\s+(\d[\d,]*(?:\.\d+)?)([kK])?/g)]
    .map(m=>({raw:m[0],n:Number((m[2]||m[5]).replace(/,/g,''))*(m[3]||m[6]?1000:1),tolerance:0.5*(m[3]||m[6]?1000:1)*10**-((m[2]||m[5]).split('.')[1]||'').length+1e-8,currency:({$:'USD','£':'GBP','€':'EUR'})[m[1]]||m[4]}));
}
export function rowBindingIssues(answer,records) {
  const rows=[];
  for(const r of records.filter(r=>r.kind==='source')) {
    let headers=null;
    for(const line of r.text.split('\n')) {
      const cells=line.replace(/^\s*\||\|\s*$/g,'').split(/\s*\|\s*/);
      if(cells.length>=3) {
        if(cells.every(c=>/^\s*:?-+:?\s*$/.test(c)))continue;
        if(!rowPrices(line).length){headers=cells.map(fold);continue;}
        const sellerIndex=headers?.findIndex(h=>/^(seller|company|provider|store|retailer|airline|employer|hotel)$/.test(h));
        const itemIndex=headers?.findIndex(h=>/^(item|product|model|plan|room|flight|job|role|title|position)$/.test(h));
        const priceIndex=headers?.findIndex(h=>/^(price|pay|salary|total|fare|cost)(?: |$)/.test(h));
        const seller=cells[sellerIndex>=0?sellerIndex:0],item=cells[itemIndex>=0?itemIndex:1];
        const price=rowPrices(priceIndex>=0?cells[priceIndex]:cells.find(c=>rowPrices(c).length)||'')[0];
        if(seller&&item&&price&&!rowPrices(seller).length&&!rowPrices(item).length)rows.push({seller:clean(seller),item:clean(item),price,line});
        continue;
      }
      headers=null;
      // Numbered/listed price-first records and labelled seller/item records are rows too.
      const car=line.match(/^\s*(?:[-*]|\d+[.)])\s+.*?—\s*([^,(;]+).*?\brental company\s+([^,;.+]+)/i);
      const labelled=line.match(/\b(?:seller|company|provider|store|airline|employer)\s*:\s*([^;|]+)[;|]\s*(?:item|product|model|plan|room|flight|job|role|title)\s*:\s*([^;|]+)/i);
      const product=line.match(/^\s*-\s+([^:$]+):\s*\$[\d,.]+[^:]*:\s*(.+?)(?:\s+https?:\/\/|$)/);
      const price=rowPrices(line)[0],seller=car?.[2]||labelled?.[1]||product?.[1],item=car?.[1]||labelled?.[2]||product?.[2];
      if(price&&seller&&item)rows.push({seller:clean(seller),item:clean(item),price,line});
    }
  }
  const names=key=>[...new Set(rows.map(r=>r[key]))];
  const unique=(line,key)=>{const all=names(key).filter(n=>hasName(line,n));return all.filter(n=>!all.some(longer=>rowName(longer)!==rowName(n)&&hasName(longer,n)));};
  const issues=[];
  for(const line of String(answer).split('\n')) {
    if(/\?|\b(?:not|never|incorrect|unconfirmed|instead|wrong|rather than)\b/i.test(line))continue;
    const sellers=unique(line,'seller'),items=unique(line,'item'),prices=rowPrices(line);
    if(sellers.length!==1||items.length!==1||prices.length!==1)continue;
    const [seller]=sellers,[item]=items,[price]=prices;
    const same=r=>r.price.currency===price.currency&&Math.abs(r.price.n-price.n)<=price.tolerance;
    if(rows.some(r=>rowName(r.seller)===rowName(seller)&&rowName(r.item)===rowName(item)&&same(r)))continue;
    if(!rows.some(same))continue; // The normal price checker handles a wholly unknown price.
    const correct=rows.find(r=>rowName(r.seller)===rowName(seller)&&same(r))||rows.find(r=>rowName(r.item)===rowName(item)&&same(r))||rows.find(r=>rowName(r.seller)===rowName(seller)&&rowName(r.item)===rowName(item));
    if(!correct)continue;
    const source=`${correct.seller} | ${correct.item} | ${correct.price.raw}`;
    issues.push({kind:'scope',value:`${seller} | ${item} | ${price.raw} (source row: ${source})`,actual:`The seller, item and price do not occur together in any source row. Correct source row: ${source}.`});
  }
  return issues;
}

// 2026-11-10: check explicit elapsed claims, not suggested buffers or ambiguous local flight times.
const elapsedRoles=s=>[...String(s).matchAll(/\b(land(?:s|ed|ing)?|arriv(?:e|es|al)|pick[ -]?up|drop[ -]?off|check[ -]?in|check[ -]?out|depart(?:s|ure)?|start|end|finish)\b/gi)].map(m=>({at:m.index,role:/land|arriv/i.test(m[1])?'arrival':/pick/i.test(m[1])?'pickup':/drop/i.test(m[1])?'dropoff':/check[ -]?in/i.test(m[1])?'checkin':/check/i.test(m[1])?'checkout':/depart/i.test(m[1])?'departure':/start/i.test(m[1])?'start':'end'}));
function elapsedClocks(text) {
  return [...String(text).matchAll(/\b(\d{1,2}):(\d\d)(?:\s*([ap])\.?m\.?)?\b|\b(\d{1,2})\s*([ap])\.?m\.?\b/gi)].flatMap(m=>{
    const h=Number(m[1]||m[4]),min=Number(m[2]||0),ap=m[3]||m[5];
    if(min>59||h>23||ap&&(h<1||h>12)||!ap&&h<13&&!/^0\d/.test(m[1]))return [];
    const before=String(text).slice(Math.max(0,m.index-70),m.index),after=String(text).slice(m.index+m[0].length,m.index+m[0].length+24);
    // The date written right after the time ("departs at 8:40 AM on Monday, January 26") belongs to it; else
    // the last one before it. Taking the earlier January 23 for that departure called "6:40 AM (2 hours
    // before departure)" 70 hours (2026-11-12).
    const tail=String(text).slice(m.index+m[0].length,m.index+m[0].length+40),next=elapsedDates(tail).find((d)=>/^[\s,]*(?:on\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\s+)?$/i.test(tail.slice(0,tail.indexOf(d.raw))));
    const minute=(ap?(h%12)+(/p/i.test(ap)?12:0):h)*60+min,date=next||elapsedDates(String(text).slice(0,m.index)).at(-1);
    return [{raw:m[0],minute,stamp:date?.year?date.n+minute*60000:null,role:elapsedRoles(before).at(-1)?.role||elapsedRoles(after)[0]?.role||''}];
  });
}
function elapsedDates(text) {
  const out=[];
  for(const m of String(text).matchAll(/\b20\d\d-\d\d-\d\d\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+20\d\d)?\b/gi)) {
    const d=dateScope(m[0]);if(!d.day||!d.month)continue;const y=d.year||2001,n=Date.UTC(y,d.month-1,d.day),check=new Date(n);
    if(check.getUTCMonth()!==d.month-1||check.getUTCDate()!==d.day)continue;
    out.push({raw:m[0],...d,n});
  }
  return out;
}
export function elapsedTimeIssues(answer,request='') {
  const issues=[];
  for(const line of String(answer).split(/\n|(?<=[.!?])\s+(?=[A-Z])/)) {
    if(/\?|\b(?:about|approximately|around|roughly|at least|up to|buffer|allow|recommend|suggest|time zones?|timezone|not|never|incorrect|wrong|unconfirmed|minimum|maximum|deposit|prepaid|complimentary|penalty|cancellation)\b|[~≈]|\d\s*[-–]\s*\d+\s*(?:minutes?|hours?|days?|nights?)/i.test(line))continue;
    for(const m of line.matchAll(/\b(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|days?|nights?)(?:\s+(?:and\s+)?(\d+)\s*(?:minutes?|mins?))?\b/gi)) {
      const unit=m[2].toLowerCase(),clock=/min|hour|hr/.test(unit);
      if(m[3]&&!/hour|hr/.test(unit))continue;
      if(!/\b(?:after|before|between|elapsed|duration|from)\b/i.test(line)&&!(unit.startsWith('night')&&/stay|hotel|check.?in|check.?out/i.test(line+' '+request)))continue;
      let actual,ends;
      if(clock) {
        const local=elapsedClocks(line),roles=[...new Set(elapsedRoles(line).map(x=>x.role))];
        let times=local;
        if(local.length!==2){if(roles.length!==2)continue;const all=[...elapsedClocks(request),...elapsedClocks(answer)];times=roles.map(r=>{const found=all.filter(t=>t.role===r),values=new Set(found.map(t=>t.minute));const dated=new Set(found.filter(t=>t.stamp!==null).map(t=>t.stamp));return values.size===1&&dated.size<=1?found.find(t=>t.stamp!==null)||found[0]:null;});}
        if(times.length!==2||times.some(t=>!t))continue;
        if(times.some(t=>t.role==='departure')&&times.some(t=>t.role==='arrival')&&/flight/i.test(line+' '+request))continue;
        // Travel times are local clocks in two time zones (2026-11-23: "Leaves 7:00 AM ... arrives 12:18 PM (1 stop in Houston,
        // 7 hr 18 min)" on PNS to SFO was "corrected" to 5.3 hr): abstain on a flight's own leave and arrive times, or a line
        // with stops or a route. A pickup "30 minutes after landing" stays checked (same place, same clock).
        if((/\b(?:leaves?|departs?|departure|takes? off)\b/i.test(line)&&/\b(?:arrives?|arrival|lands?)\b/i.test(line))||/\b(?:\d+\s+stops?|stops? in|nonstop|non-stop|layovers?)\b|\b[A-Z]{3}\s*(?:→|->)\s*[A-Z]{3}\b/i.test(line))continue;
        if(/\b(?:time ?zones?|timezone|UTC[+-]|GMT[+-]|[ECMP][SD]T)\b/i.test(line+' '+request))continue;
        actual=times.every(t=>t.stamp!==null)?Math.abs(times[1].stamp-times[0].stamp)/60000:Math.abs(times[1].minute-times[0].minute);if(!times.every(t=>t.stamp!==null)&&actual>12*60)continue; // overnight needs dates; abstain.
        actual=/hour|hr/.test(unit)?actual/60:actual;ends=times.map(t=>t.raw).join(' and ');
      } else {
        if(unit.startsWith('day')&&elapsedClocks(line+'\n'+request).length)continue; // billing/calendar days can round partial clock days.
        const local=elapsedDates(line),dates=local.length===2?local:[...elapsedDates(request),...elapsedDates(answer)];
        const unique=[...new Map(dates.map(d=>[d.n,d])).values()];if(unique.length!==2)continue;
        const [a,b]=unique;
        if(!a.year&&!b.year&&(b.month<a.month||a.month===2||b.month===2||a.month<3&&b.month>2))continue;
        if(!!a.year!==!!b.year)continue;
        actual=Math.abs(b.n-a.n)/86400000;ends=unique.map(d=>d.raw).join(' and ');
      }
      const stated=Number(m[1])+Number(m[3]||0)/60;
      if(Math.abs(stated-actual)<0.00001)continue;
      const corrected=Number(actual.toFixed(4));
      issues.push({kind:'scope',value:`${m[0]} (correct: ${corrected} ${unit})`,actual:`Elapsed time between ${ends} is ${corrected} ${unit}, not ${m[0]}.`});
    }
  }
  return issues;
}

// 2026-11-10: rankings require comparable rows, not a number found elsewhere in a page.
// Keep blocks, columns, units and path parents separate; uncertain qualifiers abstain.
function comparisonValues(text,heading='') {
  const out=[],s=clean(text).replace(/https?:\/\/\S+/g,' '),role=t=>/\b(?:leaves|depart\w*|outbound)\b/i.test(t)?'departure':/\b(?:arriv\w*|inbound)\b/i.test(t)?'arrival':fold(t);
  for(const m of s.matchAll(/([$£€])\s*(\d[\d,]*(?:\.\d+)?)/g)) {
    const near=s.slice(m.index+m[0].length,m.index+m[0].length+20),basis=near.match(/^\s*(?:\/|per\s+)(day|night|month|year|hour)\b/i)?.[1]||(/\btotal|round trip\b/i.test(s)?'total':'');
    out.push({n:+m[2].replace(/,/g,''),unit:m[1]+'|'+basis,type:'price',key:fold(heading)||'price',raw:m[0]});
  }
  for(const m of s.matchAll(/\b(\d{1,2}):(\d\d)(?:\s*([AP])\.?M\.?)?\b/gi)) {
    if(+m[2]>59||m[3]&&(+m[1]<1||+m[1]>12)||!m[3]&&(+m[1]>23||+m[1]<13&&!/^0/.test(m[1])))continue;
    const before=s.slice(Math.max(0,m.index-25),m.index),key=role(heading)||role(before.match(/(?:leaves|depart\w*|arriv\w*|outbound|inbound)\W*$/i)?.[0]||'')||'time';
    out.push({n:(m[3]?(+m[1]%12+(/p/i.test(m[3])?12:0)):+m[1])*60+(+m[2]),unit:'clock',type:'time',key,raw:m[0]});
  }
  for(const m of s.matchAll(/\b(\d[\d,]*(?:\.\d+)?)\s*(KiB|MiB|GiB|TiB|KB|MB|GB|TB|bytes?|milliseconds?|ms|seconds?|secs?|minutes?|mins?|hours?|hrs?|km\/h|mph)\b/gi)) {
    if(/\d\s*[-–]\s*$/.test(s.slice(0,m.index)))continue;
    let unit=m[2].toLowerCase(),n=+m[1].replace(/,/g,''),type='size';
    if(/^(?:millisecond|ms)/.test(unit)){unit='seconds';n/=1000;type='duration';}
    else if(/^(?:second|sec)/.test(unit)){unit='seconds';type='duration';}
    else if(/^(?:minute|min)/.test(unit)){unit='seconds';n*=60;type='duration';}
    else if(/^(?:hour|hr)/.test(unit)){unit='seconds';n*=3600;type='duration';}
    else if(/mph|km\/h/.test(unit))type='speed';
    const before=s.slice(Math.max(0,m.index-45),m.index),basis=/\blogical\s*$/i.test(before)?'logical':/\ballocated\s*$/i.test(before)?'allocated':'';
    out.push({n,unit,type,key:fold(heading)||basis||type,raw:m[0]});
  }
  return out;
}
const comparisonStem=s=>fold(s).replace(/\bsub /g,'').split(' ').map(w=>w.replace(/s$/,'')).join(' ');
export function comparisonRows(records) {
  const groups=new Map();
  for(const [ri,r] of records.filter(r=>r.kind==='source').entries()) {
    let block=0,headers=null,heading='',intro='';
    for(const raw of r.text.split('\n')) {
      const line=clean(raw);if(!intro&&line&&!/https?:\/\/|^COUNTS:/.test(line)&&!/^\s*(?:[-*]|\d+[.)])\s+/.test(line))intro=line;const cells=line.replace(/^\||\|$/g,'').split(/\s*\|\s*/);
      if(cells.length>1&&cells.every(c=>/^:?-+:?$/.test(c)))continue;
      const rowish=cells.length>1||/^\s*(?:[-*]|\d+[.)])\s+/.test(line),values=comparisonValues(line);
      if(!rowish||!values.length){if(line&&cells.length>1&&!values.length)headers=cells;else {block++;headers=null;if(line)heading=line;}continue;}
      const bare=line.replace(/^\s*(?:[-*]|\d+[.)])\s+/,''),dash=bare.match(/^[^—]+—\s*([^,;]+)(?:,|$)/);
      const label=clean(cells.length>1?cells.find(c=>c&&!comparisonValues(c).length&&!/^(?:complete|partial)\b/i.test(c))||'':dash?.[1]||bare.split(/\s*[:(]\s*|\s+\$|\s+\d/)[0]).replace(/^\s*(?:[-*]|\d+[.)])\s+/, '');
      if(!label||label.length<2)continue;
      const parent=/^(?:[A-Za-z]:[\\/]|\/)/.test(label)?path.win32.dirname(label.replace(/\//g,'\\')).toLowerCase():'';
      for(const [ci,cell] of (cells.length>1?cells:[line]).entries())for(const v of comparisonValues(cell,headers?.[ci]||'')) {
        if(v.type==='time'&&/\b(?:UTC|GMT|[ECMP][SD]T)\b/.test(line+' '+heading))continue;
        const d=dateScope(line),period=d.month?[d.year||'',d.month,d.day||''].join('-'):'';
        const id=[ri,block,parent,period,ci,v.key,v.unit].join('|');if(!groups.has(id))groups.set(id,{id,key:v.key,unit:v.unit,type:v.type,context:intro+' '+heading+' '+(headers||[]).join(' '),rows:[]});
        groups.get(id).rows.push({label,line:raw.trim(),...v});
      }
    }
  }
  // Two values in one row are not two comparable offers; ambiguous row/column data abstains.
  return [...groups.values()].filter(g=>g.rows.length>=1&&new Set(g.rows.map(r=>r.line)).size===g.rows.length);
}
const EXTREME=/\b(most expensive|least expensive|cheapest|earliest|latest|fastest|slowest|largest|smallest|highest|lowest)\b/gi;
function comparisonRestricted(text,match,g) {
  if(/\b(?:of|among|within|with|without|only|because|could|eligible|available|excluding|except)\b/i.test(text))return true;
  const tail=text.slice(match.index+match[0].length).split(/\b(?:is|was|at)\b|[():,.;$\d—]/i)[0].trim();
  const allowed=new Set(comparisonStem((g.context.match(/\b[A-Za-z][A-Za-z-]*s\b/gi)||[]).join(' ')+' '+g.key+' item row result entry option choice one overall').split(' '));
  return comparisonStem(tail).split(' ').filter(Boolean).some(w=>!allowed.has(w));
}
function comparisonColumn(g,text) {
  const departure=/\b(?:departure|departures|departing|outbound)\b/i.test(text),arrival=/\b(?:arrival|arrivals|arriving|inbound)\b/i.test(text);
  return g.type!=='time'||departure===arrival||g.key===(departure?'departure':'arrival');
}
function comparableGroup(g,term) {
  if(/expensive|cheap/.test(term))return g.type==='price';
  if(/earl|latest/.test(term))return g.type==='time';
  if(/fast|slow/.test(term))return ['speed','duration'].includes(g.type);
  return ['size','duration','price','speed'].includes(g.type);
}
const comparisonDirection=(g,term)=>/most expensive|latest|largest|highest|slowest/.test(term)?(term==='slowest'&&g.type==='speed'?-1:1):term==='fastest'&&g.type==='speed'?1:-1;
const comparisonHas=(line,row)=>hasName(line,row.label)&&comparisonValues(line).some(v=>v.unit===row.unit&&Math.abs(v.n-row.n)<1e-7);
export function rowComparisonIssues(answer,records,request='') {
  const groups=comparisonRows(records),issues=[],lines=String(answer).split('\n');
  const add=(claim,best,why)=>{const value=`${claim} (source row: ${best.line})`;if(!issues.some(i=>i.value===value))issues.push({kind:'scope',value,actual:why+' Source row: '+best.line});};
  for(const line of lines)for(const m of line.matchAll(EXTREME)) {
    if(/\?|\b(?:not|never|incorrect|wrong|unconfirmed)\b/i.test(line))continue;
    const term=m[0].toLowerCase(),candidates=groups.filter(g=>comparableGroup(g,term)&&comparisonColumn(g,line)&&!comparisonRestricted(line,m,g)&&g.rows.some(r=>comparisonHas(line,r)));
    if(new Set(candidates.map(g=>{const dir=comparisonDirection(g,term),best=g.rows.reduce((a,b)=>dir*b.n>dir*a.n?b:a);return g.unit+'|'+best.line;})).size!==1)continue;
    for(const g of candidates){const mine=g.rows.filter(r=>comparisonHas(line,r));if(mine.length!==1)continue;const dir=comparisonDirection(g,term),best=g.rows.reduce((a,b)=>dir*b.n>dir*a.n?b:a);if(dir*best.n>dir*mine[0].n)add(`${mine[0].label} is ${term}`,best,'Another comparable row beats this superlative.');}
  }
  for(const m of String(request).matchAll(EXTREME)) {
    const term=m[0].toLowerCase(),candidates=groups.filter(g=>comparableGroup(g,term)&&comparisonColumn(g,request)&&!comparisonRestricted(request,m,g)&&g.rows.filter(r=>lines.some(l=>comparisonHas(l,r))).length>=2);
    if(new Set(candidates.map(g=>{const dir=comparisonDirection(g,term),best=g.rows.reduce((a,b)=>dir*b.n>dir*a.n?b:a);return g.unit+'|'+best.line;})).size!==1)continue;
    for(const g of candidates){const dir=comparisonDirection(g,term),best=g.rows.reduce((a,b)=>dir*b.n>dir*a.n?b:a),ties=g.rows.filter(r=>r.n===best.n);
      if(ties.some(r=>lines.some(l=>comparisonHas(l,r))))continue;
      if(lines.some(l=>hasName(l,best.label)&&/\b(?:excluded|skipped|omitted|unavailable|ineligible|because|due to|not chosen|not included)\b/i.test(l)))continue;
      add(`Requested ${term} row omitted`,best,'The answer lists comparable results but leaves out the requested extreme without explaining its exclusion.');
    }
  }
  return issues;
}
// 2026-11-10: a real disk answer called a 98.5 GB folder "the largest single sub-folder" while the same
// result listed 177.7 and 110.4 GiB folders elsewhere in the tree. Sibling groups alone never see that.
// Unqualified claims only; folders above or below the named one are the same bytes and never rivals.
export function pathRankIssues(answer,records) {
  const groups=comparisonRows(records).filter(g=>g.type==='size'),issues=[];
  const isPath=l=>/^(?:[A-Za-z]:[\\/]|\/)/.test(l),canon=l=>l.replace(/\//g,'\\').replace(/\\+$/,'').toLowerCase();
  const rows=groups.flatMap(g=>g.rows.filter(r=>isPath(r.label)).map(r=>({...r,record:g.id.split('|')[0],key:g.key,path:canon(r.label)})));
  if(rows.length<2)return issues;
  for(const line of String(answer).split('\n'))for(const m of line.matchAll(/\b(largest|biggest|smallest)\b/gi)) {
    if(/\?|\b(?:not|never|incorrect|wrong|unconfirmed|of|among|within|inside|under|in|with|without|only|excluding|except|after|second|third|next)\b/i.test(line))continue;
    const sizes=[...clean(line).matchAll(/\b(\d[\d,]*(?:\.(\d+))?)\s*(GiB|GB|MiB|MB|TiB|TB)\b/gi)].map(v=>({n:+v[1].replace(/,/g,''),tol:0.5*10**-(v[2]||'').length+1e-9,unit:v[3].toLowerCase().replace('ib','b')}));
    const mine=rows.filter(r=>hasName(line,path.win32.basename(r.path))&&sizes.some(v=>v.unit===r.unit.replace('ib','b')&&Math.abs(v.n-r.n)<=v.tol));
    if(new Set(mine.map(r=>r.path)).size!==1)continue;
    const dir=/smallest/i.test(m[0])?-1:1,me=mine[0],related=(x,y)=>x===y||x.startsWith(y+'\\')||y.startsWith(x+'\\');
    const rivals=rows.filter(r=>r.record===me.record&&r.unit===me.unit&&r.key===me.key&&!related(r.path,me.path)&&dir*r.n>dir*me.n+me.n*1e-6);
    if(!rivals.length)continue;
    const best=rivals.reduce((x,y)=>dir*y.n>dir*x.n?y:x),value=`${path.win32.basename(me.label.replace(/\//g,'\\'))} is ${m[0].toLowerCase()} (source row: ${best.line})`;
    if(!issues.some(i=>i.value===value))issues.push({kind:'scope',value,actual:'The same result lists a folder outside this one that beats the claim. Source row: '+best.line});
  }
  return issues;
}
// A code is not a city-name expansion the model may invent. Restrict to explicit code syntax
// on an identified row; headings, currency/unit tokens and ordinary acronyms are not code claims.
export function unlistedRowCodes(answer,records,request='') {
  const sources=records.filter(r=>r.kind==='source'),known=request+'\n'+sources.map(r=>r.text).join('\n'),groups=comparisonRows(sources),issues=[];
  let headers=[];
  for(const raw of String(answer).split('\n')) {
    const line=clean(raw).replace(/https?:\/\/\S+/g,' '),cells=line.replace(/^\||\|$/g,'').split(/\s*\|\s*/);
    if(cells.length>1&&!comparisonValues(line).length){if(!cells.every(c=>/^:?-+:?$/.test(c)))headers=cells;continue;}
    if(!groups.some(g=>g.rows.some(r=>hasName(line,r.label))))continue;
    for(const m of line.matchAll(/\b[A-Z]{2,4}\b/g)) {
      const code=m[0],before=line.slice(0,m.index),after=line.slice(m.index+code.length),ci=before.split('|').length-1-(line.startsWith('|')?1:0);
      const explicit=/\b(?:via|through|code|symbol|ticker)\s*[:=]?\s*$/i.test(before)||code.length===3&&/\b(?:in|at)\s+$/.test(before)||/\(\s*$/.test(before)&&/^\s*\)/.test(after)||/\b(?:code|symbol|ticker|via)\b/i.test(headers[ci]||'');
      if(Intl.supportedValuesOf('currency').includes(code))continue;
      if(!explicit||/[\d:]\s*$/.test(before)||/^\s*[\d$]/.test(after)||/^(?:AM|PM|USB|FAQ)$/.test(code))continue;
      if(new RegExp('\\b'+code+'\\b','i').test(known))continue;
      if(!issues.some(i=>i.value===code))issues.push({kind:'scope',value:code,actual:'This row introduces a code not stated in the request or any independent tool result; use the sourced name instead.'});
    }
    if(cells.length===1)headers=[];
  }
  return issues;
}

// 2026-11-10: entering a form's text fields is not evidence that a document was rewritten/uploaded.
// This proves only that a matching action ran, never that the new document's factual content is true.
export function unbackedChanges(answer,records,{authoredPaths=[]}={}) {
 const clean=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\*\*|__/g,''),out=[];
 const target=/\b(?:resume|cv|cover[ -]letter|spreadsheet|workbook|worksheet|summary|document|file|report|letter|form|application)\b|(?:[\w.-]+\.(?:docx?|xlsx?|csv|ods|odt|pdf|txt|md|pptx?))\b/i;
 const kind=s=>/\bresume\b|\bcv\b/i.test(s)?'resume':/cover[ _-]?letter/i.test(s)?'cover letter':/spreadsheet|workbook|worksheet|\.(?:xlsx?|csv|ods)\b/i.test(s)?'spreadsheet':/\bsummary\b/i.test(s)?'summary':/\bform\b|\bapplication\b/i.test(s)?'form':'document';
 const matches=(claim,p,details='')=>{const exact=claim.match(/[\w.-]+\.(?:docx?|xlsx?|csv|ods|odt|pdf|txt|md|pptx?)\b/i)?.[0];if(exact)return clean(path.win32.basename(String(p))).toLowerCase()===exact.toLowerCase();const k=kind(claim),s=(clean(path.win32.basename(String(p)))+' '+clean(details)).replace(/[_-]/g,' ');return k==='document'?!!p:k==='summary'?/summary/i.test(s)||/\.(?:docx?|md|txt|odt)$/i.test(p):kind(s)===k;};
 const success=r=>r.kind!=='error'&&!/^(?:Error:|Not run:|Denied|Refused|\[(?:exit code [1-9]|killed|stopped))/i.test(String(r.text).trim());
 let fence=false;
 for(const raw of String(answer).split('\n')){
  if(/^\s*(?:```|~~~)/.test(raw)){fence=!fence;continue;}if(fence)continue;
  for(const line of clean(raw).split(/(?<=[.!?])\s+/)){
   if(/^\s*(?:>|["'“])/.test(line)||/\?|\b(?:not|never|didn't|haven't|wasn't|unchanged|unmodified|failed|unable|can|could|will|would|should|may|might|plan|intend|recommend|suggest|pending)\b/i.test(line)||/\b(?:page|source|site|text|quote|message|document|log|result|report)\s+(?:says|states|reads|shows|reports)\b/i.test(line)||/^\s*(?:[-*]\s*)?(?:you\b|please\b|to\b)/i.test(line))continue;
   const verb=line.match(/\b(?:added|updated|edited|rewrote|rewritten|revised|tailored|changed|attached|uploaded|filled|inserted|replaced|created|saved|wrote|written)\b/i),thing=line.match(target);if(!verb||!thing)continue;
   const prefix=line.slice(0,verb.index).replace(/^\s*(?:[-*]|\d+[.)])\s*/,''),self=/\b(?:I|we)(?:['’]ve| have| had)?\s+(?:(?:just|already|successfully)\s+)?$/i.test(prefix)||!prefix.trim()||thing.index<=verb.index&&target.test(prefix)&&/^\s*(?:the |my |your )?(?:resume|cv|cover[ -]letter|spreadsheet|workbook|worksheet|summary|document|file|report|letter|form|application|[\w.-]+\.[a-z]+)\b/i.test(prefix);
   if(!self||/\bby\s+(?!(?:me|us|the agent)\b)\S+/i.test(line))continue;
   const upload=/attached|uploaded/i.test(verb[0]),k=kind(line);
   const backed=records.some(r=>{if(!success(r))return false;const a=r.args||{},text=String(r.text||'');
    if(!upload&&['write_file','edit_file','create_document'].includes(r.name)&&/^(?:Created|Updated|Edited|Wrote|Written)\b/m.test(text)&&matches(line,a.path||''))return true;
    if(upload&&r.name==='browser_upload'&&/^Attached\b/m.test(text)&&matches(line,a.path||'',a.field||''))return true;
    if(['fill_form','job_hunt'].includes(r.name)){
     if(upload)return text.split('\n').some(l=>/^\s*-\s+[^:\n]+:\s*attached\s+/i.test(l)&&matches(line,l.match(/attached\s+(.+)/i)?.[1]||'',l));
     if(k==='form')return /^Filled [1-9]\d* fields?:/m.test(text);
     if(k==='summary')return /^\s*-\s+[^:\n]*summary[^:\n]*:\s*\S+/im.test(text);
    }
    return false;
   })||!upload&&authoredPaths.some(p=>matches(line,p));
   if(!backed){const searched=upload?'a successful attachment/upload naming the matching file':'a successful write/edit/create of a matching '+k;out.push({kind:'unbacked change',value:line.trim(),note:line.trim()+' (no matching '+(upload?'attachment/upload':'write/edit')+' recorded)',actual:'Looked for '+searched+' in this task; none was recorded. Form fields entered do not prove a document was changed or attached.'});}
  }
 }
 return out;
}

function calculationSupports(claim,records,facts,request) {
  if(claim.type!=='price'||!['total','base',''].includes(claim.role)||claim.b!==null)return false;
  const owned=facts.filter(f=>f.type==='price'&&scopeMatches({...claim,role:''},{...f,role:''}));
  const allowed=new Set(owned.map(f=>f.a));
  const counts=new Map();
  for(const m of String(request).matchAll(/\b(\d+)\s+(nights?|days?|people|persons?|travell?ers?|guests?|adults?|months?|weeks?)\b/gi)){allowed.add(+m[1]);counts.set(+m[1],m[2].toLowerCase().replace(/s$/,''));}
  if(!owned.length)return false;
  const vars=new Map();
  for(const r of records.filter(r=>r.name==='run_python')) {
    const code=String(r.args.code||'');
    for(const m of code.matchAll(/^\s*(\w+)\s*=\s*(\d+(?:\.\d+)?)\s*(?:#.*)?$/gm))vars.set(m[1],+m[2]);
    for(const m of code.matchAll(/\b(\w+(?:\.\d+)?)\s*([+*/-])\s*(\w+(?:\.\d+)?)\b/g)) {
      const a=vars.get(m[1])??Number(m[1]),b=vars.get(m[3])??Number(m[3]);if(!allowed.has(a)||!allowed.has(b))continue;
      const money=v=>owned.filter(f=>f.a===v),count=v=>counts.get(v);
      // Dollars times dollars cannot establish a total. Units must survive a calculation too.
      if(m[2]==='*'&&!((count(b)&&money(a).some(f=>!f.unit||f.unit===count(b)))||(count(a)&&money(b).some(f=>!f.unit||f.unit===count(a)))))continue;
      if(m[2]==='/'&&!(count(b)&&money(a).length))continue;
      if((m[2]==='+'||m[2]==='-')&&!money(a).some(x=>money(b).some(y=>x.unit===y.unit)))continue;
      const value=m[2]==='+'?a+b:m[2]==='-'?a-b:m[2]==='*'?a*b:a/b;
      if(Math.abs(value-claim.a)<=0.01)return true;
    }
  }
  return false;
}
export function calculatedFacts(answer,evidence,{request='',context='',...options}={}) {
  const records=evidenceRecords(evidence,{...options,request}),sources=records.filter(r=>r.kind==='source');
  if(context)sources.push({name:'user',text:statedContext(context)+'\n'+urlTimeFacts(context)});
  if(request)sources.push({name:'user',text:request+'\n'+urlTimeFacts(request)});
  const facts=sources.flatMap(r=>frames(r.text,{source:true,name:r.name}));
  return frames(answer,{request}).filter(c=>calculationSupports(c,records,facts,request)).map(c=>`${c.subject||'Requested item'} ${c.role||'calculated price'}: ${c.raw} (arithmetic checked from source amounts and user-specified counts; not an external quote)`).join('\n');
}
export function assessGrounding(answer,evidence,{request='',context='',...options}={}) {
  const records=evidenceRecords(evidence,{...options,request}),sources=records.filter(r=>r.kind==='source');
  if(context)sources.push({name:'user',kind:'source',text:statedContext(context)+'\n'+urlTimeFacts(context)});
  if(request)sources.push({name:'user',kind:'source',text:request+'\n'+urlTimeFacts(request)});
  const facts=sources.flatMap(r=>frames(r.text,{source:true,name:r.name}));
  const claims=frames(answer,{request}),issues=[],supported=new Set();
  const sourceText=sources.map(r=>r.text).join('\n');
  for(const c of claims) {
    const matching=facts.filter(f=>valueMatches(c,f));
    // Separate scalar endpoints can express the same range. Never require the source's typography.
    const endpoints=c.b!==null&&c.type!=='time'&&[c.a,c.b].every(n=>facts.some(f=>valueMatches({...c,a:n,b:null},f)&&compatible(c,f)));
    if(matching.some(f=>compatible(c,f))||endpoints||calculationSupports(c,records,facts,request)) {
      for(const x of [c.raw,String(c.a),...(c.b!==null?[String(c.b)]:[])])supported.add(x);
      continue;
    }
    let kind=null;
    if(matching.length&&matching.every(f=>!compatible(c,f)))kind='scope';
    // A total is not a daily/nightly rate, even when the digits match.
    if(!kind&&c.type==='price'&&c.unit&&facts.some(f=>f.type==='price'&&f.a===c.a&&f.unit&&f.unit!==c.unit&&compatible({...c,role:''},{...f,role:''})))kind='scope';
    const badRate=claims.find(r=>r.type==='price'&&['day','night','hour'].includes(r.unit)&&c.context.includes(r.raw)&&facts.some(f=>f.type==='price'&&f.a===r.a&&f.unit==='total'&&compatible({...r,role:''},{...f,role:''}))&&!facts.some(f=>f.type==='price'&&f.a===r.a&&f.unit===r.unit));
    if(!kind&&c.type==='price'&&c.role==='total'&&badRate&&[...c.context.matchAll(/\b(\d+)\s+(?:days?|nights?|hours?)\b/gi)].some(m=>Math.abs(+m[1]*badRate.a-c.a)<0.01))kind='scope';
    if(!kind&&c.type==='temperature'&&c.table&&c.date.day&&c.b===null&&c.climate===true&&facts.some(f=>f.type==='temperature'&&f.climate===true&&!f.date.day&&(!c.date.month||!f.date.month||c.date.month===f.date.month)))kind='scope';
    if(!kind&&c.proseTemperature&&!matching.length&&!sourceText.includes(c.raw))kind='scope';
    // Unknown charges plus newly invented bounds are clear enough; ordinary approximate source values
    // and unsourced weather percentages are not fee estimates. Prefer a false negative to a false alarm.
    const unknown=/\b(unknown|not listed|varies|check (?:before booking|at the counter)|never[^.\n]*estimated fee)\b/i.test(sourceText);
    const charge=['fee','tax','admission','opening','closing','total'].includes(c.role);
    const guessed=c.approx||(c.b!==null&&c.type!=='time');
    if(!kind&&unknown&&charge&&guessed&&['price','percentage','time'].includes(c.type)&&!matching.length)kind='estimate';
    if(c.type==='admission') {
      const relevant=sources.filter(r=>!c.knownOwner||ownerWords(c.subject).some(w=>fold(r.text).includes(w)));
      const paid=relevant.some(r=>/admission costs|paid admission|admission[^\n]{0,30}\$\s*[1-9]/i.test(r.text));
      const echo=records.some(r=>['derived','artifact'].includes(r.kind)&&/free admission|admission\s*:?\s*free|free entry/i.test(r.text));
      if(paid||echo)kind='admission';
    }
    // A same-number unit mismatch is explicit; incomplete unit/scope metadata stays unknown.
    if(!kind&&facts.some(f=>f.type===c.type&&f.a===c.a&&f.b===c.b&&f.unit&&c.unit&&f.unit!==c.unit&&compatible(c,f)))kind='scope';
    if(!kind)continue;
    if(kind==='scope'&&c.type!=='temperature'&&matching.length&&claims.filter(x=>x.type===c.type&&x.a===c.a&&x.b===c.b).length>1)kind='copy';
    const actual=kind==='estimate'?'The source leaves this charge/hours unknown; these guessed bounds are not quoted. Verify once or state that the amount is not listed.':kind==='admission'?'An independent source describes paid admission, or the only free-admission claim is an agent-authored echo.':'The matching source value explicitly belongs to a different entity, period, role or unit.';
    if(!issues.some(i=>i.kind===kind&&i.value===c.raw&&i.subject===c.subject))issues.push({...c,kind,value:c.raw,actual});
  }
  const independent=records.filter(r=>r.kind==='source'),offers=independent.filter(r=>['deal_search','travel_agent'].includes(r.name));
  for(const m of String(answer).matchAll(/\bbook\s+(?:at|via|through)\s+(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})\b/gi)) {
    const line=String(answer).split('\n').find(s=>s.includes(m[0]))||'',brand=m[1].split('.').slice(-2,-1)[0].replace(/[^a-z0-9]/gi,'');
    if(/\$\d/.test(line)&&offers.some(r=>/\$\d[^\n]*\bvia\b/i.test(r.text))&&!independent.some(r=>r.text.toLowerCase().replace(/[^a-z0-9]/g,'').includes(brand.toLowerCase())))issues.push({kind:'scope',value:m[1],actual:'The priced offers came from other providers; no independent result quotes this booking provider for the stated price.'});
  }
  issues.push(...unbackedChanges(answer,records,options),...skippedJobsClaims(answer,records),...unverifiedJobClaims(answer,records,{request}),...feeInclusionClaims(answer,records),...networkScopeClaims(answer,records));
  issues.push(...rowBindingIssues(answer,records),...elapsedTimeIssues(answer,request),...rowComparisonIssues(answer,records,request),...unlistedRowCodes(answer,records,request),...pathRankIssues(answer,records));
  return {issues,supported:[...supported]};
}
export const groundingIssues=(answer,evidence,options)=>assessGrounding(answer,evidence,options).issues;

export function evidencePacket(evidence,answer='',options={}) {
  const records=evidenceRecords(evidence,options).filter(r=>r.kind==='source');
  const wanted=new Set(words(answer));let size=0;const out=[];
  const needles=[...String(answer).matchAll(/\$\d[\d,]*(?:\.\d+)?|\b\d{1,2}:\d\d(?:\s*[ap]m)?|\bCVE-\d+-\d+|\b\d+(?:\.\d+)?%|\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{2,6}\s+(?:[NSEW]\.?\s+)?[A-Z][\w.]*(?:\s+[A-Z][\w.]*){0,3}\s+(?:St|Street|Ave|Avenue|Blvd|Hwy|Highway|Rd|Road|Dr|Drive|Ln|Lane|Pkwy|Way|Ct|Pl)\b/gi)].map(m=>m[0].toLowerCase());
  // 2026-11-19: a line with one of the answer's exact values outranks wordier lines (a "$10.99/mo" table cell shares
  // no words with "Pandora Premium: $10.99/month"), and the short label line above it comes along.
  const holds=(text)=>needles.some(n=>String(text).toLowerCase().includes(n));
  for(const r of records.reverse().sort((a,b)=>Number(STRUCTURED.has(b.name))-Number(STRUCTURED.has(a.name)))) {
    const lines=r.text.split('\n').map((text,i)=>({text,i,score:words(text).filter(w=>wanted.has(w)).length+(/EXPLOITED IN THE WILD|not listed|unknown|varies|check at the counter/i.test(text)?24:0)+(holds(text)?10:0)}));
    const top=lines.filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,6).map(x=>x.i);
    const labels=top.filter(i=>holds(lines[i].text)&&i>0&&lines[i-1].text.trim().length<=120).map(i=>i-1);
    const chosen=[...new Set([0,...top,...labels])].sort((a,b)=>a-b);
    // 2026-11-15 g-mexican-dinner: Yelp's long structured-data line was cut before its address and phone, and the
    // final check then replaced both with "not confirmed". Phones and street addresses are anchors too.
    const body=chosen.map(i=>{
      const line=lines[i].text;if(line.length<=500)return line;
      const at=needles.map(n=>line.toLowerCase().indexOf(n)).filter(n=>n>=0);
      return at.length?[...new Set(at)].slice(0,3).map(p=>'…'+line.slice(Math.max(0,p-160),p+220)+'…[cut excerpt]').join('\n'):line.slice(0,450)+'…[cut]';
    }).join('\n').slice(0,1300);
    const label=r.absence?'SNAPSHOT ABSENCE IS NOT A CONTRADICTION':'independent source';
    const block=`[${r.id}: ${r.name}; ${label}]\n${body}`;if(size+block.length>5000)continue;out.push(block);size+=block.length;
  }
  const calculated=calculatedFacts(answer,evidence,options);
  if(calculated)out.push(`[Verified arithmetic, not external facts]\n${calculated}`);
  return out.join('\n\n');
}
