// What 1번 changed in one round, for the "변경 내용 보기" screen.
// The project folder is looked at twice, right before and right after 1번's turn, and the two looks are compared.
// Everything here only reads: git is asked what differs from the last commit, and files are read from disk.

import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileChange } from './diff.js';

const MAX_PATHS = 200; // paths looked at in one capture
const MAX_FILE = 200 * 1024; // larger files are listed but not read
const MAX_TOTAL = 4 * 1024 * 1024; // text kept from one capture
const MAX_VIEW_FILES = 60; // files kept for one round's screen
const MAX_VIEW_ROWS = 6000; // rows kept for one round's screen

function git(cwd, args, { buffer = false, max = 8 * 1024 * 1024 } = {}) {
  return new Promise((done) => {
    execFile(
      'git',
      ['-C', cwd, '-c', 'core.quotepath=off', '--literal-pathspecs', ...args],
      {
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: max,
        encoding: buffer ? 'buffer' : 'utf8',
        // Never wait on or take the index lock: an agent may be using git in the same folder.
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
      (error, stdout) => done(error ? null : stdout),
    );
  });
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

/** One path on disk as { text } | { gone } | { skip, mark }. */
async function readWorking(top, path, budget) {
  const full = resolve(top, path);
  if (full !== top && !full.startsWith(top + sep)) return { skip: 'outside', mark: '' };
  let info;
  try {
    info = await lstat(full);
  } catch {
    return { gone: true };
  }
  const mark = `${info.size}:${Math.round(info.mtimeMs)}`;
  if (info.isSymbolicLink()) return { skip: 'link', mark };
  if (!info.isFile()) return { skip: 'folder', mark };
  if (info.size > MAX_FILE || info.size > budget.left) return { skip: 'big', mark };
  let buf;
  try {
    buf = await readFile(full);
  } catch {
    return { gone: true };
  }
  if (isBinary(buf)) return { skip: 'binary', mark };
  budget.left -= buf.length;
  return { text: buf.toString('utf8') };
}

/** One path as it was in a commit, in the same three shapes. */
async function readCommitted(top, head, path) {
  if (!head) return { gone: true };
  const listed = await git(top, ['ls-tree', '-z', '-l', head, '--', path]);
  if (!listed) return { gone: true };
  const entry = listed.split('\0')[0];
  const m = /^(\d+) (\w+) ([0-9a-f]+) +(\S+)\t/.exec(entry);
  if (!m) return { gone: true };
  if (m[2] !== 'blob') return { skip: 'folder', mark: m[3] };
  if (m[1] === '120000') return { skip: 'link', mark: m[3] };
  if (Number(m[4]) > MAX_FILE) return { skip: 'big', mark: m[3] };
  const buf = await git(top, ['cat-file', 'blob', m[3]], { buffer: true, max: MAX_FILE + 1024 });
  if (!buf) return { skip: 'big', mark: m[3] };
  if (isBinary(buf)) return { skip: 'binary', mark: m[3] };
  return { text: buf.toString('utf8') };
}

/**
 * A look at the project folder: the commit it stands on and every path that differs from that commit, with its text.
 * Null when the folder is not a git folder, in which case there is nothing to compare.
 */
export async function captureState(projectPath) {
  const topOut = await git(projectPath, ['rev-parse', '--show-toplevel']);
  if (!topOut) return null;
  const top = resolve(topOut.trim());
  const headOut = await git(projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const head = headOut ? headOut.trim() : null;
  const status = await git(projectPath, ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.']);
  if (status === null) return null;

  const paths = [];
  const tokens = status.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.length < 4) continue;
    const code = token.slice(0, 2);
    paths.push(token.slice(3));
    // A rename or a copy is followed by the path it came from.
    if (code.includes('R') || code.includes('C')) {
      i += 1;
      if (tokens[i]) paths.push(tokens[i]);
    }
  }
  const unique = [...new Set(paths)].sort();
  const budget = { left: MAX_TOTAL };
  const files = {};
  for (const path of unique.slice(0, MAX_PATHS)) files[path] = await readWorking(top, path, budget);
  return { top, head, files, more: Math.max(0, unique.length - MAX_PATHS) };
}

function same(a, b) {
  if (a.gone || b.gone) return Boolean(a.gone && b.gone);
  if (a.skip || b.skip) return Boolean(a.skip && b.skip && a.skip === b.skip && a.mark === b.mark);
  return a.text === b.text;
}

/** What turned `before` into `after`, file by file. Both are looks from captureState. */
export async function diffStates(before, after) {
  const top = after.top;
  const paths = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  if (before.head !== after.head && before.head && after.head) {
    // The agent committed after all: what the commits changed counts as this round's work too.
    const names = await git(top, ['diff', '--name-only', '-z', before.head, after.head]);
    for (const name of (names || '').split('\0')) if (name) paths.add(name);
  }

  const files = [];
  let rows = 0;
  let total = 0;
  for (const path of [...paths].sort()) {
    const was = before.files[path] || (await readCommitted(top, before.head, path));
    const now = after.files[path] || (await readCommitted(top, after.head, path));
    if (same(was, now)) continue;
    total += 1;
    if (files.length >= MAX_VIEW_FILES) continue;
    const state = was.gone ? 'new' : now.gone ? 'deleted' : 'changed';
    if (was.skip || now.skip) {
      files.push({ path, state, skipped: now.skip || was.skip, added: null, removed: null, hunks: [], cut: false });
      continue;
    }
    const change = fileChange(path, was.gone ? null : was.text, now.gone ? null : now.text);
    const size = change.hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0);
    if (rows + size > MAX_VIEW_ROWS) {
      change.hunks = [];
      change.cut = true;
    } else {
      rows += size;
    }
    files.push(change);
  }
  return { total, files, more: before.more + after.more };
}

/** The short list kept on the run record itself, for the run screen. */
export function listing(result) {
  return {
    total: result.total,
    view: true,
    files: result.files.slice(0, 40).map((f) => ({ path: f.path, state: f.state, added: f.added, removed: f.removed })),
  };
}

/**
 * Follows what 1번 changes round by round. `before` is called right before 1번's turn and `after` right after it.
 * The looks and the results are kept beside the run records, in changes/<run id>.json.
 */
export function createChangeTracker({ store, now = () => new Date(), capture = captureState }) {
  const load = (run) => store.getChanges(run.id) || { rounds: {}, pending: null };
  return {
    async before(run, round) {
      const data = load(run);
      // A turn that is picked up again keeps the look taken when it first started.
      if (data.pending?.round === round.n) return;
      const state = await capture(run.projectPath);
      data.pending = state ? { round: round.n, state } : null;
      store.saveChanges(run.id, data);
    },

    async after(run, round) {
      const data = load(run);
      const state = await capture(run.projectPath);
      if (!state) {
        data.pending = null;
        store.saveChanges(run.id, data);
        return null;
      }
      const kept = data.pending?.round === round.n ? data.pending.state : null;
      // Without an earlier look there is only the last commit to compare with; the screen says so.
      const base = kept || { top: state.top, head: state.head, files: {}, more: 0 };
      const result = await diffStates(base, state);
      data.rounds[round.n] = { at: now().toISOString(), sinceCommit: !kept, ...result };
      data.pending = null;
      store.saveChanges(run.id, data);
      return listing(result);
    },
  };
}

/** Practice mode: made-up changes, so the screen can be tried without a project. */
export function createPracticeTracker({ store, now = () => new Date(), sample }) {
  return {
    async before() {},
    async after(run, round) {
      const data = store.getChanges(run.id) || { rounds: {}, pending: null };
      const files = sample(round.n, run.goal).map((f) => fileChange(f.path, f.before, f.after));
      const result = { total: files.length, files, more: 0 };
      data.rounds[round.n] = { at: now().toISOString(), sinceCommit: false, practice: true, ...result };
      store.saveChanges(run.id, data);
      return listing(result);
    },
  };
}
