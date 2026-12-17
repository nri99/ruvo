// After the coder writes or edits a code file, a quick syntax check runs and its result is added to the tool
// result (what OpenCode does with its language servers), so a broken edit is seen at once, not several steps
// later. 2026-11-14. Only parses: never runs the file.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkLocalImports, nodeCheckTarget } from './coderintel.js';

export const run = (cmd, args, cwd, timeoutMs = 15000) => new Promise((resolve) => {
  execFile(cmd, args, { ...(cwd ? { cwd } : {}), timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
    if (!err || err.killed || err.signal === 'SIGTERM') return resolve('');
    resolve(String(stderr || stdout || err.message));
  });
});

function findAncestor(file, marker, maxLevels = 4) {
  let dir = path.dirname(path.resolve(file));
  for (let i = 0; i < maxLevels; i++) {
    if (fs.existsSync(path.join(dir, marker))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return '';
}

const BUG_RULES = {
  'no-undef': 'error',
  'no-use-before-define': ['error', { functions: false, classes: false, variables: false, allowNamedExports: true }],
  'no-const-assign': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-dupe-else-if': 'error',
  'no-duplicate-case': 'error',
  'no-func-assign': 'error',
  'no-import-assign': 'error',
  'no-self-assign': 'error',
  'no-unreachable': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-negation': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'getter-return': 'error',
  'no-redeclare': 'error',
  'no-class-assign': 'error',
  'no-obj-calls': 'error',
  'no-compare-neg-zero': 'error',
};

let cachedLinters = null;
async function getLinters() {
  if (cachedLinters) return cachedLinters;
  const [{ ESLint }, { default: globals }] = await Promise.all([import('eslint'), import('globals')]);
  const sharedGlobals = { ...globals.node, ...globals.browser };
  const mk = (sourceType) => new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{
      files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
      languageOptions: { ecmaVersion: 'latest', sourceType, globals: sharedGlobals },
      rules: BUG_RULES,
    }],
  });
  cachedLinters = { esm: mk('module'), cjs: mk('script') };
  return cachedLinters;
}

/**
 * Runs zero-style-noise ESLint bug checks (undefined vars, TDZ, duplicate keys, const assign)
 * on a single .js/.mjs/.cjs file. Returns [] for other extensions or on linter errors.
 */
export async function staticBugCheck(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (!['.js', '.mjs', '.cjs'].includes(ext)) return [];
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 524288) return [];
    const code = fs.readFileSync(file, 'utf8');
    const isCjs = ext === '.cjs' || (ext === '.js' && /\b(?:module\.exports|exports\.|require\s*\()/.test(code) && !/^\s*(?:import|export)\b/m.test(code));
    const linters = await getLinters();
    const virtualFile = path.join(process.cwd(), `_syntaxcheck${ext || '.js'}`);
    const [res] = await (isCjs ? linters.cjs : linters.esm).lintText(code, { filePath: virtualFile });
    return (res?.messages || [])
      .filter((m) => m.ruleId)
      .slice(0, 4)
      .map((m) => ({ line: m.line || 1, ruleId: m.ruleId, message: m.message }));
  } catch { /* linter optional or unparseable file */
    return [];
  }
}

/** '' when there is nothing to say, else a short note for the tool result. */
export async function syntaxNote(file) {
  const ext = path.extname(file).toLowerCase();
  let error = null;
  if (['.js', '.mjs', '.cjs'].includes(ext)) {
    const target = nodeCheckTarget(file); // module syntax in a .js file is checked as .mjs (node --check misses it)
    try { error = target.restore(await run(process.execPath, ['--check', target.file])); } finally { target.cleanup(); }
  }
  else if (ext === '.ts' || ext === '.tsx') {
    const missing = checkLocalImports(file);
    const importWarn = missing.length ? `\nImport warning: missing relative import(s) in ${path.basename(file)}: ${missing.join(', ')}` : '';
    const tsDir = findAncestor(file, 'tsconfig.json', 5);
    const tscRel = path.join('node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
    const binDir = tsDir ? findAncestor(file, tscRel, 6) : '';
    if (tsDir && binDir) {
      const tscOut = await run(path.join(binDir, tscRel), ['-p', path.join(tsDir, 'tsconfig.json'), '--noEmit', '--pretty', 'false'], tsDir, 8000);
      const base = path.basename(file);
      const relevant = tscOut.replace(/\r/g, '').split('\n').filter((l) => l.includes(base) && /\berror TS\d+:/.test(l)).slice(0, 6);
      if (relevant.length) return `\nType check FAILED for ${base}:\n${relevant.join('\n')}${importWarn}`;
      return `\nType check: OK (${base})${importWarn}`;
    }
    return importWarn;
  } else if (ext === '.py') error = await run(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'py_compile', file]);
  else if (ext === '.json') { try { JSON.parse(fs.readFileSync(file, 'utf8')); error = ''; } catch (e) { error = e.message; } }
  else if (ext === '.rs') {
    const root = findAncestor(file, 'Cargo.toml');
    if (root) error = await run('cargo', ['check', '--message-format=short', '--quiet'], root);
  } else if (ext === '.go') {
    const root = findAncestor(file, 'go.mod');
    if (root) error = await run('go', ['vet', './...'], root);
  }
  else return '';
  if (error === null) return '';
  const missing = ['.js', '.mjs', '.cjs'].includes(ext) ? checkLocalImports(file) : [];
  const importWarn = missing.length ? `\nImport warning: missing relative import(s) in ${path.basename(file)}: ${missing.join(', ')}` : '';
  if (!error.trim()) {
    const bugs = ['.js', '.mjs', '.cjs'].includes(ext) ? await staticBugCheck(file) : [];
    const staticWarn = bugs.length ? `\nStatic check WARNING (likely runtime bug):\n${bugs.map((b) => `- L${b.line} ${b.ruleId}: ${b.message}`).join('\n')}` : '';
    return `\nSyntax check: OK.${importWarn}${staticWarn}`;
  }
  if (/not recognized|ENOENT|was not found/i.test(error)) return importWarn; // toolchain missing on this computer
  const lines = error.replace(/\r/g, '').split('\n').filter((l) => l.trim() && !/^\s+at |^Node\.js v/.test(l)).slice(0, 5);
  return `\nSyntax check FAILED (the file does not parse; fix this before anything else):\n${lines.join('\n')}${importWarn}`;
}

/** Runs syntaxNote across edited files and returns failures: [{ file, note }]. */
export async function verifyEditedFiles(files = []) {
  const broken = [];
  for (const f of [...new Set((files || []).filter(Boolean))]) {
    if (!fs.existsSync(f)) continue;
    const note = await syntaxNote(f);
    if (note.includes('FAILED')) broken.push({ file: f, note });
  }
  return broken;
}
