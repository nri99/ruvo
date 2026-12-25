// Files and documents: read, write, edit, list and search files; read and create documents; downloads.
// Moved unchanged from tools.js's createToolList (2026-11-20, one area per file); ctx carries the helpers and imports
// these tools share (built in tools.js). Keep each tool's text as it is: its name, description and inputs are what
// the model sees (scripts/tool-list-test.mjs).
import { closeSync, openSync, readSync } from 'node:fs';
import { decodeText, encodeText, readTextFile } from '../savefile.js';
import { autoVerifyEdit, checkEditPrecondition, checkLocalImports, exportChangeImpact, postEditQualityWarnings, recordFileRead, shouldNudgePlanBeforeEdit, suggestRelatedTests } from '../coderintel.js';
import fs from 'node:fs';
import path from 'node:path';
import { findSymbolDefinitions, findSymbolReferences } from '../codeintel.js';
import { staticBugCheck } from '../syntaxcheck.js';

// Asked to "read lease.txt in your workspace", an agent searched the whole computer for that name, opened the user's real
// 56-page lease and answered from it (2026-12-24). A file name that is in the workspace is answered with that file.
export function namedInWorkspace(query, workspace) {
  const names = String(query || '').match(/[\w()-][\w .()-]*\.[a-z0-9]{2,5}\b/gi) || [];
  for (const name of names.flatMap((n) => [n, n.split(/\s+/).at(-1)])) {
    const file = path.join(workspace || '.', path.basename(name));
    if (workspace && fs.existsSync(file) && fs.statSync(file).isFile()) return `${path.basename(name)} is in your workspace: ${file}\nRead that one (read_file, or read_document for Word, Excel and PDF). The user's other documents were not searched.`;
  }
  return '';
}

// The first line of a file, without reading the rest.
function firstLine(file) {
  let fd;
  try { fd = openSync(file, 'r'); const b = Buffer.alloc(4096); return decodeText(b.subarray(0, readSync(fd, b, 0, 4096, 0))).text.split(/\r?\n/, 1)[0]; } catch { return ''; /* unreadable: then it is no table of ours */ } finally { if (fd !== undefined) closeSync(fd); }
}

