// The weekly summary: what the last seven days of runs came to, next to the seven days before.
// Everything is counted from the saved run records; nothing here calls an agent.

import { DAY_NAMES } from './scheduler.js';
import { ymd } from './util.js';

const SUN_FIRST = ['일', '월', '화', '수', '목', '금', '토'];
const ENDED = new Set(['passed', 'stopped', 'error', 'interrupted']);
const LIMITS = new Set(['max_rounds', 'stall', 'usage_cap']);

const dayStart = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const dayLabel = (date) => `${date.getMonth() + 1}월 ${date.getDate()}일 ${SUN_FIRST[date.getDay()]}`;
const round1 = (n) => Math.round(n * 10) / 10;

/** Why a run went back to 1번 or stopped, in a few words. Null when it passed in its first round. */
export function reasonOf(run) {
  if (run.status === 'error') {
    const code = run.error?.code;
    if (code === 'server_down' || code === 'server_unreachable') return 'T3 Code와 연결 끊김';
    if (code === 'usage_limit') return '에이전트 사용 한도';
    if (code === 'timeout' || code === 'input_timeout') return '시간 안에 끝나지 않음';
    if (code === 'bad_verdict') return '판정을 읽지 못함';
    const who = run.error?.role ? run.agents?.[run.error.role]?.label : null;
    return who ? `${who}에서 오류` : '프로그램 오류';
  }
  if (run.status === 'interrupted') return '프로그램이 꺼짐';
  if (run.status === 'stopped') {
    if (run.stopReason === 'usage_cap') return '사용량 상한에 닿음';
    if (run.stopReason === 'stall') return '고칠 점이 줄지 않음';
    if (run.stopReason === 'max_rounds') return '최대 횟수를 다 돎';
    return '직접 멈춤';
  }
  const back = run.rounds.find((round) => round.result === 'back');
  if (!back) return null;
  const verdict = back.reviewer?.verdict;
  // Only the tests stood in the way: the review itself found nothing to fix.
  if (verdict && verdict.testsPassed === false && verdict.findings.length === 0) return '테스트 실패';
  return `${run.agents?.reviewer?.label || '2번'} 검토에서 고칠 점`;
}

function totals(runs) {
  const ended = runs.filter((run) => ENDED.has(run.status));
  const passed = runs.filter((run) => run.status === 'passed');
  const stopped = runs.filter((run) => ENDED.has(run.status) && run.status !== 'passed');
  const passRounds = passed.reduce((sum, run) => sum + run.rounds.length, 0);
  return {
    runs: runs.length,
    ended: ended.length,
    passed: passed.length,
    passPercent: ended.length ? Math.round((passed.length / ended.length) * 100) : null,
    avgRounds: passed.length ? round1(passRounds / passed.length) : null,
    stops: stopped.length,
    stopKinds: {
      limit: stopped.filter((run) => run.status === 'stopped' && LIMITS.has(run.stopReason)).length,
      error: stopped.filter((run) => run.status === 'error').length,
      manual: stopped.filter((run) => run.status === 'stopped' && !LIMITS.has(run.stopReason)).length,
      off: stopped.filter((run) => run.status === 'interrupted').length,
    },
    rounds: runs.reduce((sum, run) => sum + run.rounds.length, 0),
  };
}

