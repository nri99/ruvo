// Model-agnostic harness intelligence for the Coder role: failure triage with inline source snippets,
// local import checks, export-change caller impact scanning, non-verify command detection,
// loop guards, and key exported symbol discovery. Zero network calls, zero LLM calls.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', '.venv', 'venv', '__pycache__', 'coverage', 'target', '.agent']);
const CODE_FILE_RE = /\.(?:[cm]?js|jsx|tsx?|py)$/i;
const TEST_FILE_RE = /(?:^|[\\/])(?:__tests__|tests?)[\\/]|(?:^|[\\/])test_|\.(?:test|spec)\.|_test\./i;

function isInside(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Finds up to 2 unique existing workspace file:line pairs referenced in compiler/runtime output. */
function extractWorkspaceFrames(text, workspace) {
  if (!workspace) return [];
  const root = path.resolve(workspace);
  const patterns = [
    /File "([^"]+)", line (\d+)/g,
    /-->\s+([^\s:]+):(\d+)/g,
    /(?:file:\/\/\/)?([A-Za-z]:[^\s:()]+|[^\s:()]+\.(?:[cm]?js|jsx|tsx?|py|rs|go)):(\d+)/g,
  ];
  const seen = new Set();
  const out = [];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      let raw = String(m[1] || '').trim().replace(/^['"]|['"]$/g, '');
      const line = Number(m[2]);
      if (!raw || !line || line < 1 || /^node:internal|^internal\//.test(raw) || raw.includes('node_modules')) continue;
      if (/^[A-Za-z]:\//.test(raw) && process.platform !== 'win32') continue;
      const abs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw);
      if (!isInside(root, abs)) continue;
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      const key = `${rel}:${line}`;
      if (seen.has(key)) continue;
      try {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 262144) continue;
      } catch { /* ignore unreadable or missing frame paths */
        continue;
      }
      seen.add(key);
      out.push({ abs, rel, line });
      if (out.length >= 2) return out;
    }
  }
  return out;
}

/**
 * Extracts a concise failure digest and a 5-line numbered source window for failed Coder runs.
 * Returns '' if no specific error headline or workspace frame was found.
 */
export function triageCommandFailure(rawOut, workspace, _command = '') {
  const clean = String(rawOut || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
  if (!clean.trim()) return '';
  const lines = clean.split('\n');
  const SPECIFIC = /(?:AssertionError|ERR_ASSERTION|TypeError|ReferenceError|SyntaxError|RangeError|ValueError|KeyError|AttributeError|ImportError|ModuleNotFoundError|ERR_MODULE_NOT_FOUND|error\[E\d+\]|Expected values to be strictly|\bExpected\b.*\bReceived\b)/i;
  const GENERAL = /^\s*(?:FAIL\b|not ok\b|Error:|✖\s|×\s)/;
  let errIdx = lines.findIndex((l) => SPECIFIC.test(l));
  if (errIdx < 0) errIdx = lines.findIndex((l) => GENERAL.test(l));
  const errLines = [];
  if (errIdx >= 0) {
    errLines.push(lines[errIdx].trim().slice(0, 180));
    for (let k = errIdx + 1; k <= Math.min(lines.length - 1, errIdx + 3) && errLines.length < 3; k++) {
      const t = lines[k].trim();
      if (!t || /^\s*at\s/.test(lines[k])) break;
      if (/^(?:Expected|Actual|Received|[+-]\s|\^|~)/i.test(t)) errLines.push(t.slice(0, 140));
    }
  }
  const frames = extractWorkspaceFrames(clean, workspace);
  if (!errLines.length && !frames.length) return '';

  const parts = ['[Failure digest]'];
  if (errLines.length) parts.push(`Error: ${errLines[0]}`, ...errLines.slice(1).map((l) => `  ${l}`));
  if (frames.length) {
    const primary = frames[0];
    parts.push(`Location: ${frames.map((f) => `${f.rel}:${f.line}`).join(', ')}`);
    try {
      const srcLines = fs.readFileSync(primary.abs, 'utf8').replace(/\r\n/g, '\n').split('\n');
      if (primary.line <= srcLines.length) {
        const from = Math.max(1, primary.line - 2);
        const to = Math.min(srcLines.length, primary.line + 2);
        for (let ln = from; ln <= to; ln++) {
          const mark = ln === primary.line ? '>' : ' ';
          parts.push(`${mark} ${String(ln).padStart(4)}| ${srcLines[ln - 1].slice(0, 140)}`);
        }
      }
    } catch { /* ignore unreadable source file during snippet formatting */ }
  }
  const digest = parts.join('\n');
  return digest.length > 750 ? `${digest.slice(0, 747)}...` : digest;
}

const IMPORT_EXTS = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '/index.js', '/index.mjs', '/index.ts', '/index.tsx'];

/**
 * Checks static relative imports/exports/requires in a JS/TS file and returns missing specifiers.
 */
