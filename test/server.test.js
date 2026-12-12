// The web server, over real HTTP on a free local port, with the program in practice mode.

import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../src/server.js';
import { practiceManager, until } from './helpers.js';

async function serve(t, extra) {
  const { manager, store } = practiceManager(t, extra);
  const app = createApp({ manager });
  const port = await app.listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'X-Loop-Token': app.token, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { manager, store, app, port, base, call };
}

/** A request with a Host header of our choosing, which fetch does not allow. */
function rawGet(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the page is served with its token and the files it needs', async (t) => {
  const { base, app } = await serve(t);
  const page = await fetch(`${base}/`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.ok(html.includes(app.token), 'the token is written into the page');
  assert.ok(!html.includes('__LOOP_TOKEN__'));
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);

  for (const [path, type] of [
    ['/app.js', /javascript/],
    ['/style.css', /css/],
  ]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), type);
    assert.ok((await res.text()).length > 500, `${path} has content`);
  }
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
  assert.equal((await fetch(`${base}/src/server.js`)).status, 404);
});

test('the API refuses calls without the token, from another site or by another host name', async (t) => {
  const { base, port, app, call } = await serve(t);

  assert.equal((await fetch(`${base}/api/state`)).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { 'X-Loop-Token': 'wrong' } })).status, 401);
  assert.equal((await call('GET', '/api/state')).status, 200);
  assert.equal((await call('GET', '/api/state', null, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await call('GET', '/api/state', null, { Origin: base })).status, 200);

  const rebound = await rawGet(port, '/api/state', { Host: `evil.example:${port}`, 'X-Loop-Token': app.token });
  assert.equal(rebound.status, 403);
  const page = await rawGet(port, '/', { Host: 'evil.example' });
  assert.equal(page.status, 403);
  assert.ok(!page.text.includes(app.token), 'the token is not given to another host name');
});

test('a loop can be made, started, watched to the end and found in the records', async (t) => {
  const { call, manager } = await serve(t);

  const made = await call('POST', '/api/loops', { name: '비밀번호 찾기 추가', goal: '로그인 화면에 비밀번호 찾기를 추가해 줘', projectPath: '/practice/app', maxRounds: 4 });
  assert.equal(made.status, 201);
  assert.equal(made.json.maxRounds, 4);
  const loopId = made.json.id;

  const started = await call('POST', `/api/loops/${loopId}/start`);
  assert.equal(started.status, 201);
  const runId = started.json.id;
  assert.equal((await call('POST', `/api/loops/${loopId}/start`)).status, 409);

  const run = await until(async () => {
    const res = await call('GET', `/api/runs/${runId}`);
    return res.json.status === 'passed' ? res.json : null;
  });
  assert.equal(run.rounds.length, 3);
  assert.equal(run.rounds[0].reviewer.verdict.findings.length, 2);

  const state = (await call('GET', '/api/state')).json;
  assert.equal(state.loops[0].latest.status, 'passed');
  assert.equal(state.runs[0].id, runId);
  assert.equal(state.usage.turns, 6);
  assert.equal(state.settings.practice, true);

  const changed = await call('PUT', `/api/loops/${loopId}`, { maxRounds: 2, stallStop: false });
  assert.equal(changed.json.maxRounds, 2);
  assert.equal(manager.state().loops[0].stallStop, false);

  assert.equal((await call('DELETE', `/api/loops/${loopId}`)).status, 200);
  assert.equal((await call('GET', '/api/state')).json.loops.length, 0);
});

test('pause, resume, stop and continue work over the API', async (t) => {
  const { call } = await serve(t, { simDelayMs: 30 });
  const loop = (await call('POST', '/api/loops', { goal: '천천히 도는 목표', projectPath: '/practice/app' })).json;
  const runId = (await call('POST', `/api/loops/${loop.id}/start`)).json.id;

  assert.equal((await call('POST', `/api/runs/${runId}/pause`)).status, 200);
  await until(async () => (await call('GET', `/api/runs/${runId}`)).json.status === 'paused');
  assert.equal((await call('POST', `/api/runs/${runId}/resume`)).status, 200);
  const stopped = await call('POST', `/api/runs/${runId}/stop`);
  assert.equal(stopped.json.status, 'stopped');
  assert.equal((await call('POST', `/api/runs/${runId}/stop`)).status, 409);

  assert.equal((await call('POST', `/api/runs/${runId}/continue`)).status, 200);
  await until(async () => (await call('GET', `/api/runs/${runId}`)).json.status === 'passed');
});

test('bad input is answered with a reason, not a crash', async (t) => {
  const { call, base, app } = await serve(t);
  const noGoal = await call('POST', '/api/loops', { projectPath: '/x' });
  assert.equal(noGoal.status, 400);
  assert.match(noGoal.json.error.message, /목표/);

  const broken = await fetch(`${base}/api/loops`, { method: 'POST', headers: { 'X-Loop-Token': app.token, 'Content-Type': 'application/json' }, body: '{not json' });
  assert.equal(broken.status, 400);

  assert.equal((await call('GET', '/api/runs/run-none')).status, 404);
  assert.equal((await call('POST', '/api/loops/loop-none/start')).status, 404);
  assert.equal((await call('GET', '/api/nothing')).status, 404);
  assert.equal((await call('POST', '/')).status, 405);

  const huge = await call('POST', '/api/loops', { goal: 'x'.repeat(1024 * 1024 + 10), projectPath: '/x' });
  assert.equal(huge.status, 413);
});

