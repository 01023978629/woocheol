// What 1번 changed in a round: read from a real git folder, without changing anything in it.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureState, createChangeTracker, diffStates } from '../src/changes.js';
import { createManager } from '../src/manager.js';
import { createStore } from '../src/store.js';
import { FAST, practiceManager, tempDir, untilEnded } from './helpers.js';

function gitFolder(t) {
  const dir = tempDir(t, 'git-');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' }).toString();
  try {
    git('init', '-q');
  } catch {
    return null;
  }
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  const write = (name, text) => {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  return { dir, git, write };
}

test('only what changed between the two looks is shown, not what was already there', async (t) => {
  const repo = gitFolder(t);
  if (!repo) return t.skip('git is not available here');
  const { dir, git, write } = repo;
  write('a.txt', 'one\ntwo\nthree\n');
  write('keep.txt', 'same\n');
  write('old.txt', 'to be removed\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');

  // The person's own unfinished edit, made before the loop started.
  write('mine.txt', 'my own notes\n');
  write('a.txt', 'one\ntwo\nthree\nmine\n');
  const before = await captureState(dir);
  assert.equal(Object.keys(before.files).length, 2);

  // What "1번" does in its turn.
  write('a.txt', 'one\n2\nthree\nmine\n');
  write('src/new file.js', 'export const x = 1;\n');
  write('한글 이름.txt', '안녕\n');
  rmSync(join(dir, 'old.txt'));
  const statusBefore = git('status', '--porcelain');
  const after = await captureState(dir);
  const result = await diffStates(before, after);

  assert.deepEqual(
    result.files.map((f) => [f.path, f.state, f.added, f.removed]),
    [
      ['a.txt', 'changed', 1, 1],
      ['old.txt', 'deleted', 0, 1],
      ['src/new file.js', 'new', 1, 0],
      ['한글 이름.txt', 'new', 1, 0],
    ],
  );
  assert.equal(result.total, 4);
  const changed = result.files[0].hunks[0].rows.find((row) => !row.same);
  assert.deepEqual([changed.lt, changed.rt], ['two', '2']);
  assert.equal(git('status', '--porcelain'), statusBefore, 'looking changes nothing in the folder');
});

test('a file put back the way it was, and one the agent committed, are both seen', async (t) => {
  const repo = gitFolder(t);
  if (!repo) return t.skip('git is not available here');
  const { dir, git, write } = repo;
  write('a.txt', 'one\n');
  write('b.txt', 'bee\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');

  write('a.txt', 'one\nextra\n');
  const before = await captureState(dir);
  write('a.txt', 'one\n'); // back to the committed text: no longer listed by git at all
  write('b.txt', 'bee\nbuzz\n');
  git('add', 'b.txt');
  git('commit', '-q', '-m', 'the agent committed anyway');
  const after = await captureState(dir);
  assert.notEqual(before.head, after.head);

  const result = await diffStates(before, after);
  assert.deepEqual(
    result.files.map((f) => [f.path, f.added, f.removed]),
    [
      ['a.txt', 0, 1],
      ['b.txt', 1, 0],
    ],
  );
});

test('files that cannot be shown as text are listed without their contents', async (t) => {
  const repo = gitFolder(t);
  if (!repo) return t.skip('git is not available here');
  const { dir, git, write } = repo;
  write('a.txt', 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const before = await captureState(dir);

  writeFileSync(join(dir, 'image.bin'), Buffer.from([1, 2, 0, 3, 4]));
  write('big.txt', 'x'.repeat(300 * 1024));
  let linked = true;
  try {
    symlinkSync('/etc/hostname', join(dir, 'link.txt'));
  } catch {
    linked = false;
  }
  const result = await diffStates(before, await captureState(dir));
  const byPath = Object.fromEntries(result.files.map((f) => [f.path, f]));
  assert.equal(byPath['image.bin'].skipped, 'binary');
  assert.equal(byPath['big.txt'].skipped, 'big');
  assert.deepEqual(byPath['big.txt'].hunks, []);
  if (linked) assert.equal(byPath['link.txt'].skipped, 'link', 'a link is never followed out of the folder');
});

test('a folder that is not a git folder, and one without a first commit', async (t) => {
  assert.equal(await captureState(tempDir(t, 'plain-')), null);

  const repo = gitFolder(t);
  if (!repo) return t.skip('git is not available here');
  const before = await captureState(repo.dir);
  assert.equal(before.head, null);
  repo.write('first.txt', 'hello\n');
  const result = await diffStates(before, await captureState(repo.dir));
  assert.deepEqual(result.files.map((f) => [f.path, f.state]), [['first.txt', 'new']]);
});

test('the tracker keeps its first look when a turn is picked up again', async (t) => {
  const repo = gitFolder(t);
  if (!repo) return t.skip('git is not available here');
  const { dir, git, write } = repo;
  write('a.txt', 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const store = createStore(tempDir(t));
  const tracker = createChangeTracker({ store });
  const run = { id: 'run-test1', projectPath: dir };

  await tracker.before(run, { n: 1 });
  write('a.txt', 'one\ntwo\n');
  await tracker.before(run, { n: 1 }); // the program was closed and opened again mid-turn
  write('a.txt', 'one\ntwo\nthree\n');
  const listed = await tracker.after(run, { n: 1 });
  assert.deepEqual(listed, { total: 1, view: true, files: [{ path: 'a.txt', state: 'changed', added: 2, removed: 0 }] });
  assert.equal(store.getChanges(run.id).rounds[1].sinceCommit, false);
  assert.equal(store.getChanges(run.id).pending, null);

  // With no earlier look at all, the round is compared with the last commit and marked so.
  const listed2 = await tracker.after(run, { n: 2 });
  assert.equal(listed2.total, 1);
  assert.equal(store.getChanges(run.id).rounds[2].sinceCommit, true);

  // Not a git folder: nothing to show, and nothing breaks.
  assert.equal(await tracker.after({ id: 'run-test2', projectPath: tempDir(t, 'plain-') }, { n: 1 }), null);
});

/** A stand-in for the two agents where "1번" really edits files in the project folder. */
function editingDriver(steps) {
  let threads = 0;
  let built = 0;
  const answer = (prompt) => {
    if (prompt.includes('1번 만들기')) {
      steps[built]?.();
      built += 1;
      return { ok: true, status: 'completed', reply: `${built}번째로 만들었습니다.`, delivered: true };
    }
    const pass = built >= steps.length;
    const verdict = { pass, testsPassed: true, testsSummary: '', findings: pass ? [] : [{ text: '숫자로 바꿔 주세요.', file: 'a.txt' }], summary: pass ? '좋습니다.' : '고칠 점 1건' };
    return { ok: true, status: 'completed', reply: verdict.summary, output: verdict, delivered: true };
  };
  return {
    kind: 'test',
    startTurn: async ({ prompt }) => ({ ...answer(prompt), threadId: `thread-${++threads}` }),
    sendTurn: async ({ prompt, threadId }) => ({ ...answer(prompt), threadId }),
    showThread: async () => ({ ok: false, error: { code: 'unknown', message: 'not used' } }),
    listThreads: async () => ({ ok: true, threads: [] }),
    check: async () => ({ ok: true, command: true, version: 'test', threads: [] }),
  };
}

test('a real run records each round and the changes screen can read it back', async (t) => {
  const repo = gitFolder(t);
  if (!repo) return t.skip('git is not available here');
  const { dir, git, write } = repo;
  write('a.txt', 'one\ntwo\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');

  const store = createStore(tempDir(t));
  store.saveSettings({ ...store.getSettings(), agents: { claude: { provider: 'claudeAgent', model: 'c' }, codex: { provider: 'codex', model: 'x' } } });
  const driver = editingDriver([() => write('a.txt', 'one\ntwo\nthree\n'), () => write('a.txt', 'one\n2\nthree\n')]);
  const manager = createManager({ store, timing: FAST, drivers: { t3: driver } });
  t.after(() => manager.close());

  const loop = manager.createLoop({ goal: '숫자를 고쳐 줘', projectPath: dir });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.status, 'passed');
  assert.equal(run.rounds.length, 2);
  assert.deepEqual(run.rounds[0].builder.files, { total: 1, view: true, files: [{ path: 'a.txt', state: 'changed', added: 1, removed: 0 }] });
  assert.deepEqual(run.rounds[1].builder.files.files, [{ path: 'a.txt', state: 'changed', added: 1, removed: 1 }]);

  const second = manager.getChanges(run.id, 2);
  assert.equal(second.round, 2);
  assert.equal(second.reply, '2번째로 만들었습니다.');
  assert.deepEqual(second.findings.map((f) => f.text), ['숫자로 바꿔 주세요.']);
  assert.deepEqual(second.rounds, [
    { n: 1, total: 1, done: true },
    { n: 2, total: 1, done: true },
  ]);
  const row = second.changes.files[0].hunks[0].rows.find((r) => !r.same);
  assert.deepEqual([row.lt, row.rt], ['two', '2']);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n', 'the folder holds what the agent wrote, nothing more');

  assert.throws(() => manager.getChanges(run.id, 7), /라운드를 찾지 못했습니다/);
  assert.throws(() => manager.getChanges('run-none', 1), /실행 기록을 찾지 못했습니다/);
});

test('practice mode shows made-up changes for every round', async (t) => {
  const { manager } = practiceManager(t);
  const loop = manager.createLoop({ goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/practice/app' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.rounds.length, 3);
  assert.deepEqual(run.rounds.map((r) => r.builder.files.total), [2, 2, 1]);

  const first = manager.getChanges(run.id, 1);
  assert.equal(first.changes.practice, true);
  assert.deepEqual(first.changes.files.map((f) => [f.path, f.state]), [
    ['src/form.js', 'new'],
    ['src/messages.js', 'changed'],
  ]);
  const third = manager.getChanges(run.id, 3);
  assert.deepEqual([third.changes.files[0].added, third.changes.files[0].removed], [1, 1]);
  assert.equal(third.findings.length, 1);
});
