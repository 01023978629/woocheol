#!/usr/bin/env node
// A stand-in for T3 Code's `t3` command, for tests only. It answers the few `t3 thread` calls the loop makes
// in the shapes T3 Code's own documentation and source describe: one JSON object on stdout, exit 0 when the
// agent finished, 1 when the run failed or the command could not run, 2 when the agent waits for an answer.
//
// FAKE_T3_MODE picks how it behaves and FAKE_T3_DIR is a folder where it keeps its threads and a call log.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const mode = process.env.FAKE_T3_MODE || 'ok';
const dir = process.env.FAKE_T3_DIR;
const args = process.argv.slice(2);

function fail(text, code = 1) {
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

function option(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function loadThreads() {
  const file = join(dir, 'threads.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
}

function saveThreads(threads) {
  writeFileSync(join(dir, 'threads.json'), JSON.stringify(threads));
}

function readStdin() {
  return new Promise((resolve) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      text += chunk;
    });
    process.stdin.on('end', () => resolve(text));
  });
}

if (args[0] === '--version') {
  console.log('0.0.0-fake');
  process.exit(0);
}

if (args[0] !== 'thread') fail(`Unknown command ${args[0]}`);
if (mode === 'down') fail('No running T3 Code server uses /home/someone/.t3. Start T3 Code, then retry.');
if (mode === 'unreachable') fail('Could not reach the T3 Code server at http://127.0.0.1:3773.');

const action = args[1];

if (action === 'list') {
  const project = option('--project');
  if (mode === 'noproject' && project) fail(`No T3 Code project matches '${project}'. Pass a project id or a path inside a project.`);
  const threads = loadThreads().map((t) => ({
    threadId: t.threadId,
    projectId: 'project-1',
    title: t.title,
    status: t.status,
    latestRunId: t.latestRunId,
    providerInstanceId: t.providerInstanceId,
    model: t.model,
    waitingForInput: t.pendingRequestCount > 0,
    updatedAt: t.updatedAt,
  }));
  console.log(JSON.stringify(threads));
  process.exit(0);
}

if (action === 'show') {
  const thread = loadThreads().find((t) => t.threadId === args[2]);
  if (!thread) fail(`Thread ${args[2]} was not found.`);
  // A waiting thread settles after it has been looked at a few times, as if someone answered in T3 Code.
  if (thread.pendingRequestCount > 0) {
    thread.looks = (thread.looks || 0) + 1;
    if (thread.looks >= 2) {
      thread.pendingRequestCount = 0;
      thread.status = 'completed';
      thread.messages.push({ role: 'assistant', runId: thread.latestRunId, text: '답을 받아 끝냈습니다.' });
      thread.updatedAt = new Date().toISOString();
    }
    const all = loadThreads().map((t) => (t.threadId === thread.threadId ? thread : t));
    saveThreads(all);
  }
  const { messages, looks, ...detail } = thread;
  console.log(JSON.stringify({ thread: detail, messages: messages.slice(-Number(option('--messages') || 20)), error: null }));
  process.exit(0);
}

if (action !== 'start' && action !== 'send') fail(`Unknown thread command ${action}`);

const target = args[2];
const message = args[3] === '-' ? await readStdin() : args[3];
const provider = option('--provider');
const model = option('--model');
const schemaFile = option('--output-schema');
if (Boolean(provider) !== Boolean(model)) fail('--provider and --model go together.');
if (action === 'start' && mode === 'noproject') fail(`No T3 Code project matches '${target}'. Pass a project id or a path inside a project.`);

let schema;
if (schemaFile) {
  try {
    schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  } catch {
    fail(`${schemaFile} does not hold a JSON Schema object.`);
  }
}

appendFileSync(
  join(dir, 'calls.jsonl'),
  `${JSON.stringify({ action, target, message, title: option('--title'), provider, model, schema: Boolean(schema), wait: args.includes('--wait'), json: args.includes('--json') })}\n`,
);

const threads = loadThreads();
let thread;
if (action === 'start') {
  thread = {
    threadId: `thread-${threads.length + 1}`,
    title: option('--title') || message.split('\n')[0],
    status: 'idle',
    latestRunId: null,
    activeRunId: null,
    providerInstanceId: provider || 'codex',
    model: model || 'default-model',
    pendingRequestCount: 0,
    worktreePath: null,
    messages: [],
    updatedAt: new Date().toISOString(),
  };
  threads.push(thread);
} else {
  thread = threads.find((t) => t.threadId === target);
  if (!thread) fail(`Thread ${target} was not found.`);
}

const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
thread.latestRunId = runId;
thread.updatedAt = new Date().toISOString();
thread.messages.push({ role: 'user', runId, text: message });

function finish(status, reply, error, output, exitCode, stderrText) {
  thread.status = status;
  if (reply) thread.messages.push({ role: 'assistant', runId, text: reply });
  saveThreads(threads);
  if (mode === 'banner') console.log('Welcome to the shell of someone who prints a banner.');
  console.log(JSON.stringify({ threadId: thread.threadId, runId, status, reply, error, ...(output === undefined ? {} : { output }) }));
  if (stderrText) process.stderr.write(`${stderrText}\n`);
  process.exit(exitCode);
}

if (mode === 'slow') {
  saveThreads(threads);
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}

if (mode === 'failed') {
  finish('failed', null, 'The provider process exited unexpectedly.', undefined, 1, `Thread ${thread.threadId} stopped with status failed: The provider process exited unexpectedly.`);
}
if (mode === 'limit') {
  finish('failed', null, 'Claude usage limit reached. Your limit will reset at 3pm.', undefined, 1, `Thread ${thread.threadId} stopped with status failed: Claude usage limit reached.`);
}
if (mode === 'waiting') {
  thread.pendingRequestCount = 1;
  finish('waiting', null, null, undefined, 2, `Thread ${thread.threadId} is waiting for an answer. Open it in T3 Code to respond.`);
}

const round = Number(/라운드 (\d+)/.exec(message)?.[1] || 1);
const reviewing = message.includes('2번 검토하기') || message.includes('판정만 다시');

if (!reviewing) {
  finish('completed', `만들었습니다 (라운드 ${round}). 받은 글의 첫 줄: ${message.split('\n')[0]}`, null, undefined, 0);
}

// The review: one thing to fix in round 1, clean from round 2 on. With a schema the verdict is returned as data.
const left = mode === 'never' ? 2 : round === 1 && mode !== 'clean' ? 1 : 0;
const verdict = {
  pass: left === 0,
  testsPassed: true,
  testsSummary: '테스트 4개 모두 성공',
  findings: Array.from({ length: left }, (_, i) => ({ text: `고칠 점 ${i + 1}`, file: null })),
  summary: left === 0 ? '고칠 점이 없습니다.' : `고칠 점 ${left}건`,
};
finish('completed', `검토했습니다.\n\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\``, null, schema ? verdict : undefined, 0);