test('the timetable and the settings are saved through the API', async (t) => {
  const { call, store } = await serve(t);
  const loop = (await call('POST', '/api/loops', { goal: '예약할 목표', projectPath: '/practice/app' })).json;

  const saved = await call('PUT', '/api/schedule', { slots: { '0-9': loop.id, '4-14': loop.id, '9-9': loop.id, '1-3': 'loop-none' } });
  assert.deepEqual(saved.json.slots, { '0-9': loop.id, '4-14': loop.id });
  assert.deepEqual(store.getSchedule().slots, { '0-9': loop.id, '4-14': loop.id });
  assert.ok((await call('GET', '/api/state')).json.schedule.next);

  const settings = await call('PUT', '/api/settings', { theme: 'light', weeklyTurnBudget: 50, agents: { codex: { provider: 'codex', model: 'codex-x' } } });
  assert.equal(settings.json.theme, 'light');
  assert.equal(settings.json.weeklyTurnBudget, 50);
  assert.equal(settings.json.agents.codex.model, 'codex-x');
  assert.equal(settings.json.agents.claude.provider, 'claudeAgent', 'the other agent is left as it was');
  assert.equal(settings.json.practice, true);

  const checked = await call('POST', '/api/check', { projectPath: '/practice/app' });
  assert.equal(checked.json.practice, true);
  assert.equal(checked.json.server, true);
});

test('the page is told when something changes', async (t) => {
  const { base, app, call } = await serve(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const res = await fetch(`${base}/api/events?token=${app.token}`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /event-stream/);

  const reader = res.body.getReader();
  const seen = (async () => {
    let text = '';
    while (!text.includes('event: change')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString('utf8');
    }
    return text;
  })();
  await call('POST', '/api/loops', { goal: '알림을 보낼 목표', projectPath: '/practice/app' });
  assert.match(await seen, /event: change/);
  assert.equal((await fetch(`${base}/api/events`)).status, 401);
});

test('the changes of a round, the weekly summary and the alerts go through the API', async (t) => {
  // Quiet hours off, so the alerts in this test do not depend on the hour it is run at.
  const { call, store } = await serve(t, { settings: { alerts: { quiet: { on: false } } } });
  const loop = (await call('POST', '/api/loops', { name: '가입 양식', goal: '가입 양식에 이름 확인을 넣어 줘', projectPath: '/practice/app' })).json;
  const started = (await call('POST', `/api/loops/${loop.id}/start`)).json;
  await until(async () => (await call('GET', `/api/runs/${started.id}`)).json.status === 'passed');

  const changes = await call('GET', `/api/runs/${started.id}/changes/2`);
  assert.equal(changes.status, 200);
  assert.equal(changes.json.round, 2);
  assert.equal(changes.json.changes.total, 2);
  assert.equal(changes.json.findings.length, 2, 'what the reviewer wrote in round 1 comes with round 2');
  assert.equal((await call('GET', `/api/runs/${started.id}/changes/7`)).status, 404);
  assert.equal((await call('GET', '/api/runs/run-none/changes/1')).status, 404);

  const all = await call('GET', '/api/summary');
  assert.equal(all.status, 200);
  assert.equal(all.json.week.runs, 1);
  assert.equal(all.json.week.passed, 1);
  assert.equal(all.json.days.length, 7);
  assert.equal(all.json.perLoop[0].latest.id, started.id);
  const one = await call('GET', `/api/summary?loop=${loop.id}`);
  assert.equal(one.json.loopId, loop.id);
  assert.equal((await call('GET', '/api/summary?loop=loop-none')).json.loopId, null, 'a loop that is not there means all loops');

  let state = (await call('GET', '/api/state')).json;
  assert.equal(state.alerts.items.length, 1);
  assert.equal(state.alerts.items[0].title, '가입 양식 · 통과');
  assert.equal(state.alerts.unread, 1);

  const made = await call('POST', '/api/alerts/test');
  assert.equal(made.status, 201);
  assert.equal(made.json.kind, 'test');
  assert.equal((await call('GET', '/api/state')).json.alerts.unread, 2);
  assert.equal((await call('POST', '/api/alerts/seen')).json.unread, 0);
  assert.equal((await call('GET', '/api/state')).json.alerts.items.length, 2);
  assert.deepEqual((await call('DELETE', '/api/alerts')).json.items, []);

  // Alert settings are saved a part at a time; the rest stays as it was.
  const saved = await call('PUT', '/api/settings', { alerts: { events: { roundBack: true }, quiet: { on: true, end: 7 } } });
  assert.equal(saved.json.alerts.events.roundBack, true);
  assert.equal(saved.json.alerts.events.passed, true);
  assert.deepEqual(saved.json.alerts.quiet, { on: true, start: 23, end: 7 });
  assert.equal(saved.json.practice, true);
  const other = await call('PUT', '/api/settings', { theme: 'light' });
  assert.deepEqual(other.json.alerts, store.getSettings().alerts, 'saving something else leaves the alert settings alone');
  assert.equal(other.json.alerts.events.roundBack, true);

  // Without the token none of the new routes answer.
  const { base } = await serve(t);
  for (const [method, path] of [['GET', '/api/summary'], ['POST', '/api/alerts/test'], ['POST', '/api/alerts/seen'], ['DELETE', '/api/alerts']]) {
    assert.equal((await fetch(base + path, { method })).status, 401, `${method} ${path}`);
  }
});
