// The screens, run for real in jsdom against a practice-mode server: the page script is the one the browser gets.
// jsdom is not a dependency of this program. The test runs only when LOOP_AI_JSDOM names a folder that has it
// installed (for example: mkdir /tmp/jsdom && cd /tmp/jsdom && npm install jsdom), and is skipped otherwise.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server.js';
import { practiceManager, until, untilEnded } from './helpers.js';

let JSDOM = null;
let VirtualConsole = null;
if (process.env.LOOP_AI_JSDOM) {
  try {
    ({ JSDOM, VirtualConsole } = createRequire(join(process.env.LOOP_AI_JSDOM, 'package.json'))('jsdom'));
  } catch {
    // not installed there: the tests below are skipped
  }
}
const skip = JSDOM ? false : 'jsdom is not installed (set LOOP_AI_JSDOM to a folder that has it)';

async function open(t, extra) {
  const { manager, store } = practiceManager(t, extra);
  const app = createApp({ manager });
  const port = await app.listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${port}`;

  const page = await (await fetch(`${base}/`)).text();
  const script = await (await fetch(`${base}/app.js`)).text();
  const problems = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => problems.push(String(error.message || error)));
  virtualConsole.on('error', (...args) => problems.push(args.map(String).join(' ')));

  // The font link is left out so the test asks nothing of the internet; the page script is run as served.
  const dom = new JSDOM(page.replace(/<link[^>]*fonts[^>]*>/g, ''), { url: `${base}/`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  const { window } = dom;
  window.fetch = (...args) => fetch(...args);
  window.scrollTo = () => {};
  window.addEventListener('error', (event) => problems.push(event.message));
  t.after(() => window.close());
  window.eval(script);

  const doc = window.document;
  const text = () => doc.getElementById('app').textContent.replace(/\s+/g, ' ');
  const see = (words, ms = 8000) => until(() => text().includes(words), ms).catch(() => assert.fail(`"${words}" did not show. The page says: ${text().slice(0, 600)}`));
  const button = (label) => [...doc.querySelectorAll('button, a')].find((el) => el.textContent.replace(/\s+/g, ' ').trim() === label);
  const click = (label) => {
    const el = button(label);
    assert.ok(el, `there is a "${label}" to press`);
    assert.ok(!el.disabled, `"${label}" can be pressed`);
    el.click();
  };
  const type = (selector, value) => {
    const el = doc.querySelector(selector);
    assert.ok(el, `${selector} is on the page`);
    el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const go = (hash) => {
    window.location.hash = hash;
  };
  return { manager, store, window, doc, text, see, click, button, type, go, problems, base };
}

test('from an empty start: make a loop from a sample goal, watch it pass, and read it back', { skip }, async (t) => {
  const ui = await open(t);
  await ui.see('아직 루프가 없습니다');
  await ui.see('시작 전 확인');
  assert.equal(ui.doc.title, '루프 실행 · 루프 AI');

  ui.click('버그 하나 고치기');
  await ui.see('이렇게 돌아갑니다');
  assert.equal(ui.doc.querySelector('#nl-goal').value, '버그 하나 고치기');
  assert.ok(ui.button('루프 만들기').disabled, 'a loop needs a folder before it can be made');

  ui.type('#nl-path', '/practice/app');
  await until(() => !ui.button('루프 만들기').disabled);
  ui.click('1번과 2번 바꾸기');
  await ui.see('Codex가 만들고 Claude가 검토합니다.');
  ui.click('1번과 2번 바꾸기');
  await ui.see('Claude가 만들고 Codex가 검토합니다.');
  ui.click('루프 만들기');

  // The practice story for a plain goal: findings in rounds 1 and 2, a pass in round 3.
  await ui.see('라운드 3에서 통과');
  await ui.see('1 · CLAUDE가 만든 것');
  await ui.see('2 · CODEX가 검토한 것');
  await ui.see('커밋과 PR은 하지 않았으니');
  assert.equal(ui.doc.querySelectorAll('.round-btn').length, 3);

  ui.click('라운드 1 되돌림');
  await ui.see('고칠 점 2건');
  assert.equal(ui.doc.querySelectorAll('.finding').length, 2);

  ui.go('#/history');
  await ui.see('최근 1번 · 통과 1번');
  ui.click('자세히 보기');
  await ui.see('이 실행');
  await ui.see('에이전트 호출');

  assert.deepEqual(ui.problems, []);
  assert.equal(ui.doc.querySelectorAll('[style]').length, 0, 'nothing on the page carries an inline style, which the server forbids');
});

test('what an agent or a person wrote is shown as text, never run as markup', { skip }, async (t) => {
  const ui = await open(t);
  const nasty = '<img src=x onerror="window.hit=1"> <b>굵게</b> 정체';
  const loop = ui.manager.createLoop({ goal: nasty, projectPath: '/practice/app' });
  ui.manager.startLoop(loop.id);
  ui.go(`#/run/${loop.id}`);
  await ui.see('고칠 점이 줄지 않아 멈췄습니다');
  await ui.see('<img src=x');
  assert.equal(ui.doc.querySelectorAll('#app img').length, 0);
  assert.equal(ui.doc.querySelectorAll('#app b').length > 0, true);
  assert.equal([...ui.doc.querySelectorAll('#app b')].some((el) => el.textContent === '굵게'), false);
  assert.equal(ui.window.hit, undefined);
  assert.deepEqual(ui.problems, []);
});

