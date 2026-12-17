// Cross-repository symbol definitions, reference finding (definitions, imports, call sites),
// and workspace-level diagnostics across JS/TS, Python, Rust, and Go without a full LSP daemon.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { nodeCheckTarget } from './coderintel.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', '.venv', 'venv', '__pycache__', 'coverage', 'target', '.agent']);
const CODE_RE = /\.(?:[cm]?js|jsx|tsx?|py|rs|go)$/i;

function walkCodeFiles(root, maxFiles = 400) {
  const files = [];
  const queue = [path.resolve(root)];
  while (queue.length && files.length < maxFiles) {
    const dir = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* skip unreadable directory */ continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (files.length >= maxFiles) break;
      if (ent.name.startsWith('.') && ent.name !== '.github') continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) queue.push(abs);
      else if (ent.isFile() && CODE_RE.test(ent.name) && !/\.min\./i.test(ent.name)) files.push(abs);
    }
  }
  return files;
}

function extractDefsFromFile(lines, rel, ext) {
  const defs = [];
  const e = ext.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let m;
    if (['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'].includes(e)) {
      if ((m = line.match(/^\s*(export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/))) {
        defs.push({ file: rel, line: i + 1, name: m[2], kind: 'fn', exported: !!m[1], sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^\s*(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/))) {
        defs.push({ file: rel, line: i + 1, name: m[2], kind: 'class', exported: !!m[1], sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^\s*(export\s+)?interface\s+([A-Za-z_$][\w$]*)\b/))) {
        defs.push({ file: rel, line: i + 1, name: m[2], kind: 'interface', exported: !!m[1], sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^\s*(export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/))) {
        defs.push({ file: rel, line: i + 1, name: m[2], kind: 'type', exported: !!m[1], sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^\s*(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/))) {
        defs.push({ file: rel, line: i + 1, name: m[2], kind: 'fn', exported: !!m[1], sig: line.trim().slice(0, 120) });
      }
    } else if (e === '.py') {
      if ((m = line.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/))) {
        defs.push({ file: rel, line: i + 1, name: m[1], kind: 'fn', exported: !m[1].startsWith('_'), sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^class\s+([A-Za-z_]\w*)\b/))) {
        defs.push({ file: rel, line: i + 1, name: m[1], kind: 'class', exported: !m[1].startsWith('_'), sig: line.trim().slice(0, 120) });
      }
    } else if (e === '.rs') {
      if ((m = line.match(/^\s*(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)\b/))) {
        defs.push({ file: rel, line: i + 1, name: m[2], kind: 'fn', exported: !!m[1], sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^\s*(pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)\b/))) {
        defs.push({ file: rel, line: i + 1, name: m[3], kind: m[2], exported: !!m[1], sig: line.trim().slice(0, 120) });
      }
    } else if (e === '.go') {
      if ((m = line.match(/^func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*\(/))) {
        defs.push({ file: rel, line: i + 1, name: m[1], kind: 'fn', exported: /^[A-Z]/.test(m[1]), sig: line.trim().slice(0, 120) });
      } else if ((m = line.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/))) {
        defs.push({ file: rel, line: i + 1, name: m[1], kind: m[2], exported: /^[A-Z]/.test(m[1]), sig: line.trim().slice(0, 120) });
      }
    }
  }
  return defs;
}

/**
 * Finds symbol definitions across a repository, ranked by exact/prefix/substring match.
 */
export function findSymbolDefinitions(root, query = '', { maxFiles = 400, maxResults = 50 } = {}) {
  const absRoot = path.resolve(root || '.');
  const files = walkCodeFiles(absRoot, maxFiles);
  const q = String(query || '').trim().toLowerCase();
  const matches = [];
  for (const file of files) {
    let text = '';
    try {
      const st = fs.statSync(file);
      if (st.size > 262144) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch { /* skip unreadable file */ continue; }
    const rel = path.relative(absRoot, file).replace(/\\/g, '/');
    const defs = extractDefsFromFile(text.split(/\r?\n/), rel, path.extname(file));
    for (const d of defs) {
      const low = d.name.toLowerCase();
      let score = 1;
      if (q) {
        if (low === q) score = 4;
        else if (low.startsWith(q)) score = 3;
        else if (low.includes(q)) score = 2;
        else continue;
      } else if (d.exported) {
        score = 2;
      }
      matches.push({ ...d, score });
    }
  }
  matches.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);
  const shown = matches.slice(0, maxResults);
  if (!shown.length) {
    return `No symbol definitions matched ${q ? `"${query}"` : 'any symbols'} across ${files.length} files in ${absRoot}.`;
  }
  const rows = shown.map((d) => `- [${d.exported ? `export ${d.kind}` : d.kind}] ${d.name} — ${d.file}:${d.line} | ${d.sig}`);
  return `SYMBOL DEFINITIONS (${q ? `query="${query}", ` : ''}${matches.length} match${matches.length === 1 ? '' : 'es'} across ${files.length} files):\n${rows.join('\n')}${matches.length > shown.length ? `\n... (${matches.length - shown.length} more definitions omitted; narrow query)` : ''}`;
}

/**
 * Finds definitions, imports, and usages of a symbol across the repository (excluding comments).
 */
export function findSymbolReferences(root, symbolName, { maxFiles = 400, maxResults = 60 } = {}) {
  const sym = String(symbolName || '').trim();
  if (!sym) throw new Error('symbolName is required for findSymbolReferences');
  const absRoot = path.resolve(root || '.');
  const files = walkCodeFiles(absRoot, maxFiles);
  const wordRe = new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  const importRe = /^(?:\s*(?:import|export\s+\{|from\s+\S+\s+import|use\s+)\b)|\brequire\s*\(/;

  const definitions = [];
  const defKeySet = new Set();
  const imports = [];
  const usages = [];

  for (const file of files) {
    let text = '';
    try {
      const st = fs.statSync(file);
      if (st.size > 262144) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch { /* skip unreadable file */ continue; }
    if (!wordRe.test(text)) continue;
    const rel = path.relative(absRoot, file).replace(/\\/g, '/');
    const lines = text.split(/\r?\n/);
    const ext = path.extname(file);
    for (const d of extractDefsFromFile(lines, rel, ext)) {
      if (d.name === sym) {
        const key = `${d.file}:${d.line}`;
        defKeySet.add(key);
        definitions.push(`${key} | ${d.sig}`);
      }
    }
    let inBlockComment = false;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const t = raw.trim();
      if (!t) continue;
      if (inBlockComment) {
        if (t.includes('*/')) inBlockComment = false;
        continue;
      }
      if (t.startsWith('/*')) {
        if (!t.includes('*/')) inBlockComment = true;
        continue;
      }
      if (/^(?:\/\/|#|\*(?!\/))/.test(t)) continue;
      if (!wordRe.test(raw)) continue;
      const key = `${rel}:${i + 1}`;
      if (defKeySet.has(key)) continue;
      const row = `${key} | ${t.slice(0, 140)}`;
      if (importRe.test(raw)) imports.push(row);
      else usages.push(row);
    }
  }

  const total = definitions.length + imports.length + usages.length;
  if (!total) return `No references found for "${sym}" across ${files.length} files in ${absRoot}.`;

  let budget = Math.max(1, maxResults);
  const take = (arr) => {
    const out = arr.slice(0, budget);
    budget -= out.length;
    return out;
  };
  const defShown = take(definitions);
  const impShown = take(imports);
  const useShown = take(usages);

  const sections = [`SYMBOL REFERENCES for "${sym}" (${definitions.length} defs, ${imports.length} imports, ${usages.length} usages across ${files.length} files):`];
  if (defShown.length) sections.push('Definitions:\n' + defShown.map((l) => `  ${l}`).join('\n'));
  if (impShown.length) sections.push('Imports:\n' + impShown.map((l) => `  ${l}`).join('\n'));
  if (useShown.length) sections.push('Usages:\n' + useShown.map((l) => `  ${l}`).join('\n'));
  const omitted = total - (defShown.length + impShown.length + useShown.length);
  if (omitted > 0) sections.push(`... (${omitted} more references omitted; increase limit or filter path)`);
  return sections.join('\n\n');
}

const runCheckCmd = (cmd, args, cwd, timeoutMs = 12000) => new Promise((resolve) => {
  execFile(cmd, args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 << 20 }, (err, stdout, stderr) => {
    const out = `${stdout || ''}\n${stderr || ''}`.trim();
    resolve({ ok: !err, out: out || (err ? err.message : '') });
  });
});

/**
 * Runs the project's typechecker/compiler/linter cleanly and returns structured diagnostics.
 */
export async function workspaceDiagnostics(root, { timeoutMs = 12000 } = {}) {
  const absRoot = path.resolve(root || '.');
  const tscBin = path.join(absRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (fs.existsSync(path.join(absRoot, 'tsconfig.json')) && fs.existsSync(tscBin)) {
    const res = await runCheckCmd(tscBin, ['-p', path.join(absRoot, 'tsconfig.json'), '--noEmit', '--pretty', 'false'], absRoot, timeoutMs);
    const diagnostics = [];
    for (const l of res.out.split(/\r?\n/)) {
      const m = l.match(/^(.+?)\((\d+),\d+\):\s*error\s+(TS\d+:\s*.+)$/);
      if (m) diagnostics.push({ file: path.relative(absRoot, path.resolve(absRoot, m[1])).replace(/\\/g, '/'), line: Number(m[2]), message: m[3] });
    }
    return {
      tool: 'tsc',
      ok: res.ok && diagnostics.length === 0,
      diagnostics,
      summary: res.ok ? 'TypeScript: 0 diagnostics' : `TypeScript: ${diagnostics.length || 1} error(s)`,
    };
  }
  if (fs.existsSync(path.join(absRoot, 'Cargo.toml'))) {
    const res = await runCheckCmd('cargo', ['check', '--message-format=short', '--quiet'], absRoot, timeoutMs);
    const diagnostics = [];
    for (const l of res.out.split(/\r?\n/)) {
      const m = l.match(/^(.+?):(\d+):\d+:\s*(error(?:\[[^\]]+\])?:.+)$/);
      if (m) diagnostics.push({ file: m[1].replace(/\\/g, '/'), line: Number(m[2]), message: m[3] });
    }
    return { tool: 'cargo check', ok: res.ok, diagnostics, summary: res.ok ? 'Cargo check: OK' : `Cargo check: ${diagnostics.length || 1} error(s)` };
  }
  if (fs.existsSync(path.join(absRoot, 'go.mod'))) {
    const res = await runCheckCmd('go', ['vet', './...'], absRoot, timeoutMs);
    return { tool: 'go vet', ok: res.ok, diagnostics: [], summary: res.ok ? 'go vet: OK' : res.out.split(/\r?\n/).slice(0, 5).join('\n') };
  }
  // JS fallback: syntax-check changed git files or sample top source files
  const gitRes = await runCheckCmd('git', ['status', '--porcelain'], absRoot, 4000);
  const candidates = [];
  if (gitRes.ok && gitRes.out) {
    for (const line of gitRes.out.split(/\r?\n/)) {
      const f = line.slice(3).trim();
      if (/\.[cm]?js$/i.test(f) && !line.startsWith(' D')) candidates.push(path.join(absRoot, f));
    }
  }
  if (!candidates.length) {
    for (const f of walkCodeFiles(absRoot, 40)) {
      if (/\.[cm]?js$/i.test(f)) candidates.push(f);
    }
  }
  const diagnostics = [];
  for (const file of candidates.slice(0, 25)) {
    if (!fs.existsSync(file)) continue;
    const target = nodeCheckTarget(file); // module syntax in a .js file is checked as .mjs (node --check misses it)
    const res = await runCheckCmd(process.execPath, ['--check', target.file], absRoot, 4000).finally(() => target.cleanup());
    res.out = target.restore(res.out || '');
    if (!res.ok) {
      const lineM = res.out.match(/:(\d+)\b/);
      const firstLine = res.out.split(/\r?\n/).find((l) => /SyntaxError|Error/.test(l)) || res.out.split(/\r?\n/)[0];
      diagnostics.push({
        file: path.relative(absRoot, file).replace(/\\/g, '/'),
        line: lineM ? Number(lineM[1]) : 1,
        message: String(firstLine || 'SyntaxError').trim(),
      });
    }
  }
  return {
    tool: 'node --check',
    ok: diagnostics.length === 0,
    diagnostics,
    summary: diagnostics.length === 0 ? `Syntax check OK (${Math.min(candidates.length, 25)} files)` : `Syntax check FAILED (${diagnostics.length} file(s))`,
  };
}
