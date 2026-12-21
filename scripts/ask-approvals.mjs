// 2026-11-09: default unattended approvals prove a narrow read/local action from tool+args.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {isReadOnlyInspection} from '../server/readcommands.js';
import {highImpactReason} from '../server/safety.js';
export function insideWorkspace(file,workspace,{realpath=fs.realpathSync}={}) {
  // A Windows drive path (C:/x) is never inside the workspace, also on Linux where path.resolve treats it as relative.
  // ~ only expands at the start of a segment (~/x, ~user): a Windows 8.3 short name (C:\Users\CHRIST~1) is a real path.
  if(typeof file!=='string'||!file.trim()||/[$%]/.test(file)||/(^|[\\/])["']?~/.test(file)||/^(?:\\\\|\/\/)/.test(file)||(process.platform!=='win32'&&/^["']?[a-zA-Z]:[\\/]/.test(file))||!workspace)return false;
  try {
    const root=realpath(path.resolve(workspace)),wanted=path.resolve(workspace,file);
    const logical=path.relative(path.resolve(workspace),wanted);if(!logical||logical.startsWith('..'+path.sep)||logical==='..'||path.isAbsolute(logical))return false;
    let ancestor=wanted,tail=[];
    for(;;){try{ancestor=realpath(ancestor);break;}catch(e){if(e.code!=='ENOENT')return false;const up=path.dirname(ancestor);if(up===ancestor)return false;tail.unshift(path.basename(ancestor));ancestor=up;}}
    const actual=path.join(ancestor,...tail),rel=path.relative(root,actual);
    return !!rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
  } catch {return false;}
}
export function privateTarget(value='127.0.0.1') {
  const s=String(value||'127.0.0.1').trim();if(s==='localhost')return true;
  if(net.isIP(s)===4){const n=s.split('.').map(Number);return n[0]===127||n[0]===10||(n[0]===192&&n[1]===168)||(n[0]===172&&n[1]>=16&&n[1]<=31)||(n[0]===169&&n[1]===254);}
  return net.isIP(s)===6&&(s==='::1'||/^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/i.test(s));
}
// 2026-11-10: real runs wrote "prices = [7.49, 5.99]\ntotal = sum(prices)\nprint(f\"Total: ${total:.2f}\")" and were
// refused, so the agent added in its head. Still a closed calculator: number literals, list literals, known
// variables, a fixed set of pure builtins, and labels in print. No imports, attributes, indexing by name,
// powers, loops or any other call.
const PURE=new Set(['sum','min','max','round','abs','len','int','float','sorted']);
function calculator(code) {
  const known=new Set();let printed=false;
  const expressionOK=(expression,{label=false}={})=>{
    if(!/^[a-zA-Z0-9_+*/%().,\[\]\s-]+$/.test(expression)||/\*\*|\/\/\s*0\b/.test(expression))return false;
    // No list repetition ([0]*999999999 would fill memory).
    if(/\]\s*\*|\*\s*\[/.test(expression))return false;
    // A dot belongs to a number only: no attribute or method access.
    if(/[a-zA-Z_\])]\s*\.|\.\s*[a-zA-Z_(\[]/.test(expression))return false;
    for(const m of expression.matchAll(/[a-zA-Z_]\w*/g)){
      const called=/^\s*\(/.test(expression.slice(m.index+m[0].length));
      if(m[0]==='S'&&label&&!called)continue;
      if(called?!PURE.has(m[0]):!known.has(m[0]))return false;
    }
    return true;
  };
  // Text in quotes is a label. An f-string's {value:format} parts are checked as expressions.
  const withoutStrings=text=>{let ok=true,values=0;const out=text.replace(/(f?)("[^"\\\n]*"|'[^'\\\n]*')/g,(all,f,q)=>{
    if(f)for(const part of q.slice(1,-1).matchAll(/\{([^{}]*)\}/g)){const [value,format='']=part[1].split(':');if(!expressionOK(value)||!/^[\d.,<>+fd%]*$/.test(format))ok=false;else values++;}
    return ' S ';});return ok&&!/["'\\]/.test(out)?{text:out,values}:null;};
  for(const raw of String(code||'').split('\n').map(s=>s.trim()).filter(Boolean)) {
    if(raw.startsWith('#'))continue;
    const stripped=withoutStrings(raw);if(!stripped)return false;
    const line=stripped.text.replace(/\s+#.*$/,'').trim();
    const assignment=line.match(/^([a-zA-Z]\w*)\s*([+*/-]?=)\s*(.+)$/),print=line.match(/^print\((.+)\)$/);if(!assignment&&!print)return false;
    if(assignment){if(assignment[1]==='S'||PURE.has(assignment[1])||assignment[2]!=='='&&!known.has(assignment[1])||!expressionOK(assignment[3]))return false;known.add(assignment[1]);continue;}
    if(!expressionOK(print[1],{label:true}))return false;
    // A print of labels alone computes nothing.
    if(!stripped.values&&!/[a-zA-Z0-9_]/.test(print[1].replace(/\bS\b/g,'')))return false;
    printed=true;
  }
  return printed;
}
// 2026-11-12, the user: "Allow the commands that were blocked." Real runs were refused for Python that
// summed folder sizes with os, averaged climate numbers with pandas, and read Steam's search results with
// requests. Python is allowed when it provably changes nothing: known read/analysis modules only, no
// writing, deleting, posting, sending, starting programs or running hidden code. It may read local files
// or fetch web pages, not both, so a page can't get it to send the user's files anywhere.
const PY_MODULES=new Set(['os','os.path','pathlib','json','re','math','statistics','datetime','time','calendar','collections','itertools','functools','operator','heapq','bisect','decimal','fractions','random','string','textwrap','html','html.parser','urllib.parse','urllib.request','requests','bs4','pandas','numpy','csv','glob','fnmatch','zoneinfo','dataclasses','typing','pprint','sys']);
const PY_HIDDEN=/\b(?:subprocess|shutil|ctypes|winreg|socket|smtplib|ftplib|telnetlib|paramiko|pickle|marshal|shelve|importlib|multiprocessing|threading|asyncio|webbrowser|eval|exec|compile|__import__|__builtins__|getattr|setattr|delattr|globals|locals|vars|input|breakpoint)\b|\bsys\.(?:modules|meta_path|path_hooks|addaudithook|settrace|setprofile|_getframe|stdin)\b/;
const PY_CHANGES=/\bos\.(?:system|popen|remove|unlink|rmdir|removedirs|rename|renames|replace|makedirs|mkdir|chmod|chown|chdir|startfile|kill|exec\w*|spawn\w*|putenv|environ|truncate|link|symlink|utime)\b|\.(?:write|writelines|write_text|write_bytes|unlink|rmdir|mkdir|touch|chmod|symlink_to|hardlink_to|to_csv|to_excel|to_json|to_parquet|to_pickle|to_sql|to_html|to_feather|to_hdf|savefig|save|savetxt|tofile|post|put|patch|delete|request)\s*\(|\bopen\s*\(\s*[^,()]+,\s*f?['"][^'"]*[wax+]|\bmode\s*=/;
const PY_NETWORK=/\b(?:requests|urllib\.request|urlopen)\b/;
const PY_FILES=/\bopen\s*\(|\bos\.(?:walk|scandir|listdir|stat|path)\b|\bpathlib\b|\bPath\s*\(|\bread_(?:text|bytes|csv|excel|json|table|parquet)\b|\bglob\b|\bloadtxt\b|\bgenfromtxt\b/;
const PY_SECRETS=/\b(?:auth\.json|sessions\.json|email\.json|push\.json|initial-password\.txt|chatgpt-auth\.dat|cloud-keys\.dat|browser-state|agent-profile|transactions\.json|finance\.json|settings\.json)\b/i;
function hasCustomizeHook(dir) {
  return !!dir && (fs.existsSync(path.join(dir,'sitecustomize.py')) || fs.existsSync(path.join(dir,'usercustomize.py')));
}
function hasShadowedModule(modName, dirs=[]) {
  const root=String(modName||'').split('.')[0];
  if(!root)return false;
  return dirs.filter(Boolean).some(d=>fs.existsSync(path.join(d,`${root}.py`))||fs.existsSync(path.join(d,root,'__init__.py')));
}
export function readOnlyPython(code,{workspace='',allowNetwork=true,visited=new Set(),shadowDirs=[]}={}) {
  const src=String(code||'');
  if(!src.trim()||src.length>20000||PY_SECRETS.test(src))return false;
  const checkDirs=[...new Set([workspace,...shadowDirs].filter(Boolean))];
  if(checkDirs.some(hasCustomizeHook))return false;
  // Comments and strings say nothing about what runs; strings are checked only for write modes and URLs below.
  const code_=src.replace(/#[^\n]*/g,'');
  if(!allowNetwork&&PY_NETWORK.test(code_))return false;
  const known=(mod)=>{
    if(PY_MODULES.has(mod)||(PY_MODULES.has(mod.split('.')[0])&&!/^urllib(?:\.|$)/.test(mod))) {
      return !hasShadowedModule(mod,checkDirs);
    }
    if(!workspace||visited.size>=8||!/^[A-Za-z_]\w*$/.test(mod))return false;
    if(visited.has(mod))return true;
    const modRel=`${mod}.py`;
    if(!insideWorkspace(modRel,workspace))return false;
    try {
      const modPath=path.join(workspace,modRel);
      const st=fs.statSync(modPath);
      if(!st.isFile()||st.size>20000)return false;
      const modSrc=fs.readFileSync(modPath,'utf8');
      const nextVisited=new Set(visited);nextVisited.add(mod);
      return readOnlyPython(modSrc,{workspace,allowNetwork:false,visited:nextVisited,shadowDirs:checkDirs});
    } catch {return false;}
  };
  for(const m of code_.matchAll(/^\s*(?:from\s+([\w.]+)\s+import\b|import\s+([\w.,\s]+?)(?:\s+as\s+\w+)?\s*$)/gm)) {
    const mods=m[1]?[m[1]]:m[2].split(',').map(s=>s.trim().split(/\s+as\s+/)[0]);
    for(const mod of mods)if(!known(mod))return false;
  }
  if(/^\s*(?:import|from)\b/m.test(code_.replace(/^\s*(?:from\s+[\w.]+\s+import\s+[\w.,\s()*]+|import\s+[\w.,\s]+?(?:\s+as\s+\w+)?)\s*$/gm,'')))return false;
  // An import anywhere else ("x = 1; import zipfile") still names a known or safe workspace module.
  for(const m of code_.matchAll(/\bfrom\s+([\w.]+)\s+import\b/g))if(!known(m[1]))return false;
  for(const m of code_.replace(/\bfrom\s+[\w.]+\s+import\s+[\w.,\s()*]+/g,' ').matchAll(/\bimport\s+([\w.]+(?:\s*,\s*[\w.]+)*)/g))if(m[1].split(/\s*,\s*/).some((mod)=>!known(mod)))return false;
  // No memory bombs on a PC whose RAM a model may be using ([0] * 999999999).
  if(/\*\s*\d{8,}|\d{8,}\s*\*|\*\*\s*\d{3,}/.test(code_))return false;
  if(PY_HIDDEN.test(code_)||PY_CHANGES.test(code_))return false;
  const net=PY_NETWORK.test(code_);
  // Pathlib's rename/replace move files; with pathlib they count as changes. Network calls never carry a body.
  if(/\b(?:pathlib|Path\s*\()/.test(code_)&&/\.(?:rename|replace)\s*\(/.test(code_))return false;
  if(net&&/\b(?:data|json|files)\s*=/.test(code_))return false;
  if(net&&PY_FILES.test(code_))return false;
  // Local addresses only through Ruvo's own tools, not from a script.
  if(net&&/(?:localhost|127\.|\b10\.\d|192\.168\.|169\.254\.|\[::1\])/i.test(src))return false;
  return true;
}

// A direct run of a verified read-only Python script that lives inside the workspace (no shell chaining,
// redirection, symlinks outside the workspace, network calls, writes, secrets, or stdlib shadowing).
export function readOnlyWorkspacePythonCommand(command,{workspace='',cwd=''}={}) {
  const c=String(command||'').trim();
  if(!workspace||!c||c.length>1000||highImpactReason(c))return false;
  if(/[;&|<>`$\n\r%()]/.test(c))return false;
  const m=c.match(/^(?:python3?|py)\s+(?:"([^"]+)"|'([^']+)'|([^\s"']+))((?:\s+[A-Za-z0-9_.,=@+-]+)*)$/);
  if(!m)return false;
  const scriptArg=(m[1]||m[2]||m[3]||'').trim();
  const tail=(m[4]||'').trim();
  if(!scriptArg||scriptArg.startsWith('-')||!/\.py$/i.test(scriptArg))return false;
  if(tail&&/(?:^|\s)\S*\.\.\S*/.test(tail))return false;
  const normWs=path.resolve(workspace);
  const runDir=cwd?path.resolve(String(cwd)):normWs;
  if(runDir!==normWs&&!insideWorkspace(runDir,normWs))return false;
  const scriptFull=path.resolve(runDir,scriptArg);
  if(!insideWorkspace(scriptFull,normWs))return false;
  const scriptDir=path.dirname(scriptFull);
  if(hasCustomizeHook(normWs)||hasCustomizeHook(scriptDir))return false;
  try {
    const st=fs.statSync(scriptFull);
    if(!st.isFile()||st.size>20000)return false;
    const src=fs.readFileSync(scriptFull,'utf8');
    return readOnlyPython(src,{workspace:scriptDir,allowNetwork:false,shadowDirs:[normWs,runDir]});
  } catch {return false;}
}

// The same for PowerShell: every command in it is a read (Get-/Select-/Where-/Format-..., loops, variables,
// [PSCustomObject]); no redirection, call operator, .NET static calls (except [math]) or changing methods.
// Refused 2026-11-09: "Get-Volume | Where-Object {... -in @('C','H')} | Format-Table" and a foreach over
// drive letters building [PSCustomObject]s.
// Known read cmdlets only: an unknown Get-* could be any installed plugin ("Get-EvilPlugin -Send").
const PS_READS=new Set(('get-childitem get-item get-itemproperty get-content get-process get-service get-volume get-psdrive get-disk get-partition get-physicaldisk get-ciminstance get-wmiobject get-computerinfo get-date get-location get-filehash get-acl get-winevent get-counter get-uptime get-timezone get-culture get-hotfix get-smbshare get-netadapter get-netipconfiguration get-netipaddress get-netroute get-netneighbor get-nettcpconnection get-netudpendpoint get-command get-help get-member get-unique get-variable get-alias get-module get-printer get-scheduledtask get-localuser get-appxpackage get-package get-random '
  +'select-object where-object sort-object measure-object group-object format-table format-list format-wide format-custom foreach-object convertto-json convertto-csv convertto-html convertfrom-json convertfrom-csv test-path resolve-path join-path split-path compare-object select-string out-string out-null write-output write-host').split(' '));
const PS_WORDS=new Set('foreach if else elseif for while do switch return break continue in dir ls gci cat type gc select where sort measure group ft fl fw echo pwd hostname whoami systeminfo tasklist netstat tree % ?'.split(' '));
export function readOnlyScript(command) {
  const raw=String(command||'');
  if(!raw.trim()||raw.length>8000||highImpactReason(raw))return false;
  if(/\b(?:credential|authentication|cimsession|computername|session)\b|\s-(?:cn|comp\w*|cred\w*|cim\w*|sess\w*|auth\w*)\b/i.test(raw))return false;
  // Single-quoted text is literal. In double quotes, $( ... ) runs: it is checked like a statement.
  let s=raw.replace(/'(?:[^']|'')*'/g,'0').replace(/"((?:[^"`]|`.)*)"/g,(all,body)=>{
    const subs=[...body.matchAll(/\$\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)].map(m=>m[1]);
    return subs.length?`(${subs.join(';')})`:'0';
  });
  if(/['"]/.test(s))return false; // an unclosed string
  s=s.replace(/<#[\s\S]*?#>/g,' ').replace(/#[^\n]*/g,' ');
  if(/[>&`]|\\\\|\/\//.test(s.replace(/-(?:gt|ge|lt|le)\b/gi,'')))return false;
  if(/\[(?!math\]|system\.math\])[^\]]*\]::/i.test(s))return false;
  if(/\.(?:Delete|Kill|Start|Stop|Create\w*|Write\w*|Move\w*|Copy\w*|Remove\w*|Set\w*|Save\w*|Invoke\w*|Open\w*|Add\w*|Clear|Close|Dispose|Execute\w*|Upload\w*|Download\w*|Send\w*|Post\w*|Put\w*|Rename\w*|Replace\w*|Encrypt|Decrypt|Refresh|MoveTo|CopyTo)\s*\(/i.test(s))return false;
  // Dot-sourcing runs a file; a property assignment changes the object it came from.
  if(/(?:^|[;\n|{(])\s*\.\s/.test(s)||/\$[\w:]+(?:\.\w+|\[[^\]]*\])+\s*(?:[+\-*/]?=(?!=)|\+\+|--)/.test(s))return false;
  // ForEach-Object only with a script block: "-MemberName Delete" / "% Delete" calls a method.
  if(/(?:\bforeach-object|(?:^|[|;{(])\s*%)\s+(?!\{|-process\s*\{)/i.test(s))return false;
  for(const m of s.matchAll(/(?<![\w$-])([a-z]+-[a-z][a-z0-9]*)\b/gi))if(!PS_READS.has(m[1].toLowerCase()))return false;
  // The first word of every statement and pipeline stage is a read cmdlet, a known read alias, a keyword or a value.
  for(const m of s.matchAll(/(?:^|[;\n|{(]|=)\s*([A-Za-z%?][\w.-]*)(\s*=(?!=))?/g)) {
    if(m[2])continue; // a hashtable key or assignment target ("Name=$_.Name")
    const w=m[1].toLowerCase();
    if(PS_READS.has(w)||PS_WORDS.has(w)||/^\d/.test(w))continue;
    return false;
  }
  return true;
}

// curl reading a public page (2026-11-12: "curl -s -m 25 -A \"Mozilla/5.0 ...\" https://store.steampowered.com/..."
// was refused). One command; no request body, upload, method change, saved file, config file, credentials
// or local address. (In PowerShell 5.1 "curl" is Invoke-WebRequest: its -Method/-Body/-InFile/-OutFile too.)
// Several curl reads in a row (";"), each may save the page into the workspace with -o (2026-11-12: two
// Steam pages saved as search_reviews.html, refused; writes inside the workspace are allowed elsewhere).
export function curlReads(command,workspace) {
  const parts=[];let cur='',q='';
  for(const ch of String(command||'')){if(q){cur+=ch;if(ch===q)q='';continue;}if(ch==='"'||ch==="'"){q=ch;cur+=ch;continue;}if(ch===';'){parts.push(cur);cur='';continue;}cur+=ch;}
  parts.push(cur);
  const cmds=parts.map(p=>p.trim()).filter(Boolean);
  return cmds.length>0&&cmds.length<=5&&cmds.every(p=>curlRead(p,{workspace}));
}
export function curlRead(command,{workspace}={}) {
  let c=String(command||'').trim();
  if(!/^curl(?:\.exe)?\s/i.test(c)||c.length>2000)return false;
  // -o / --output <file>: only a file inside the workspace; then checked like any other read.
  const out=c.match(/\s(?:-o|--output)\s+("[^"]+"|'[^']+'|\S+)/);
  if(out){const file=out[1].replace(/^["']|["']$/g,'');if(!workspace||!insideWorkspace(file,workspace))return false;c=c.replace(out[0],' ');}
  const outside=c.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g,'0');
  if(/[;|&><`$]/.test(outside))return false;
  if(/\s(?:-[a-zA-Z]*[dFToOKcuxXE]|--(?:data\w*|form\w*|upload\w*|output|remote-name\w*|config|cookie-jar|user|proxy\w*|request|json|post\w*|create-dirs|ftp\w*|netrc\w*)|-(?:Method|Body|InFile|OutFile|Credential|Proxy\w*))\b/i.test(outside))return false;
  // Local addresses in the URLs only (a user agent says "Windows NT 10.0").
  const urls=[...c.matchAll(/(?:https?|file):\/\/[^\s"']+/gi)].map(m=>m[0]);
  if(!urls.length||urls.some(u=>/^file:|^https?:\/\/(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[)/i.test(u)))return false;
  return true;
}

// A plain test-runner command: no chaining, redirection, substitution or install. Approved only with --allow-tests.
export function testCommand(command) {
  const c=String(command||'').trim();
  if(!c||/[;&|<>`$(){}\n\r]/.test(c))return false;
  if(/(?:^|[\s/\\])\.\.(?:$|[\s/\\])/.test(c))return false;
  if(/(?:^|\s|=)(?:[a-zA-Z]:|[\\/])/.test(c))return false;
  if(/^git\b/i.test(c)&&/(?:^|\s)(?:--output(?:=|\s|$)|--ext-diff\b|--textconv\b|-c\b)/i.test(c))return false;
  if(/^node\b/i.test(c)&&/(?:^|\s)(?:--(?:require|import|loader|experimental-loader|eval|print)(?:=|\s|$)|-[rep](?:\s|$))/i.test(c))return false;
  if(/^go\b/i.test(c)&&/(?:^|\s)--?(?:exec|toolexec)(?:=|\s|$)/i.test(c))return false;
  const arg='(?:\\s+[\\w./\\\\:=-]+)*';
  return new RegExp(`^(?:node\\s+(?:--test${arg}|(?:scripts[\\\\/])?[\\w.-]+-test\\.m?js)|npm\\s+(?:test|run\\s+test)|python3?\\s+-m\\s+(?:unittest|pytest)${arg}|pytest${arg}|cargo\\s+(?:test|check)(?:\\s+[\\w.:-]+)*|go\\s+(?:test|vet)(?:\\s+[\\w./\\\\:=-]+)*|node\\s+--check\\s+[\\w./\\\\:-]+|git\\s+(?:status|diff|log)(?:\\s+(?:--?[\\w-]+|[\\w./\\\\:-]+))*)$`,'i').test(c);
}

export function approvalDecision(event,{workspace,mode='safe',allowTests=false}={}) {
  const deny=reason=>({decision:'deny',reason}),approve=reason=>({decision:'approve',reason});
  if(mode==='deny')return deny('Approvals disabled for this run.');
  if(!['safe','local'].includes(mode)||event?.critical)return deny('Unknown mode or critical approval: needs a person.');
  const name=event?.name,a=event?.args||{};
  if(name==='run_command') {
    const command=String(a.command||'');
    if(isReadOnlyInspection(command))return approve('Read-only inspection command.');
    if(allowTests&&testCommand(command)&&(!a.cwd||(workspace&&(path.resolve(String(a.cwd))===path.resolve(workspace)||insideWorkspace(String(a.cwd),workspace)))))return approve('Test runner in the workspace (--allow-tests).');
    if(readOnlyWorkspacePythonCommand(command,{workspace,cwd:a.cwd}))return approve('Read-only Python script inside the workspace (verified static check, no network/writes).');
    if(readOnlyScript(command))return approve('Every command in the script is a read.');
    // wmic's query form ("wmic logicaldisk get size,freespace,caption"); its call/set/delete verbs change things.
    if(/^\s*wmic\s+\w+(?:\s+where\s+"[^"|&<>]*")?\s+get\b[\w\s,]*$/i.test(command)&&!/\b(?:call|set|delete|create)\b/i.test(command))return approve('wmic query (get) only.');
    if(curlReads(command,workspace))return approve('curl reading public pages, saved only inside the workspace (no upload, body, method change or local address).');
    return deny('Command is not proven read-only.');
  }
  if(name==='run_python') {
    if(calculator(a.code))return approve('Numeric calculator only.');
    if(readOnlyPython(a.code,{workspace}))return approve('Python that reads and computes only: no writes, sends, programs or hidden code.');
    return deny('Python is not proven read-only (it writes, sends, starts programs, runs hidden code, or reads files and the web together).');
  }
  if(['write_file','edit_file','create_document'].includes(name))return insideWorkspace(a.path,workspace)?approve('Write confined to the real workspace.'):deny('Write is outside or cannot be resolved inside the workspace.');
  if(mode==='local')return deny('Practice mode permits only local/read-only work.');
  if(name==='security'&&a.action==='network'&&!a.target)return approve('Discover directly connected private IPv4 targets and check their bounded common-port list.');
  if(name==='security'&&a.action==='ports')return privateTarget(a.target)?approve('Port checks on a literal local/private target.'):deny('Port target is not proven local/private.');
  if(name==='fill_form'&&a.submit===false&&!a.action)return approve('Fill up to Submit only.');
  // 2026-11-09: extra search filters do not turn a non-submitting hunt into a committing action.
  // The tool ignores action; tolerate only its harmless discovery/fill spellings and explain failures.
  if(name==='job_hunt') {
    if(a.submit!==undefined&&a.submit!==false||a.send||a.auto_submit)return deny('job_hunt submission/send is not approved.');
    if(a.action&&!['hunt','search','discover','fill'].includes(String(a.action).trim().toLowerCase()))return deny('job_hunt action is not a proven discovery/fill action.');
    // 2026-11-12: search-only hunts were refused for lacking fill:true; the tool never submits either way.
    if(a.fill!==true&&!a.profile_file&&!a.resume_file)return approve('Job search only: nothing filled or submitted.');
    for(const field of ['profile_file','resume_file'])if(a[field]&&!insideWorkspace(String(a[field]).trim(),workspace))return deny('job_hunt '+field+' is outside or cannot be resolved inside the workspace.');
    return approve('Discover and fill a covered form without submitting; search filters do not change that boundary.');
  }
  return deny('Unknown or external/committing action: requires a person.');
}
export function approvalMode(argv=[]) {
  if(argv.includes('--deny-approvals'))return 'deny';
  if(argv.includes('--allow-approvals'))return 'safe';
  const at=argv.indexOf('--approvals');if(at>=0)return argv[at+1]||'deny';
  return argv.includes('--practice')?'local':'safe';
}
