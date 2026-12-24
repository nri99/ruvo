// The quick tests (scripts/*-test.mjs: no model, no GPU, seconds each) that every release check runs
// before any lesson: a fix with a test can't regress unnoticed, and a broken build stops in seconds
// instead of after hours of lessons (the user's choice, 2026-10-22: more lessons, shorter checks).
// Every new fix gets one of these next to its lesson. Run alone: node scripts/eval/unit.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function unitTests() {
  return fs.readdirSync(SCRIPTS).filter((f) => f.endsWith('-test.mjs')).sort();
}

function runOne(file) {
  return new Promise((resolve) => {
    const chromeLog = path.join(os.tmpdir(), `agent-studio-chrome-${file}-${process.pid}.log`);
    const p = spawn(process.execPath, [path.join(SCRIPTS, file)], { cwd: path.dirname(SCRIPTS), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AGENT_STUDIO_UNIT: '1', CHROME_LOG_FILE: chromeLog } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    // 6 minutes (2026-11-15): replay-test.mjs replays 94 frozen real answers plus impact fingerprints and took 198 s;
    // at the old 3 minutes it was killed mid-run, every lesson run stopped at "Quick tests failing", and the
    // self-improvement regression check never ran.
    const timer = setTimeout(() => p.kill(), 600000);
    p.on('close', (c) => {
      clearTimeout(timer);
      try { fs.rmSync(chromeLog, { force: true }); } catch { /* temp log cleanup */ }
      // Judged by what the test reports, not only its exit code: Node on Windows can crash while
      // exiting after every check passed (exit 127, an open network handle), and a test that failed
      // must never pass on code 0 (2026-10-24).
      resolve({ ok: !/^FAIL /m.test(out) && (c === 0 || /all checks passed/.test(out)), output: out });
    });
  });
}

// Runs each test (never --live: no internet needed); resolves { passed, failed: [{ file, output }], ms }.
// 2026-11-15 (the user: "i don't want hours of tests"): 4 at a time (AGENT_STUDIO_UNIT_JOBS), longest first so the
// replay test doesn't finish last; 89 files took 554 s one by one. A test that fails while others run (a shared port
// or a busy CPU) gets one run on its own before it counts as failed, so running together can't hide or fake a failure.
export async function runUnitTests({ quiet = false, jobs = Number(process.env.AGENT_STUDIO_UNIT_JOBS) || 4 } = {}) {
  const t0 = Date.now();
  const failed = [];
  let passed = 0;
  const SLOW = ['replay-test.mjs', 'answer-checks-test.mjs', 'llama-engine-test.mjs', 'coder-tasks-test.mjs'];
  const queue = unitTests().sort((a, b) => Number(SLOW.includes(b)) - Number(SLOW.includes(a)));
  const retry = [];
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const r = await runOne(file);
      if (r.ok) { passed++; if (!quiet) console.log(`ok   ${file}`); } else retry.push(file);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  for (const file of retry) {
    const r = await runOne(file);
    if (r.ok) { passed++; if (!quiet) console.log(`ok   ${file} (passed on its own)`); continue; }
    failed.push({ file, output: r.output.split('\n').filter((l) => /FAIL|Error|failed/.test(l)).slice(0, 8).join('\n') || r.output.slice(-600) });
    if (!quiet) console.log(`FAIL ${file}`);
  }
  return { passed, failed, ms: Date.now() - t0 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const r = await runUnitTests();
  console.log(r.failed.length ? `\n${r.failed.length} test file(s) failed:\n${r.failed.map((f) => `${f.file}\n${f.output}`).join('\n')}` : `\nall ${r.passed} test files passed in ${Math.round(r.ms / 1000)}s`);
  process.exit(r.failed.length ? 1 : 0);
}