export default function filesTools(ctx) {
  const { memo, APP_DATA, EXEC_FILE, agent, consentFileRefusal, createDocument, csvShapeNote, detectBlock, diskUsage, drive, duplicateFiles, fileBatchPlan, fileSearchResult, fn, formatBatchPlan, formatDiskUsage, formatDuplicates, fs, fullUrl, fuzzyReplace, globToRegex, guardSite, inWorkspace, isBinary, outsideNote, path, pathGlobToRegex, profileFabrication, readDocument, readWeb, recalledFile, recordWrite, resolve, searchFiles, stripLineNumbers, syntaxNote, truncateMiddle, walk, writeApproval } = ctx;
  async function postEditVerify(abs) {
    if (agent.role !== 'coder' || agent.autoVerify === false) return '';
    const ext = path.extname(abs).toLowerCase();
    const importWarn = ['.js', '.mjs', '.cjs', '.ts', '.tsx'].includes(ext)
      ? (() => { const m = checkLocalImports(abs); return m.length ? `\nImport warning: missing relative import(s) in ${path.basename(abs)}: ${m.join(', ')}` : ''; })()
      : '';
    const verifyErr = await autoVerifyEdit(abs, agent.workspace, { role: agent.role, enabled: true });
    if (verifyErr) return `${verifyErr}${importWarn}`;
    if (['.js', '.mjs', '.cjs'].includes(ext)) {
      const bugs = await staticBugCheck(abs);
      const staticWarn = bugs.length ? `\nStatic check WARNING (likely runtime bug):\n${bugs.map((b) => `- L${b.line} ${b.ruleId}: ${b.message}`).join('\n')}` : '';
      return `${importWarn}${staticWarn}`;
    }
    if (ext === '.ts' || ext === '.tsx') return importWarn;
    if (ext === '.json' || ext === '.go') return await syntaxNote(abs);
    return '';
  }
  // The table for_each made in this task, unchanged since: its values were checked one by one, so the model is told to use the
  // totals it already has. It used to be told to verify it, added up again with a script and lost a row (2026-12-24).
  const ownTable = async (text, abs) => {
    const made = agent.taskMemo?.forEachFiles?.get(abs), shown = recalledFile(text, abs);
    return made && made === (await fs.stat(abs).catch(() => null /* gone since: nothing to call its own */))?.mtimeMs ? shown.replace(/^AGENT WORK PRODUCT[^\n]*\n/, 'The table for_each just made: every value was checked against its item, and the totals are in the for_each result above. Use those; no need to add up again.\n') : shown;
  };
  // A long path copied wrong ("…\1798152\reviews.csv" for "…\1798152625399\reviews\reviews.csv"): neither the file nor its folder is
  // there, but the task's own folder has a file of that very name. The answer shows the real path.
  const meantFile = async (abs) => {
    const there = (f) => fs.stat(f).then(() => true, () => false), own = path.join(agent.workspace || '.', path.basename(abs));
    return !(await there(abs)) && !(await there(path.dirname(abs))) && (await there(own)) ? own : abs;
  };
  return {
    read_file: {
      schema: fn('read_file', 'Read a text file. Returns up to max_lines lines starting at start_line (1-based). Pass symbol to jump straight to a function, class, or type definition.', {
        path: { type: 'string', description: 'File path, absolute or relative to the workspace' },
        start_line: { type: 'number', description: 'First line to read (default 1)' },
        max_lines: { type: 'number', description: 'Maximum lines to return (default 300)' },
        symbol: { type: 'string', description: 'Optional function/class/type name to jump to its definition' },
      }, ['path']),
      async run({ path: p, start_line, max_lines, symbol },ctx={}) {
        const abs = await meantFile(resolve(p));
        // A file that isn't there: say what is. Agents read grocery-deals.txt and hotel_search_results.txt
        // they never wrote (a tool's results stay in its output, not a file) and guessed again (2026-10-24).
        if (!(await fs.stat(abs).catch(() => null))) {
          const dir = path.dirname(abs);
          const near = await fs.readdir(dir).catch(() => null);
          throw new Error(`${abs} doesn't exist.${near ? ` Files in ${dir}: ${near.slice(0, 25).join(', ') || '(none)'}${near.length > 25 ? ` and ${near.length - 25} more` : ''}.` : ` The folder ${dir} doesn't exist either.`} Tool results (searches, deals, pages) are in their tool output above, not saved as files, unless you wrote one with write_file.`);
        }
        // Documents are read as their text, so an agent checking the file it just made sees its content.
        if (/\.(docx|xlsx|xls|pdf|pptx|png|jpe?g|bmp|tiff?|gif|webp|heic|heif|avif|vtt|srt)$/i.test(abs)) return ownTable(await readDocument(abs, {signal:ctx.signal}), abs);
        if (await isBinary(abs)) return `${abs} is a binary file.`;
        const st = await fs.stat(abs).catch(() => null); // optional mtime for read tracking
        const contents = (await readTextFile(abs)).text;
        const recalled = recalledFile(contents, abs);
        if (recalled.startsWith('Content withheld:')) return recalled;
        if (agent.fileReadState instanceof Map) recordFileRead(agent.fileReadState, abs, st?.mtimeMs || 0, contents);
        const lines = contents.split(/\r?\n/);
        const isCloudCoder = agent.role === 'coder' && /^(?:cloud|auto):/.test(String(agent.model || ''));
        let start = Math.max(1, Number(start_line) || 1);
        let symbolNote = '';
        if (symbol && start_line === undefined) {
          const esc = String(symbol).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (esc) {
            const symRe = new RegExp(`^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?(?:function\\s*\\*?\\s*${esc}\\b|class\\s+${esc}\\b|interface\\s+${esc}\\b|type\\s+${esc}\\b|(?:const|let|var)\\s+${esc}\\s*=|def\\s+${esc}\\b|func\\s+(?:\\([^)]*\\)\\s+)?${esc}\\b|(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:fn|struct|enum|trait)\\s+${esc}\\b)`);
            const idx = lines.findIndex((l) => symRe.test(l.trim()));
            if (idx >= 0) start = Math.max(1, idx); // include 1 line above for doc/comment context
            else symbolNote = ` [symbol "${symbol}" not found; showing from line 1]`;
          }
        }
        const limitLines = Math.min(Number(max_lines) || (isCloudCoder ? 600 : 300), 2000);
        let slice = lines.slice(start - 1, start - 1 + limitLines);
        // Whole lines that fit what the agent sees of a result (9,000 chars local, 24,000 cloud coder):
        // "lines 1-147 of 147" with the text cut short told an agent it had the whole
        // file while it hadn't, and it gave up on the rest (2026-10-22). The line count and the
        // start_line to continue from are then exact.
        let size = 0;
        const charLimit = isCloudCoder ? 24000 : 9000;
        const truncLimit = isCloudCoder ? 28000 : 20000;
        const perLine = agent.role === 'coder' ? 8 : 1; // room for a "1234| " line-number prefix
        const fit = slice.findIndex((l) => (size += l.length + perLine) > charLimit);
        if (fit >= 0) slice = slice.slice(0, Math.max(1, fit));
        const end = start + slice.length - 1;
        const more = end < lines.length ? `\n[... file continues: ${lines.length - end} more lines; use start_line=${end + 1}]` : '';
        // Line numbers for code in coding tasks (2026-11-16, coder vs Claude Code): errors and edits point at lines.
        const numbered = agent.role === 'coder' && /\.(?:[cm]?js|jsx|tsx?|py|go|rs|rb|java|cs|cpp|c|h|php|sh|ps1|css|html|json|ya?ml|toml|sql)$/i.test(abs);
        let outlineBlock = '';
        if (numbered && end < lines.length) {
          const SYM_RE = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\s+\w+|class\s+\w+|(?:const|let)\s+\w+\s*=\s*(?:async\s*)?\(|def\s+\w+|func\s+\w+|(?:pub\s+)?(?:async\s+)?fn\s+\w+)/;
          const outline = [];
          for (let k = end; k < lines.length && outline.length < 20; k++) {
            const t = lines[k].trim();
            if (SYM_RE.test(t)) outline.push(`  L${k + 1}: ${t.slice(0, 90)}`);
          }
          if (outline.length) outlineBlock = `\nOutline of remaining lines:\n${outline.join('\n')}`;
        }
        const width = String(end).length;
        const body = numbered ? slice.map((l, i) => `${String(start + i).padStart(width)}| ${l}`).join('\n') : slice.join('\n');
        return ownTable(`${abs} (lines ${start}-${end} of ${lines.length})${symbolNote}\nCOUNTS: LINES OUTSIDE VIEW=${lines.length-slice.length}; CHARACTERS OMITTED=${Math.max(0,slice.join('\n').length-truncLimit)}\n${truncateMiddle(body, truncLimit)}${more}${outlineBlock}${numbered ? '\n(Line numbers are shown as "N| "; they are not part of the file: leave them out of edit_file text.)' : ''}`, abs);
      },
    },

    write_file: {
      schema: fn('write_file', 'Create or overwrite a file with the given full content. Parent folders are created automatically.', {
        path: { type: 'string', description: 'File path, absolute or relative to the workspace' },
        content: { type: 'string', description: 'The complete file content' },
      }, ['path', 'content']),
      approval: writeApproval,
      async run({ path: p, content }) {
        if (typeof content !== 'string') throw new Error('content must be a string');
        const abs = resolve(p);
        if (consentFileRefusal(abs)) throw new Error(consentFileRefusal(abs));
        // Text written to a .docx/.xlsx name isn't a document Word or Excel can open (a meal-plan task
        // saved markdown as "meal_plan.docx"): build the real document from it instead.
        if (/\.(docx|xlsx)$/i.test(abs)) {
          const existed = await fs.stat(abs).then(() => true, () => false);
          const result = await createDocument(abs, { content });
          agent.recordFileChange({ path: abs, display: inWorkspace(abs) ? path.relative(agent.workspace, abs) : abs, created: !existed, added: 0, removed: 0, diff: `--- ${path.basename(abs)}\n+++ ${path.basename(abs)}\n(binary ${path.extname(abs)} document)\n${content.slice(0, 20000)}` });
          return `${result}${outsideNote(abs)} (write_file can't make Office files, so the real document was built from your text, as create_document does.)`;
        }
        if (/\.(pptx|pdf|xls|doc)$/i.test(abs)) throw new Error(`write_file writes plain text, which isn't a valid ${path.extname(abs)} file. Make a .docx or .xlsx with create_document, or write the file with run_python (python-pptx, reportlab).`);
        const statBefore = await fs.stat(abs).catch(() => null); // optional mtime for stale check
        const before = await readTextFile(abs).then((f) => f.text, () => null);
        if (agent.role === 'coder' && agent.enforceReadBeforeEdit && before !== null) {
          const pre = checkEditPrecondition(agent.fileReadState, abs, statBefore?.mtimeMs || 0, before, { enforce: true, allowNew: true });
          if (!pre.ok) throw new Error(pre.message);
        }
        const madeUp = before !== null ? profileFabrication(abs, before, content) : '';
        if (madeUp) throw new Error(madeUp);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content, 'utf8');
        if (agent.fileReadState instanceof Map) {
          const statAfter = await fs.stat(abs).catch(() => null); // optional mtime for read tracking
          recordFileRead(agent.fileReadState, abs, statAfter?.mtimeMs || Date.now(), content);
        }
        const { added, removed } = await recordWrite(abs, before, content);
        return `${before === null ? 'Created' : 'Updated'} ${abs} (+${added} -${removed} lines)${outsideNote(abs)}${/\.csv$/i.test(abs) ? csvShapeNote(content) : ''}${await postEditVerify(abs)}`;
      },
    },

    edit_file: {
      schema: fn('edit_file', 'Replace an exact snippet of text in an existing file. old_text must match the file exactly (including indentation) and appear exactly once; include surrounding lines to make it unique.', {
        path: { type: 'string', description: 'File path' },
        old_text: { type: 'string', description: 'Exact existing text to replace' },
        new_text: { type: 'string', description: 'Replacement text' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence (renaming a variable or function across the file); old_text may then appear more than once' },
        edits: { type: 'array', description: 'Several changes to this file in one call, applied in order, all or none: [{"old_text":"...","new_text":"...","replace_all":false}, ...]. Use instead of old_text/new_text.', items: { type: 'object' } },
      }, ['path']),
      approval: writeApproval,
      async run({ path: p, old_text, new_text, replace_all, edits }) {
        const abs = resolve(p);
        if (consentFileRefusal(abs)) throw new Error(consentFileRefusal(abs));
        const statBefore = await fs.stat(abs).catch(() => null); // optional mtime for stale check
        const { text: before, encoding } = await readTextFile(abs);
        if (encoding === 'damaged') throw new Error(`${abs} mixes two text encodings (some letters are broken), so editing it could lose more of them. Make a new file with write_file instead, or tell the user.`);
        if (agent.role === 'coder' && agent.enforceReadBeforeEdit) {
          const pre = checkEditPrecondition(agent.fileReadState, abs, statBefore?.mtimeMs || 0, before, { enforce: true });
          if (!pre.ok) throw new Error(pre.message);
        }
        // Matching works on \n line endings; the file keeps its own.
        const crlf = before.includes('\r\n');
        // edits[] (2026-11-16, coder vs Claude Code): several changes in one call, applied in order to the text in
        // memory; if any one fails nothing is written, so a file is never left half-edited.
        let list = edits;
        if (typeof list === 'string') { try { list = JSON.parse(list); } catch { throw new Error('edits must be a list of {old_text, new_text} objects.'); } }
        list = Array.isArray(list) && list.length ? list : [{ old_text, new_text, replace_all }];
        let after = crlf ? before.replace(/\r\n/g, '\n') : before;
        const notes = [];
        list.forEach((e, i) => {
          const which = list.length > 1 ? `Edit ${i + 1} of ${list.length} (nothing was changed): ` : '';
          const oldRaw = String(e?.old_text ?? '').replace(/\r\n/g, '\n');
          const oldT = stripLineNumbers(oldRaw, after);
          const newRaw = String(e?.new_text ?? '').replace(/\r\n/g, '\n');
          const newT = oldT !== oldRaw ? stripLineNumbers(newRaw, after) : newRaw;
          if (!oldT) throw new Error(`${which}old_text is empty. To add text, include the lines around the insertion point in old_text, or use write_file.`);
          const count = after.split(oldT).length - 1;
          // replace_all (2026-11-16, coder vs Claude Code): a rename across a file is one edit, not one per occurrence.
          const all = e?.replace_all === true || e?.replace_all === 'true';
          if (count > 1 && !all) throw new Error(`${which}old_text appears ${count} times; include more surrounding lines so it is unique, or pass replace_all: true to change every occurrence.`);
          if (count > 1) { after = after.split(oldT).join(newT); notes.push(`replaced all ${count} occurrences`); }
          else if (count === 1) after = after.replace(oldT, () => newT);
          else {
            // Small models often get whitespace slightly wrong when copying text back.
            const fuzzy = fuzzyReplace(after, oldT, newT);
            if (!fuzzy.after) throw new Error(`${which}old_text was not found in the file.${fuzzy.hint}`);
            after = fuzzy.after;
            if (fuzzy.note) notes.push(fuzzy.note.trim().replace(/^\(|\)$/g, ''));
          }
        });
        const note = (list.length > 1 ? ` (${list.length} edits${notes.length ? `; ${notes.join('; ')}` : ''})` : notes.length ? ` (${notes.join('; ')})` : '');
        if (crlf) after = after.replace(/\n/g, '\r\n');
        const madeUp = profileFabrication(abs, before, after);
        if (madeUp) throw new Error(madeUp);
        await fs.writeFile(abs, encodeText(after, encoding)); // in the encoding the file had
        if (agent.fileReadState instanceof Map) {
          const statAfter = await fs.stat(abs).catch(() => null); // optional mtime for read tracking
          recordFileRead(agent.fileReadState, abs, statAfter?.mtimeMs || Date.now(), after);
        }
        const { added, removed } = await recordWrite(abs, before, after);
        let diff = '';
        if (agent.role === 'coder') {
          const oldL = before.replace(/\r\n/g, '\n').split('\n'), newL = after.replace(/\r\n/g, '\n').split('\n');
          let s = 0; while (s < oldL.length && s < newL.length && oldL[s] === newL[s]) s++;
          let e1 = oldL.length - 1, e2 = newL.length - 1;
          while (e1 >= s && e2 >= s && oldL[e1] === newL[e2]) { e1--; e2--; }
          if (s <= e1 || s <= e2) {
            const snippet = [
              ...oldL.slice(s, Math.min(e1 + 1, s + 6)).map((l, idx) => `- ${s + idx + 1}| ${l.slice(0, 140)}`),
              ...newL.slice(s, Math.min(e2 + 1, s + 8)).map((l, idx) => `+ ${s + idx + 1}| ${l.slice(0, 140)}`),
            ].join('\n');
            if (snippet) diff = `\nDiff preview (L${s + 1}):\n${snippet.slice(0, 800)}`;
          }
        }
        let impact = '';
        let qualityWarn = '';
        let relatedTests = '';
        let planHint = '';
        if (agent.role === 'coder') {
          try { impact = exportChangeImpact(abs, before, after, agent.workspace); } catch { /* best-effort impact scan */ }
          try { qualityWarn = postEditQualityWarnings(abs, before, after); } catch { /* best-effort quality scan */ }
          try { relatedTests = suggestRelatedTests(abs, agent.workspace); } catch { /* best-effort test suggestion */ }
          if (!agent._planNudged) {
            planHint = shouldNudgePlanBeforeEdit(agent.currentRequest?.() || '', agent.plan || [], agent._coderEditCount || 0);
            if (planHint) agent._planNudged = true;
          }
          agent._coderEditCount = (agent._coderEditCount || 0) + 1;
        }
        return `Edited ${abs} (+${added} -${removed} lines)${note}${outsideNote(abs)}${diff}${impact}${qualityWarn}${relatedTests}${planHint}${await postEditVerify(abs)}`;
      },
    },

    list_dir: {
      schema: fn('list_dir', 'List files and folders in a directory.', {
        path: { type: 'string', description: 'Directory (default: the workspace)' },
      }),
      async run({ path: p }) {
        const abs = resolve(p);
        const entries = await fs.readdir(abs, { withFileTypes: true });
        const rows = await Promise.all(entries.slice(0, 300).map(async (e) => {
          if (e.isDirectory()) { const inside = await fs.readdir(path.join(abs, e.name)).then((l) => l.length, () => -1); return `${e.name}/${inside < 0 ? '' : inside ? `  (${inside} inside)` : '  (empty)'}`; }
          const st = await fs.stat(path.join(abs, e.name)).catch(() => null);
          return `${e.name}${st ? `  (${st.size} bytes)` : ''}`;
        }));
        const more = entries.length > 300 ? `\n... ${entries.length - 300} more entries` : '';
        return `${abs}\nCOUNTS: ENTRIES NOT SHOWN=${Math.max(0,entries.length-rows.length)}\n${rows.join('\n') || '(empty)'}${more}`;
      },
    },

    search_files: {
      schema: fn('search_files', 'Read-only folder work: names (glob; with a slash it matches paths), content (regex; glob & context), symbols (function/class/type definitions across files), references (definition, imports & call sites of a symbol), duplicates, plan, or usage.', {
        query: { type: 'string', description: 'Names/content search expression, or symbol name for symbols/references' },
        glob: { type: 'string', description: 'content only: search just files whose name matches, e.g. "*.js" or "*.{ts,tsx}"' },
        context: { type: 'number', description: 'content only: lines to show before and after each match (0-5, default 0)' },
        destination: {type:'string',description:'plan: proposed output root (default source/organized); dry run only'},
        offset:{type:'number',description:'plan display continuation'},
        limit:{type:'number',description:'plan: display rows (25); usage: largest folders (10)'},
        depth:{type:'number',description:'usage: report folder depth 1–4 (default 1)'},
        timeout_ms:{type:'number',description:'usage budget ms (default 45000, max 120000)'},
        mode: { type: 'string', enum: ['names', 'content', 'symbols', 'references', 'duplicates', 'plan', 'usage'], description: 'content default; symbols/references find cross-file code definitions & usages; duplicates/plan/usage.' },
        max_files: {type:'number',description:'File cap; mode-specific bounds are reported'},
        max_bytes: {type:'number',description:'duplicates only: hash-byte budget (default 2 GiB, max 8 GiB)'},
        path: { type: 'string', description: 'Folder/root (usage defaults system drive; other modes workspace)' },
      }),
      async run({ query, mode = 'content', path: p, max_files, max_bytes, destination, offset, limit, depth, timeout_ms, glob, context }, ctx={}) {
        if(mode==='usage')return formatDiskUsage(await diskUsage(p?resolve(p):(process.env.SystemDrive||path.parse(agent.workspace).root)+path.sep,{depth,limit,timeoutMs:timeout_ms,signal:ctx.signal,scopeAll:!p}));
        if(mode==='plan')return formatBatchPlan(await fileBatchPlan(resolve(p),destination?resolve(destination):undefined,{maxFiles:max_files,signal:ctx.signal}),{offset,limit});
        if(mode==='duplicates')return formatDuplicates(await duplicateFiles(resolve(p),{maxFiles:max_files,maxBytes:max_bytes,signal:ctx.signal}));
        if(mode==='symbols')return findSymbolDefinitions(resolve(p),String(query||'').trim(),{maxFiles:max_files||400,maxResults:limit||50});
        if(mode==='references'){if(!String(query||'').trim())throw new Error('query (symbol name) is required for references mode.');return findSymbolReferences(resolve(p),String(query).trim(),{maxFiles:max_files||400,maxResults:limit||60});}
        if(!query)throw new Error('query is required for names/content search.');
        const root = resolve(p);
        const results = [];
        let scanned = 0,limited=false,skipped=0;
        if (mode === 'names') {
          const byPath = /[\\/]/.test(query);
          const re = byPath ? pathGlobToRegex(query) : globToRegex(query);
          for await (const { full, dir } of walk(root)) {
            if (++scanned > 50000 || results.length >= 200) {limited=true;break;}
            if (re.test(byPath ? path.relative(root, full).replace(/\\/g, '/') : path.basename(full))) results.push((path.relative(root, full) || path.basename(full)) + (dir ? '/' : ''));
          }
        } else {
          let re;
          try { re = new RegExp(query, 'i'); } catch { re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
          // 2026-11-16 (coder vs Claude Code): a file-type filter and context lines save a read per match.
          const globStr = glob ? String(glob) : '';
          const globByPath = /[\\/]/.test(globStr);
          const only = globStr ? (globByPath ? pathGlobToRegex(globStr) : globToRegex(globStr)) : null;
          const around = Math.max(0, Math.min(5, Math.round(Number(context ?? (agent.role === 'coder' ? 1 : 0)) || 0)));
          for await (const { full, dir } of walk(root)) {
            if (dir) continue;
            if (only && !only.test(globByPath ? path.relative(root, full).replace(/\\/g, '/') : path.basename(full))) continue;
            if (++scanned > 20000 || results.length >= 100) {limited=true;break;}
            const st = await fs.stat(full).catch(() => null);
            if (!st || st.size > 1_000_000 || (await isBinary(full).catch(() => true))) {skipped++;continue;}
            const contents = (await readTextFile(full)).text;
            if (recalledFile(contents, full).startsWith('Content withheld:')) continue;
            const lines = contents.split(/\r?\n/);
            const rel = path.relative(root, full) || path.basename(full);
            let shown = -1;
            lines.forEach((line, i) => {
              if (results.length >= 100 || !re.test(line)) return;
              if (!around) { results.push(`${rel}:${i + 1}: ${line.trim().slice(0, 200)}`); return; }
              const from = Math.max(i - around, shown + 1), to = Math.min(lines.length - 1, i + around);
              if (shown >= 0 && from > shown + 1) results.push('--');
              for (let j = from; j <= to; j++) results.push(`${rel}${j === i ? ':' : '-'}${j + 1}${j === i ? ':' : '-'} ${lines[j].slice(0, 200)}`);
              shown = to;
            });
          }
        }
        const status=`COUNTS: SEARCH LIMITED=${limited?1:0}; FILES NOT READ=${skipped}`;
        return fileSearchResult('search_files', `${root}\n${status}\n${results.join('\n')||'No matches in the searched portion.'}\nLimits: .git/node_modules and inaccessible/deep directories are excluded; unread total is unknown.`, { workspace: agent.workspace, root, showAuthored: true });
      },
    },

    search_my_files: {
      schema: fn('search_my_files', "Search the text inside the user's own documents (Google Drive folder, Documents, Desktop, Downloads, OneDrive: PDF, Word, Excel, PowerPoint, text and Markdown files). Use it only when the task is about the user's own files, records or notes, not for general research. Do not repeat account numbers, balances or other sensitive details unless asked. Examples (\"my lease\", \"last year's budget\", \"my Security+ notes\"). Returns matching files with a snippet; then read one with read_document. If nothing matches, try other wording (synonyms, names, numbers).", {
        query: { type: 'string', description: 'Keywords, e.g. "lease pets deposit"' },
        limit: { type: 'number', description: 'Maximum files to return (default 8)' },
      }, ['query']),
      run: ({ query, limit }) => namedInWorkspace(query, agent.workspace) || fileSearchResult('search_my_files', searchFiles(String(query || ''), Math.min(20, Number(limit) || 8)), { workspace: agent.workspace, showAuthored: true }),
    },

    read_document: {
      schema: fn('read_document', 'Read documents, images (Windows OCR) and timed VTT/SRT captions. Keeps locations/coverage; find searches extracted text. Video descriptions are not transcripts.', {
        path: { type: 'string', description: 'File path, absolute or relative to the workspace' },
        sheet: { type: 'string', description: 'Excel only: read just this sheet' },
        ocr:{type:'boolean',description:'Force PDF OCR; missing text is OCR-read automatically'},
        start_page:{type:'number',description:'PDF OCR starting page (1-based)'},
        max_pages:{type:'number',description:'PDF OCR page cap (default 5, max 20)'},
        find: {type:'string',description:'Search the entire extracted document for literal phrases separated by | (fees|notice|termination|deadline). Returns located excerpts, not a complete summary.'},
        max_matches: {type:'number',description:'find only: excerpts per call (default 12, max 20); follow returned offset for remaining matches'},
        offset: { type: 'number', description: 'Character offset to continue reading from (default 0)' },
        export_tables: { type: 'boolean', description: 'Word only: also save each table as a CSV file next to the document, for exact counting with run_python' },
      }, ['path']),
      run: async ({ path: p, sheet, offset, export_tables, find, max_matches, ocr, start_page, max_pages },ctx={}) => { const abs = await meantFile(resolve(p)); return ownTable(await readDocument(abs, { sheet, offset, exportTables: !!export_tables, find, maxMatches:max_matches, ocr, startPage:start_page, maxPages:max_pages, signal:ctx.signal }), abs); },
    },

    for_each: {
      schema: fn('for_each', 'Do the same reading job on many items in ONE call: every file in a folder, every row of a spreadsheet, every part of one long document, or a list of web pages. Each item is read completely on its own, every value is checked against its item, and you get a table plus exact totals and a saved CSV. Use it for 3+ similar files, for sorting or labelling rows, and for finding everything of a kind in a long document (all fees, all deadlines), instead of reading them one by one. Not for plain sums on a clean table: use run_python.', {
        items: { type: 'string', description: 'What to go through: a folder ("receipts"), a pattern ("receipts/*.pdf"), one spreadsheet ("reviews.csv": row by row), one long document ("contract.pdf"), or several files or links, one per line' },
        instruction: { type: 'string', description: 'What to read out of each item, in one or two full sentences, with any rule the user gave' },
        fields: { type: 'string', description: 'The columns to fill in, separated by ";", with a type in brackets: money, number, date, yes/no, text, or the choices. Only what the question needs. For amounts or counts per kind, add a column with the kinds as choices, and Ruvo totals each. Example: "shop; date (date); total paid (money); kind (food / travel / other)"' },
        several: { type: 'boolean', description: 'true: one item can give several rows (each fee in a contract, each line of an invoice). Default: true for one long document, else false' },
        save_as: { type: 'string', description: 'File for the table, .csv or .xlsx (default: a CSV in the workspace)' },
      }, ['items', 'instruction', 'fields']),
      approval: ({ save_as }) => (save_as ? writeApproval({ path: save_as }) : null),
      async run({ items: input, instruction, fields: wanted, several, save_as }, call = {}) {
        if (!agent.formChat) throw new Error('for_each reads with the agent\'s own model, so it only runs inside a task (node scripts/ask.mjs "...").');
        const { listItems, parseFields, report, runForEach, settleFields, sheetOf, tableOf, toCsv } = await import('../foreach.js');
        let fields = parseFields(wanted);
        if (!fields.length) throw new Error('Give fields: the columns to fill in, e.g. "shop; date (date); total paid (money)".');
        // The tables for_each saved before: by its own list, or by the last column every one of them has.
        const listFile = path.join(process.env.AGENT_STUDIO_DATA || APP_DATA, 'for-each-tables.json'), saved = await fs.readFile(listFile, 'utf8').then(JSON.parse, () => []);
        const ownTable = (f) => /\.(csv|xlsx)$/i.test(f) && (saved.includes(f) || (/\.csv$/i.test(f) && firstLine(f).endsWith(',check')));
        const inData = (abs) => { const rel = path.relative(APP_DATA, abs); return !rel.startsWith('..') && !path.isAbsolute(rel); };
        const readPage = async (url) => {
          let text = '';
          for (let i = 0, offset = 0; i < 6; i++) { const page = String(await readWeb(url, offset)), more = page.match(/\[(\d[\d,]*) more characters/); text += `${page}\n`; if (!more) break; offset += 5000; }
          return text;
        };
        const { items, kind, columns, skipped, from, notes } = await listItems(input, { resolve, forbidden: inData, ownTable, readPage, signal: call.signal });
        if (items.length > 3000) throw new Error(`${items.length} items are too many for one call (3,000 at most). Narrow them first, e.g. filter the sheet with run_python.`);
        const settled = settleFields(fields, agent.currentRequest?.(), columns, { files: kind === 'files' && items.length > 1 }), kind0 = settled.added;
        fields = settled.fields;
        // A row of a sheet is one item with one answer, whatever the call says (six reviews fell out of the count otherwise).
        const many = kind !== 'rows' && (typeof several === 'boolean' ? several : /^\s*(true|yes)\s*$/i.test(String(several ?? '')) || (several === undefined && kind === 'document'));
        // Where the table goes is settled first: never over a file for_each didn't make.
        const wish = save_as ? resolve(/\.(csv|xlsx)$/i.test(save_as) ? save_as : `${save_as}.csv`) : path.join(agent.workspace, `${(kind === 'files' ? path.basename(path.dirname(items[0].file || 'items')) : path.basename(String(items[0].file || (Array.isArray(input) ? input[0] : input))).replace(/\.[a-z]+$/i, '')).replace(/[^\w .-]+/g, '-').slice(0, 40) || 'items'}-results.csv`);
        if (consentFileRefusal(wish)) throw new Error(consentFileRefusal(wish));
        // memo(), not a bare {}: web_search and research keep their lists in the same notes and broke after a for_each (2026-12-24).
        const mine = memo().forEachFiles ||= new Map(); // file -> when for_each wrote it
        let file = wish;
        for (let n = 2; !mine.has(file) && await fs.stat(file).then(() => true, () => false); n++) file = wish.replace(/(\.[a-z]+)$/i, `-${n}$1`);
        const ran = await runForEach({
          items: items.filter((i) => i.file !== file), instruction: String(instruction).trim(), fields, request: agent.currentRequest?.() || '', several: many, rowsPerCall: 5,
          ask: (q) => agent.formChat(q), model: String(agent.model || ''), stateDir: path.join(process.env.AGENT_STUDIO_DATA || APP_DATA, 'for-each'),
          parallel: await agent.formSlots?.() || 1, signal: call.signal, progress: (t) => call.onOutput?.(`${t}\n`),
        });
        if (typeof input === 'string' && !ran.later) for (const p of [resolve(input), ...new Set(items.filter((i) => i.file).map((i) => (items.length > 1 ? path.dirname(i.file) : i.file)))]) (memo().forEachItems ||= new Set()).add(p);
        const read = items.filter((i) => i.file !== file), rows = tableOf(read, ran.results, fields), sheet = sheetOf(rows, fields, { columns });
        if (rows.length) {
          await fs.mkdir(path.dirname(file), { recursive: true });
          const existed = mine.has(file);
          const write = async () => { if (/\.xlsx$/i.test(file)) await createDocument(file, { sheets: [{ name: 'Results', rows: sheet.map((r) => r.map((c) => (typeof c === 'string' && c.startsWith('=') ? `'${c}` : c))) }] });
          else await fs.writeFile(file, toCsv(sheet), 'utf8'); };
          // Open in Excel, the file can't be written; minutes of reading must not be lost for that.
          for (let n = 2; ; n++) {
            try { await write(); break; } catch (e) {
              if (!['EBUSY', 'EPERM', 'EACCES'].includes(e?.code) || n > 6) { file = ''; notes.push(`The table could not be saved (${String(e?.message || e).split('\n')[0]}); the results are all below.`); break; }
              notes.push(`${path.basename(file)} is open in another program, so the table is saved under another name.`);
              file = wish.replace(/(\.[a-z]+)$/i, `-${n}$1`);
            }
          }
          if (file) {
          mine.set(file, (await fs.stat(file)).mtimeMs);
          await fs.mkdir(path.dirname(listFile), { recursive: true });
          await fs.writeFile(listFile, JSON.stringify([...new Set([...saved, file])].slice(-500))).catch(() => { /* only spares a second look at the headings */ });
          agent.recordFileChange({ path: file, display: inWorkspace(file) ? path.relative(agent.workspace, file) : file, created: !existed, added: sheet.length, removed: 0, diff: `--- ${path.basename(file)}\n+++ ${path.basename(file)}\n${sheet.slice(0, 200).map((r) => `+${r.join(',')}`).join('\n').slice(0, 20000)}` });
          }
        }
        return `${report({ items: read, results: ran.results, fields, rows, ...ran, file: rows.length ? file : '', several: many })}${kind0 ? `\nThe column "${kind0.name}" (${kind0.choices.join(' / ')}) was added because the user asks for it.` : ''}${notes.length ? `\n${[...new Set(notes)].join('\n')}` : ''}${from.length ? `\nThe files were in ${from.join(' and ')}.` : ''}${skipped.length ? `\nNot a readable kind of file, left out: ${skipped.slice(0, 10).join(', ')}` : ''}${file ? outsideNote(file) : ''}`;
      },
    },

    create_document: {
      schema: fn('create_document', 'Create a Word (.docx) or Excel (.xlsx) file. For .docx pass content as markdown (# headings, - bullets, **bold**, | tables |). For .xlsx pass sheets, or content as CSV / a markdown table. Never overwrite the user\'s original files; choose a new name.', {
        path: { type: 'string', description: 'Output file path ending in .docx or .xlsx' },
        content: { type: 'string', description: '.docx: markdown text. .xlsx: CSV or a markdown table (first row = headers)' },
        sheets: {
          type: 'array',
          description: '.xlsx only: [{ "name": "Sheet1", "rows": [["Item", "Amount"], ["Rent", 1500], ["Total", "=SUM(B2:B2)"]] }]. Strings starting with = become live Excel formulas',
          items: { type: 'object', properties: { name: { type: 'string' }, rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } } }, required: ['rows'] },
        },
      }, ['path']),
      approval: writeApproval,
      async run({ path: p, content, sheets }) {
        const abs = resolve(p);
        const existed = await fs.stat(abs).then(() => true, () => false);
        const result = await createDocument(abs, { content, sheets });
        const size = (await fs.stat(abs)).size;
        agent.recordFileChange({
          path: abs, display: inWorkspace(abs) ? path.relative(agent.workspace, abs) : abs, created: !existed, added: 0, removed: 0,
          diff: `--- ${path.basename(abs)}\n+++ ${path.basename(abs)}\n(binary ${path.extname(abs)} document, ${size} bytes)\n${typeof content === 'string' ? content.slice(0, 20000) : JSON.stringify(sheets, null, 1).slice(0, 20000)}`,
        });
        return result + outsideNote(abs);
      },
    },

    download_file: {
      schema: fn('download_file', 'Download a file from a URL (a PDF, spreadsheet, dataset, image, archive…) and save it. Uses this agent\'s browser cookies, so files behind a sign-in the user completed with "Take control" work too. Read it afterwards with read_document, read_file or run_python.', {
        url: { type: 'string', description: 'The file URL' },
        path: { type: 'string', description: 'Where to save it (default: the workspace, named after the URL)' },
      }, ['url']),
      approval: ({ url, path: p }) => {
        const name = String(p || url || '').toLowerCase().replace(/[?#].*$/, '');
        // Programs and scripts are worth a look before they land on the computer (nothing runs them).
        if (EXEC_FILE.test(name)) return `Download a program or script: ${url}`;
        return p ? writeApproval({ path: p }) : null;
      },
      async run({ url, path: p }) {
        url = fullUrl(String(url || '').trim());
        if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) URLs can be downloaded.');
        const MAX = 500 * 1048576;
        const res = await guardSite(url, () => agent.browser.download(url, MAX));
        if (res.status >= 400) throw new Error(`HTTP ${res.status} for ${url}`);
        if (/text\/html/i.test(res.contentType) && !/\.html?$/i.test(String(p || url))) {
          const head = res.body.subarray(0, 4000).toString('utf8');
          const blocked = detectBlock(head.match(/<title[^>]*>([^<]*)/i)?.[1] || '', head.replace(/<[^>]+>/g, ' '));
          throw new Error(`That URL returned a web page, not a file${blocked ? ` (${blocked})` : ''}. Open it with browser_open and find the actual download link, or read it with fetch_url.`);
        }
        let name = res.disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1] || decodeURIComponent(new URL(res.url).pathname.split('/').pop() || '') || 'download';
        name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 150) || 'download';
        // A link that looked like a document but came back as a program ("report.pdf" served as "setup.exe" by its
        // download header or a redirect) wasn't what was approved: refused, nothing saved (2026-11-17).
        const asked = String(p || url || '').toLowerCase().replace(/[?#].*$/, '');
        if (EXEC_FILE.test(name.toLowerCase()) && !EXEC_FILE.test(asked)) throw new Error(`Not saved: ${url} sent a program or script ("${name}") instead of the file the link named. Don't download it; tell the user what the site sent.`);
        let abs = resolve(p || name);
        if (p && (await fs.stat(abs).catch(() => null))?.isDirectory()) abs = path.join(abs, name);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, res.body);
        agent.recordFileChange({ path: abs, display: inWorkspace(abs) ? path.relative(agent.workspace, abs) : abs, created: true, added: 0, removed: 0, diff: `Downloaded ${res.body.length} bytes from ${res.url}` });
        let statement = '';
        try { statement = (await agent.browser.onDownload?.(abs, res.url)) || ''; } catch { /* not a statement */ }
        return `Saved ${abs} (${(res.body.length / 1024).toFixed(0)} KB, ${res.contentType || 'unknown type'}) from ${res.url}${statement ? `. ${statement}.` : ''}${outsideNote(abs)}`;
      },
    },
  };
}
