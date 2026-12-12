// Alerts: which events raise one, what they say, and how quiet hours hold them back.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ALERTS, cleanAlerts, inQuiet, quietEnd } from '../src/alerts.js';
import { slotKey } from '../src/scheduler.js';
import { cleanSettings, createStore } from '../src/store.js';
import { createManager } from '../src/manager.js';
import { createSimDriver } from '../src/sim.js';
import { FAST, practiceManager, tempDir, untilEnded } from './helpers.js';

// Friday 11 December 2026, 14:05 local time: outside the default quiet hours.
const AFTERNOON = () => new Date(2026, 11, 11, 14, 5, 0);
const every = { passed: true, stopped: true, error: true, needsInput: true, scheduleStart: true, roundBack: true };
const kinds = (manager) => manager.state().alerts.items.map((a) => a.kind).reverse();

test('alert settings are cleaned to what the screen offers', () => {
  assert.deepEqual(cleanAlerts(null), DEFAULT_ALERTS);
  const cleaned = cleanAlerts({ events: { passed: false, roundBack: 'yes', made_up: true }, desktop: true, quiet: { on: false, start: 30, end: 6.5 } });
  assert.deepEqual(cleaned.events, { ...DEFAULT_ALERTS.events, passed: false });
  assert.equal(cleaned.desktop, true);
  assert.deepEqual(cleaned.quiet, { on: false, start: 23, end: 8 });
  // A part that is left out keeps what was saved before.
  const kept = cleanSettings({ alerts: { quiet: { end: 7 } } }, cleanSettings({ alerts: { events: { roundBack: true }, desktop: true } }));
  assert.equal(kept.alerts.events.roundBack, true);
  assert.equal(kept.alerts.desktop, true);
  assert.deepEqual(kept.alerts.quiet, { on: true, start: 23, end: 7 });
});

test('quiet hours can run past midnight, and end at the next end hour', () => {
  const night = { on: true, start: 23, end: 8 };
  assert.equal(inQuiet(new Date(2026, 11, 11, 23, 0), night), true);
  assert.equal(inQuiet(new Date(2026, 11, 12, 7, 59), night), true);
  assert.equal(inQuiet(new Date(2026, 11, 12, 8, 0), night), false);
  assert.equal(inQuiet(new Date(2026, 11, 11, 22, 59), night), false);
  assert.equal(quietEnd(new Date(2026, 11, 11, 23, 30), night).getTime(), new Date(2026, 11, 12, 8, 0).getTime());
  assert.equal(quietEnd(new Date(2026, 11, 12, 2, 0), night).getTime(), new Date(2026, 11, 12, 8, 0).getTime());

  const lunch = { on: true, start: 12, end: 13 };
  assert.equal(inQuiet(new Date(2026, 11, 11, 12, 30), lunch), true);
  assert.equal(inQuiet(new Date(2026, 11, 11, 13, 0), lunch), false);
  assert.equal(inQuiet(new Date(2026, 11, 11, 12, 30), { ...lunch, on: false }), false);
  assert.equal(inQuiet(new Date(2026, 11, 11, 12, 30), { on: true, start: 9, end: 9 }), false, 'the same start and end hour means no quiet time');
});

