// Whole runs through the manager: in practice mode, and through the real T3 driver against the stand-in command.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createManager, snapshotFiles } from '../src/manager.js';
import { createStore } from '../src/store.js';
import { createT3Driver } from '../src/t3.js';
import { FAST, practiceManager, tempDir, until, untilEnded } from './helpers.js';

const FAKE = fileURLToPath(new URL('./fake-t3.js', import.meta.url));

function newLoop(manager, extra = {}) {
  return manager.createLoop({ name: '연습 루프', goal: '로그인 화면에 비밀번호 찾기를 추가해 줘', projectPath: '/practice/app', ...extra });
}

test('practice: the default story passes in round 3 and is kept in the records', async (t) => {
  const { manager, store } = practiceManager(t);
  const loop = newLoop(manager);
  const started = manager.startLoop(loop.id);
  const run = await untilEnded(manager, started.id);

  assert.equal(run.status, 'passed');
  assert.equal(run.rounds.length, 3);
  assert.deepEqual(
    run.rounds.map((r) => [r.result, r.carry.length]),
    [
      ['back', 2],
      ['back', 1],
      ['pass', 0],
    ],
  );
  assert.equal(run.turnsUsed, 6);
  assert.equal(run.practice, true);
  assert.equal(store.getRun(run.id).status, 'passed', 'the finished run is on disk');

  const state = manager.state();
  assert.equal(state.loops[0].latest.status, 'passed');
  assert.equal(state.runs.length, 1);
  assert.equal(state.usage.turns, 6);
  assert.equal(state.usage.percent, 6);
});

test('practice: each stop rule ends the run with its own reason', async (t) => {
  const { manager } = practiceManager(t);

  const capped = manager.startLoop(newLoop(manager, { maxRounds: 2 }).id);
  assert.equal((await untilEnded(manager, capped.id)).stopReason, 'max_rounds');

  const stalled = manager.startLoop(newLoop(manager, { goal: '정체되는 목표', maxRounds: 5 }).id);
  const stallRun = await untilEnded(manager, stalled.id);
  assert.equal(stallRun.stopReason, 'stall');
  assert.equal(stallRun.rounds.length, 2);

  // 8 calls are already counted this week. A budget of 10 puts that at 80%, over a cap of 60%.
  manager.saveSettings({ weeklyTurnBudget: 10 });
  const loop = newLoop(manager, { capPercent: 60 });
  assert.throws(() => manager.startLoop(loop.id), /상한 60%/);
});

test('practice: the usage cap stops a run in the middle', async (t) => {
  const { manager } = practiceManager(t, { settings: { weeklyTurnBudget: 5 } });
  const loop = newLoop(manager, { capPercent: 60 });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);

  // Each call is 20% of a budget of 5, so the fourth call would start at 60% and is not made.
  assert.equal(run.status, 'stopped');
  assert.equal(run.stopReason, 'usage_cap');
  assert.equal(run.turnsUsed, 3);

  // Raising the cap on the loop lets the same run carry on from where it stopped.
  manager.updateLoop(loop.id, { capPercent: 100 });
  manager.saveSettings({ weeklyTurnBudget: 100 });
  const resumed = await untilEnded(manager, manager.continueRun(run.id).id);
  assert.equal(resumed.status, 'passed');
  assert.equal(resumed.id, run.id);
});

