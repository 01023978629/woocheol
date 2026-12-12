import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanSlots, createScheduler, nextSlot, slotKey } from '../src/scheduler.js';
import { createStore, cleanSettings, cleanLoop, DEFAULT_SETTINGS } from '../src/store.js';
import { createUsage } from '../src/usage.js';
import { mondayIndex, weekStart } from '../src/util.js';
import { practiceManager, tempDir, untilEnded } from './helpers.js';

// Friday 11 December 2026, 09:05 local time.
const FRIDAY_9 = () => new Date(2026, 11, 11, 9, 5, 0);

test('days are counted from Monday', () => {
  assert.equal(mondayIndex(new Date(2026, 11, 7)), 0, 'Monday');
  assert.equal(mondayIndex(new Date(2026, 11, 11)), 4, 'Friday');
  assert.equal(mondayIndex(new Date(2026, 11, 13)), 6, 'Sunday');
  assert.equal(weekStart(new Date(2026, 11, 13, 23, 59)), '2026-12-07');
  assert.equal(weekStart(new Date(2026, 11, 14, 0, 0)), '2026-12-14');
});

test('only well-formed cells for loops that exist are kept', () => {
  const ids = new Set(['loop-a']);
  assert.deepEqual(cleanSlots({ '0-9': 'loop-a', '4-23': 'loop-a', '7-9': 'loop-a', '1-24': 'loop-a', '2-5': 'loop-gone', x: 'loop-a', '3-07': 'loop-a' }, ids), {
    '0-9': 'loop-a',
    '4-23': 'loop-a',
    '3-7': 'loop-a',
  });
  assert.deepEqual(cleanSlots(null, ids), {});
});

test('the next cell is found across the end of the week', () => {
  const slots = { [slotKey(0, 9)]: 'loop-a', [slotKey(4, 14)]: 'loop-b' };
  const sameDay = nextSlot(slots, FRIDAY_9());
  assert.equal(sameDay.loopId, 'loop-b');
  assert.equal(sameDay.hour, 14);
  const nextWeek = nextSlot(slots, new Date(2026, 11, 11, 14, 30));
  assert.equal(nextWeek.loopId, 'loop-a');
  assert.equal(nextWeek.day, 0);
  assert.equal(nextSlot({}, FRIDAY_9()), null);
});

test('a loop starts once in its hour and not again in the same hour', async (t) => {
  let clock = FRIDAY_9();
  const { manager, store } = practiceManager(t, { now: () => clock });
  const loop = manager.createLoop({ name: '아침 루프', goal: '바로 통과하는 목표', projectPath: '/x' });
  manager.setSchedule({ [slotKey(4, 9)]: loop.id });

  const first = await manager.scheduler.tick();
  assert.equal(first.started, true);
  const run = await untilEnded(manager, first.runId);
  assert.equal(run.trigger, 'schedule');
  assert.equal(run.status, 'passed');

  clock = new Date(2026, 11, 11, 9, 40);
  assert.equal(await manager.scheduler.tick(), null, 'the same hour does not start it twice');
  clock = new Date(2026, 11, 11, 10, 0);
  assert.equal(await manager.scheduler.tick(), null, 'an empty cell starts nothing');
  clock = new Date(2026, 11, 18, 9, 0);
  const nextWeek = await manager.scheduler.tick();
  assert.equal(nextWeek.started, true, 'the same cell starts again a week later');
  await untilEnded(manager, nextWeek.runId);

  assert.equal(store.getSchedule().log.length, 2);
  assert.equal(manager.state().schedule.next.loopId, loop.id);
});

test('a start the timetable could not make is written down with the reason', async (t) => {
  const clock = FRIDAY_9();
  const { manager, store } = practiceManager(t, { now: () => clock, simDelayMs: 40 });
  const loop = manager.createLoop({ goal: '느린 목표', projectPath: '/x' });
  manager.setSchedule({ [slotKey(4, 9)]: loop.id });
  const running = manager.startLoop(loop.id);

  const entry = await manager.scheduler.tick();
  assert.equal(entry.started, false);
  assert.match(entry.reason, /이미 돌아가는 중/);
  assert.equal(store.getSchedule().log[0].started, false);
  await manager.stopRun(running.id);
});