export function checkLocalImports(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (!['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'].includes(ext)) return [];
  let text = '';
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > 524288) return [];
    text = fs.readFileSync(filePath, 'utf8');
  } catch { /* skip missing or unreadable file */
    return [];
  }
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const dir = path.dirname(filePath);
  const specifiers = new Set();
  for (const re of [
    /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/g,
    /\brequire\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g,
  ]) {
    for (const m of stripped.matchAll(re)) specifiers.add(m[1]);
  }
  const missing = [];
  for (const spec of specifiers) {
    const cleanSpec = spec.split(/[?#]/)[0];
    const resolved = IMPORT_EXTS.some((suffix) => {
      const target = path.resolve(dir, cleanSpec + suffix);
      try { return fs.statSync(target).isFile(); } catch { /* candidate extension missing */ return false; }
    });
    if (!resolved) missing.push(spec);
  }
  return missing;
}

function countRequiredParams(paramStr) {
  const raw = String(paramStr || '').trim();
  if (!raw) return 0;
  const params = [];
  let depth = 0;
  let cur = '';
  for (const ch of raw) {
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth++;
    else if ((ch === ')' || ch === ']' || ch === '}' || ch === '>') && depth > 0) depth--;
    if (ch === ',' && depth === 0) {
      params.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) params.push(cur.trim());
  let req = 0;
  for (const p of params) {
    if (!p) continue;
    const head = p.split(':')[0].split('=')[0].trim();
    if (head.startsWith('...') || head.startsWith('*') || head.endsWith('?')) break;
    if (p.includes('=')) continue;
    req++;
  }
  return req;
}

/**
 * Extracts top-level exported symbols from JS/TS or Python source text.
 * Returns Map<symbolName, { arity: number | null }>.
 */
export function extractExportedSymbols(text, ext = '.js') {
  const out = new Map();
  const src = String(text || '').replace(/\r\n/g, '\n');
  const e = String(ext || '.js').toLowerCase();
  if (e === '.py') {
    for (const line of src.split('\n')) {
      let m = line.match(/^(?:async\s+)?def\s+([A-Za-z]\w*)\s*\(([^)]*)\)/);
      if (m) { out.set(m[1], { arity: countRequiredParams(m[2]) }); continue; }
      m = line.match(/^class\s+([A-Za-z]\w*)\b/);
      if (m) out.set(m[1], { arity: null });
    }
    return out;
  }
  if (!['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'].includes(e)) return out;
  for (const line of src.split('\n')) {
    let m = line.match(/^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/);
    if (m) { out.set(m[1], { arity: countRequiredParams(m[2]) }); continue; }
    m = line.match(/^export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)\b/);
    if (m) { out.set(m[1], { arity: null }); continue; }
    m = line.match(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?\(([^)]*)\)\s*(?::[^=]+)?=>/);
    if (m) { out.set(m[1], { arity: countRequiredParams(m[2]) }); continue; }
    m = line.match(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/);
    if (m) { if (!out.has(m[1])) out.set(m[1], { arity: null }); continue; }
    m = line.match(/^export\s*\{([^}]+)\}/);
    if (m) {
      for (const item of m[1].split(',')) {
        const as = item.trim().split(/\s+as\s+/);
        const name = (as[1] || as[0] || '').trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name) && !out.has(name)) out.set(name, { arity: null });
      }
    }
  }
  return out;
}

function walkWorkspaceCodeFiles(root, excludeAbs, maxFiles = 120) {
  const files = [];
  const queue = [root];
  while (queue.length && files.length < maxFiles) {
    const dir = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* unreadable dir */ continue; }
    for (const ent of entries) {
      if (files.length >= maxFiles) break;
      if (ent.name.startsWith('.') && ent.name !== '.github') continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) queue.push(abs);
      else if (ent.isFile() && CODE_FILE_RE.test(ent.name) && !/\.min\./i.test(ent.name) && path.resolve(abs) !== excludeAbs) {
        files.push(abs);
      }
    }
  }
  return files;
}

/**
 * Checks if an edit removed an exported symbol or changed its required parameter count,
 * then scans sibling workspace files for callers and returns a concise warning.
 */
export function exportChangeImpact(absFile, beforeText, afterText, workspace) {
  if (!workspace || !absFile) return '';
  const ext = path.extname(absFile).toLowerCase();
  const prev = extractExportedSymbols(beforeText, ext);
  if (!prev.size) return '';
  const next = extractExportedSymbols(afterText, ext);
  const removed = [];
  const sigChanged = [];
  for (const [name, info] of prev.entries()) {
    if (!next.has(name)) removed.push(name);
    else {
      const nextInfo = next.get(name);
      if (info.arity !== null && nextInfo.arity !== null && info.arity !== nextInfo.arity) {
        sigChanged.push({ name, from: info.arity, to: nextInfo.arity });
      }
    }
  }
  if (!removed.length && !sigChanged.length) return '';

  const root = path.resolve(workspace);
  const absResolved = path.resolve(absFile);
  const otherFiles = walkWorkspaceCodeFiles(root, absResolved, 120);
  const findCallers = (sym) => {
    const re = new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const hits = [];
    for (const f of otherFiles) {
      try {
        const st = fs.statSync(f);
        if (st.size > 262144) continue;
        const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i])) {
            hits.push(`${path.relative(root, f).replace(/\\/g, '/')}:${i + 1}`);
            break;
          }
        }
      } catch { /* skip unreadable sibling file */ }
      if (hits.length >= 4) break;
    }
    return hits;
  };

  const warnings = [];
  for (const name of removed) {
    const refs = findCallers(name);
    if (refs.length) warnings.push(`Impact warning: removed/renamed export '${name}' is still referenced in ${refs.join(', ')}`);
  }
  for (const sc of sigChanged) {
    const refs = findCallers(sc.name);
    if (refs.length) warnings.push(`Impact warning: export '${sc.name}' changed required params (${sc.from} -> ${sc.to}); check callers in ${refs.join(', ')}`);
  }
  if (!warnings.length) return '';
  const joined = warnings.slice(0, 4).join('\n');
  return `\n${joined.length > 500 ? `${joined.slice(0, 497)}...` : joined}`;
}

/**
 * Post-edit quality warnings: checks ONLY newly introduced issues in afterText that were
 * NOT already present in beforeText. Returns '' when clean; otherwise returns concise lines.
 */
