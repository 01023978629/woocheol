// The weekly summary: counted from run records, with the week before for comparison.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reasonOf, scheduleWords, weekSummary } from '../src/summary.js';
import { practiceManager, untilEnded } from './helpers.js';

const NOW = new Date(2026, 11, 11, 15, 0); // Friday 11 December 2026, 15:00 local time
const AGENTS = { builder: { key: 'claude', label: 'Claude' }, reviewer: { key: 'codex', label: 'Codex' } };

let seq = 0;
function run(daysAgo, status, extra = {}) {
  seq += 1;
  const started = new Date(2026, 11, 11 - daysAgo, 10, 0);
  const rounds = [];
  const total = extra.rounds || 1;
  for (let n = 1; n <= total; n += 1) {
    const last = n === total;
    const passed = last && status === 'passed';
    rounds.push({
      n,
      builder: { state: 'done' },
      reviewer: { state: 'done', verdict: { pass: passed, testsPassed: extra.testsFail && !passed ? false : true, findings: passed || extra.testsFail ? [] : [{ text: 'x', file: null }] } },
      result: passed ? 'pass' : last && status !== 'running' && status !== 'stopped' ? null : 'back',
      carry: passed ? [] : [{ text: 'x', file: null }],
    });
  }
  return {
    id: `run-${seq}`,
    loopId: extra.loopId || 'loop-a',
    loopName: extra.loopName || '비밀번호 찾기 추가',
    practice: Boolean(extra.practice),
    status,
    stopReason: extra.stopReason || (status === 'passed' ? 'passed' : null),
    startedAt: started.toISOString(),
    maxRounds: 3,
    agents: AGENTS,
    rounds,
    error: extra.error || null,
  };
}

const LOOPS = [
  { id: 'loop-a', name: '비밀번호 찾기 추가' },
  { id: 'loop-b', name: '결제 오류 문구 정리' },
];

test('the seven days ending today are counted, with the seven before as last week', () => {
  const runs = [
    run(0, 'passed', { rounds: 2 }),
    run(1, 'passed', { rounds: 3 }),
    run(1, 'stopped', { rounds: 3, stopReason: 'max_rounds' }),
    run(3, 'error', { rounds: 1, error: { code: 'server_down', role: 'reviewer' } }),
    run(6, 'passed', { rounds: 1, loopId: 'loop-b', loopName: '결제 오류 문구 정리' }),
    run(7, 'passed', { rounds: 1 }), // last week
    run(9, 'stopped', { rounds: 2, stopReason: 'stall' }), // last week
    run(20, 'passed', { rounds: 1 }), // older than both
  ];
  const s = weekSummary({ runs, loops: LOOPS, slots: { '0-9': 'loop-a', '1-9': 'loop-a', '2-9': 'loop-a', '3-9': 'loop-a', '4-9': 'loop-a' }, now: NOW, practice: false });

  assert.equal(s.range.label, '12월 5일 토 ~ 12월 11일 금');
  assert.equal(s.before.label, '11월 28일 토 ~ 12월 4일 금');
  assert.deepEqual([s.week.runs, s.week.ended, s.week.passed, s.week.passPercent, s.week.stops], [5, 5, 3, 60, 2]);
  assert.equal(s.week.avgRounds, 2);
  assert.deepEqual(s.week.stopKinds, { limit: 1, error: 1, manual: 0, off: 0 });
  assert.equal(s.week.rounds, 10);
  assert.deepEqual([s.before.runs, s.before.passed, s.before.avgRounds], [2, 1, 1]);

  assert.deepEqual(
    s.days.map((d) => [d.label, d.rounds, d.runs]),
    [
      ['12월 5일 토', 1, 1],
      ['12월 6일 일', 0, 0],
      ['12월 7일 월', 0, 0],
      ['12월 8일 화', 1, 1],
      ['12월 9일 수', 0, 0],
      ['12월 10일 목', 6, 2],
      ['12월 11일 금', 2, 1],
    ],
  );
  assert.equal(s.days[6].today, true);

  assert.deepEqual(
    s.reasons.map((r) => [r.label, r.count]),
    [
      ['Codex 검토에서 고칠 점', 2],
      ['T3 Code와 연결 끊김', 1],
      ['최대 횟수를 다 돎', 1],
    ],
  );
  assert.deepEqual(s.reasons[0].loops, [{ name: '비밀번호 찾기 추가', count: 2 }]);

  const [a, b] = s.perLoop;
  assert.deepEqual([a.name, a.schedule, a.runs, a.passed, a.avgRounds, a.stops], ['비밀번호 찾기 추가', '월~금 09:00', 4, 2, 2.5, 2]);
  assert.deepEqual([b.name, b.schedule, b.runs, b.passed, b.avgRounds, b.stops], ['결제 오류 문구 정리', '', 1, 1, 1, 0]);
  assert.equal(a.latest.status, 'passed');
  assert.match(s.notable, /지난주 1 라운드보다 더 걸렸습니다/);
});