test('practice: an error stops the run after the retries, and continuing finishes it', async (t) => {
  const { manager } = practiceManager(t);
  const loop = newLoop(manager, { goal: '오류가 나는 목표' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);

  assert.equal(run.status, 'error');
  assert.equal(run.error.role, 'builder');
  assert.equal(run.error.round, 2);
  assert.equal(run.rounds[1].builder.attempts, 3);

  const resumed = await untilEnded(manager, manager.continueRun(run.id).id);
  assert.equal(resumed.status, 'passed');
});

test('practice: a question from the agent shows as waiting and then carries on', async (t) => {
  const { manager } = practiceManager(t, { timing: { pollMs: 15 } });
  const loop = newLoop(manager, { goal: '입력이 필요한 목표' });
  const started = manager.startLoop(loop.id);
  await until(() => manager.getRun(started.id).status === 'waiting_input');
  const run = await untilEnded(manager, started.id);
  assert.equal(run.status, 'passed');
  assert.match(run.rounds[0].builder.reply, /답을 받아/);
});

test('practice: a reviewer that forgets the verdict is asked once more', async (t) => {
  const { manager } = practiceManager(t);
  const loop = newLoop(manager, { goal: '엉뚱한 답이 오는 목표' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.status, 'passed');
  assert.ok(run.log.some((entry) => /판정만 다시/.test(entry.text)));
});

test('pause, resume and stop work on a run in flight', async (t) => {
  const { manager } = practiceManager(t, { simDelayMs: 25 });
  const loop = newLoop(manager);
  const started = manager.startLoop(loop.id);

  assert.throws(() => manager.startLoop(loop.id), /이미 돌아가는 중/);
  assert.throws(() => manager.deleteLoop(loop.id), /지울 수 없습니다/);

  manager.pauseRun(started.id);
  await until(() => manager.getRun(started.id).status === 'paused');
  const turnsAtPause = manager.getRun(started.id).turnsUsed;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(manager.getRun(started.id).turnsUsed, turnsAtPause, 'nothing is called while paused');

  manager.resumeRun(started.id);
  await until(() => manager.getRun(started.id).status === 'running');
  const stopped = await manager.stopRun(started.id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.stopReason, 'manual');
  assert.throws(() => manager.pauseRun(started.id), /돌아가는 중이 아닙니다/);

  const resumed = await untilEnded(manager, manager.continueRun(started.id).id);
  assert.equal(resumed.status, 'passed');
});

test('a finished run cannot be continued, and unknown ids are refused', async (t) => {
  const { manager } = practiceManager(t);
  const loop = newLoop(manager, { goal: '바로 통과하는 목표' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.rounds.length, 1);
  assert.throws(() => manager.continueRun(run.id), /끝나서/);
  assert.throws(() => manager.getRun('run-nope'), /찾지 못했습니다/);
  assert.throws(() => manager.startLoop('loop-nope'), /찾지 못했습니다/);
  assert.throws(() => manager.getRun('../settings'), /찾지 못했습니다/);
});

test('loops are checked when made and changed', (t) => {
  const { manager } = practiceManager(t);
  assert.throws(() => manager.createLoop({ goal: '', projectPath: '/x' }), /목표/);
  assert.throws(() => manager.createLoop({ goal: '목표만 있음' }), /폴더/);

  const loop = manager.createLoop({ goal: '이름 없는 루프의 목표', projectPath: '/x', maxRounds: 99, capPercent: 5, first: 'codex' });
  assert.equal(loop.name, '이름 없는 루프의 목표');
  assert.equal(loop.maxRounds, 9);
  assert.equal(loop.capPercent, 10);
  assert.equal(loop.first, 'codex');
  assert.equal(loop.stallStop, true);

  // The first folder used becomes the default for the next loop.
  const second = manager.createLoop({ goal: '폴더를 적지 않은 둘째 루프' });
  assert.equal(second.projectPath, '/x');

  const changed = manager.updateLoop(loop.id, { maxRounds: 1, stallStop: false });
  assert.equal(changed.maxRounds, 2);
  assert.equal(changed.stallStop, false);
  assert.equal(changed.goal, '이름 없는 루프의 목표');
});

test('who builds and who reviews follows the loop', async (t) => {
  const { manager } = practiceManager(t);
  const loop = newLoop(manager, { first: 'codex', goal: '바로 통과하는 목표' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.agents.builder.label, 'Codex');
  assert.equal(run.agents.builder.provider, 'codex');
  assert.equal(run.agents.reviewer.label, 'Claude');
  assert.equal(run.agents.reviewer.provider, 'claudeAgent');
});

test('runs left running when the program closed are marked as interrupted on start', (t) => {
  const { manager, store } = practiceManager(t);
  store.saveRun({ id: 'run-old', loopId: 'x', loopName: '옛 실행', status: 'running', startedAt: '2026-12-01T00:00:00.000Z', rounds: [], log: [], agents: {} });
  manager.init();
  const run = store.getRun('run-old');
  assert.equal(run.status, 'interrupted');
  assert.match(run.log.at(-1).text, /프로그램이 꺼져/);
});

test('closing the program marks a run in flight as interrupted', async (t) => {
  const { manager, store } = practiceManager(t, { simDelayMs: 50 });
  const started = manager.startLoop(newLoop(manager).id);
  await manager.close();
  assert.equal(store.getRun(started.id).status, 'interrupted');
});

test('a real run needs the folder and both models before it starts', (t) => {
  const store = createStore(tempDir(t));
  const manager = createManager({ store, timing: FAST });
  const missing = manager.createLoop({ goal: '폴더가 없는 루프', projectPath: join(store.dir, 'no-such-folder') });
  assert.throws(() => manager.startLoop(missing.id), /폴더를 찾지 못했습니다/);

  const loop = manager.createLoop({ goal: '모델을 정하지 않은 루프', projectPath: store.dir });
  assert.throws(() => manager.startLoop(loop.id), /Claude의 모델/);
  assert.equal(manager.state().loops.find((l) => l.id === loop.id).blockers.length, 2);

  manager.saveSettings({ agents: { claude: { provider: 'claudeAgent', model: 'c' } } });
  assert.throws(() => manager.startLoop(loop.id), /Codex의 모델/);
});

test('real driver: a whole loop runs through the t3 command and passes in round 2', async (t) => {
  const fakeDir = tempDir(t, 'fake-t3-');
  const project = tempDir(t, 'project-');
  const store = createStore(tempDir(t));
  store.saveSettings({
    ...store.getSettings(),
    agents: { claude: { provider: 'claudeAgent', model: 'claude-test' }, codex: { provider: 'codex', model: 'codex-test' } },
  });
  const driver = createT3Driver({ command: process.execPath, prefixArgs: [FAKE], env: { FAKE_T3_MODE: 'ok', FAKE_T3_DIR: fakeDir } });
  const manager = createManager({ store, timing: FAST, drivers: { t3: driver } });
  t.after(() => manager.close());

  const loop = manager.createLoop({ name: '실제 경로 루프', goal: '설정 화면에 회원 탈퇴 버튼을 추가해 줘', projectPath: project });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id, 20_000);

  assert.equal(run.status, 'passed');
  assert.equal(run.practice, false);
  assert.equal(run.rounds.length, 2);
  assert.equal(run.rounds[0].carry.length, 1);
  assert.equal(run.threads.builder, 'thread-1');
  assert.equal(run.threads.reviewer, 'thread-2');
  assert.equal(run.turnsUsed, 4);

  const listed = await driver.listThreads({ projectPath: project });
  assert.deepEqual(
    listed.threads.map((th) => [th.provider, th.model]),
    [
      ['claudeAgent', 'claude-test'],
      ['codex', 'codex-test'],
    ],
  );
  assert.match(listed.threads[0].title, /^루프 AI 실제 경로 루프 1 만들기 #/);

  // The connection check finds the models this project's threads already use.
  const checked = await manager.check(project);
  assert.equal(checked.server, true);
  assert.deepEqual(checked.found, { claude: ['claude-test'], codex: ['codex-test'] });
});

test('real driver: a T3 Code that is off stops the run with words that say so', async (t) => {
  const project = tempDir(t, 'project-');
  const store = createStore(tempDir(t));
  store.saveSettings({
    ...store.getSettings(),
    retries: 1,
    agents: { claude: { provider: 'claudeAgent', model: 'c' }, codex: { provider: 'codex', model: 'x' } },
  });
  const driver = createT3Driver({ command: process.execPath, prefixArgs: [FAKE], env: { FAKE_T3_MODE: 'down', FAKE_T3_DIR: tempDir(t, 'fake-t3-') } });
  const manager = createManager({ store, timing: FAST, drivers: { t3: driver } });
  t.after(() => manager.close());

  const loop = manager.createLoop({ goal: '꺼진 T3 Code로 돌려 보기', projectPath: project });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id, 20_000);
  assert.equal(run.status, 'error');
  assert.equal(run.error.code, 'server_down');
  assert.match(run.error.message, /T3 Code가 꺼져 있습니다/);
  assert.equal(run.rounds[0].builder.attempts, 2);
  assert.equal(run.turnsUsed, 0);

  const checked = await manager.check(project);
  assert.equal(checked.command, true);
  assert.equal(checked.server, false);
});

test('changed files are read from git without changing anything', async (t) => {
  const dir = tempDir(t, 'git-');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  try {
    git('init', '-q');
  } catch {
    t.skip('git is not available here');
    return;
  }
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  writeFileSync(join(dir, 'a.txt'), 'one\nthree\nfour\n');
  writeFileSync(join(dir, 'new file.txt'), 'x\n');

  const snap = await snapshotFiles(dir);
  assert.equal(snap.total, 2);
  const changed = snap.files.find((f) => f.path === 'a.txt');
  assert.equal(changed.added, 2);
  assert.equal(changed.removed, 1);
  assert.ok(snap.files.some((f) => f.path === 'new file.txt'));
  assert.equal(await snapshotFiles(tempDir(t, 'plain-')), null, 'a folder that is not a git folder gives nothing');
});
