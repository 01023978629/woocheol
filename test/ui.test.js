// The screens, run for real in jsdom against a practice-mode server: the page script is the one the browser gets.
// jsdom is not a dependency of this program. The test runs only when LOOP_AI_JSDOM names a folder that has it
// installed (for example: mkdir /tmp/jsdom && cd /tmp/jsdom && npm install jsdom), and is skipped otherwise.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server.js';
import { practiceManager, until } from './helpers.js';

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