test('one loop can be looked at alone, and practice runs are left out unless practice mode is on', () => {
  const runs = [
    run(0, 'passed', { rounds: 1 }),
    run(0, 'passed', { rounds: 2, loopId: 'loop-b', loopName: '결제 오류 문구 정리' }),
    run(2, 'passed', { rounds: 3, practice: true }),
    run(2, 'passed', { rounds: 1, loopId: 'gone', loopName: '지운 루프' }),
  ];
  const only = weekSummary({ runs, loops: LOOPS, slots: {}, now: NOW, practice: false, loopId: 'loop-b' });
  assert.equal(only.week.runs, 1);
  assert.equal(only.perLoop.length, 1);
  assert.equal(only.leftOut, 1);

  const all = weekSummary({ runs, loops: LOOPS, slots: {}, now: NOW, practice: false });
  assert.equal(all.week.runs, 3);
  assert.deepEqual(all.perLoop.map((row) => [row.name, row.exists]), [
    ['비밀번호 찾기 추가', true],
    ['결제 오류 문구 정리', true],
    ['지운 루프', false],
  ]);
  assert.equal(all.notable, '끝난 실행이 모두 통과했습니다.');

  const practice = weekSummary({ runs, loops: LOOPS, slots: {}, now: NOW, practice: true });
  assert.equal(practice.week.runs, 4);
  assert.equal(practice.leftOut, 0);
});

test('an empty week is all zeros, not an error', () => {
  const s = weekSummary({ runs: [], loops: [], slots: {}, now: NOW, practice: false });
  assert.deepEqual([s.week.runs, s.week.passPercent, s.week.avgRounds, s.week.rounds], [0, null, null, 0]);
  assert.equal(s.reasons.length, 0);
  assert.equal(s.perLoop.length, 0);
  assert.equal(s.notable, '최근 7일 동안 돌린 루프가 없습니다.');
});

test('each run gives one reason, read from how it ended', () => {
  assert.equal(reasonOf(run(0, 'passed', { rounds: 1 })), null);
  assert.equal(reasonOf(run(0, 'passed', { rounds: 2 })), 'Codex 검토에서 고칠 점');
  assert.equal(reasonOf(run(0, 'passed', { rounds: 2, testsFail: true })), '테스트 실패');
  assert.equal(reasonOf(run(0, 'stopped', { stopReason: 'stall' })), '고칠 점이 줄지 않음');
  assert.equal(reasonOf(run(0, 'stopped', { stopReason: 'usage_cap' })), '사용량 상한에 닿음');
  assert.equal(reasonOf(run(0, 'stopped', { stopReason: 'manual' })), '직접 멈춤');
  assert.equal(reasonOf(run(0, 'interrupted')), '프로그램이 꺼짐');
  assert.equal(reasonOf(run(0, 'error', { error: { code: 'usage_limit', role: 'builder' } })), '에이전트 사용 한도');
  assert.equal(reasonOf(run(0, 'error', { error: { code: 'run_failed', role: 'builder' } })), 'Claude에서 오류');
  assert.equal(reasonOf(run(0, 'error', { error: { code: 'internal', role: null } })), '프로그램 오류');
});

test('booked hours are put in a few words', () => {
  const slots = { '0-9': 'a', '1-9': 'a', '2-9': 'a', '3-9': 'a', '4-9': 'a', '5-20': 'a', '1-14': 'b', '3-14': 'b' };
  assert.equal(scheduleWords(slots, 'a'), '월~금 09:00 외 1번');
  assert.equal(scheduleWords(slots, 'b'), '화·목 14:00');
  assert.equal(scheduleWords(slots, 'c'), '');
  const daily = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [`${day}-7`, 'd']));
  assert.equal(scheduleWords(daily, 'd'), '매일 07:00');
});

test('the manager gives the summary from its own records', async (t) => {
  const { manager } = practiceManager(t);
  const loop = manager.createLoop({ goal: '정체 되는 목표', projectPath: '/practice/app' });
  await untilEnded(manager, manager.startLoop(loop.id).id);
  const other = manager.createLoop({ goal: '바로 통과하는 목표', projectPath: '/practice/app' });
  await untilEnded(manager, manager.startLoop(other.id).id);

  const s = manager.summary();
  assert.equal(s.week.runs, 2);
  assert.equal(s.week.passed, 1);
  assert.deepEqual(s.week.stopKinds, { limit: 1, error: 0, manual: 0, off: 0 });
  assert.deepEqual(s.reasons.map((r) => r.label), ['고칠 점이 줄지 않음']);
  assert.equal(s.days[6].runs, 2);
  assert.equal(manager.summary(other.id).week.runs, 1);
  assert.equal(manager.summary('no-such-loop').week.runs, 2, 'an unknown loop falls back to all loops');
});
