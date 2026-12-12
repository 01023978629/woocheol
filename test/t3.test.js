// The T3 driver against a stand-in `t3` command (test/fake-t3.js). These tests start a real child process,
// so they cover the same path a real T3 Code would take: arguments, stdin, stdout JSON and exit codes.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classify, createT3Driver, quoteForCmd } from '../src/t3.js';
import { VERDICT_SCHEMA } from '../src/verdict.js';
import { tempDir } from './helpers.js';

const FAKE = fileURLToPath(new URL('./fake-t3.js', import.meta.url));

function fake(t, mode = 'ok') {
  const dir = tempDir(t, 'fake-t3-');
  const driver = createT3Driver({ command: process.execPath, prefixArgs: [FAKE], env: { FAKE_T3_MODE: mode, FAKE_T3_DIR: dir } });
  const calls = () =>
    readFileSync(join(dir, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const schemaPath = join(dir, 'verdict.schema.json');
  writeFileSync(schemaPath, JSON.stringify(VERDICT_SCHEMA));
  return { dir, driver, calls, schemaPath };
}

const PROMPT = '[루프 AI · 1번 만들기 · 라운드 1 / 3]\n목표: "따옴표"와 100% 기호, 여러 줄이 있는 목표\n\n- 끝까지 진행해 주세요.';

test('starts a thread with the project, title, agent and the prompt on stdin', async (t) => {
  const { driver, calls } = fake(t);
  const result = await driver.startTurn({
    projectPath: '/work/my app',
    title: '루프 AI 비밀번호 찾기 1 만들기 #ab12',
    provider: 'claudeAgent',
    model: 'claude-test-model',
    prompt: PROMPT,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'completed');
  assert.equal(result.delivered, true);
  assert.equal(result.threadId, 'thread-1');
  assert.ok(result.runId);
  assert.match(result.reply, /만들었습니다 \(라운드 1\)/);

  const [call] = calls();
  assert.equal(call.action, 'start');
  assert.equal(call.target, '/work/my app');
  assert.equal(call.title, '루프 AI 비밀번호 찾기 1 만들기 #ab12');
  assert.equal(call.provider, 'claudeAgent');
  assert.equal(call.model, 'claude-test-model');
  assert.equal(call.message, PROMPT, 'the prompt arrives whole, quotes, percent signs and line breaks included');
  assert.equal(call.wait, true);
  assert.equal(call.json, true);
  assert.equal(call.schema, false);
});

test('sends the next message to the same thread and reads the verdict data', async (t) => {
  const { driver, calls, schemaPath } = fake(t);
  const first = await driver.startTurn({ projectPath: '/work/app', title: '검토', provider: 'codex', model: 'm', prompt: '[루프 AI · 2번 검토하기 · 라운드 1 / 3]', schemaPath });
  assert.equal(first.ok, true);
  assert.equal(first.output.pass, false);
  assert.equal(first.output.findings.length, 1);

  const second = await driver.sendTurn({ threadId: first.threadId, prompt: '[루프 AI · 2번 검토하기 · 라운드 2 / 3]', schemaPath });
  assert.equal(second.ok, true);
  assert.equal(second.threadId, first.threadId);
  assert.equal(second.output.pass, true);

  const [, call] = calls();
  assert.equal(call.action, 'send');
  assert.equal(call.target, 'thread-1');
  assert.equal(call.schema, true);
});

test('leaves the agent flags out when no model is set, since T3 wants both or neither', async (t) => {
  const { driver, calls } = fake(t);
  const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: '', prompt: 'x' });
  assert.equal(result.ok, true);
  assert.equal(calls()[0].provider, undefined);
});

test('a failed run is reported with its thread, as a failure that reached the agent', async (t) => {
  const { driver } = fake(t, 'failed');
  const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.delivered, true);
  assert.equal(result.threadId, 'thread-1');
  assert.equal(result.error.code, 'run_failed');
  assert.match(result.error.message, /exited unexpectedly/);
});

test('a usage limit is recognised from the error text', async (t) => {
  const { driver } = fake(t, 'limit');
  const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'claudeAgent', model: 'm', prompt: 'x' });
  assert.equal(result.error.code, 'usage_limit');
  assert.match(result.error.message, /사용 한도/);
});

