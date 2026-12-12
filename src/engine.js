// The loop itself: 1 builds, 2 reviews, and the two take turns until the review passes or a stop rule ends the run.
// The engine keeps everything it knows in the `run` record and saves after every change, so a run can be
// picked up again from the step it stopped at.

import { builderPrompt, reviewerPrompt, threadTitle, verdictRetryPrompt } from './prompts.js';
import { cut, sleep } from './util.js';
import { judge, parseVerdict } from './verdict.js';

/**
 * Failures worth trying again without a person: the other side may simply be busy or restarting.
 * A timeout is left out on purpose. The agent may still be working, and a second message would only queue behind it.
 */
const RETRYABLE = new Set(['server_down', 'server_unreachable', 'run_failed', 'unknown']);
const ACTIVE_THREAD = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);
const DONE_THREAD = new Set(['completed', 'idle']);

export const END_STATUSES = new Set(['passed', 'stopped', 'error', 'interrupted']);

class LoopStop extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

class LoopFailure extends Error {
  constructor(role, round, error) {
    super(error.message);
    this.role = role;
    this.round = round;
    this.error = error;
  }
}

function iso(ctx) {
  return ctx.now().toISOString();
}

function note(run, ctx, text) {
  run.log.push({ at: iso(ctx), text });
  if (run.log.length > 200) run.log.splice(0, run.log.length - 200);
}

function who(run, role) {
  return `${role === 'builder' ? '1번' : '2번'} ${run.agents[role].label}`;
}

async function finish(run, ctx, status, reason, text) {
  run.status = status;
  run.stopReason = reason;
  run.endedAt = iso(ctx);
  run.waiting = null;
  note(run, ctx, text);
  await ctx.save(run);
  return run;
}

/** Runs before every agent call: a stop, a pause or the usage cap each end or hold the run here. */
async function gate(run, ctx) {
  const { control } = ctx;
  if (control.stopRequested) throw new LoopStop('manual');
  if (control.pauseRequested) {
    run.status = 'paused';
    note(run, ctx, '잠시 멈췄습니다.');
    await ctx.save(run);
    await control.untilResumed();
    if (control.stopRequested) throw new LoopStop('manual');
    run.status = 'running';
    note(run, ctx, '이어서 돌립니다.');
    await ctx.save(run);
  }
  const used = ctx.usage.percent();
  if (used >= run.capPercent) throw new LoopStop('usage_cap');
}

function lastAssistant(shown) {
  const list = shown.messages || [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].role === 'assistant' && list[i].text) return list[i].text;
  }
  return '';
}

/**
 * Follows a thread that is busy or waits for an answer until it settles, by reading it every few seconds.
 * Used when a call came back "needs input" and when a run is picked up again after the program was closed.
 */
async function followThread(run, role, ctx, waitingForInput) {
  const threadId = run.threads[role];
  const deadline = Date.now() + ctx.options.turnTimeoutMs;
  if (waitingForInput) {
    run.status = 'waiting_input';
    run.waiting = { role, threadId, since: iso(ctx) };
    note(run, ctx, `${who(run, role)} 스레드가 답을 기다립니다. T3 Code에서 답해 주세요.`);
    await ctx.save(run);
  }
  try {
    while (true) {
      await sleep(ctx.options.pollMs, ctx.control.signal);
      if (ctx.control.stopRequested) throw new LoopStop('manual');
      const shown = await ctx.driver.showThread({ threadId });
      const late = Date.now() > deadline;
      if (!shown.ok) {
        if (late) return { ok: false, threadId, error: shown.error };
        continue;
      }
      if (shown.pending > 0 || ACTIVE_THREAD.has(shown.status)) {
        if (late) {
          const message = shown.pending > 0 ? '답을 기다리다 시간이 다 됐습니다.' : '에이전트가 정해 둔 시간 안에 끝나지 않았습니다.';
          return { ok: false, threadId, error: { code: shown.pending > 0 ? 'input_timeout' : 'timeout', message } };
        }
        continue;
      }
      if (DONE_THREAD.has(shown.status)) {
        return { ok: true, status: 'completed', threadId, reply: lastAssistant(shown), delivered: false };
      }
      const message = shown.error || `스레드가 ${shown.status} 상태로 끝났습니다.`;
      return { ok: false, threadId, error: { code: 'run_failed', message } };
    }
  } finally {
    if (waitingForInput && run.status === 'waiting_input') {
      run.status = 'running';
      run.waiting = null;
    }
  }
}

/**
 * A step that was mid-call when the program closed: find out whether the agent got the message,
 * so the same work is not asked for twice.
 */
