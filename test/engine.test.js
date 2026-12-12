import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeRun, runLoop } from '../src/engine.js';

const AGENTS = {
  builder: { key: 'claude', label: 'Claude', provider: 'claudeAgent', model: 'claude-test' },
  reviewer: { key: 'codex', label: 'Codex', provider: 'codex', model: 'codex-test' },
};

function loop(extra = {}) {
  return {
    id: 'loop-1',
    name: '비밀번호 찾기 추가',
    goal: '로그인 화면에 비밀번호 찾기를 추가해 줘',
    projectPath: '/work/app',
    first: 'claude',
    maxRounds: 3,
    capPercent: 60,
    stallStop: true,
    needTests: true,
    needZero: true,
    ...extra,
  };
}

function freshRun(extra) {
  return makeRun(loop(extra), AGENTS, { id: 'run-1', tag: '#t1', startedAt: new Date().toISOString() });
}

function verdict(count, tests = true, pass = count === 0) {
  const findings = Array.from({ length: count }, (_, i) => ({ text: `고칠 점 ${i + 1}`, file: null }));
  return { pass, testsPassed: tests, testsSummary: '', findings, summary: `${count}건` };
}

const built = (text = '만들었습니다.') => ({ ok: true, status: 'completed', reply: text, delivered: true });
const reviewed = (v) => ({ ok: true, status: 'completed', reply: `검토했습니다.\n\`\`\`json\n${JSON.stringify(v)}\n\`\`\``, output: v, delivered: true });
const failed = (code, message = code) => ({ ok: false, delivered: false, error: { code, message } });

/** A driver that answers from a list, in order, and keeps what it was asked. */
function scripted(answers, shows = []) {
  const calls = [];
  let n = 0;
  const next = async (kind, input) => {
    calls.push({ kind, ...input });
    const answer = answers.shift();
    if (!answer) throw new Error(`no scripted answer left for ${kind}`);
    const result = typeof answer === 'function' ? await answer(input) : answer;
    if (kind === 'start' && result.threadId === undefined && (result.ok || result.delivered)) {
      n += 1;
      return { ...result, threadId: `thread-${n}` };
    }
    return result.threadId === undefined && input.threadId ? { ...result, threadId: input.threadId } : result;
  };
  return {
    calls,
    startTurn: (input) => next('start', input),
    sendTurn: (input) => next('send', input),
    showThread: async (input) => {
      calls.push({ kind: 'show', ...input });
      const shown = shows.shift();
      if (!shown) throw new Error('no scripted thread state left');
      return shown;
    },
    listThreads: async () => ({ ok: true, threads: [] }),
  };
}

function makeControl() {
  const abort = new AbortController();
  let wake = null;
  return {
    stopRequested: false,
    stopReason: null,
    pauseRequested: false,
    signal: abort.signal,
    untilResumed: () =>
      new Promise((resolve) => {
        wake = resolve;
      }),
    resume() {
      this.pauseRequested = false;
      wake?.();
    },
    stop(reason = 'manual') {
      this.stopReason = reason;
      this.stopRequested = true;
      abort.abort();
      wake?.();
    },
  };
}

function context(driver, extra = {}) {
  const saves = [];
  const usage = { turns: 0, value: 0, add(n) { this.turns += n; }, percent() { return typeof extra.percent === 'function' ? extra.percent(this.turns) : this.value; } };
  return {
    driver,
    usage,
    control: extra.control || makeControl(),
    now: () => new Date(),
    options: { retries: 2, retryWaitMs: 1, turnTimeoutMs: 2000, pollMs: 1, schemaPath: '/tmp/verdict.schema.json', ...(extra.options || {}) },
    save: async (run) => {
      saves.push(run.status);
    },
    saves,
  };
}