test('a loop that is running can be paused, carried on and stopped from the page', { skip }, async (t) => {
  const ui = await open(t, { simDelayMs: 400 });
  const loop = ui.manager.createLoop({ goal: '천천히 도는 목표', projectPath: '/practice/app' });
  ui.go(`#/run/${loop.id}`);
  await ui.see('아직 돌리지 않음');
  ui.click('시작');
  await ui.see('돌아가는 중');
  assert.ok(ui.doc.querySelector('#goal').disabled, 'the goal cannot be changed while the loop runs');

  ui.click('일시정지');
  await ui.see('이어서 하기');
  ui.click('이어서 하기');
  await ui.see('일시정지');
  ui.click('멈추기');
  await ui.see('직접 멈췄습니다');
  ui.click('이어서 돌리기');
  await ui.see('라운드 3에서 통과', 15000);
  assert.deepEqual(ui.problems, []);
});

test('the weekly timetable takes a loop by cell and by day, and clears', { skip }, async (t) => {
  const ui = await open(t);
  const first = ui.manager.createLoop({ goal: '첫째 루프', projectPath: '/practice/app' });
  ui.manager.createLoop({ goal: '둘째 루프', projectPath: '/practice/app' });
  ui.go('#/schedule');
  await ui.see('주 0회 예약됨');
  assert.equal(ui.doc.querySelectorAll('.cell').length, 7 * 24);

  ui.doc.querySelector('[data-act="cell"][data-arg="2-14"]').click();
  await ui.see('주 1회 예약됨');
  assert.deepEqual(ui.manager.state().schedule.slots, { '2-14': first.id });
  assert.equal(ui.doc.querySelector('[data-arg="2-14"]').textContent, 'A');

  ui.click('고른 요일에 넣기');
  await ui.see('주 6회 예약됨');
  assert.equal(Object.keys(ui.manager.state().schedule.slots).filter((key) => key.endsWith('-9')).length, 5);

  ui.doc.querySelector('[data-act="cell"][data-arg="2-14"]').click();
  await ui.see('주 5회 예약됨');

  ui.click('모두 지우기');
  ui.click('모두 지우기 확인');
  await ui.see('주 0회 예약됨');
  assert.deepEqual(ui.manager.state().schedule.slots, {});
  assert.deepEqual(ui.problems, []);
});