export function postEditQualityWarnings(absFile, beforeText, afterText) {
  if (!afterText) return '';
  const beforeLines = (beforeText || '').replace(/\r\n/g, '\n').split('\n');
  const afterLines = afterText.replace(/\r\n/g, '\n').split('\n');
  const warnings = [];

  // (a) Merge conflict markers newly introduced
  const conflictRe = /^(?:<{7}|={7}|>{7})(?:\s|$)/;
  const beforeMarkers = new Set();
  for (const l of beforeLines) if (conflictRe.test(l)) beforeMarkers.add(l);
  for (const l of afterLines) {
    if (conflictRe.test(l) && !beforeMarkers.has(l)) {
      warnings.push('Merge conflict markers found');
      break;
    }
  }

  // (b) Placeholder / stub comments or unimplemented throws newly added
  const stubRe = /^\s*(?:\/\/| \* )\s*(?:\.\.\.\s*)?(?:existing code|rest of|TODO:|FIXME:|placeholder|stub|not implemented)/i;
  const throwRe = /throw new Error\(\s*["'][^"']*not implemented["']\s*\)/i;
  const passTodoRe = /^pass\s+#\s*TODO/i;
  const beforeStubs = new Set();
  for (const l of beforeLines) {
    if (stubRe.test(l) || throwRe.test(l) || passTodoRe.test(l)) beforeStubs.add(l.trim());
  }
  for (const l of afterLines) {
    if (stubRe.test(l) || throwRe.test(l) || passTodoRe.test(l)) {
      const trimmed = l.trim();
      if (!beforeStubs.has(trimmed)) {
        // Skip test files for TODO/FIXME
        if (/^\s*(?:\/\/|\*)\s*(?:TODO:|FIXME:)/i.test(l) && absFile && TEST_FILE_RE.test(absFile)) continue;
        warnings.push('Placeholder / stub comment or unimplemented throw found');
        break;
      }
    }
  }

  // (c) Large accidental deletion / truncation
  if (beforeLines.length >= 40 && afterLines.length < beforeLines.length * 0.5 && (beforeLines.length - afterLines.length) >= 25) {
    warnings.push(`Truncation: ${beforeLines.length} -> ${afterLines.length} lines`);
  }

  if (!warnings.length) return '';
  const joined = warnings.slice(0, 3).join('\n');
  return `\nQuality warning: ${joined.length > 400 ? joined.slice(0, 397) + '...' : joined}`;
}

/**
 * Suggest related test files for a given source file.
 * Returns '' if none found or input is a test file itself.
 */
export function suggestRelatedTests(absFile, workspace) {
  if (!absFile || !workspace || TEST_FILE_RE.test(absFile)) return '';
  const stem = path.basename(absFile, path.extname(absFile));
  const testFileRe = new RegExp(TEST_FILE_RE.source, TEST_FILE_RE.flags);
  const codeFileRe = CODE_FILE_RE;

  // Walk workspace, collect up to 120 test files
  const testFiles = [];
  const queue = [workspace];
  while (queue.length && testFiles.length < 120) {
    const dir = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* unreadable dir */ continue; }
    for (const ent of entries) {
      if (testFiles.length >= 120) break;
      if (ent.name.startsWith('.') && ent.name !== '.github') continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) queue.push(abs);
      else if (ent.isFile() && codeFileRe.test(ent.name) && !/\.min\./i.test(ent.name)) {
        if (testFileRe.test(abs)) {
          if (path.resolve(abs) !== path.resolve(absFile)) testFiles.push(abs);
        }
      }
    }
  }

  const results = [];
  const relStem = stem.toLowerCase();

  // (a) Filename stem match
  for (const tf of testFiles) {
    if (results.length >= 3) break;
    const base = path.basename(tf, path.extname(tf)).toLowerCase();
    if (base === relStem || base.startsWith(relStem + '.') || base.startsWith('test_' + relStem) || base.startsWith(relStem + '_') || base.startsWith(relStem + '-') || base.endsWith('_' + relStem) || base.endsWith('-' + relStem)) {
      results.push(tf);
    }
  }

  // (b) Test file imports/references the module stem
  if (results.length < 3) {
    const stemMatch = new RegExp('(?:from|require\\()\\s*[\'"](?:\\.\\.?/[^\'"]*)?' + escapeRegex(stem) + '(?:\\.(?:[cm]?js|tsx?|py))?[\'"]', 'i');
    const requireMatch = new RegExp('require\\([\\x27"](?:\\.\\.?/[^\\x27"]*)?' + escapeRegex(stem) + '(?:\\.[cm]?js|tsx?|py)?[\\x27"]\\)', 'i');
    for (const tf of testFiles) {
      if (results.length >= 3) break;
      if (results.includes(tf)) continue;
      try {
        const content = fs.readFileSync(tf, 'utf8');
        if (stemMatch.test(content) || requireMatch.test(content)) {
          results.push(tf);
        }
      } catch { /* unreadable test file */ }
    }
  }

  if (!results.length) return '';
  return `\nRelated test(s): ${results.map((f) => path.relative(workspace, f).replace(/\\/g, '/')).join(', ')}`;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when a shell command is purely read-only inspection and does not verify edited code. */
export function isNonVerifyCommand(command = '') {
  const c = String(command || '').trim();
  if (!c) return true;
  if (/[;|]/.test(c)) {
    const parts = c.split(/[;|]+/).map((p) => p.trim()).filter(Boolean);
    return parts.length > 0 && parts.every((p) => isNonVerifyCommand(p));
  }
  return /^(?:git\s+(?:status|diff|log|branch|show|rev-parse)\b|ls\b|dir\b|pwd\b|echo\b|cat\b|type\b|head\b|tail\b|Get-ChildItem\b|Get-Content\b|Select-String\b|rg\b|grep\b|findstr\b)/i.test(c);
}

/**
 * Inspects a run_command or run_python tool output string and reports whether it failed.
 */