async function recover(run, round, role, ctx) {
  const step = round[role];
  if (!run.threads[role] && ctx.driver.listThreads) {
    const title = threadTitle(run, role);
    const listed = await ctx.driver.listThreads({ projectPath: run.projectPath });
    const found = listed.ok ? listed.threads.find((t) => t.title === title) : null;
    if (found) run.threads[role] = found.threadId;
  }
  const threadId = run.threads[role];
  if (!threadId) return null;
  const shown = await ctx.driver.showThread({ threadId });
  if (!shown.ok) return null;
  const busy = shown.pending > 0 || ACTIVE_THREAD.has(shown.status);
  const touched = shown.updatedAt && step.startedAt && shown.updatedAt >= step.startedAt;
  if (!busy && !touched) return null;
  note(run, ctx, `${who(run, role)}의 지난 요청을 이어서 확인합니다.`);
  if (busy) return followThread(run, role, ctx, shown.pending > 0);
  if (DONE_THREAD.has(shown.status)) return { ok: true, status: 'completed', threadId, reply: lastAssistant(shown), delivered: false };
  return null;
}

async function call(run, role, prompt, ctx, withSchema) {
  const agent = run.agents[role];
  const common = {
    prompt,
    schemaPath: withSchema ? ctx.options.schemaPath : undefined,
    signal: ctx.control.signal,
    timeoutMs: ctx.options.turnTimeoutMs,
  };
  let result;
  try {
    result = run.threads[role]
      ? await ctx.driver.sendTurn({ ...common, threadId: run.threads[role] })
      : await ctx.driver.startTurn({
          ...common,
          projectPath: run.projectPath,
          title: threadTitle(run, role),
          provider: agent.provider,
          model: agent.model,
        });
  } catch (error) {
    result = { ok: false, error: { code: 'unknown', message: String(error?.message || error) } };
  }
  if (result.threadId) run.threads[role] = result.threadId;
  if (result.delivered) {
    run.turnsUsed += 1;
    ctx.usage.add(1);
  }
  return result;
}

/** One agent's turn in a round, with the retries the settings allow. */
async function turn(run, round, role, ctx, prompt) {
  const step = round[role];
  // A step cut off mid-call, or one that ran out of time, may have reached the agent: look before asking again.
  const resumed = step.state === 'running' || step.state === 'interrupted' || ['timeout', 'input_timeout'].includes(step.error?.code);
  step.state = 'running';
  step.error = null;
  step.startedAt = step.startedAt || iso(ctx);
  run.current = { round: round.n, role };
  note(run, ctx, `라운드 ${round.n}: ${who(run, role)}${role === 'builder' ? '가 만드는 중입니다.' : '가 검토하는 중입니다.'}`);
  await ctx.save(run);

  let attempts = 0;
  let result = resumed ? await recover(run, round, role, ctx) : null;
  while (true) {
    if (!result) {
      attempts += 1;
      step.attempts = attempts;
      result = await call(run, role, prompt, ctx, role === 'reviewer');
    }
    if (ctx.control.stopRequested) throw new LoopStop('manual');
    if (result.status === 'waiting' && run.threads[role]) {
      result = await followThread(run, role, ctx, true);
    }
    if (result.ok) {
      step.reply = result.reply || '';
      step.output = result.output;
      step.state = 'done';
      step.endedAt = iso(ctx);
      step.retry = null;
      await ctx.save(run);
      return step;
    }
    const error = result.error || { code: 'unknown', message: '알 수 없는 오류' };
    if (RETRYABLE.has(error.code) && attempts <= ctx.options.retries) {
      step.retry = { attempt: attempts, of: ctx.options.retries, message: error.message };
      note(run, ctx, `${who(run, role)} 호출이 실패해 다시 시도합니다 (${attempts} / ${ctx.options.retries}): ${cut(error.message, 160)}`);
      await ctx.save(run);
      await sleep(ctx.options.retryWaitMs, ctx.control.signal);
      if (ctx.control.stopRequested) throw new LoopStop('manual');
      result = null;
      continue;
    }
    step.state = 'error';
    step.error = error;
    throw new LoopFailure(role, round.n, error);
  }
}

async function review(run, round, ctx) {
  const step = await turn(run, round, 'reviewer', ctx, reviewerPrompt(run, round, round.builder.reply));
  let verdict = parseVerdict(step.output, step.reply);
  if (!verdict) {
    note(run, ctx, '2번의 판정을 읽지 못해 판정만 다시 받습니다.');
    await ctx.save(run);
    await gate(run, ctx);
    const again = await call(run, 'reviewer', verdictRetryPrompt(), ctx, true);
    if (again.ok) verdict = parseVerdict(again.output, again.reply);
  }
  if (!verdict) {
    step.state = 'error';
    step.error = { code: 'bad_verdict', message: '2번이 돌려준 판정을 읽지 못했습니다.' };
    throw new LoopFailure('reviewer', round.n, step.error);
  }
  step.verdict = verdict;
  return verdict;
}

function newRound(n) {
  return { n, builder: { state: 'pending' }, reviewer: { state: 'pending' }, result: null, carry: null };
}