test('connection settings are saved only on 저장, and a loop setting saves as it is pressed', { skip }, async (t) => {
  const ui = await open(t);
  ui.go('#/connect');
  await ui.see('모두 저장되어 있습니다.');
  ui.type('#cn-claude-model', 'model-a');
  ui.type('#cn-budget', '40');
  await ui.see('저장하지 않은 바뀐 내용이 있습니다.');
  assert.equal(ui.store.getSettings().agents.claude.model, '');
  ui.doc.querySelector('.head [data-act="saveSettings"]').click();
  await ui.see('모두 저장되어 있습니다.');
  assert.equal(ui.store.getSettings().agents.claude.model, 'model-a');
  assert.equal(ui.store.getSettings().weeklyTurnBudget, 40);

  ui.click('모두 다시 확인');
  await ui.see('연습 모드라 T3 Code를 부르지 않습니다.');

  const loop = ui.manager.createLoop({ goal: '설정을 바꿔 볼 루프', projectPath: '/practice/app' });
  ui.go(`#/run/${loop.id}`);
  await ui.see('루프 설정');
  ui.doc.querySelector('[data-act="loopStep"][data-arg$=":maxRounds:1"]').click();
  await until(() => ui.manager.state().loops[0].maxRounds === 4);
  await ui.see('4번을 다 돌거나');

  const dark = ui.doc.documentElement.getAttribute('data-theme');
  ui.doc.querySelector('[data-act="theme"]').click();
  await until(() => ui.store.getSettings().theme !== dark);
  assert.equal(ui.doc.documentElement.getAttribute('data-theme'), dark === 'dark' ? 'light' : 'dark');
  assert.deepEqual(ui.problems, []);
});