test('exit code 2 means the agent waits for an answer', async (t) => {
  const { driver } = fake(t, 'waiting');
  const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'waiting');
  assert.equal(result.threadId, 'thread-1');
  assert.equal(result.delivered, true);

  const shown = await driver.showThread({ threadId: 'thread-1' });
  assert.equal(shown.ok, true);
  assert.equal(shown.pending, 1);
  const later = await driver.showThread({ threadId: 'thread-1' });
  assert.equal(later.pending, 0);
  assert.equal(later.status, 'completed');
  assert.equal(later.messages.at(-1).role, 'assistant');
  assert.equal(later.messages.at(-1).text, '답을 받아 끝냈습니다.');
});

test('a T3 Code that is off, unreachable or does not know the folder is told apart', async (t) => {
  const cases = { down: 'server_down', unreachable: 'server_unreachable', noproject: 'project_not_found' };
  for (const [mode, code] of Object.entries(cases)) {
    const { driver } = fake(t, mode);
    const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x' });
    assert.equal(result.ok, false, mode);
    assert.equal(result.delivered, false, mode);
    assert.equal(result.error.code, code, mode);
  }
});

test('a missing t3 command is reported as such', async () => {
  const driver = createT3Driver({ command: 'no-such-t3-command-here' });
  const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 't3_missing');
  const checked = await driver.check({});
  assert.equal(checked.ok, false);
  assert.equal(checked.command, false);
});

test('a call that takes too long is cut off, and a stop cuts it off at once', async (t) => {
  const { driver } = fake(t, 'slow');
  const slow = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x', timeoutMs: 300 });
  assert.equal(slow.error.code, 'timeout');

  const abort = new AbortController();
  setTimeout(() => abort.abort(), 200);
  const started = Date.now();
  const stopped = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x', signal: abort.signal });
  assert.equal(stopped.error.code, 'aborted');
  assert.ok(Date.now() - started < 5000);
});

test('a banner printed before the JSON does not hide it', async (t) => {
  const { driver } = fake(t, 'banner');
  const result = await driver.startTurn({ projectPath: '/work/app', title: 't', provider: 'codex', model: 'm', prompt: 'x' });
  assert.equal(result.ok, true);
  assert.equal(result.threadId, 'thread-1');
});

test('lists the threads and checks the connection', async (t) => {
  const { driver } = fake(t);
  await driver.startTurn({ projectPath: '/work/app', title: '첫 스레드', provider: 'claudeAgent', model: 'claude-x', prompt: 'x' });
  await driver.startTurn({ projectPath: '/work/app', title: '둘째 스레드', provider: 'codex', model: 'codex-y', prompt: 'x' });

  const listed = await driver.listThreads({ projectPath: '/work/app' });
  assert.equal(listed.ok, true);
  assert.deepEqual(
    listed.threads.map((th) => [th.title, th.provider, th.model]),
    [
      ['첫 스레드', 'claudeAgent', 'claude-x'],
      ['둘째 스레드', 'codex', 'codex-y'],
    ],
  );

  const checked = await driver.check({ projectPath: '/work/app' });
  assert.equal(checked.ok, true);
  assert.equal(checked.command, true);
  assert.equal(checked.version, '0.0.0-fake');
  assert.equal(checked.threads.length, 2);
});

test('a check against a T3 Code that is off says the command is there but the server is not', async (t) => {
  const { driver } = fake(t, 'down');
  const checked = await driver.check({ projectPath: '/work/app' });
  assert.equal(checked.ok, false);
  assert.equal(checked.command, true);
  assert.equal(checked.error.code, 'server_down');
});

test('arguments for the Windows shell are quoted, and unsafe ones are refused', () => {
  assert.equal(quoteForCmd('thread'), 'thread');
  assert.equal(quoteForCmd('C:\\Users\\me\\app'), 'C:\\Users\\me\\app');
  assert.equal(quoteForCmd('C:\\My Projects\\app & co'), '"C:\\My Projects\\app & co"');
  assert.equal(quoteForCmd('루프 AI 이름 1 만들기 #ab12'), '"루프 AI 이름 1 만들기 #ab12"');
  assert.equal(quoteForCmd('say "hi"'), null);
  assert.equal(quoteForCmd('100%done'), null);
  assert.equal(quoteForCmd('two\nlines'), null);
});

test('error texts are sorted into the kinds the screens explain', () => {
  assert.equal(classify('No running T3 Code server uses /x. Start T3 Code, then retry.').code, 'server_down');
  assert.equal(classify("No T3 Code project matches '/x'.").code, 'project_not_found');
  assert.equal(classify('You have hit your usage limit').code, 'usage_limit');
  assert.equal(classify('rate limit exceeded (429)').code, 'usage_limit');
  assert.equal(classify('something else entirely').code, 'unknown');
  assert.equal(classify('something else', 'run_failed').code, 'run_failed');
  assert.equal(classify('').code, 'unknown');
});