test('out of the box a loop that goes back twice and passes raises one alert, for the pass', async (t) => {
  const { manager } = practiceManager(t, { now: AFTERNOON });
  const loop = manager.createLoop({ name: '가입 양식', goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/x' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.status, 'passed');

  const { items, unread, held } = manager.state().alerts;
  assert.equal(items.length, 1);
  assert.equal(unread, 1);
  assert.equal(held, 0);
  assert.equal(items[0].kind, 'passed');
  assert.equal(items[0].title, '가입 양식 · 통과');
  assert.equal(items[0].text, '라운드 3에서 통과했습니다. 확인만 하면 됩니다.');
  assert.equal(items[0].runId, run.id);
  assert.equal(items[0].loopId, loop.id);

  assert.equal(manager.alertsSeen().unread, 0);
  assert.equal(manager.state().alerts.items.length, 1, 'seen alerts stay in the list');
});

test('with every event on, each round that goes back is told when the next one starts', async (t) => {
  const { manager } = practiceManager(t, { now: AFTERNOON, settings: { alerts: { events: every } } });
  const loop = manager.createLoop({ name: '가입 양식', goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/x' });
  await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.deepEqual(kinds(manager), ['roundBack', 'roundBack', 'passed']);
  const first = manager.state().alerts.items[2];
  assert.equal(first.title, '가입 양식 · 라운드 1 되돌아감');
  assert.equal(first.text, '고칠 점 2건이 있어 1번에게 되돌아갔습니다. 지금 라운드 2입니다.');
});

test('a stop by a stop rule is told once, as the stop, and a stop by hand is not told', async (t) => {
  const { manager } = practiceManager(t, { now: AFTERNOON, settings: { alerts: { events: every } }, simDelayMs: 30 });
  const stuck = manager.createLoop({ name: '검색 화면', goal: '정체된 검색 화면 고치기', projectPath: '/x' });
  const run = await untilEnded(manager, manager.startLoop(stuck.id).id);
  assert.equal(run.stopReason, 'stall');
  // Round 1 went back and round 2 started; round 2 then stopped the run, which is told as the stop alone.
  assert.deepEqual(kinds(manager), ['roundBack', 'stopped']);
  assert.equal(manager.state().alerts.items[0].title, '검색 화면 · 멈춤');
  assert.equal(manager.state().alerts.items[0].text, '고칠 점이 줄지 않아 라운드 2에서 멈췄습니다.');

  manager.clearAlerts();
  const byHand = manager.createLoop({ name: '손으로 멈춤', goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/y' });
  const started = manager.startLoop(byHand.id);
  const stopped = await manager.stopRun(started.id);
  assert.equal(stopped.stopReason, 'manual');
  assert.deepEqual(kinds(manager), []);
});

test('an error stop and a wait for an answer each raise an alert', async (t) => {
  const { manager } = practiceManager(t, { now: AFTERNOON, settings: { retries: 0 } });
  const failing = manager.createLoop({ name: '오류 연습', goal: '오류가 나는 경우 보기', projectPath: '/x' });
  const run = await untilEnded(manager, manager.startLoop(failing.id).id);
  assert.equal(run.status, 'error');
  const [alert] = manager.state().alerts.items;
  assert.equal(alert.kind, 'error');
  assert.equal(alert.title, '오류 연습 · 오류로 멈춤');
  assert.match(alert.text, /^라운드 2에서 멈췄습니다\. 이유: Claude에서 오류\. 이어서 돌릴 수 있습니다\.$/);
  assert.ok(!alert.text.includes('연습용 오류입니다'), 'the words of the failure itself are not copied into the alert');

  manager.clearAlerts();
  const asking = manager.createLoop({ name: '입력 연습', goal: '입력이 필요한 경우 보기', projectPath: '/y' });
  await untilEnded(manager, manager.startLoop(asking.id).id);
  const waited = manager.state().alerts.items.find((a) => a.kind === 'needsInput');
  assert.ok(waited, 'the wait for an answer was told');
  assert.equal(waited.title, '입력 연습 · 답을 기다림');
  assert.equal(waited.text, '1번 Claude 스레드가 답을 기다립니다. T3 Code에서 답해 주세요.');
});

test('an event that is switched off raises nothing', async (t) => {
  const none = Object.fromEntries(Object.keys(every).map((kind) => [kind, false]));
  const { manager } = practiceManager(t, { now: AFTERNOON, settings: { alerts: { events: none } } });
  const loop = manager.createLoop({ goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/x' });
  await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.deepEqual(manager.state().alerts.items, []);

  // The made-up alert of the 시험 button is shown whatever the switches say.
  const made = manager.testAlert();
  assert.equal(made.kind, 'test');
  assert.equal(manager.state().alerts.items.length, 1);
});

test('during quiet hours alerts are held and come out together when the quiet hours end', async (t) => {
  let clock = new Date(2026, 11, 11, 23, 30, 0);
  const { manager } = practiceManager(t, { now: () => clock });
  const loop = manager.createLoop({ name: '밤 루프', goal: '바로 통과하는 목표', projectPath: '/x' });
  const run = await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(run.status, 'passed', 'the loop itself runs as usual');

  let alerts = manager.state().alerts;
  assert.deepEqual(alerts.items, []);
  assert.equal(alerts.unread, 0);
  assert.equal(alerts.held, 1);
  assert.equal(new Date(alerts.nextRelease).getTime(), new Date(2026, 11, 12, 8, 0).getTime());

  let told = 0;
  manager.events.on('change', () => {
    told += 1;
  });
  clock = new Date(2026, 11, 12, 7, 59, 0);
  await manager.scheduler.tick();
  assert.equal(told, 0, 'nothing is due yet');
  clock = new Date(2026, 11, 12, 8, 0, 20);
  await manager.scheduler.tick();
  assert.equal(told, 1, 'the screens are told when the held alert comes due');
  await manager.scheduler.tick();
  assert.equal(told, 1, 'and only once');

  alerts = manager.state().alerts;
  assert.equal(alerts.items.length, 1);
  assert.equal(alerts.items[0].title, '밤 루프 · 통과');
  assert.equal(alerts.unread, 1);
  assert.equal(alerts.held, 0);
  assert.equal(alerts.nextRelease, null);
});

test('clearing removes what was shown and keeps what quiet hours still hold', async (t) => {
  let clock = AFTERNOON();
  const { manager } = practiceManager(t, { now: () => clock });
  const loop = manager.createLoop({ goal: '바로 통과하는 목표', projectPath: '/x' });
  await untilEnded(manager, manager.startLoop(loop.id).id);
  clock = new Date(2026, 11, 11, 23, 10, 0);
  await untilEnded(manager, manager.startLoop(loop.id).id);
  assert.equal(manager.state().alerts.items.length, 1);
  assert.equal(manager.state().alerts.held, 1);

  const after = manager.clearAlerts();
  assert.deepEqual(after.items, []);
  assert.equal(after.held, 1);
});

test('a loop that starts on schedule is told, and so is one that could not start', async (t) => {
  let clock = new Date(2026, 11, 11, 9, 5, 0);
  const { manager } = practiceManager(t, { now: () => clock, settings: { alerts: { events: { passed: false } } } });
  const loop = manager.createLoop({ name: '아침 루프', goal: '바로 통과하는 목표', projectPath: '/x' });
  manager.setSchedule({ [slotKey(4, 9)]: loop.id, [slotKey(4, 10)]: loop.id });

  const first = await manager.scheduler.tick();
  await untilEnded(manager, first.runId);
  let [alert] = manager.state().alerts.items;
  assert.equal(alert.kind, 'scheduleStart');
  assert.equal(alert.title, '아침 루프 · 예약 시작');
  assert.equal(alert.runId, first.runId);

  // An hour later the week's budget is used up, so the loop cannot start.
  manager.clearAlerts();
  manager.saveSettings({ weeklyTurnBudget: 4 });
  for (let i = 0; i < 4; i += 1) manager.usage.add(1);
  clock = new Date(2026, 11, 11, 10, 0, 30);
  const second = await manager.scheduler.tick();
  assert.equal(second.started, false);
  [alert] = manager.state().alerts.items;
  assert.equal(alert.kind, 'error');
  assert.equal(alert.title, '아침 루프 · 예약 시작 못 함');
  assert.match(alert.text, /^예약한 시간에 시작하지 못했습니다\. 이번 주 사용량이 /);
});

test('a run cut short because the program was closed is told when the program starts again', async (t) => {
  const dir = tempDir(t);
  const store = createStore(dir);
  store.saveSettings({ ...store.getSettings(), practice: true });
  const first = createManager({ store, now: AFTERNOON, timing: FAST, drivers: { sim: createSimDriver({ delayMs: 2 }) } });
  const loop = first.createLoop({ name: '끊긴 루프', goal: '바로 통과하는 목표', projectPath: '/x' });
  const run = await untilEnded(first, first.startLoop(loop.id).id);
  await first.close();
  first.clearAlerts();
  // Put the record back to how a crash would have left it.
  store.saveRun({ ...run, status: 'running', stopReason: null, endedAt: null });

  const second = createManager({ store: createStore(dir), now: AFTERNOON, timing: FAST });
  t.after(() => second.close());
  second.init();
  const [alert] = second.state().alerts.items;
  assert.equal(alert.kind, 'error');
  assert.equal(alert.title, '끊긴 루프 · 꺼져서 멈춤');
  assert.equal(alert.text, '프로그램이 꺼져 멈췄습니다. 이어서 돌릴 수 있습니다.');
});