test('the changes of each round can be opened from the run screen and read side by side', { skip }, async (t) => {
  const ui = await open(t);
  const loop = ui.manager.createLoop({ goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/practice/app' });
  const started = ui.manager.startLoop(loop.id);
  ui.go(`#/run/${loop.id}`);
  await ui.see('라운드 3에서 통과');

  // Round 3 is shown first: one file, one line changed.
  assert.equal(ui.doc.querySelectorAll('a.file-row').length, 1);
  ui.click('변경 내용 보기');
  await ui.see('바뀐 파일 1개 · +1 −1');
  assert.equal(ui.doc.title, '변경 내용 보기 · 루프 AI');
  await ui.see('2 · CODEX가 라운드 2에서 적은 고칠 점');
  await ui.see('1 · CLAUDE가 라운드 3에서 고친 방법');
  await ui.see('연습 모드라 보기로 꾸민 변경 내용입니다.');
  await ui.see('지운 줄 1개 · − 표시');
  await ui.see('더한 줄 1개 · + 표시');
  const marked = [...ui.doc.querySelectorAll('.diff .code.del, .diff .code.add')].map((el) => el.textContent);
  assert.deepEqual(marked, ["  empty: '이름을 입력해 주세오.',", "  empty: '이름을 입력해 주세요.',"]);
  assert.deepEqual([...ui.doc.querySelectorAll('.diff .sign')].map((el) => el.textContent).filter(Boolean), ['−', '+']);

  // Another round, then another file of that round.
  ui.click('라운드 2 파일 2개');
  await ui.see('바뀐 파일 2개 · +18 −2');
  await ui.see('2 · CODEX가 라운드 1에서 적은 고칠 점');
  assert.equal(ui.doc.querySelectorAll('.tab').length, 2);
  assert.equal(ui.doc.querySelector('.tab[aria-current="true"]').textContent.replace(/\s+/g, ' ').trim(), 'src/form.js +6 −2');
  ui.click('test/form.test.js +12 −0');
  await ui.see('새 파일 · +12 −0');
  await ui.see('지운 줄 없음');
  assert.equal(ui.doc.querySelectorAll('.diff .code.none').length, 12, 'the side without a line is left empty');

  ui.click('라운드 1 파일 2개');
  await ui.see('1 · CLAUDE가 라운드 1에서 만든 내용');
  await ui.see('가입 양식에 이름 확인을 넣어 줘');

  ui.click('루프 실행으로');
  await ui.see('루프 설정');

  // A round that does not exist, and a run that does not exist, say so instead of breaking.
  ui.go(`#/changes/${started.id}/9`);
  await ui.see('그 라운드를 찾지 못했습니다.');
  ui.go('#/changes/run-none/1');
  await ui.see('실행 기록을 찾지 못했습니다.');
  assert.deepEqual(ui.problems, []);
  assert.equal(ui.doc.querySelectorAll('[style]').length, 0);
});

test('the weekly summary counts the last seven days and draws them as a chart and as a table', { skip }, async (t) => {
  const ui = await open(t);
  const a = ui.manager.createLoop({ goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/practice/app' });
  const b = ui.manager.createLoop({ goal: '정체된 검색 화면 고치기', projectPath: '/practice/app' });
  await untilEnded(ui.manager, ui.manager.startLoop(a.id).id);
  await untilEnded(ui.manager, ui.manager.startLoop(b.id).id);

  ui.go('#/history');
  await ui.see('최근 2번 · 통과 1번');
  ui.click('주간 요약');
  await ui.see('요일별 라운드');
  assert.equal(ui.doc.title, '주간 요약 · 루프 AI');

  // The four headline numbers, each with the line under it.
  const tiles = [...ui.doc.querySelectorAll('.tile')].map((el) => [...el.children].map((c) => c.textContent));
  assert.deepEqual(tiles, [
    ['실행', '2번', '지난주보다 2번 많음'],
    ['통과', '1번', '끝난 2번 중 50%'],
    ['통과까지 평균', '3 라운드', '지난주에는 통과가 없었음'],
    ['멈춤', '1번', '한도 1번 · 오류 0번'],
  ]);
  await ui.see('최근 7일 동안 모두 5 라운드를 돌았습니다.');
  await ui.see('눈에 띄게 달라진 점은 없습니다.');

  // The chart: seven days, each one reachable by keyboard and named for a screen reader, with a readout of its own.
  const cols = [...ui.doc.querySelectorAll('.chart .col')];
  assert.equal(cols.length, 7);
  assert.ok(cols.every((col) => col.getAttribute('tabindex') === '0' && col.querySelector('.tip') && col.querySelector('.hit')));
  const todayCol = cols[6];
  assert.match(todayCol.getAttribute('aria-label'), /, 라운드 5, 실행 2번$/);
  assert.equal(todayCol.querySelector('.tip-v').textContent, '라운드 5');
  assert.equal(todayCol.querySelector('.cap').textContent, '5', 'the tallest day carries its number');
  assert.equal(ui.doc.querySelectorAll('.chart path.bar').length, 1, 'a day with no rounds draws no bar');
  assert.equal(ui.doc.querySelectorAll('.chart .cap').length, 1, 'only the tallest day is labelled');
  assert.equal(todayCol.querySelector('.xs').textContent, '오늘');

  // The same numbers as a table.
  ui.click('표로 보기');
  await ui.see('그림으로 보기');
  const rows = [...ui.doc.querySelectorAll('table[aria-label="요일별 라운드와 실행"] tbody tr')];
  assert.equal(rows.length, 7);
  assert.deepEqual([...rows[6].children].map((c) => c.textContent).slice(1), ['5', '2번']);
  assert.equal(ui.doc.querySelector('.chart'), null);
  ui.click('그림으로 보기');
  await until(() => ui.doc.querySelector('.chart'));

  // Why runs went back or stopped, one reason a run, with the loop each came from.
  const reasons = [...ui.doc.querySelectorAll('.reason')].map((el) => [el.querySelector('.name').textContent, el.querySelector('.cap').textContent, el.querySelector('.small').textContent]);
  assert.deepEqual(reasons, [
    ['Codex 검토에서 고칠 점', '1번', '가입 양식에 이름 확인을 넣어 줘 1번'],
    ['고칠 점이 줄지 않음', '1번', '정체된 검색 화면 고치기 1번'],
  ]);

  // One row a loop, and a way to its latest record.
  await ui.see('루프별 · 모든 루프');
  const loopRows = [...ui.doc.querySelectorAll('.panel[aria-labelledby="st-loops"] tbody tr')];
  assert.equal(loopRows.length, 2);
  assert.match(loopRows[0].textContent.replace(/\s+/g, ' '), /정체된 검색 화면 고치기 1번 0번 없음 1번 고칠 점이 줄지 않아 멈춤 기록 보기/);
  assert.match(loopRows[1].textContent.replace(/\s+/g, ' '), /가입 양식에 이름 확인을 넣어 줘 1번 1번 3 라운드 0번 통과 · 라운드 3 기록 보기/);

  // Narrowed to one loop.
  ui.click('가입 양식에 이름 확인을 넣어 줘');
  await ui.see('루프별 · 가입 양식에 이름 확인을 넣어 줘');
  await ui.see('끝난 1번 중 100%');
  await ui.see('끝난 실행이 모두 통과했습니다.');
  assert.equal(ui.doc.querySelector('.chip[aria-current="true"]').textContent, '가입 양식에 이름 확인을 넣어 줘');
  assert.equal(ui.doc.querySelectorAll('.reason').length, 1);

  ui.click('기록 보기');
  await ui.see('이 실행');
  ui.go('#/stats');
  await ui.see('루프별 · 모든 루프');
  ui.click('실행 기록으로');
  await ui.see('최근 2번 · 통과 1번');

  assert.deepEqual(ui.problems, []);
  assert.equal(ui.doc.querySelectorAll('[style]').length, 0);
});

test('the weekly summary of an empty week says so', { skip }, async (t) => {
  const ui = await open(t);
  ui.go('#/stats');
  await ui.see('최근 7일 동안 돌린 루프가 없습니다.');
  await ui.see('되돌아가거나 멈춘 적이 없습니다.');
  await ui.see('아직 루프가 없습니다.');
  assert.equal(ui.doc.querySelectorAll('.chart path.bar').length, 0);
  assert.equal(ui.doc.querySelectorAll('.chart .col').length, 7);
  assert.deepEqual(ui.problems, []);
});

test('alert settings save as they are pressed, and alerts arrive on the page and as computer notifications', { skip }, async (t) => {
  // Quiet hours are switched off first, so the test does not depend on the hour it is run at.
  const ui = await open(t, { settings: { alerts: { quiet: { on: false } } } });
  ui.go('#/alerts');
  await ui.see('언제 알릴까요');
  assert.equal(ui.doc.title, '알림 설정 · 루프 AI');
  await ui.see('알림 5가지 켜짐');
  await ui.see('이 브라우저는 컴퓨터 알림을 지원하지 않습니다.');
  await ui.see('휴대폰 알림과 메일은 이 버전에 없습니다.');
  await ui.see('아직 온 알림이 없습니다.');

  // A switch saves as it is pressed.
  ui.doc.querySelector('input[data-arg="roundBack"]').click();
  await ui.see('알림 6가지 켜짐');
  assert.equal(ui.store.getSettings().alerts.events.roundBack, true);
  ui.doc.querySelector('input[data-arg="roundBack"]').click();
  await ui.see('알림 5가지 켜짐');

  // Quiet hours: on, then another end hour, then off again.
  await ui.see('조용한 시간을 쓰지 않습니다.');
  assert.ok(ui.doc.querySelector('#al-end').disabled);
  ui.doc.querySelector('input[data-commit="quietOn"]').click();
  await ui.see('23:00부터 08:00까지는 알림을 모아 두었다가 08:00에 한꺼번에 알립니다.');
  const end = ui.doc.querySelector('#al-end');
  end.value = '7';
  end.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await ui.see('23:00부터 07:00까지는 알림을 모아 두었다가 07:00에 한꺼번에 알립니다.');
  assert.deepEqual(ui.store.getSettings().alerts.quiet, { on: true, start: 23, end: 7 });
  ui.doc.querySelector('input[data-commit="quietOn"]').click();
  await ui.see('조용한 시간을 쓰지 않습니다.');

  // A browser that can notify: asking happens on the press, and the answer is kept.
  const shown = [];
  class FakeNotification {
    static permission = 'default';
    static asked = 0;
    static requestPermission() {
      FakeNotification.asked += 1;
      FakeNotification.permission = 'granted';
      return Promise.resolve('granted');
    }
    constructor(title, options) {
      shown.push([title, options.body]);
    }
  }
  ui.window.Notification = FakeNotification;
  ui.go('#/history');
  await ui.see('최근 0번');
  ui.go('#/alerts');
  await until(() => ui.button('컴퓨터 알림 켜기'));
  assert.equal(FakeNotification.asked, 0, 'the browser is not asked before the button is pressed');
  ui.click('컴퓨터 알림 켜기');
  await until(() => ui.button('컴퓨터 알림 끄기'));
  assert.equal(FakeNotification.asked, 1);
  assert.equal(ui.store.getSettings().alerts.desktop, true);

  // The made-up alert: in the list, marked new, and handed to the computer.
  ui.click('시험 알림 보내기');
  await until(() => ui.doc.querySelectorAll('[aria-labelledby="al-recent"] .alert-row').length === 1);
  await until(() => shown.length === 1);
  assert.deepEqual(shown[0], ['시험 알림', '알림은 이렇게 옵니다. 루프가 통과하거나 멈추면 이 자리에 알려 드립니다.']);
  assert.match(ui.doc.querySelector('[aria-labelledby="al-recent"] .alert-row').textContent.replace(/\s+/g, ' '), /시험 알림 새 알림/);

  // A loop that passes while another screen is open: a count in the menu, a message on the page, a notification.
  ui.go('#/schedule');
  await ui.see('예약할 루프가 없습니다');
  await until(() => ui.manager.state().alerts.unread === 0);
  await until(() => !ui.doc.querySelector('.nav .count'));
  const loop = ui.manager.createLoop({ name: '바로 루프', goal: '바로 통과하는 목표', projectPath: '/practice/app' });
  const run = await untilEnded(ui.manager, ui.manager.startLoop(loop.id).id);
  await until(() => ui.doc.querySelector('.nav .count'));
  assert.equal(ui.doc.querySelector('.nav .count').textContent, '1');
  assert.equal(ui.doc.querySelector('.nav .count').getAttribute('aria-label'), '새 알림 1개');
  await until(() => shown.length === 2);
  assert.deepEqual(shown[1], ['바로 루프 · 통과', '라운드 1에서 통과했습니다. 확인만 하면 됩니다.']);
  assert.equal(ui.doc.querySelector('.toast').textContent, '바로 루프 · 통과. 라운드 1에서 통과했습니다. 확인만 하면 됩니다.');

  // Opening the alerts screen counts as seeing them.
  ui.go('#/alerts');
  await until(() => ui.doc.querySelectorAll('[aria-labelledby="al-recent"] .alert-row').length === 2);
  await until(() => ui.doc.querySelector('[aria-labelledby="al-recent"] .alert-row .tag'));
  const newest = ui.doc.querySelector('[aria-labelledby="al-recent"] .alert-row');
  assert.match(newest.textContent.replace(/\s+/g, ' '), /바로 루프 · 통과 새 알림 라운드 1에서 통과했습니다/);
  assert.equal(ui.doc.querySelectorAll('[aria-labelledby="al-recent"] .alert-row .tag').length, 1, 'the alert seen on an earlier visit is no longer marked new');
  assert.equal(newest.querySelector('a').getAttribute('href'), `#/record/${run.id}`);
  await until(() => !ui.doc.querySelector('.nav .count'));
  assert.equal(ui.manager.state().alerts.unread, 0);

  ui.click('알림 모두 지우기');
  await ui.see('아직 온 알림이 없습니다.');

  ui.click('컴퓨터 알림 끄기');
  await until(() => ui.button('컴퓨터 알림 켜기'));
  assert.equal(ui.store.getSettings().alerts.desktop, false);

  assert.deepEqual(ui.problems, []);
  assert.equal(ui.doc.querySelectorAll('[style]').length, 0);
});