test('deleting a loop takes it out of the timetable', (t) => {
  const { manager, store } = practiceManager(t);
  const keep = manager.createLoop({ goal: '남는 루프', projectPath: '/x' });
  const gone = manager.createLoop({ goal: '지울 루프', projectPath: '/x' });
  manager.setSchedule({ '0-9': keep.id, '1-9': gone.id, '2-9': 'loop-unknown' });
  assert.deepEqual(store.getSchedule().slots, { '0-9': keep.id, '1-9': gone.id });
  manager.deleteLoop(gone.id);
  assert.deepEqual(store.getSchedule().slots, { '0-9': keep.id });
});

test('usage is counted per week and starts again on Monday', (t) => {
  let clock = new Date(2026, 11, 11, 9, 0);
  const store = createStore(tempDir(t));
  store.saveSettings({ ...store.getSettings(), weeklyTurnBudget: 20 });
  const usage = createUsage(store, () => clock);

  usage.add(3);
  usage.add();
  assert.deepEqual(usage.snapshot(), { weekStart: '2026-12-07', turns: 4, budget: 20, percent: 20 });

  clock = new Date(2026, 11, 14, 0, 1);
  assert.equal(usage.percent(), 0, 'a new week starts from zero');
  usage.add(1);
  assert.equal(usage.snapshot().weekStart, '2026-12-14');
  assert.equal(usage.snapshot().turns, 1);
});

test('settings and loops are kept within the ranges the screens offer', () => {
  const settings = cleanSettings({ t3Command: '  ', weeklyTurnBudget: 0, retries: 99, retryWaitSec: -5, turnTimeoutMin: 'x', theme: 'pink', practice: 'yes', agents: { claude: { provider: '', model: ' m ' } } });
  assert.equal(settings.t3Command, 't3');
  assert.equal(settings.weeklyTurnBudget, 4);
  assert.equal(settings.retries, 5);
  assert.equal(settings.retryWaitSec, 0);
  assert.equal(settings.turnTimeoutMin, DEFAULT_SETTINGS.turnTimeoutMin);
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.practice, false);
  assert.deepEqual(settings.agents.claude, { provider: 'claudeAgent', model: 'm' });
  assert.deepEqual(settings.agents.codex, { provider: 'codex', model: '' });

  const { loop, problems } = cleanLoop({ goal: '  목표  ', projectPath: ' /p ', maxRounds: 1, capPercent: 500, stallStop: false, needTests: 'no' });
  assert.equal(problems.length, 0);
  assert.equal(loop.goal, '목표');
  assert.equal(loop.projectPath, '/p');
  assert.equal(loop.maxRounds, 2);
  assert.equal(loop.capPercent, 100);
  assert.equal(loop.stallStop, false);
  assert.equal(loop.needTests, true);
  assert.equal(cleanLoop({}).problems.length, 2);
});

test('what is saved can be read back by a new store on the same folder', (t) => {
  const dir = tempDir(t);
  const first = createStore(dir);
  first.saveSettings({ ...first.getSettings(), theme: 'light', weeklyTurnBudget: 40 });
  first.saveLoops([{ id: 'loop-1', name: '저장된 루프' }]);
  first.saveSchedule({ slots: { '0-9': 'loop-1' }, fired: {}, log: [] });
  first.saveRun({ id: 'run-b', startedAt: '2026-12-11T02:00:00.000Z', status: 'passed' });
  first.saveRun({ id: 'run-a', startedAt: '2026-12-10T02:00:00.000Z', status: 'stopped' });

  const second = createStore(dir);
  assert.equal(second.getSettings().theme, 'light');
  assert.equal(second.getSettings().weeklyTurnBudget, 40);
  assert.equal(second.getLoops()[0].name, '저장된 루프');
  assert.deepEqual(second.getSchedule().slots, { '0-9': 'loop-1' });
  assert.deepEqual(second.listRuns().map((r) => r.id), ['run-b', 'run-a'], 'newest first');
  assert.equal(second.getRun('../settings'), null);
  second.deleteRun('run-a');
  assert.equal(second.listRuns().length, 1);
});