/**
 * Runs (or picks up again) one run of a loop. Resolves with the run once it has ended:
 * passed, stopped by a rule or by hand, or stopped by an error.
 */
export async function runLoop(run, ctx) {
  run.status = 'running';
  run.stopReason = null;
  run.endedAt = null;
  run.error = null;
  run.waiting = null;
  if (run.rounds.length === 0) note(run, ctx, `루프를 시작합니다. 목표: ${cut(run.goal, 120)}`);
  await ctx.save(run);

  try {
    while (true) {
      let round = run.rounds[run.rounds.length - 1];
      if (round && round.result === 'pass') {
        return await finish(run, ctx, 'passed', 'passed', `라운드 ${round.n}에서 통과했습니다.`);
      }
      if (!round || round.result === 'back') {
        if (run.rounds.length >= run.maxRounds) {
          return await finish(run, ctx, 'stopped', 'max_rounds', `최대 횟수 ${run.maxRounds}번을 다 돌아 멈췄습니다.`);
        }
        round = newRound(run.rounds.length + 1);
        run.rounds.push(round);
        await ctx.save(run);
      }

      if (round.builder.state !== 'done') {
        await gate(run, ctx);
        const prev = run.rounds[round.n - 2];
        // The folder is looked at before and after 1번's turn, so the screen can show what this round changed.
        if (ctx.changes) await ctx.changes.before(run, round).catch(() => {});
        await turn(run, round, 'builder', ctx, builderPrompt(run, round, prev?.carry));
        if (ctx.changes) {
          round.builder.files = await ctx.changes.after(run, round).catch(() => null);
          await ctx.save(run);
        }
      }

      let verdict = round.reviewer.verdict;
      if (round.reviewer.state !== 'done' || !verdict) {
        await gate(run, ctx);
        verdict = await review(run, round, ctx);
      }

      const judged = judge(verdict, run);
      round.carry = judged.carry;
      if (judged.pass) {
        round.result = 'pass';
        return await finish(run, ctx, 'passed', 'passed', `라운드 ${round.n}에서 통과했습니다.`);
      }
      round.result = 'back';
      note(run, ctx, `라운드 ${round.n}: 고칠 점 ${judged.carry.length}건으로 1번에게 되돌립니다.`);
      await ctx.save(run);

      const prev = run.rounds[round.n - 2];
      if (run.stallStop && prev?.carry && judged.carry.length >= prev.carry.length) {
        return await finish(
          run,
          ctx,
          'stopped',
          'stall',
          `고칠 점이 ${prev.carry.length}건에서 ${judged.carry.length}건으로, 줄지 않아 멈췄습니다.`,
        );
      }
    }
  } catch (error) {
    run.current = run.current || null;
    if (error instanceof LoopStop) {
      const round = run.rounds[run.rounds.length - 1];
      for (const role of ['builder', 'reviewer']) {
        if (round && round[role].state === 'running') round[role].state = 'interrupted';
      }
      if (error.reason === 'usage_cap') {
        return finish(run, ctx, 'stopped', 'usage_cap', `사용량이 상한 ${run.capPercent}%에 닿아 멈췄습니다.`);
      }
      if (ctx.control.stopReason === 'shutdown') {
        return finish(run, ctx, 'interrupted', 'interrupted', '프로그램이 꺼져 멈췄습니다. 이어서 돌릴 수 있습니다.');
      }
      return finish(run, ctx, 'stopped', 'manual', '직접 멈췄습니다.');
    }
    if (error instanceof LoopFailure) {
      run.error = { role: error.role, round: error.round, code: error.error.code, message: error.error.message, at: iso(ctx) };
      return finish(run, ctx, 'error', 'error', `라운드 ${error.round}: ${who(run, error.role)}에서 오류로 멈췄습니다. ${cut(error.error.message, 200)}`);
    }
    run.error = { role: null, round: null, code: 'internal', message: String(error?.stack || error), at: iso(ctx) };
    return finish(run, ctx, 'error', 'error', '프로그램 안에서 오류가 나 멈췄습니다.');
  }
}

/** A fresh run record for a loop. The rules are copied in so the screen can change them while it runs. */
export function makeRun(loop, agents, extras) {
  return {
    id: extras.id,
    tag: extras.tag,
    loopId: loop.id,
    loopName: loop.name,
    goal: loop.goal,
    projectPath: loop.projectPath,
    practice: Boolean(extras.practice),
    trigger: extras.trigger || 'manual',
    agents,
    maxRounds: loop.maxRounds,
    capPercent: loop.capPercent,
    stallStop: loop.stallStop,
    needTests: loop.needTests,
    needZero: loop.needZero,
    status: 'running',
    stopReason: null,
    startedAt: extras.startedAt,
    endedAt: null,
    threads: { builder: null, reviewer: null },
    rounds: [],
    turnsUsed: 0,
    current: null,
    waiting: null,
    error: null,
    log: [],
  };
}
