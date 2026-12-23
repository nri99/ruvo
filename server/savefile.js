// Replacing a data file with its freshly written copy (write file.tmp, then rename it over the file). On Windows the
// rename fails with EPERM, EACCES or EBUSY while another program briefly has the file open (antivirus, the search
// indexer, a backup), and agents.json then wasn't saved: "couldn't save its data (EPERM: operation not permitted,
// rename ...agents.json.tmp -> ...agents.json)", 5 times on 2026-11-27. Those errors are retried for about 2 s.
// Also: changing part of data/settings.json without wiping it when it can't be read (readJsonForUpdate).

import fs from 'node:fs';
import path from 'node:path';

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const DELAYS = [20, 50, 100, 200, 400, 600, 800];

const busy = (e, platform) => platform === 'win32' && BUSY.has(e?.code);

export async function renameRetry(from, to, { platform = process.platform, rename = fs.promises.rename, delays = DELAYS } = {}) {
  for (let i = 0; ; i++) {
    try { return await rename(from, to); } catch (e) {
      if (!busy(e, platform) || i >= delays.length) throw e;
      await new Promise((r) => { setTimeout(r, delays[i]); });
    }
  }
}

// At shutdown, where nothing may wait on a timer.
export function renameRetrySync(from, to, { platform = process.platform, rename = fs.renameSync, delays = DELAYS } = {}) {
  for (let i = 0; ; i++) {
    try { return rename(from, to); } catch (e) {
      if (!busy(e, platform) || i >= delays.length) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[i]);
    }
  }
}

// Reads a JSON file (data/settings.json) in order to change some of it: the fallback when it doesn't exist yet, but an
// error when it exists and can't be read. Before, every writer read an unreadable file as {} and saved {} plus its one
// change, wiping everything else (a hand edit with one stray comma lost the port, cloud providers, prices, backup folder).
export function readJsonForUpdate(file, fallback = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return structuredClone(fallback);
    throw e;
  }
  if (!text.trim()) return structuredClone(fallback);
  try { return JSON.parse(text); } catch (e) {
    throw new Error(`${path.basename(file)} has a mistake in it (${String(e.message).split('\n')[0]}), so it wasn't changed: saving would have lost everything else in it. Fix the file (${file}), or delete it to start over, then try again.`);
  }
}

// Writes the whole file or nothing: a crash or power cut mid-write left a cut-off file, which then read as empty.
// A damaged .json file is set aside first (name.json.damaged-DATE): its reader took it for an empty one, and what could still
// be rescued from it (bills, watches, transactions) went with this save. secret: true keeps no copy (sign-ins).
export function looksCutOff(file) {
  let fd = null;
  try {
    const { size } = fs.statSync(file);
    if (!size) return false;
    fd = fs.openSync(file, 'r');
    const n = Math.min(64, size), head = Buffer.alloc(n), tail = Buffer.alloc(n);
    fs.readSync(fd, head, 0, n, 0);
    fs.readSync(fd, tail, 0, n, size - n);
    const a = head.toString('latin1').replace(/^\xEF\xBB\xBF/, '').trimStart()[0], z = tail.toString('latin1').trimEnd().slice(-1);
    return !((a === '{' && z === '}') || (a === '[' && z === ']'));
  } catch { /* no file yet, or not readable: nothing to set aside */ return false; } finally { if (fd != null) fs.closeSync(fd); }
}
export function writeFileAtomic(file, data, options) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (/\.json$/i.test(file) && !options?.secret && looksCutOff(file)) {
    try { fs.copyFileSync(file, `${file}.damaged-${new Date().toISOString().slice(0, 10)}`); } catch { /* the save itself matters more */ }
  }
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, options);
    renameRetrySync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean up */ }
    throw e;
  }
}

// readJsonForUpdate, change, writeFileAtomic: returns the saved object.
export function updateJsonFile(file, change, fallback = {}) {
  const data = readJsonForUpdate(file, fallback);
  change(data);
  writeFileAtomic(file, JSON.stringify(data, null, 2));
  return data;
}

// The save-failed message: only a full disk is about disk space (every failure used to say "Free up disk space").
export function saveErrorMessage(e, name = 'Ruvo') {
  if (e?.code === 'ENOSPC') return `${name} couldn't save its data (the disk is full). Free up disk space so recent work isn't lost.`;
  const why = BUSY.has(e?.code) ? ' Another program had the file open (often antivirus or a backup).' : '';
  return `${name} couldn't save its data (${e?.message || e}).${why} It tries again with the next change.`;
}