/** The hours a loop is booked for, in a few words: "월~금 09:00", "화·목 14:00 외 2번". */
export function scheduleWords(slots, loopId) {
  const byHour = new Map();
  for (const [key, id] of Object.entries(slots || {})) {
    if (id !== loopId) continue;
    const [day, hour] = key.split('-').map(Number);
    if (!byHour.has(hour)) byHour.set(hour, []);
    byHour.get(hour).push(day);
  }
  if (byHour.size === 0) return '';
  const groups = [...byHour.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  const [hour, days] = groups[0];
  days.sort((a, b) => a - b);
  const straight = days.length > 2 && days.every((day, i) => i === 0 || day === days[i - 1] + 1);
  const dayText = days.length === 7 ? '매일' : straight ? `${DAY_NAMES[days[0]]}~${DAY_NAMES[days[days.length - 1]]}` : days.map((day) => DAY_NAMES[day]).join('·');
  const rest = [...byHour.values()].reduce((sum, list) => sum + list.length, 0) - days.length;
  return `${dayText} ${String(hour).padStart(2, '0')}:00${rest > 0 ? ` 외 ${rest}번` : ''}`;
}

function notable(week, before, perLoop) {
  if (week.runs === 0) return '최근 7일 동안 돌린 루프가 없습니다.';
  const stuck = perLoop
    .map((row) => ({ name: row.name, count: row.limitStops }))
    .filter((row) => row.count >= 2)
    .sort((a, b) => b.count - a.count)[0];
  if (stuck) return `'${stuck.name}' 루프가 통과하지 못하고 ${stuck.count}번 멈췄습니다. 목표를 더 작게 나누면 통과하기 쉬워집니다.`;
  if (week.stopKinds.error >= 2) return `오류로 ${week.stopKinds.error}번 멈췄습니다. 연결 설정에서 T3 Code와 두 에이전트를 확인해 보세요.`;
  if (week.avgRounds !== null && before.avgRounds !== null && week.avgRounds > before.avgRounds) {
    return `통과까지 평균 ${week.avgRounds} 라운드로, 지난주 ${before.avgRounds} 라운드보다 더 걸렸습니다.`;
  }
  if (week.ended > 0 && week.passed === week.ended) return '끝난 실행이 모두 통과했습니다.';
  if (week.passed === 0 && week.ended > 0) return '이번 7일에는 통과한 실행이 없습니다. 멈춘 이유를 먼저 살펴보세요.';
  return '눈에 띄게 달라진 점은 없습니다.';
}

/**
 * The summary for the seven days ending today (local time), with the seven days before as "지난주".
 * `loopId` narrows it to one loop. Practice runs are counted only while practice mode is on.
 */
export function weekSummary({ runs, loops, slots, now, practice, loopId = null }) {
  const today = dayStart(now);
  const from = addDays(today, -6);
  const until = addDays(today, 1);
  const beforeFrom = addDays(from, -7);
  const at = (run) => new Date(run.startedAt);
  const inRange = (run, a, b) => at(run) >= a && at(run) < b;

  const counted = runs.filter((run) => practice || !run.practice);
  const leftOut = runs.filter((run) => !practice && run.practice && inRange(run, from, until)).length;
  const mine = counted.filter((run) => !loopId || run.loopId === loopId);
  const thisWeek = mine.filter((run) => inRange(run, from, until));
  const lastWeek = mine.filter((run) => inRange(run, beforeFrom, from));
  const week = totals(thisWeek);
  const before = totals(lastWeek);

  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const day = addDays(from, i);
    const next = addDays(day, 1);
    const ofDay = thisWeek.filter((run) => inRange(run, day, next));
    days.push({
      date: ymd(day),
      label: dayLabel(day),
      weekday: SUN_FIRST[day.getDay()],
      dayOfMonth: day.getDate(),
      today: i === 6,
      rounds: ofDay.reduce((sum, run) => sum + run.rounds.length, 0),
      runs: ofDay.length,
    });
  }

  const reasons = new Map();
  for (const run of thisWeek) {
    const label = reasonOf(run);
    if (!label) continue;
    if (!reasons.has(label)) reasons.set(label, { label, count: 0, loops: new Map() });
    const entry = reasons.get(label);
    entry.count += 1;
    entry.loops.set(run.loopName, (entry.loops.get(run.loopName) || 0) + 1);
  }
  const reasonList = [...reasons.values()]
    .map((entry) => ({ label: entry.label, count: entry.count, loops: [...entry.loops.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count) }))
    .sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));

  // One row per loop that still exists, then one per loop that was deleted but ran this week.
  const known = new Map(loops.map((loop) => [loop.id, loop.name]));
  for (const run of counted.filter((r) => inRange(r, from, until))) if (!known.has(run.loopId)) known.set(run.loopId, run.loopName);
  const weekAll = counted.filter((run) => inRange(run, from, until));
  const perLoop = [...known.entries()]
    .filter(([id]) => !loopId || id === loopId)
    .map(([id, name]) => {
      const ofLoop = weekAll.filter((run) => run.loopId === id);
      const sum = totals(ofLoop);
      const latest = counted.filter((run) => run.loopId === id).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];
      return {
        id,
        name,
        exists: loops.some((loop) => loop.id === id),
        schedule: scheduleWords(slots, id),
        runs: sum.runs,
        passed: sum.passed,
        avgRounds: sum.avgRounds,
        stops: sum.stops,
        limitStops: sum.stopKinds.limit,
        latest: latest
          ? { id: latest.id, status: latest.status, stopReason: latest.stopReason, round: latest.rounds.length, maxRounds: latest.maxRounds, startedAt: latest.startedAt }
          : null,
      };
    });

  return {
    loopId,
    range: { from: ymd(from), to: ymd(today), label: `${dayLabel(from)} ~ ${dayLabel(today)}` },
    before: { label: `${dayLabel(beforeFrom)} ~ ${dayLabel(addDays(from, -1))}`, ...before },
    week,
    days,
    reasons: reasonList,
    notable: notable(week, before, perLoop),
    perLoop,
    leftOut,
  };
}
