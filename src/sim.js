// Practice mode ("연습 모드"): a stand-in for T3 Code that answers like the two agents would, without calling
// anyone. It lets a person try the screens, and lets the tests run the whole program end to end.
// The goal text picks the story:
//   default   round 1 finds 2 things, round 2 finds 1, round 3 passes
//   "바로"     passes in round 1
//   "정체"     the same 2 things come back every round, so the stall rule stops the loop
//   "테스트"   round 1 is clean but its tests fail, round 2 passes
//   "오류"     the builder's round 2 call fails three times, then works
//   "입력"     the builder asks a question in round 1 and waits a moment for the answer
//   "엉뚱"     the reviewer answers without a verdict, so the loop has to ask again

import { sleep } from './util.js';

function roundOf(prompt) {
  const m = /라운드 (\d+)/.exec(prompt);
  return m ? Number(m[1]) : 1;
}

function goalOf(prompt) {
  const m = /목표: (.*)/.exec(prompt);
  return m ? m[1] : '';
}

const SAMPLE = [
  { text: '빈 값을 넣으면 오류가 나는 경우를 막아 주세요.', file: 'src/form.js' },
  { text: '새로 넣은 동작을 확인하는 테스트가 없습니다.', file: null },
  { text: '안내 문구의 오타를 고쳐 주세요.', file: 'src/messages.js' },
];

function reviewFor(goal, round) {
  let count = Math.max(0, 3 - round);
  let tests = true;
  if (goal.includes('바로')) count = 0;
  if (goal.includes('정체')) count = 2;
  if (goal.includes('테스트')) {
    count = 0;
    tests = round > 1;
  }
  const findings = SAMPLE.slice(0, count);
  return {
    pass: count === 0 && tests,
    testsPassed: tests,
    testsSummary: tests ? '테스트 9개 모두 성공' : '테스트 9개 중 7개 성공',
    findings,
    summary: count === 0 ? (tests ? '목표가 이루어졌고 고칠 점이 없습니다.' : '고칠 점은 없지만 테스트 2개가 실패합니다.') : `고칠 점 ${count}건을 찾았습니다.`,
  };
}

export function createSimDriver({ delayMs = 1500 } = {}) {
  const threads = new Map();
  let seq = 0;

  async function answer(thread, prompt, signal) {
    thread.status = 'running';
    thread.updatedAt = new Date().toISOString();
    await sleep(delayMs, signal);
    // As in T3 Code, stopping the loop does not stop the agent: its turn still ends on the thread.
    const result = respond(thread, prompt);
    if (signal?.aborted) return { ok: false, delivered: true, threadId: thread.id, error: { code: 'aborted', message: '멈췄습니다.' } };
    return result;
  }

  function respond(thread, prompt) {
    const round = roundOf(prompt);
    const goal = thread.goal || goalOf(prompt);
    thread.goal = goal;
    thread.updatedAt = new Date().toISOString();
    const done = (reply, output) => {
      thread.status = 'completed';
      thread.messages.push({ role: 'user', text: prompt }, { role: 'assistant', text: reply });
      return { ok: true, status: 'completed', threadId: thread.id, runId: `sim-run-${++seq}`, reply, output, delivered: true };
    };

    if (prompt.includes('판정만 다시')) {
      const verdict = reviewFor(goal, thread.lastRound || 1);
      return done(`판정을 다시 보냅니다.\n\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\``, undefined);
    }

    if (thread.role === 'builder') {
      if (goal.includes('오류') && round === 2) {
        thread.failures = (thread.failures || 0) + 1;
        if (thread.failures <= 3) {
          thread.status = 'failed';
          return {
            ok: false,
            status: 'failed',
            threadId: thread.id,
            delivered: true,
            error: { code: 'run_failed', message: '연습용 오류입니다. 에이전트가 응답하지 않았습니다.' },
          };
        }
      }
      if (goal.includes('입력') && round === 1 && !thread.asked) {
        thread.asked = true;
        thread.status = 'waiting';
        thread.pending = 1;
        thread.pollsLeft = 2;
        thread.afterAnswer = '답을 받아 이어서 만들었습니다. 파일 2개를 바꿨습니다.';
        return {
          ok: false,
          status: 'waiting',
          threadId: thread.id,
          delivered: true,
          error: { code: 'needs_input', message: '에이전트가 답을 기다립니다.' },
        };
      }
      return done(round === 1 ? '목표에 맞춰 만들었습니다. 파일 3개를 만들거나 바꿨습니다.' : '되돌아온 고칠 점을 고쳤습니다. 파일 2개를 바꿨습니다.');
    }

    thread.lastRound = round;
    if (goal.includes('엉뚱') && round === 1) {
      return done('검토했습니다. 대체로 괜찮아 보입니다.');
    }
    const verdict = reviewFor(goal, round);
    return done(`${verdict.summary}\n\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\``, verdict);
  }

  return {
    kind: 'sim',

    startTurn({ title, provider, model, prompt, signal }) {
      const id = `sim-thread-${++seq}`;
      const thread = {
        id,
        title,
        provider,
        model,
        role: prompt.includes('1번 만들기') ? 'builder' : 'reviewer',
        status: 'idle',
        pending: 0,
        messages: [],
        updatedAt: new Date().toISOString(),
      };
      threads.set(id, thread);
      return answer(thread, prompt, signal);
    },

    sendTurn({ threadId, prompt, signal }) {
      const thread = threads.get(threadId);
      if (!thread) {
        return Promise.resolve({ ok: false, delivered: false, error: { code: 'run_failed', message: '연습용 스레드를 찾지 못했습니다.' } });
      }
      return answer(thread, prompt, signal);
    },

    async showThread({ threadId }) {
      const thread = threads.get(threadId);
      if (!thread) return { ok: false, error: { code: 'unknown', message: '연습용 스레드를 찾지 못했습니다.' } };
      if (thread.pending > 0) {
        thread.pollsLeft -= 1;
        if (thread.pollsLeft <= 0) {
          thread.pending = 0;
          thread.status = 'completed';
          thread.messages.push({ role: 'assistant', text: thread.afterAnswer });
        }
      }
      return {
        ok: true,
        threadId,
        title: thread.title,
        status: thread.status,
        pending: thread.pending,
        updatedAt: thread.updatedAt,
        provider: thread.provider,
        model: thread.model,
        messages: thread.messages.slice(-6),
        error: null,
      };
    },

    async listThreads() {
      return {
        ok: true,
        threads: [...threads.values()].map((t) => ({
          threadId: t.id,
          title: t.title,
          status: t.status,
          provider: t.provider,
          model: t.model,
          updatedAt: t.updatedAt,
        })),
      };
    },

    async check() {
      return { ok: true, command: true, version: '연습 모드', threads: [] };
    },
  };
}

