// Unit & integration tests for Coder-only post-edit auto-verify (server/coderintel.js, server/tools/files.js)
// and Agent pinModel / autoVerify flags (server/agent.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent, cleanAgentPatch } from '../server/agent.js';
import { autoVerifyEdit, formatAutoVerifyError, pickAutoVerifyCheck } from '../server/coderintel.js';
import { createTools } from '../server/tools.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (${info})`}`);
  if (!ok) failed++;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coder-av-'));
try {
  // 1. pickAutoVerifyCheck selection rules
  const jsWs = path.join(tmp, 'jsws');
  fs.mkdirSync(jsWs, { recursive: true });
  fs.writeFileSync(path.join(jsWs, 'package.json'), '{"type":"module"}\n');
  const jsFile = path.join(jsWs, 'a.js');
  const mjsFile = path.join(jsWs, 'b.mjs');
  const cjsFile = path.join(jsWs, 'c.cjs');
  const pyFile = path.join(jsWs, 'script.py');
  const mdFile = path.join(jsWs, 'README.md');
  check('pickAutoVerifyCheck picks node --check for .js/.mjs/.cjs',
    pickAutoVerifyCheck(jsFile, jsWs)?.label === 'node --check'
    && pickAutoVerifyCheck(mjsFile, jsWs)?.label === 'node --check'
    && pickAutoVerifyCheck(cjsFile, jsWs)?.label === 'node --check');
  check('pickAutoVerifyCheck picks python -m py_compile for .py',
    pickAutoVerifyCheck(pyFile, jsWs)?.label === 'python -m py_compile'
    && pickAutoVerifyCheck(pyFile, jsWs)?.cmd === (process.platform === 'win32' ? 'python' : 'python3'));
  check('pickAutoVerifyCheck returns null for unsupported extensions or empty path',
    pickAutoVerifyCheck(mdFile, jsWs) === null && pickAutoVerifyCheck('', jsWs) === null);

  // Rust: requires Cargo.toml in ancestor within workspace
  const rsNoCargo = path.join(jsWs, 'lone.rs');
  check('pickAutoVerifyCheck skips .rs when no Cargo.toml exists',
    pickAutoVerifyCheck(rsNoCargo, jsWs) === null);
  const rsWs = path.join(tmp, 'rsws');
  fs.mkdirSync(path.join(rsWs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(rsWs, 'Cargo.toml'), '[package]\nname = "av_probe"\nversion = "0.1.0"\nedition = "2021"\n');
  const rsLib = path.join(rsWs, 'src', 'lib.rs');
  fs.writeFileSync(rsLib, 'pub fn add(a: i32, b: i32) -> i32 { a + b }\n');
  const rsSpec = pickAutoVerifyCheck(rsLib, rsWs);
  check('pickAutoVerifyCheck picks cargo check when Cargo.toml exists',
    rsSpec?.label === 'cargo check' && rsSpec?.cwd === rsWs && rsSpec?.timeoutMs === 12000, JSON.stringify(rsSpec));
  // Boundary: Cargo.toml outside workspace must NOT be picked when editing inside workspace
  const outerCargoDir = path.join(tmp, 'outercargo');
  const innerWs = path.join(outerCargoDir, 'subws');
  fs.mkdirSync(path.join(innerWs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(outerCargoDir, 'Cargo.toml'), '[package]\nname = "outer"\nversion = "0.1.0"\n');
  check('pickAutoVerifyCheck stops at workspace boundary for Cargo.toml',
    pickAutoVerifyCheck(path.join(innerWs, 'src', 'a.rs'), innerWs) === null);

  // TypeScript: requires tsconfig.json; prefers local node_modules/.bin/tsc
  const tsNoCfg = path.join(jsWs, 'plain.ts');
  check('pickAutoVerifyCheck skips .ts/.tsx when no tsconfig.json exists',
    pickAutoVerifyCheck(tsNoCfg, jsWs) === null && pickAutoVerifyCheck(path.join(jsWs, 'a.tsx'), jsWs) === null);
  const tsWs = path.join(tmp, 'tsws');
  fs.mkdirSync(path.join(tsWs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tsWs, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n');
  const tsFile = path.join(tsWs, 'src', 'app.ts');
  const tsxFile = path.join(tsWs, 'src', 'view.tsx');
  const tsGlobalSpec = pickAutoVerifyCheck(tsFile, tsWs);
  check('pickAutoVerifyCheck picks tsc --noEmit with tsconfig.json',
    tsGlobalSpec?.label === 'tsc --noEmit' && tsGlobalSpec?.cmd === 'tsc' && pickAutoVerifyCheck(tsxFile, tsWs)?.label === 'tsc --noEmit', JSON.stringify(tsGlobalSpec));
  const tscBinDir = path.join(tsWs, 'node_modules', '.bin');
  fs.mkdirSync(tscBinDir, { recursive: true });
  const localTsc = path.join(tscBinDir, process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  fs.writeFileSync(localTsc, '');
  check('pickAutoVerifyCheck prefers local node_modules/.bin/tsc',
    pickAutoVerifyCheck(tsFile, tsWs)?.cmd === localTsc);

  // 2. formatAutoVerifyError behavior
  check('formatAutoVerifyError ignores empty or missing-toolchain errors',
    formatAutoVerifyError({ label: 'tsc --noEmit', lang: 'ts' }, '', tsFile) === ''
    && formatAutoVerifyError({ label: 'tsc --noEmit', lang: 'ts' }, "'tsc' is not recognized as an internal or external command", tsFile) === ''
    && formatAutoVerifyError({ label: 'python -m py_compile', lang: 'py' }, 'spawn python ENOENT', pyFile) === '');

  const noisyTscOut = [
    '\x1b[31msrc/other.ts(1,1): error TS2304: Cannot find name "foo".\x1b[0m',
    'src/app.ts(4,7): error TS2322: Type "string" is not assignable to type "number".',
    'src/app.ts(5,7): error TS2322: Type "boolean" is not assignable to type "number".',
    'src/app.ts(6,1): error TS1005: ";" expected.',
    'src/app.ts(7,1): error TS1005: "}" expected.',
    'src/app.ts(8,1): error TS1005: ")" expected.',
    'src/app.ts(9,1): error TS1005: "," expected.',
  ].join('\n');
  const fmtTsc = formatAutoVerifyError({ label: 'tsc --noEmit', lang: 'ts' }, noisyTscOut, tsFile, tsWs);
  check('formatAutoVerifyError prioritizes matching file, strips ANSI, and caps to 5 lines',
    fmtTsc.includes('[Auto-verify FAILED (tsc --noEmit)]')
    && !fmtTsc.includes('src/other.ts')
    && !fmtTsc.includes('\x1b[')
    && fmtTsc.trim().split('\n').length === 6, fmtTsc);

  // 3. autoVerifyEdit role & enabled gates + injected runFn cases
  let ranCalls = 0;
  const spyRun = async () => { ranCalls++; return { ok: false, out: 'SyntaxError: bad' }; };
  check('autoVerifyEdit skips non-coder roles and disabled flag without invoking runner',
    (await autoVerifyEdit(jsFile, jsWs, { role: 'general', runFn: spyRun })) === ''
    && (await autoVerifyEdit(jsFile, jsWs, { role: 'researcher', runFn: spyRun })) === ''
    && (await autoVerifyEdit(jsFile, jsWs, { role: 'coder', enabled: false, runFn: spyRun })) === ''
    && ranCalls === 0);

  check('autoVerifyEdit ignores missing toolchain and timeouts',
    (await autoVerifyEdit(pyFile, jsWs, { role: 'coder', runFn: async () => ({ ok: false, missing: true, out: 'ENOENT' }) })) === ''
    && (await autoVerifyEdit(pyFile, jsWs, { role: 'coder', runFn: async () => ({ ok: false, timedOut: true, out: '' }) })) === '');

  const pyErr = await autoVerifyEdit(pyFile, jsWs, { role: 'coder', runFn: async () => ({ ok: false, out: 'SyntaxError: invalid syntax (script.py, line 2)' }) });
  check('autoVerifyEdit formats python py_compile failure',
    pyErr.includes('[Auto-verify FAILED (python -m py_compile)]') && pyErr.includes('invalid syntax'), pyErr);

  const tsErr = await autoVerifyEdit(tsFile, tsWs, { role: 'coder', runFn: async () => ({ ok: false, out: 'src/app.ts(2,10): error TS2304: Cannot find name "x".' }) });
  check('autoVerifyEdit formats tsc --noEmit failure',
    tsErr.includes('[Auto-verify FAILED (tsc --noEmit)]') && tsErr.includes('TS2304'), tsErr);

  // 4. Real node --check & cargo check integration
  const brokenJs = path.join(jsWs, 'broken.js');
  const cleanJs = path.join(jsWs, 'clean.js');
  fs.writeFileSync(brokenJs, 'export function oops( { return 1; }\n');
  fs.writeFileSync(cleanJs, 'export function ok(x) { return x + 1; }\n');
  const realJsFail = await autoVerifyEdit(brokenJs, jsWs, { role: 'coder' });
  const realJsOk = await autoVerifyEdit(cleanJs, jsWs, { role: 'coder' });
  check('real node --check catches broken JS and passes clean JS',
    realJsFail.includes('[Auto-verify FAILED (node --check)]') && realJsFail.includes('SyntaxError') && realJsOk === '', realJsFail);

  const realRsOk = await autoVerifyEdit(rsLib, rsWs, { role: 'coder' });
  fs.writeFileSync(rsLib, 'pub fn add(a: i32, b: i32) -> i32 { "wrong type" }\n');
  const realRsFail = await autoVerifyEdit(rsLib, rsWs, { role: 'coder' });
  check('real cargo check passes clean Rust and catches type error',
    realRsOk === '' && realRsFail.includes('[Auto-verify FAILED (cargo check)]') && realRsFail.includes('src'), JSON.stringify({ realRsOk, realRsFail }));

  // 5. End-to-end tools/files.js integration: Coder vs non-Coder vs autoVerify:false
  const mkTools = (role, autoVerify = true) => createTools({
    workspace: jsWs, role, autoVerify, messages: [], browser: { page: null }, currentRequest: () => '', recordFileChange: () => {},
  });
  const coderTools = mkTools('coder', true);
  const generalTools = mkTools('general', true);
  const coderDisabledTools = mkTools('coder', false);

  const wCoder = await coderTools.write_file.run({ path: 'broken_write.js', content: 'const x = (\n' });
  const eCoder = await coderTools.edit_file.run({ path: 'clean.js', old_text: 'return x + 1;', new_text: 'return ((x + 1;' });
  const wGeneral = await generalTools.write_file.run({ path: 'broken_gen.js', content: 'const x = (\n' });
  const eDisabled = await coderDisabledTools.edit_file.run({ path: 'broken_gen.js', old_text: 'const x = (', new_text: 'const y = (' });

  check('write_file & edit_file run auto-verify for Coder and omit it for non-Coder or autoVerify=false',
    wCoder.includes('[Auto-verify FAILED (node --check)]')
    && eCoder.includes('[Auto-verify FAILED (node --check)]')
    && !wGeneral.includes('Auto-verify')
    && !wGeneral.includes('Syntax check')
    && !eDisabled.includes('Auto-verify'),
    JSON.stringify({ wCoder, eCoder, wGeneral, eDisabled }));

  // 6. Agent pinModel & autoVerify persistence / patch hygiene
  const ag = new Agent({ save() {}, broadcast() {} }, { name: 'Bench', model: 'Qwen3.5-9B-IQ4_XS', role: 'coder', workspace: jsWs, pinModel: true, autoVerify: false });
  const ser = ag.serialize();
  const patch = cleanAgentPatch({ pinModel: false, autoVerify: true });
  check('Agent preserves pinModel & autoVerify in serialize() and cleanAgentPatch()',
    ag.pinModel === true && ag.autoVerify === false && ser.pinModel === true && ser.autoVerify === false
    && patch.pinModel === false && patch.autoVerify === true);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