export function commandOutputFailed(content = '') {
  const text = String(content || '');
  const exitM = text.match(/^\[exit code (-?\d+)\]/);
  if (exitM) {
    const code = Number(exitM[1]);
    if (code !== 0) {
      const lines = text.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
      const errLine = lines.find((l) => /(?:Error:|AssertionError|FAIL|not ok|Traceback)/i.test(l)) || lines[0] || `exit code ${code}`;
      return { failed: true, reason: `exit code ${code}: ${errLine.slice(0, 120)}` };
    }
    const hasZeroFailed = /\b(?:0 failed|fail\s+0)\b|\ball (?:checks|\d+ tests?) passed\b/i.test(text);
    if (!hasZeroFailed && /^\s*(?:FAIL\b|not ok \d+\b|# fail [1-9]\d*|failed:\s*[1-9]\d*)/m.test(text)) {
      const bad = text.split(/\r?\n/).find((l) => /^\s*(?:FAIL\b|not ok \d+\b|# fail [1-9]\d*|failed:\s*[1-9]\d*)/.test(l)) || 'test failure reported';
      return { failed: true, reason: bad.trim().slice(0, 120) };
    }
    return { failed: false, reason: '' };
  }
  if (/^\[(?:killed after|timed out|stopped by user)/i.test(text)) {
    return { failed: true, reason: text.split(/\r?\n/)[0].replace(/^\[|\]$/g, '') };
  }
  return { failed: false, reason: '' };
}

/**
 * What a coder turn actually did, written by Ruvo from the tool results and not by the model (owner,
 * 2026-12-17; Claude Code users ask for this in anthropics/claude-code#101247: "all tests pass" sometimes meant one
 * file ran, edits came after the run, or nothing ran). Edited files are checked again in their final state with
 * syntaxFn (syntaxcheck.js syntaxNote, passed in: that module imports this one). Returns null when the turn changed
 * and ran nothing, else { content (one line), details, ok }.
 */
export async function coderTurnReceipt(turnMessages = [], workspace = '', { syntaxFn = null } = {}) {
  const msgs = turnMessages || [];
  const edits = [];
  const runs = [];
  let pending = [];
  for (const m of msgs) {
    if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) { pending = [...m.tool_calls]; continue; }
    if (m?.role !== 'tool') continue;
    const call = pending.shift();
    const name = m.tool_name || call?.function?.name;
    let args = call?.function?.arguments || {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* unparsed tool args */ args = {}; } }
    const content = String(m.content || '');
    const denied = /^The user denied this action/.test(content);
    if ((name === 'write_file' || name === 'edit_file') && !denied && !/^Error\b/.test(content)) {
      const p = String(args.path || args.file || '').trim();
      if (p) edits.push({ file: path.isAbsolute(p) ? p : path.resolve(workspace || '.', p), at: runs.length });
    } else if (name === 'run_command' || name === 'run_python') {
      const command = name === 'run_python' ? 'python code' : String(args.command || '').trim();
      if (name === 'run_command' && (!command || isNonVerifyCommand(command))) continue;
      const exit = content.match(/^\[exit code (-?\d+)\]/);
      const check = commandOutputFailed(content);
      runs.push({ command, denied, exit: exit ? Number(exit[1]) : null, failed: denied || check.failed || (exit ? Number(exit[1]) !== 0 : /^Error\b/.test(content)) });
    }
  }
  if (!edits.length && !runs.length) return null;
  const rel = (f) => path.relative(workspace || '.', f).replace(/\\/g, '/') || path.basename(f);
  const short = (s) => (s.length > 70 ? `${s.slice(0, 67)}...` : s);
  const files = [...new Set(edits.map((e) => e.file))];
  const lastEditAt = edits.length ? edits.at(-1).at : -1;
  const after = runs.slice(lastEditAt === -1 ? 0 : lastEditAt);
  const lines = [];
  const problems = [];
  if (files.length) lines.push(`Changed: ${files.slice(0, 8).map(rel).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}`);
  const parses = [];
  const broken = [];
  let unchecked = 0;
  for (const f of files) {
    if (!fs.existsSync(f)) continue; // deleted or moved later in the turn
    const note = syntaxFn ? String(await syntaxFn(f).catch(() => { /* checker crashed: counted as unchecked below */ return ''; })) : '';
    if (/FAILED/.test(note)) broken.push(rel(f));
    else if (/(Syntax|Type) check: OK/.test(note)) parses.push(rel(f));
    else unchecked++;
  }
  if (parses.length) lines.push(`Parses now: ${parses.join(', ')}`);
  if (broken.length) { lines.push(`Does NOT parse now: ${broken.join(', ')}`); problems.push(`${broken.length} file${broken.length > 1 ? 's' : ''} don't parse`); }
  if (unchecked) lines.push(`No syntax checker for ${unchecked} changed file${unchecked > 1 ? 's' : ''} (docs, config or a missing toolchain)`);
  const shown = after.slice(-5);
  const describe = (r) => `\`${short(r.command)}\` ${r.denied ? 'was not run (denied)' : r.failed ? `failed${r.exit !== null ? ` (exit ${r.exit})` : ''}` : `passed${r.exit !== null ? ` (exit ${r.exit})` : ''}`}`;
  if (files.length) {
    if (after.length) lines.push(`Ran after the last change: ${shown.map(describe).join('; ')}${after.length > shown.length ? ` (last ${shown.length} of ${after.length})` : ''}`);
    else { lines.push('Nothing was run after the last change, so it is untested.'); problems.push('untested'); }
  } else if (runs.length) lines.push(`Ran: ${runs.slice(-5).map(describe).join('; ')}`);
  const last = (files.length ? after : runs).at(-1);
  if (last?.failed) problems.push(last.denied ? 'the last run was denied' : 'the last run failed');
  const ok = !problems.length;
  const summary = files.length
    ? `${files.length} file${files.length > 1 ? 's' : ''} changed${broken.length ? '' : parses.length ? ', parse OK' : ''}${after.length && !last?.failed ? ', last check passed' : ''}`
    : `${runs.length} command${runs.length > 1 ? 's' : ''} run`;
  return { content: `Checked by Ruvo: ${summary}${ok ? '' : ` (${problems.join(', ')})`}`, details: lines.join('\n'), ok };
}

/**
 * Detects repeated identical edit_file/run_command failures AND repetitive tiny sliver read_file loops.
 */
export function coderLoopHint(history = [], current = {}) {
  if (current?.name === 'read_file' && current.target && current.sliver) {
    let prior = 0;
    for (let i = (history || []).length - 1; i >= 0 && (history.length - i) <= 6; i--) {
      const h = history[i];
      if ((h?.name === 'edit_file' || h?.name === 'write_file') && h.target === current.target) break;
      if (h?.name === 'read_file' && h.target === current.target && h.sliver) prior++;
    }
    if (prior >= 2) {
      return `\n[Loop guard: you read small slivers of ${path.basename(current.target)} ${prior + 1} times. Read the full target section once (or pass symbol: "<name>") and move directly to edit_file.]`;
    }
  }
  if (!current?.failed) return '';
  if (current.name === 'edit_file' && current.target) {
    const recentEdits = (history || []).slice(-3).filter((h) => h.name === 'edit_file' && h.failed && h.target === current.target);
    const prev = (history || []).at(-1);
    if ((prev?.name === 'edit_file' && prev.failed && prev.target === current.target) || recentEdits.length >= 2) {
      return `\n[Loop guard: edit_file failed multiple times on ${path.basename(current.target)}. Call read_file around the exact target lines first and copy verbatim text.]`;
    }
  }
  if (current.name === 'run_command' && current.target && current.sig) {
    const dup = (history || []).slice(-3).some((h) => h.name === 'run_command' && h.failed && h.target === current.target && h.sig === current.sig);
    if (dup) {
      return `\n[Loop guard: this exact command failed twice with the same error. Inspect the failing line and change your fix before re-running.]`;
    }
  }
  return '';
}

/**
 * Checks whether edited/related test files cover explicit requirement clauses in the request.
 * Returns an array of missing requirement descriptions (up to 3).
 */
export function specTestCoverageGaps(request = '', editedFiles = [], workspace = '') {
  const req = String(request || '');
  if (!req) return [];
  const list = [...new Set((editedFiles || []).filter(Boolean))];
  const mentionsTests = /\b(?:tests?|specs?|assert|verify|node\s+test\.js|node\s+--test|npm\s+test|pytest)\b/i.test(req);
  const editedTestFiles = list.filter((f) => TEST_FILE_RE.test(f));
  if (!mentionsTests && !editedTestFiles.length) return [];

  const testFiles = new Set(editedTestFiles.map((f) => path.resolve(workspace || '.', f)));
  if (workspace) {
    for (const f of list) {
      if (TEST_FILE_RE.test(f)) continue;
      const relStr = suggestRelatedTests(path.resolve(workspace, f), workspace);
      const m = relStr.match(/^Related test\(s\):\s*(.+)$/m);
      if (m) {
        for (const r of m[1].split(',')) {
          const abs = path.resolve(workspace, r.trim());
          if (fs.existsSync(abs)) testFiles.add(abs);
        }
      }
    }
  }
  if (!testFiles.size) return [];

  let testText = '';
  for (const tf of testFiles) {
    try {
      const st = fs.statSync(tf);
      if (st.isFile() && st.size <= 262144) testText += `\n${fs.readFileSync(tf, 'utf8')}`;
    } catch { /* skip unreadable test file */ }
  }
  if (!testText.trim()) return [];

  const gaps = [];
  if (/\b(?:preserve[sd]?\s+(?:input\s+)?(?:url\s+)?order|maintain\s+order|original\s+order)\b/i.test(req)
    && !/(?:deep(?:Strict)?Equal|toEqual|order|\[\s*['"][^'"]+['"]\s*,\s*['"][^'"]+['"])/i.test(testText)) {
    gaps.push('preserve input order (add a test asserting exact output order across multiple items)');
  }
  if (/\b(?:throw(?:s|ing)?\s+(?:an?\s+)?(?:RangeError|TypeError|Error)|reject(?:s|ing)?\s+(?:invalid|negative)|validate\b[^.\n]{0,40}\bthrow)\b/i.test(req)
    && !/(?:assert\.throws|assert\.rejects|\.toThrow\b|expect\([^)]*\)\.toThrow|pytest\.raises|\bRangeError\b|\bTypeError\b|\btry\s*\{)/i.test(testText)) {
    gaps.push('error/validation throwing (add a test asserting invalid input throws)');
  }
  if (/\b(?:retry\s+(?:status\s*===?\s*)?429|maxRetries|retryAfterMs)\b/i.test(req)
    && !/(?:429|retryAfter|maxRetries)/i.test(testText)) {
    gaps.push('429 retry handling (add a test exercising HTTP 429 retry behavior)');
  }
  const lowerEx = req.match(/\b(?:case[- ]insensitive|lowercase\s+\w+)\b[^.\n]{0,40}["']([a-z]{2,10})["']/i);
  if (lowerEx && !testText.includes(`'${lowerEx[1]}'`) && !testText.includes(`"${lowerEx[1]}"`)) {
    gaps.push(`lowercase/case-insensitive input (add a test using "${lowerEx[1]}")`);
  }
  if (/\b(?:missing\s+or\s+null|null\s+or\s+undefined)\b/i.test(req) && !/\b(?:null|undefined)\b/.test(testText)) {
    gaps.push('null/missing input guard (add a test passing null or undefined)');
  }
  if (/\b(?:sliding[- ]?window|concurrent\s+per[- ]?host)\b/i.test(req)
    && !/(?:Promise\.all|concurrent|tryAcquire|window)/i.test(testText)) {
    gaps.push('concurrent/sliding-window enforcement (add a test verifying rate-limit timing)');
  }
  return gaps.slice(0, 3);
}

const gitDiffText = (cwd, args) => new Promise((resolve) => {
  execFile('git', args, { cwd, timeout: 5000, windowsHide: true, maxBuffer: 2 << 20 }, (err, out) => resolve(err ? '' : String(out || '')));
});

/**
 * Audits all edited files and the current git diff before the Coder finishes.
 * Checks for static JS bugs, leftover debug statements, merge conflict markers, and untested new exports.
 */
export async function preFinishDiffAudit(workspace, editedFiles = [], { staticCheckFn = null } = {}) {
  const unique = [...new Set((editedFiles || []).filter(Boolean).map((f) => path.resolve(workspace || '.', f)))];
  if (!unique.length && !workspace) return '';

  const checkStatic = staticCheckFn || (await import('./syntaxcheck.js')).staticBugCheck;
  const issues = [];
  const conflictRe = /^(?:<{7}|={7}|>{7})(?:\s|$)/m;

  for (const file of unique.slice(0, 12)) {
    if (!fs.existsSync(file)) continue;
    const rel = workspace ? path.relative(path.resolve(workspace), file).replace(/\\/g, '/') : path.basename(file);
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (conflictRe.test(text)) {
        issues.push(`Merge conflict marker remains in ${rel}`);
      }
    } catch { /* skip unreadable edited file */ }
    if (/\.(?:[cm]?js)$/i.test(file)) {
      const bugs = await checkStatic(file);
      if (bugs.length) {
        issues.push(`Static bug in ${rel}: L${bugs[0].line} ${bugs[0].ruleId} (${bugs[0].message})`);
      }
    }
  }

  if (workspace && issues.length < 4) {
    const absRoot = path.resolve(workspace);
    const diff = await gitDiffText(absRoot, ['diff', '--unified=0']);
    if (diff) {
      let curFile = '';
      const newExports = [];
      for (const line of diff.split(/\r?\n/)) {
        const fh = line.match(/^\+\+\+ b\/(.+)$/);
        if (fh) { curFile = fh[1].trim(); continue; }
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        const added = line.slice(1);
        const isTestOrScript = !curFile || TEST_FILE_RE.test(curFile) || /(?:^|\/)scripts\//i.test(curFile);
        if (!isTestOrScript && /\bdebugger\s*;|\bconsole\.log\(\s*['"]DEBUG\b/i.test(added)) {
          issues.push(`Debug statement left in ${curFile}: ${added.trim().slice(0, 70)}`);
        }
        const expFn = !isTestOrScript && /^(?:src|server|lib)\//i.test(curFile)
          ? added.match(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/)
          : null;
        if (expFn) newExports.push({ file: path.resolve(absRoot, curFile), rel: curFile, name: expFn[1] });
      }
      for (const exp of newExports.slice(0, 4)) {
        if (issues.length >= 4) break;
        const others = walkWorkspaceCodeFiles(absRoot, exp.file, 120);
        const wordRe = new RegExp(`\\b${exp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
        let used = false;
        for (const f of others) {
          try {
            const st = fs.statSync(f);
            if (st.size <= 262144 && wordRe.test(fs.readFileSync(f, 'utf8'))) { used = true; break; }
          } catch { /* skip unreadable sibling */ }
        }
        if (!used) issues.push(`Newly exported function '${exp.name}' in ${exp.rel} has no callers or tests yet`);
      }
    }
  }

  if (!issues.length) return '';
  const body = [...new Set(issues)].slice(0, 4).map((x) => `- ${x}`).join('\n');
  return body.length > 500 ? `${body.slice(0, 497)}...` : body;
}

/**
 * Builds a concise exported-symbol summary for top-level and 1-level-deep source files.
 */
export function repoKeySymbols(root, { maxFiles = 14, maxChars = 700 } = {}) {
  if (!root) return '';
  const candidates = [];
  let top = [];
  try { top = fs.readdirSync(root, { withFileTypes: true }); } catch { /* unreadable repo */ return ''; }
  for (const ent of top) {
    if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
    const abs = path.join(root, ent.name);
    if (ent.isFile() && CODE_FILE_RE.test(ent.name) && !TEST_FILE_RE.test(ent.name) && !/\.min\./i.test(ent.name)) {
      candidates.push(abs);
    } else if (ent.isDirectory()) {
      try {
        for (const sub of fs.readdirSync(abs, { withFileTypes: true })) {
          if (sub.isFile() && CODE_FILE_RE.test(sub.name) && !TEST_FILE_RE.test(sub.name) && !/\.min\./i.test(sub.name)) {
            candidates.push(path.join(abs, sub.name));
          }
        }
      } catch { /* unreadable subfolder */ }
    }
  }
  candidates.sort();
  const lines = [];
  let chars = 13; // 'Key symbols:' header
  for (const file of candidates.slice(0, maxFiles)) {
    let text = '';
    try {
      const st = fs.statSync(file);
      if (st.size > 131072) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch { /* skip unreadable source file */ continue; }
    const syms = [...extractExportedSymbols(text, path.extname(file)).keys()].slice(0, 6);
    if (!syms.length) continue;
    const rel = path.relative(root, file).replace(/\\/g, '/');
    const row = `  ${rel}: ${syms.join(', ')}`;
    if (chars + row.length + 1 > maxChars) break;
    lines.push(row);
    chars += row.length + 1;
  }
  return lines.length ? `Key symbols:\n${lines.join('\n')}` : '';
}

function findAncestorWithin(file, marker, workspace = '', maxLevels = 6) {
  let dir = path.dirname(path.resolve(file));
  const wsRoot = workspace ? path.resolve(workspace) : '';
  const insideWs = wsRoot && (dir === wsRoot || isInside(wsRoot, dir));
  for (let i = 0; i < maxLevels; i++) {
    if (fs.existsSync(path.join(dir, marker))) return dir;
    if (insideWs && dir === wsRoot) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return '';
}

/**
 * Chooses the fastest matching syntax/type check for a single edited source file, or null when unsupported
 * or when required project config (Cargo.toml, tsconfig.json) is absent.
 */
export function pickAutoVerifyCheck(absFile, workspace = '') {
  if (!absFile) return null;
  const resolved = path.resolve(absFile);
  const ext = path.extname(resolved).toLowerCase();
  if (['.js', '.mjs', '.cjs'].includes(ext)) {
    return { lang: 'js', label: 'node --check', cmd: process.execPath, args: ['--check', resolved], cwd: path.dirname(resolved), timeoutMs: 4000 };
  }
  if (ext === '.rs') {
    const cargoDir = findAncestorWithin(resolved, 'Cargo.toml', workspace, 5);
    if (!cargoDir) return null;
    return { lang: 'rust', label: 'cargo check', cmd: 'cargo', args: ['check', '--message-format=short', '--quiet'], cwd: cargoDir, timeoutMs: 12000 };
  }
  if (ext === '.ts' || ext === '.tsx') {
    const tsDir = findAncestorWithin(resolved, 'tsconfig.json', workspace, 5);
    if (!tsDir) return null;
    const tscRel = path.join('node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
    const binDir = findAncestorWithin(resolved, tscRel, workspace, 6);
    const tscCmd = binDir ? path.join(binDir, tscRel) : 'tsc';
    return { lang: 'ts', label: 'tsc --noEmit', cmd: tscCmd, args: ['-p', path.join(tsDir, 'tsconfig.json'), '--noEmit', '--pretty', 'false'], cwd: tsDir, timeoutMs: 8000 };
  }
  if (ext === '.py') {
    return { lang: 'py', label: 'python -m py_compile', cmd: process.platform === 'win32' ? 'python' : 'python3', args: ['-m', 'py_compile', resolved], cwd: path.dirname(resolved), timeoutMs: 5000 };
  }
  return null;
}

/**
 * Formats a concise multi-line auto-verify error digest, returning '' for empty output or missing toolchains.
 */
export function formatAutoVerifyError(spec, rawOut, absFile, _workspace = '') {
  const clean = String(rawOut || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
  if (!clean.trim()) return '';
  if (/ENOENT|not recognized|was not found|EACCES|cannot be accessed/i.test(clean)) return '';
  const allLines = clean.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s+at\s|^Node\.js v|^For more information about this error/i.test(l));
  if (!allLines.length) return '';
  const base = absFile ? path.basename(absFile) : '';
  let picked = allLines;
  if (base && (spec?.lang === 'ts' || spec?.lang === 'rust')) {
    const matching = allLines.filter((l) => l.includes(base));
    if (matching.length) picked = matching;
  }
  const body = picked.slice(0, 5).map((l) => l.slice(0, 160)).join('\n');
  const trimmed = body.length > 480 ? `${body.slice(0, 477)}...` : body;
  return `\n[Auto-verify FAILED (${spec?.label || 'check'})]:\n${trimmed}`;
}

// What `node --check` should check for a file. Node 24 exits 0, silently, on a .js file that uses import/export
// and has a syntax error when no package.json marks its folder "type": "module" (found 2026-12-17 building the
// coder's receipt: `export const f = (a, b => a;` passed), so such a file is checked as a temporary .mjs copy.
// Returns { file, restore(text): the copy's path put back to the real one, cleanup() }.
export function nodeCheckTarget(file) {
  const same = { file, restore: (t) => t, cleanup: () => {} };
  if (path.extname(String(file || '')).toLowerCase() !== '.js') return same;
  let code;
  try { code = fs.readFileSync(file, 'utf8'); } catch { /* unreadable: node --check reports it */ return same; }
  if (!/^\s*(?:import\s*[\w{*'"]|export\s)/m.test(code)) return same;
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg)) {
      try { if (JSON.parse(fs.readFileSync(pkg, 'utf8')).type === 'module') return same; } catch { /* unreadable package.json: check as a module */ }
      break;
    }
    if (path.dirname(dir) === dir) break;
  }
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ruvo-esm-'));
  const copy = path.join(tmp, `${path.basename(file, path.extname(file))}.mjs`);
  fs.writeFileSync(copy, code);
  return { file: copy, restore: (t) => String(t).split(copy).join(file), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

function execAutoVerify(spec) {
  const target = spec.lang === 'js' ? nodeCheckTarget(spec.args.at(-1)) : null;
  const args = target ? [...spec.args.slice(0, -1), target.file] : spec.args;
  return new Promise((resolve) => {
    execFile(spec.cmd, args, { cwd: spec.cwd, timeout: spec.timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
      target?.cleanup();
      if (!err) return resolve({ ok: true, out: '' });
      if (err.code === 'ENOENT' || err.code === 'EACCES') return resolve({ ok: false, missing: true, out: '' });
      if (err.killed || err.signal === 'SIGTERM') return resolve({ ok: false, timedOut: true, out: '' });
      resolve({ ok: false, out: target ? target.restore(String(stderr || stdout || err.message)) : String(stderr || stdout || err.message) });
    });
  });
}

/**
 * Runs the fastest language-appropriate verification check after a Coder edit.
 * Skips non-Coder roles, disabled runs, unsupported extensions, missing toolchains, and timeouts.
 */
export async function autoVerifyEdit(absFile, workspace = '', { role = 'coder', enabled = true, runFn = null } = {}) {
  if (role !== 'coder' || enabled === false || !absFile) return '';
  const spec = pickAutoVerifyCheck(absFile, workspace);
  if (!spec) return '';
  const res = runFn ? await runFn(spec) : await execAutoVerify(spec);
  if (!res || res.ok || res.missing || res.timedOut) return '';
  return formatAutoVerifyError(spec, res.out, absFile, workspace);
}

const STOP_CODE_EXT = /\.(?:[cm]?js|jsx|tsx?|py|go|rs|rb|java|cs|cpp|c|h|json)$/i;

/**
 * Reminds the Coder on multi-step requests to record a visible checklist with update_plan
 * before making further edits without a plan.
 */
export function shouldNudgePlanBeforeEdit(request = '', plan = [], editCount = 0) {
  if ((plan || []).length > 0 || editCount > 0) return '';
  const req = String(request || '');
  if (req.length < 80) return '';
  if (!/\b(?:and|also|across|all files|refactor|multiple|both|first|then|plus)\b|\(\d\)|\b\d+\s+files?\b/i.test(req)) return '';
  return '\n[Plan reminder: multi-step task detected — call update_plan to track your checklist and mark each step done as you progress.]';
}

/** Short deterministic SHA-256 content digest used by read-before-edit stale detection. */
export function contentHash(text = '') {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 16);
}

/** Records the last read mtime and content hash for a workspace file. */
export function recordFileRead(tracker, absPath, mtimeMs = 0, text = '') {
  if (!(tracker instanceof Map) || !absPath) return;
  tracker.set(path.resolve(absPath), { mtimeMs: Number(mtimeMs) || 0, hash: contentHash(text) });
}

/**
 * Enforces read-before-edit and rejects stale writes when the file changed on disk since last read.
 */
export function checkEditPrecondition(tracker, absPath, currentMtimeMs = 0, currentText = '', { enforce = true, allowNew = false } = {}) {
  if (!enforce) return { ok: true };
  const key = path.resolve(absPath);
  const entry = tracker instanceof Map ? tracker.get(key) : null;
  if (!entry) {
    if (allowNew && currentText === null) return { ok: true };
    return {
      ok: false,
      reason: 'unread',
      message: `Read-before-edit: call read_file on ${path.basename(absPath)} before editing it so your replacement matches the current file.`,
    };
  }
  const curHash = contentHash(currentText);
  if (entry.hash !== curHash) {
    return {
      ok: false,
      reason: 'stale',
      message: `Stale edit rejected: ${path.basename(absPath)} changed on disk since you last read it (mtime ${Number(currentMtimeMs) || 0}). Call read_file again before editing.`,
    };
  }
  return { ok: true };
}

/**
 * Builds a compact unified diff digest from Agent.files entries for non-git workspaces
 * so self-review always inspects actual changed lines.
 */
export function buildSelfReviewDiff(fileChanges = [], maxChars = 2400) {
  const list = Array.isArray(fileChanges) ? fileChanges.filter((f) => f && f.diff) : [];
  if (!list.length) return '';
  const chunks = [];
  let len = 0;
  for (const f of list.slice(-8)) {
    const header = f.display || path.basename(String(f.path || 'file'));
    const body = String(f.diff).trim();
    const block = body.startsWith('---') ? body : `--- ${header}\n${body}`;
    if (len + block.length + 2 > maxChars) {
      const room = maxChars - len - 2;
      if (room > 60) chunks.push(`${block.slice(0, room)}\n...`);
      break;
    }
    chunks.push(block);
    len += block.length + 2;
  }
  return chunks.join('\n\n');
}

/**
 * Hard stop rule for the Coder role: never claim done when the last edit failed auto-verify
 * or when the last post-edit verification command failed.
 */
export function coderStopRuleViolation(turnMessages = []) {
  const msgs = turnMessages || [];
  let lastEditIdx = -1;
  const nonVerifyCallIds = new Set();
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = tc?.function?.name;
      let args = tc?.function?.arguments || {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* unparsed args */ args = {}; } }
      if (name === 'write_file' || name === 'edit_file') {
        const p = String(args.path || args.file || '').trim();
        if (p && STOP_CODE_EXT.test(p)) lastEditIdx = i;
      } else if (name === 'run_command' && isNonVerifyCommand(args.command || '')) {
        if (tc.id) nonVerifyCallIds.add(tc.id);
      }
    }
  }
  if (lastEditIdx < 0) return { blocked: false, reason: '' };

  let nextAssistantIdx = msgs.length;
  for (let i = lastEditIdx + 1; i < msgs.length; i++) {
    if (msgs[i]?.role === 'assistant') { nextAssistantIdx = i; break; }
  }
  for (let i = lastEditIdx + 1; i < nextAssistantIdx; i++) {
    const m = msgs[i];
    if (m?.role === 'tool' && (m.tool_name === 'edit_file' || m.tool_name === 'write_file') && String(m.content || '').includes('[Auto-verify FAILED')) {
      return { blocked: true, reason: 'last file edit failed auto-verify' };
    }
  }

  const postVerifyResults = [];
  for (const [offset, m] of msgs.slice(lastEditIdx + 1).entries()) {
    const i = lastEditIdx + 1 + offset;
    if (m?.role !== 'tool' || (m.tool_name !== 'run_command' && m.tool_name !== 'run_python')) continue;
    if (m.tool_call_id && nonVerifyCallIds.has(m.tool_call_id)) continue;
    if (!m.tool_call_id && m.tool_name === 'run_command') {
      const prevA = msgs.slice(0, i).reverse().find((x) => x?.role === 'assistant' && Array.isArray(x.tool_calls));
      const runCall = prevA?.tool_calls?.find((c) => c?.function?.name === 'run_command');
      let a = runCall?.function?.arguments || {};
      if (typeof a === 'string') { try { a = JSON.parse(a); } catch { /* unparsed args */ a = {}; } }
      if (runCall && isNonVerifyCommand(a.command || '')) continue;
    }
    postVerifyResults.push(m);
  }
  if (postVerifyResults.length) {
    const chk = commandOutputFailed(postVerifyResults.at(-1).content);
    if (chk.failed) return { blocked: true, reason: `last verification command failed (${chk.reason})` };
  }
  return { blocked: false, reason: '' };
}