test('passes in the first round when the review is clean', async () => {
  const driver = scripted([built(), reviewed(verdict(0))]);
  const ctx = context(driver);
  const run = await runLoop(freshRun(), ctx);

  assert.equal(run.status, 'passed');
  assert.equal(run.stopReason, 'passed');
  assert.equal(run.rounds.length, 1);
  assert.equal(run.rounds[0].result, 'pass');
  assert.equal(run.turnsUsed, 2);
  assert.equal(ctx.usage.turns, 2);
  assert.ok(run.endedAt);

  const [first, second] = driver.calls;
  assert.equal(first.kind, 'start');
  assert.equal(first.provider, 'claudeAgent');
  assert.equal(first.model, 'claude-test');
  assert.equal(first.projectPath, '/work/app');
  assert.match(first.title, /1 만들기 #t1$/);
  assert.match(first.prompt, /목표: 로그인 화면에 비밀번호 찾기를 추가해 줘/);
  assert.equal(first.schemaPath, undefined);
  assert.equal(second.kind, 'start');
  assert.equal(second.provider, 'codex');
  assert.match(second.title, /2 검토 #t1$/);
  assert.equal(second.schemaPath, '/tmp/verdict.schema.json');
  assert.match(second.prompt, /만들었습니다\./);
});

test('sends the findings back to the same threads until the review passes', async () => {
  const driver = scripted([built(), reviewed(verdict(2)), built('2건을 고쳤습니다.'), reviewed(verdict(0))]);
  const run = await runLoop(freshRun(), context(driver));

  assert.equal(run.status, 'passed');
  assert.equal(run.rounds.length, 2);
  assert.equal(run.rounds[0].result, 'back');
  assert.equal(run.rounds[0].carry.length, 2);
  assert.equal(run.turnsUsed, 4);

  const [, , third, fourth] = driver.calls;
  assert.equal(third.kind, 'send');
  assert.equal(third.threadId, 'thread-1');
  assert.match(third.prompt, /고칠 점이 2건/);
  assert.match(third.prompt, /1\. 고칠 점 1/);
  assert.match(third.prompt, /2\. 고칠 점 2/);
  assert.equal(fourth.kind, 'send');
  assert.equal(fourth.threadId, 'thread-2');
  assert.match(fourth.prompt, /2건을 고쳤습니다\./);
});

test('stop rule 1: stops when the round cap is used up', async () => {
  const driver = scripted([built(), reviewed(verdict(3)), built(), reviewed(verdict(2))]);
  const run = await runLoop(freshRun({ maxRounds: 2 }), context(driver));

  assert.equal(run.status, 'stopped');
  assert.equal(run.stopReason, 'max_rounds');
  assert.equal(run.rounds.length, 2);
  assert.equal(driver.calls.length, 4);
});

test('stop rule 2: stops at the usage cap before calling the next agent', async () => {
  const driver = scripted([built(), reviewed(verdict(2)), built()]);
  // Each call adds 25 points of usage; the cap is 60, so the third call is never made.
  const ctx = context(driver, { percent: (turns) => turns * 25 });
  const run = await runLoop(freshRun({ capPercent: 60 }), ctx);

  assert.equal(run.status, 'stopped');
  assert.equal(run.stopReason, 'usage_cap');
  assert.equal(driver.calls.length, 3);
  assert.equal(run.rounds.length, 2);
  assert.equal(run.rounds[1].builder.state, 'done');
  assert.equal(run.rounds[1].reviewer.state, 'pending');
});

test('stop rule 3: stops when the findings do not shrink', async () => {
  const driver = scripted([built(), reviewed(verdict(2)), built(), reviewed(verdict(2))]);
  const run = await runLoop(freshRun({ maxRounds: 5 }), context(driver));

  assert.equal(run.status, 'stopped');
  assert.equal(run.stopReason, 'stall');
  assert.equal(run.rounds.length, 2);
  assert.match(run.log.at(-1).text, /줄지 않아/);
});

test('with the stall rule off, the loop keeps going to the round cap', async () => {
  const driver = scripted([built(), reviewed(verdict(2)), built(), reviewed(verdict(2)), built(), reviewed(verdict(2))]);
  const run = await runLoop(freshRun({ stallStop: false }), context(driver));

  assert.equal(run.stopReason, 'max_rounds');
  assert.equal(run.rounds.length, 3);
});

test('shrinking findings are not a stall', async () => {
  const driver = scripted([built(), reviewed(verdict(3)), built(), reviewed(verdict(1)), built(), reviewed(verdict(0))]);
  const run = await runLoop(freshRun(), context(driver));

  assert.equal(run.status, 'passed');
  assert.equal(run.rounds.length, 3);
});

test('a clean review whose tests failed goes back when tests must pass', async () => {
  const driver = scripted([built(), reviewed(verdict(0, false, true)), built(), reviewed(verdict(0))]);
  const run = await runLoop(freshRun(), context(driver));

  assert.equal(run.status, 'passed');
  assert.equal(run.rounds[0].result, 'back');
  assert.equal(run.rounds[0].carry[0].kind, 'tests');
  assert.match(driver.calls[2].prompt, /테스트/);
});

test('a manual stop ends the run at once and marks the step it cut off', async () => {
  const control = makeControl();
  const driver = scripted([
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, delivered: true, error: { code: 'aborted', message: 'stopped' } }));
        setTimeout(() => control.stop(), 5);
      }),
  ]);
  const run = await runLoop(freshRun(), context(driver, { control }));

  assert.equal(run.status, 'stopped');
  assert.equal(run.stopReason, 'manual');
  assert.equal(run.rounds[0].builder.state, 'interrupted');
  assert.equal(driver.calls.length, 1);
});

