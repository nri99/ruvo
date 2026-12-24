// 2026-11-09: counted outcomes belong to invocations, not nearby numbers or copied page text.
import path from 'node:path';
import {createHash} from 'node:crypto';
const COUNTS=/^COUNTS(?: \([^)\n]{0,100}\))?:\s*(.+)$/;
const WORDS=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
const norm=s=>String(s).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const integer=s=>{const t=String(s).trim().toLowerCase();if(WORDS.includes(t))return WORDS.indexOf(t);return /^\d+(?:,\d{3})*$/.test(t)&&Number.isSafeInteger(+t.replace(/,/g,''))?+t.replace(/,/g,''):null;};
export function countPairs(line){const m=String(line).match(COUNTS);if(!m)return [];return m[1].split(';').flatMap(p=>{const a=p.trim().match(/^([A-Za-z][A-Za-z0-9 ,/_()-]{0,65}?)\s*=\s*(\d+(?:,\d{3})*)\.?$/);const n=a&&integer(a[2]);return n==null?[]:[{label:a[1].trim(),n}];});}
function urls(text){return [...String(text).matchAll(/https?:\/\/[^\s<>"']+/g)].map(m=>{let u=m[0].replace(/[.,;:]+$/,'');while(/[)\]]$/.test(u)&&((u.match(/\)/g)||[]).length>(u.match(/\(/g)||[]).length||u.endsWith(']')))u=u.slice(0,-1);return u;});}
const base=u=>{try{const x=new URL(String(u).replace(/&amp;/g,'&'));const q=[...x.searchParams].sort(([a,b],[c,d])=>a.localeCompare(c)||b.localeCompare(d));x.search='';for(const [k,v]of q)x.searchParams.append(k,v);return x.protocol+'//'+x.host.replace(/^www\./,'')+x.pathname.replace(/\/+$/,'')+x.search+x.hash;}catch{return u;}};
function entryOf(e){if(e&&typeof e==='object')return {tool:e.name||'',args:e.args||{},body:String(e.result??e.text??'')};const m=String(e||'').match(/^([a-z][a-z0-9_]*)\s+([^\n]*)\n([\s\S]*)$/);if(!m)return null;let args={};try{args=JSON.parse(m[2]);}catch{const p=m[2].match(/"path"\s*:\s*("(?:\\.|[^"\\])*")/);if(p)try{args.path=JSON.parse(p[1]);}catch{}}return {tool:m[1],args:args&&typeof args==='object'?args:{},body:m[3]};}
function scopeOf(tool,args,body){
 const form=body.split('\n').slice(0,5).find(l=>/^FORM: /.test(l))?.slice(6);
 if(tool==='search_files')return (args.mode||'content')+'|'+String(args.path||'.').replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
 if(tool==='list_dir')return String(args.path||'.').replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
 if(['read_document','read_file'].includes(tool))return String(args.path||'')+'|'+(args.sheet||'');
 if(tool==='for_each')return String(args.items||'').toLowerCase(); // the call that goes on where it stopped replaces the first one's counts
 if(tool==='fill_form')return form||'';
 if(tool==='security')return (args.action||'')+'|'+(args.target||args.id||'');
 if(['deal_search','travel_agent'].includes(tool))return args.kind||args.command||'';
 if(tool==='email')return (args.action||'')+'|'+(args.account||'')+'|'+(args.folder||'');
 return '';
}
function allowed(tool,args,lines,i,pairs){
 if(['write_file','edit_file','create_document','recall','remember','run_command','run_python','web_search','fetch_url','browser_read','browser_open','search_my_files'].includes(tool))return false;
 // 2026-11-10: a table probe that collected nothing gave the answer nothing to misreport.
 if(tool.startsWith('browser_'))return tool==='browser_data'&&args.action==='tables'&&i===1&&pairs.some(p=>/^(?:PAGES|ROWS) COLLECTED$/.test(p.label)&&p.n>0);
 if(tool==='email'&&!['search','triage'].includes(args.action))return false;
 if(tool==='lookup')return args.kind==='recalls'&&i===1&&pairs.every(p=>p.label==='RECALLS NOT SHOWN');
 if(tool==='travel_agent')return i<=1&&pairs.every(p=>p.label==='OPTIONS NOT APPLIED');
 if(tool==='security')return i===1&&pairs.every(p=>/^(?:MATCHES NOT SHOWN|NAMES NOT SHOWN|HOSTS CHECKED|DISCOVERED HOSTS NOT CHECKED|NETWORKS NOT ASSESSED)$/.test(p.label));
 if(tool==='read_file'&&!/\.(?:pdf|docx?|xlsx?|xlsm|ods|odt|rtf|pptx?|odp|png|jpe?g|bmp|tiff?|gif|webp|heic|heif|avif|vtt|srt)$/i.test(args.path||'')&&!(i===1&&/\(lines \d+-\d+ of \d+\)$/.test(lines[0])&&pairs.some(p=>p.label==='LINES OUTSIDE VIEW')))return false;
 if(['read_file','read_document'].includes(tool))return i===1;
 if(tool==='search_files')return i<=1&&['usage','plan','duplicates','names','content',undefined].includes(args.mode);
 if(tool==='job_hunt')return pairs.some(p=>/^(?:PARTLY FILLED|FORMS LEFT PARTLY FILLED)$/.test(p.label))&&lines[i-1]==='APPLICATION OUTCOME'||pairs.some(p=>/^(?:LISTING ONLY|JOBS SEEN ONLY IN A LISTING)$/.test(p.label))&&/^COUNTS \(unique application links\)/.test(lines[i]);
 if(tool==='deal_search')return pairs.every(p=>/^(?:HOTEL OFFERS NOT SHOWN|CAR OFFERS NOT SHOWN|TIME FIELDS ROUNDED|RENTAL OFFERS NOT SHOWN|FOODS WITHOUT AD ITEMS|OFFERS NOT SHOWN|UNREACHABLE STORES|RATE LIMITED REQUESTS|STORES WITHOUT COMPARABLE PRICE)$/.test(p.label));
 return i<=2;
}
// 2026-11-10: checking our own output is not an incomplete read of an independent input.
// Use this task's successful full writes only; downloads and observed content changes revoke it.
function ownReadCalls(evidence,{workspace='C:/workspace',authoredPaths=[]}={}) {
 const file=p=>path.win32.resolve(workspace,String(p||'')).toLowerCase(),mutated=new Set(evidence.map(entryOf).filter(e=>e?.args?.path&&['write_file','edit_file','create_document','download_file'].includes(e.tool)).map(e=>file(e.args.path))),own=new Map(authoredPaths.filter(p=>!mutated.has(file(p))).map(p=>[file(p),{}])),reads=new Set();
 for(const raw of evidence){const e=entryOf(raw);if(!e)continue;const {tool,args,body}=e,p=args.path?file(args.path):'';
  const failed=/^(?:Error:|Not run:|Denied|Refused|\[(?:exit code [1-9]|killed|stopped))/i.test(body.trim());
  if(!failed&&tool==='download_file'){const saved=args.path||body.match(/^Saved (.+?) \(/m)?.[1];if(saved)own.delete(file(saved));}
  if(!failed&&p&&['write_file','create_document'].includes(tool)&&/^(?:Created|Updated|Wrote|Written)\b/.test(body.trim()))own.set(p,{content:typeof args.content==='string'&&!/\.(?:docx|xlsx)$/i.test(p)?args.content:null});
  if(!p||!['read_file','read_document'].includes(tool)||!own.has(p))continue;
  const saved=own.get(p),head=body.match(/\(lines (\d+)-(\d+) of (\d+)\)\nCOUNTS:[^\n]*\n/),changed=/\b(?:externally (?:changed|modified)|changed outside|changed since (?:the )?(?:write|creation))\b/i.test(head?body.slice(0,head.index):body.split('\n').slice(0,2).join('\n'));
  let same=!changed;
  if(same&&saved.content!=null&&head){const lines=saved.content.split(/\r?\n/),expected=lines.slice(+head[1]-1,+head[2]).join('\n'),actual=body.slice(head.index+head[0].length).split('\n[... file continues:')[0];same=lines.length===+head[3]&&actual.replace(/\r\n/g,'\n')===expected;}
  if(!same){own.delete(p);continue;}if(!failed)reads.add(raw);
 }
 return reads;
}

export function statusBlocks(evidence=[],options={}){
 const out=[],seen=new Set(),ownReads=ownReadCalls(evidence,options);
 for(const raw of [...evidence].reverse()){
  const e=entryOf(raw);if(!e?.tool)continue;const {tool,args,body}=e,scope=scopeOf(tool,args,body),key=tool+'|'+scope;
  if(seen.has(key))continue;seen.add(key);if(ownReads.has(raw))continue;
  const lines=body.split('\n'),within=new Set();
  for(let i=0;i<lines.length;i++){
   const pairs=countPairs(lines[i]);if(!pairs.length||!allowed(tool,args,lines,i,pairs))continue;
   const items=[],notes=[];let j=i+1;
   for(;j<lines.length&&/^(?:SCOPE|FORM|LIMIT|COVERAGE): /.test(lines[j]);j++)notes.push(lines[j]);
   if(/^[A-Z][A-Z0-9 ,()/-]{3,80}$/.test(lines[i-1]||''))for(;j<lines.length&&lines[j].trim();j++){
    if(countPairs(lines[j]).length)break;
    if(/^\s*-\s+(?!none\s*$)\S/.test(lines[j]))items.push(lines[j]);
   }
   const counts=lines[i],blockScope=[scope,...notes.filter(n=>/^(?:SCOPE|FORM): /.test(n))].join('|'),hash=createHash('sha256').update([tool,blockScope,counts,...notes,...items].join('\n')).digest('hex').slice(0,16);
   if(within.has(hash))continue;within.add(hash);
   out.push({tool,scope:blockScope,args,counts,pairs,items,notes,hash});
  }
 }
 return out;
}
function statements(answer){
 const out=[];let head='',headers=null;
 for(const raw of String(answer).split('\n')){
  const l=raw.replace(/\*\*|__/g,'');if(/^\s*#|^(?:SCOPE|FORM):/.test(l))head=l;
  for(const p of countPairs(l.trim()))out.push({label:norm(p.label),n:p.n,context:l+' '+head});
  if(l.includes('|')){
   const cells=l.trim().replace(/^\||\|$/g,'').split('|').map(x=>x.trim());if(cells.every(c=>/^:?-+:?$/.test(c)))continue;
   if(cells.every(c=>integer(c)==null)){headers=cells;continue;}
   const countColumn=headers?.findIndex(c=>/^(?:count|number|total|jobs|pages|files)$/i.test(c));
   for(let i=0;i<cells.length;i++){const n=integer(cells[i]);if(n==null)continue;let label=headers?.[i];if(countColumn>=0&&countColumn!==i)continue;if(countColumn===i||cells.length===2&&cells.some(c=>integer(c)==null))label=cells.find(c=>integer(c)==null);if(label)out.push({label:norm(label),n,context:l+' '+head});}continue;
  }
  headers=null;
  const clean=l.replace(/https?:\/\/\S+/g,'').replace(/\$\s*\d[\d,.]*/g,'');
  const number='(?:\\d+(?:,\\d{3})*|'+WORDS.join('|')+')';
  for(const m of clean.matchAll(new RegExp('('+number+')\\s+of\\s+('+number+')\\s+(\\w+)\\s+(read|shown|checked|tried|processed|filled)','gi'))){const a=integer(m[1]),b=integer(m[2]);if(a!=null&&b!=null&&a<=b)out.push({label:norm(m[3]+' '+m[4]),n:a,context:l+' '+head},{label:norm(m[3]+' not '+m[4]),n:b-a,context:l+' '+head});}
  for(const part of clean.split(/;|,(?!\d)|\band(?=\s+(?:\d|zero\b|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b|eleven\b|twelve\b))/i)){
   const nums=[...part.matchAll(new RegExp('(?<![\\w.,])('+number+')(?![\\d]|[.,]\\d)','gi'))];if(nums.length!==1)continue;
   const m=nums[0],n=integer(m[1]);if(n!=null)out.push({label:norm(part.slice(0,m.index)+' '+part.slice(m.index+m[0].length)),n,context:l+' '+head});
  }
 }
 return out;
}
function labelMatch(label,text){
 const a=norm(label),b=norm(text),special={'partly filled':/\b(?:partly|partially) filled\b/,'not checked':/\b(?:not checked|unchecked)\b/,'needs answers':/\bneed(?:s|ed)? answers\b/,'listing only':/\blisting only\b/,'jobs needing your answers':/\b(?:jobs? needing your answers|need(?:s|ed)? answers)\b/,'jobs with forms not checked':/\b(?:not checked|unchecked)\b/,'jobs seen only in a listing':/\b(?:jobs? seen only in a listing|listing only)\b/,'forms left partly filled':/\b(?:partly|partially) filled\b/,'folders not read':/\b(?:unread (?:directories|folders)|(?:directories|folders) not read)\b/,'links or offline items skipped':/\b(?:skipped reparse|reparse[^.]*skipped|links or offline items skipped)\b/,'files whose size on disk is unknown':/\b(?:unknown allocations|allocations unknown|files whose size on disk is unknown)\b/};
 if(special[a])return special[a].test(b);
 if(!/\b(?:not|partly|partially|unread|unchecked)\b/.test(a)&&/\b(?:not|partly|partially|unread|unchecked)\b/.test(b))return false;
 return a.split(' ').map(w=>w.replace(/s$/,'')).every(w=>new RegExp('\\b'+w.replace(/[.*+?^{}()|[\]\\$]/g,'\\$&')+'s?\\b').test(b));
}
export function missingStatus(answer,evidence=[],options={}){
 const text=String(answer||''),ss=statements(text),inAnswer=new Set(urls(text).map(base)),blocks=statusBlocks(evidence,options),out=[];
 for(const b of blocks){
  const conflicts=blocks.some(x=>x.tool===b.tool&&x.scope!==b.scope);
  const hints=[b.args.path,b.args.url,...b.notes.filter(n=>/^(?:FORM|SCOPE):/.test(n)).map(n=>n.replace(/^[^:]+: /,''))].filter(Boolean).map(n=>String(n).replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase());
  const scopeOK=s=>!conflicts||hints.some(h=>s.context.replace(/\\/g,'/').toLowerCase().includes(h));
  // 2026-11-10: a price-sorted offer list cut for length hides only dearer offers; an answer need not repeat that count. Search results left unopened are the same: every search has them.
  const missing=b.pairs.filter(p=>p.n>0&&!/OFFERS NOT SHOWN$|^RESULTS NOT READ$/.test(p.label)&&!ss.some(s=>s.n===p.n&&labelMatch(p.label,s.label)&&scopeOK(s))).map(p=>p.label);
  const links=[...new Set([...b.items,...b.notes].flatMap(urls))].filter(u=>!inAnswer.has(base(u)));
  if(missing.length||links.length)out.push({...b,missing,links});
 }
 return out;
}
// 2026-11-10: copying a conditional discount/waiver without its entry page loses a material term.
// Only explicit tool-owned BOOK AT metadata counts. Never extract a booking condition from page prose.
export function missingBookings(answer,evidence=[]){
 const seen=new Set(),out=[],text=String(answer||''),answerUrls=urls(text);
 const hosts=new Set(answerUrls.flatMap(u=>{try{return [new URL(u).hostname.replace(/^www\./,'')];}catch{return [];}}));
 const bare=text.replace(/https?:\/\/\S+/g,'');
 for(const raw of [...evidence].reverse()){
  const e=entryOf(raw);if(!e||!['deal_search','travel_agent'].includes(e.tool))continue;
  const key=e.tool+'|'+scopeOf(e.tool,e.args,e.body);if(seen.has(key))continue;seen.add(key);
  for(const line of e.body.split('\n')){
   const m=line.match(/^BOOK AT: (https?:\/\/\S+) \(needed for (.+)\)$/);if(!m)continue;
   let host;try{const u=new URL(m[1]);if(u.username||u.password)continue;host=u.hostname.replace(/^www\./,'');}catch{continue;}
   const condition=m[2],owner=condition.match(/^([^:]{2,80}):\s*/)?.[1];
   const tokens=s=>norm(s).split(' ').map(w=>w.replace(/^waiv\w*$/,'waiver')).filter(w=>!['the','a','an','for','with','and','of','to','needed','when','only','applies','apply','your'].includes(w));
   const benefits=/\b(?:waiv\w*|discount|rebate|cashback|credit|coupon|free|included|member rate)\b/i;
   const benefit=condition.replace(/^[^:]{2,80}:\s*/,'').match(benefits)?.[0];
   const claimed=text.split(/\n|(?<=[.!?])\s+/).some(s=>{
    if(/\?/.test(s))return false;
    if(!benefit||!new RegExp('\\b'+(/^waiv/i.test(benefit)?'waiv\\w*':benefit)+'\\b','i').test(s))return false;
    if(!benefits.test(s)||/\b(?:not|never|no|cannot|unconfirmed|unknown|without)\b[^.;]{0,35}\b(?:waiv\w*|discount|rebate|cashback|credit|coupon|free|included)|\b(?:waiver|discount|rebate)\b[^.;]{0,20}\b(?:not|unconfirmed|unavailable)\b/i.test(s))return false;
    if(owner&&!(' '+norm(s)+' ').includes(' '+norm(owner)+' '))return false;
    const words=tokens(s),wanted=tokens(condition);return wanted.filter(w=>words.includes(w)).length>=2;
   });
   const escaped=host.replace(/[.*+?^{}()|[\]\\$]/g,'\\$&');
   if(!claimed||hosts.has(host)||new RegExp('(?:^|[^\\w.@-])'+escaped+'(?=$|[/:,;!?\\s)\\]]|\\.(?:\\s|$))','i').test(bare))continue;
   const hash=createHash('sha256').update(e.tool+'\n'+line).digest('hex').slice(0,16);
   if(!text.includes('<!-- tool-booking:'+hash+' -->')&&!out.some(b=>b.hash===hash))out.push({line,hash});
  }
 }
 return out;
}
// 2026-11-10: raw counters are for tools; users need one concise account of missed work.
// Repeated snapshots of the same scope remain superseded by statusBlocks; independent scopes add.
const missedWork=label=>!/OFFERS NOT SHOWN$|^RESULTS NOT READ$/.test(label)&&/\b(?:not|unread|unchecked|unfilled|unverified|unknown|unreachable|unavailable|unassessed|unfinished|unresolved|failed|failures?|errors?|skipped|excluded|partly|partial|need(?:s|ing)?|limited|collisions|outside|missing|without|unscheduled|stopped|only in|listing only)\b/i.test(label);
const statusFlag=label=>/^THE /i.test(label)||/\b(?:limited|incomplete|partial|flag)$/i.test(label);
const plainCount=p=>{let label=p.label.toLowerCase();if(p.n===1)label=label.replace(/^[a-z]{3,}s\b/,w=>/ss$/.test(w)?w:/ies$/.test(w)?w.slice(0,-3)+'y':/(?:ches|shes|xes)$/.test(w)?w.slice(0,-2):w.slice(0,-1));return statusFlag(p.label)?label+'.':`${p.n.toLocaleString('en-US')} ${label}.`;};
export function withToolStatus(answer,evidence=[],options={}){
 const original=String(answer||'');if(!original.trim())return null;
 // Owned delimiters let a later call replace the tool's previous display block, never append a second.
 const undecorated=original.replace(/\n\n<!-- tool-status-start:[a-z][a-z0-9_]* -->\n[\s\S]*?<!-- tool-status:[a-f0-9]{16} -->/g,'').replace(/\n\n\*\*Status from the tool \([a-z0-9 ]+\), unchanged:\*\*[\s\S]*?<!-- tool-status:[a-f0-9]{16} -->/g,'').replace(/\n\n\*\*Booking condition from the tool, unchanged:\*\*\nBOOK AT:[^\n]+\n<!-- tool-booking:[a-f0-9]{16} -->/g,'');
 const text=undecorated.trimEnd(),ss=statements(text),blocks=statusBlocks(evidence,options),gaps=missingStatus(text,evidence,options),byTool=new Map(),parts=[];
 for(const b of blocks){if(!byTool.has(b.tool))byTool.set(b.tool,[]);byTool.get(b.tool).push(b);}
 for(const [tool,owned]of byTool){
  const totals=new Map();
  // Blocks are newest first. A flag is the newest state, not a count of attempts.
  // A folder inside another measured folder is the same ground walked twice (real run: C:\ and
  // C:\Users\you gave "6 not scanned drives" for 3 drives): the outer folder of a nested pair is kept, since
  const folder=b=>['search_files','list_dir'].includes(b.tool)&&b.args?.path?String(b.args.path).replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase():'',counted=[];
  const folders=owned.map(folder);
  // its count covers the inner one and never understates what was missed. The same folder twice: newest.
  for(const b of owned){const f=folder(b);if(f&&(counted.includes(f)||folders.some(c=>c&&f.startsWith(c+'/'))))continue;if(f)counted.push(f);for(const p of b.pairs)if(missedWork(p.label)){const key=norm(p.label),old=totals.get(key);if(!old)totals.set(key,{...p});else if(!statusFlag(p.label))old.n+=p.n;}}
  const toolGaps=gaps.filter(g=>g.tool===tool),pairs=[...totals.values()].filter(p=>p.n>0&&toolGaps.some(g=>g.missing.includes(p.label))&&!(statusFlag(p.label)&&text.split(/\n|(?<=[.!?])\s+/).some(l=>norm(l)===norm(p.label)))&&!ss.some(s=>s.n===p.n&&labelMatch(p.label,s.label)));
  const links=[...new Set(toolGaps.flatMap(g=>g.links))];if(!pairs.length&&!links.length)continue;
  const relevant=toolGaps.filter(g=>g.links.length||g.missing.some(l=>pairs.some(p=>p.label===l))),notes=[...new Set(relevant.flatMap(g=>g.notes))];
  const items=[...new Set(relevant.flatMap(g=>g.items))],rows=[];let used=notes.join('\n').length;
  for(const row of items.slice(0,8))if(used+row.length<3900){rows.push(row);used+=row.length;}
  const omitted=Math.min(8,items.length)-rows.length;
  const body=['**Status from the tool ('+tool.replace(/_/g,' ')+'):**',...pairs.map(plainCount),...notes,...rows,omitted?'- '+omitted+' long item line(s) from the first 8 not shown; see the tool report.':'',items.length>8?'- … and '+(items.length-8)+' more in the tool\'s report':'',...links.filter(u=>!urls(rows.join('\n')).includes(u)).map(u=>'Original item URL: '+u)].filter(Boolean).join('\n');
  const hash=createHash('sha256').update(tool+'\n'+body).digest('hex').slice(0,16);
  parts.push('<!-- tool-status-start:'+tool+' -->\n'+body+'\n<!-- tool-status:'+hash+' -->');
 }
 const booking=missingBookings(text,evidence);parts.push(...booking.map(b=>'**Booking condition from the tool, unchanged:**\n'+b.line+'\n<!-- tool-booking:'+b.hash+' -->'));
 const result=text+(parts.length?'\n\n'+parts.join('\n\n'):'');return !parts.length&&undecorated===original||result===original?null:result;
}

// Removes internal tool-status / tool-booking HTML comment markers before printing plain-text UI/CLI/push outputs.
export function stripToolStatusComments(text=''){
 return String(text||'')
  .replace(/<!--\s*tool-status-start:[a-z][a-z0-9_]*\s*-->\s*\n?/g,'')
  .replace(/\n?\s*<!--\s*tool-(?:status|booking):[a-f0-9]{16}\s*-->/g,'')
  .replace(/\n{3,}/g,'\n\n')
  .trim();
}