// Made-up file contents for practice mode, so the "변경 내용 보기" screen has something to show.
const FORM_1 = [
  "import { MESSAGES } from './messages.js';",
  '',
  '// 가입 양식에서 이름을 읽습니다.',
  'export function readForm(input) {',
  '  const name = input.name.trim();',
  '  return { name, ok: name.length > 0, message: MESSAGES.done };',
  '}',
  '',
].join('\n');

const FORM_2 = [
  "import { MESSAGES } from './messages.js';",
  '',
  '// 가입 양식에서 이름을 읽습니다.',
  'export function readForm(input) {',
  "  const raw = typeof input?.name === 'string' ? input.name : '';",
  '  const name = raw.trim();',
  '  if (name.length === 0) {',
  '    return { name, ok: false, message: MESSAGES.empty };',
  '  }',
  '  return { name, ok: true, message: MESSAGES.done };',
  '}',
  '',
].join('\n');

const MESSAGES_0 = ['export const MESSAGES = {', "  done: '저장했습니다.',", '};', ''].join('\n');
const MESSAGES_1 = ['export const MESSAGES = {', "  done: '저장했습니다.',", "  empty: '이름을 입력해 주세오.',", '};', ''].join('\n');
const MESSAGES_3 = MESSAGES_1.replace('주세오', '주세요');

const TEST_2 = [
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  "import { readForm } from '../src/form.js';",
  '',
  "test('이름이 비어 있으면 받지 않는다', () => {",
  "  assert.equal(readForm({ name: '  ' }).ok, false);",
  '  assert.equal(readForm({}).ok, false);',
  '});',
  '',
  "test('이름 앞뒤의 빈칸은 뗀다', () => {",
  "  assert.equal(readForm({ name: ' 우철 ' }).name, '우철');",
  '});',
  '',
].join('\n');

/** The files 1번 "changed" in a practice round: [{ path, before, after }], null meaning the file is not there. */
export function sampleChanges(round) {
  if (round === 1) {
    return [
      { path: 'src/form.js', before: null, after: FORM_1 },
      { path: 'src/messages.js', before: MESSAGES_0, after: MESSAGES_1 },
    ];
  }
  if (round === 2) {
    return [
      { path: 'src/form.js', before: FORM_1, after: FORM_2 },
      { path: 'test/form.test.js', before: null, after: TEST_2 },
    ];
  }
  if (round === 3) return [{ path: 'src/messages.js', before: MESSAGES_1, after: MESSAGES_3 }];
  const note = (n) => FORM_2.replace('// 가입 양식에서 이름을 읽습니다.', `// 가입 양식에서 이름을 읽습니다. (${n}번째 손봄)`);
  return [{ path: 'src/form.js', before: round === 4 ? FORM_2 : note(round - 1), after: note(round) }];
}