test('a pause waits after the current turn and a resume carries on', async () => {
  const control = makeControl();
  const driver = scripted([
    () => {
      control.pauseRequested = true;
      return built();
    },
    reviewed(verdict(0)),
  ]);
  const ctx = context(driver, { control });
  const done = runLoop(freshRun(), ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(driver.calls.length, 1, 'the reviewer is not called while paused');
  assert.ok(ctx.saves.includes('paused'));
  control.resume();
  const run = await done;
  assert.equal(run.status, 'passed');
  assert.equal(driver.calls.length, 2);
});

test('a failed call is tried again and the loop carries on', async () => {
  const driver = scripted([failed('server_down'), failed('server_unreachable'), built(), reviewed(verdict(0))]);
  const run = await runLoop(freshRun(), context(driver));

  assert.equal(run.status, 'passed');
  assert.equal(run.rounds[0].builder.attempts, 3);
  assert.equal(run.turnsUsed, 2, 'calls that never reached an agent are not counted as usage');
});

test('when the retries run out the run stops with the error and can be continued', async () => {
  const driver = scripted([built(), reviewed(verdict(1)), failed('server_down', 'T3 Code가 꺼져 있습니다.'), failed('server_down'), failed('server_down')]);
  const ctx = context(driver);
  const run = await runLoop(freshRun(), ctx);

  assert.equal(run.status, 'error');
  assert.equal(run.stopReason, 'error');
  assert.equal(run.error.code, 'server_down');
  assert.equal(run.error.role, 'builder');
  assert.equal(run.error.round, 2);
  assert.equal(run.rounds[1].builder.state, 'error');
  assert.equal(driver.calls.length, 5);

  // "다시 시도": the same run continues from round 2 without doing round 1 again.
  const again = scripted([built('고쳤습니다.'), reviewed(verdict(0))]);
  const resumed = await runLoop(run, context(again));
  assert.equal(resumed.status, 'passed');
  assert.equal(resumed.error, null);
  assert.equal(resumed.rounds.length, 2);
  assert.equal(again.calls[0].kind, 'send');
  assert.equal(again.calls[0].threadId, 'thread-1');
  assert.match(again.calls[0].prompt, /고칠 점이 1건/);
});

test('errors a retry cannot fix stop the run straight away', async () => {
  for (const code of ['t3_missing', 'project_not_found', 'usage_limit', 'bad_model']) {
    const driver = scripted([failed(code)]);
    const run = await runLoop(freshRun(), context(driver));
    assert.equal(run.status, 'error', code);
    assert.equal(run.error.code, code);
    assert.equal(driver.calls.length, 1, `${code} is not retried`);
  }
});

test('with retries set to 0 the first failure stops the run', async () => {
  const driver = scripted([failed('server_down')]);
  const run = await runLoop(freshRun(), context(driver, { options: { retries: 0 } }));
  assert.equal(run.status, 'error');
  assert.equal(driver.calls.length, 1);
});

test('an agent that asks a question is waited for, not sent the prompt again', async () => {
  const driver = scripted(
    [{ ok: false, status: 'waiting', delivered: true, error: { code: 'needs_input', message: 'waiting' } }, reviewed(verdict(0))],
    [
      { ok: true, status: 'waiting', pending: 1, messages: [] },
      { ok: true, status: 'running', pending: 0, messages: [] },
      { ok: true, status: 'completed', pending: 0, messages: [{ role: 'user', text: '답' }, { role: 'assistant', text: '답을 받아 끝냈습니다.' }] },
    ],
  );
  const ctx = context(driver);
  const run = await runLoop(freshRun(), ctx);

  assert.equal(run.status, 'passed');
  assert.ok(ctx.saves.includes('waiting_input'));
  assert.equal(run.rounds[0].builder.reply, '답을 받아 끝냈습니다.');
  assert.equal(driver.calls.filter((c) => c.kind === 'start').length, 2);
  assert.equal(driver.calls.filter((c) => c.kind === 'show').length, 3);
  assert.equal(run.waiting, null);
});

test('a review without a verdict is asked for the verdict once more', async () => {
  const driver = scripted([built(), { ok: true, status: 'completed', reply: '대체로 괜찮습니다.', delivered: true }, reviewed(verdict(0))]);
  const run = await runLoop(freshRun(), context(driver));

  assert.equal(run.status, 'passed');
  assert.equal(driver.calls[2].kind, 'send');
  assert.match(driver.calls[2].prompt, /판정만 다시/);
  assert.equal(run.turnsUsed, 3);
});

test('a review that never gives a verdict stops the run with an error', async () => {
  const vague = { ok: true, status: 'completed', reply: '잘 모르겠습니다.', delivered: true };
  const driver = scripted([built(), vague, vague]);
  const run = await runLoop(freshRun(), context(driver));

  assert.equal(run.status, 'error');
  assert.equal(run.error.code, 'bad_verdict');
  assert.equal(run.error.role, 'reviewer');
});

test('a step cut off mid-call is followed on its thread instead of being asked twice', async () => {
  const started = new Date(Date.now() - 60_000).toISOString();
  const run = freshRun();
  run.status = 'interrupted';
  run.threads.builder = 'thread-9';
  run.rounds.push({ n: 1, builder: { state: 'interrupted', startedAt: started }, reviewer: { state: 'pending' }, result: null, carry: null });

  const driver = scripted(
    [reviewed(verdict(0))],
    [
      { ok: true, status: 'running', pending: 0, updatedAt: new Date().toISOString(), messages: [] },
      { ok: true, status: 'running', pending: 0, messages: [] },
      { ok: true, status: 'completed', pending: 0, messages: [{ role: 'assistant', text: '그사이 끝냈습니다.' }] },
    ],
  );
  const result = await runLoop(run, context(driver));

  assert.equal(result.status, 'passed');
  assert.equal(result.rounds[0].builder.reply, '그사이 끝냈습니다.');
  assert.equal(driver.calls.filter((c) => c.kind === 'send' || (c.kind === 'start' && /1번 만들기/.test(c.prompt))).length, 0);
});

test('a cut-off step whose thread never got the message is simply asked again', async () => {
  const run = freshRun();
  run.status = 'interrupted';
  run.threads.builder = 'thread-9';
  run.rounds.push({ n: 1, builder: { state: 'interrupted', startedAt: new Date().toISOString() }, reviewer: { state: 'pending' }, result: null, carry: null });

  const driver = scripted([built('다시 만들었습니다.'), reviewed(verdict(0))], [{ ok: true, status: 'idle', pending: 0, updatedAt: '2020-01-01T00:00:00.000Z', messages: [] }]);
  const result = await runLoop(run, context(driver));

  assert.equal(result.status, 'passed');
  assert.equal(driver.calls[1].kind, 'send');
  assert.equal(driver.calls[1].threadId, 'thread-9');
});

test('a shutdown leaves the run marked as interrupted, not as stopped by hand', async () => {
  const control = makeControl();
  const driver = scripted([
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, delivered: true, error: { code: 'aborted', message: 'stopped' } }));
        setTimeout(() => control.stop('shutdown'), 5);
      }),
  ]);
  const run = await runLoop(freshRun(), context(driver, { control }));
  assert.equal(run.status, 'interrupted');
});

test('raising the round cap while the loop runs lets it go on', async () => {
  const run = freshRun({ maxRounds: 2 });
  const driver = scripted([
    built(),
    reviewed(verdict(3)),
    built(),
    () => {
      run.maxRounds = 3;
      return reviewed(verdict(2));
    },
    built(),
    reviewed(verdict(0)),
  ]);
  const result = await runLoop(run, context(driver));
  assert.equal(result.status, 'passed');
  assert.equal(result.rounds.length, 3);
});
