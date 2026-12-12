// Ties the pieces together: the saved loops, the runs in flight, the timetable and the two drivers.
// The web server and the command line both talk to this and nothing else.

import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { createAlerts } from './alerts.js';
import { createChangeTracker, createPracticeTracker } from './changes.js';
import { END_STATUSES, makeRun, runLoop } from './engine.js';
import { cleanSlots, createScheduler, nextSlot } from './scheduler.js';
import { createSimDriver, sampleChanges } from './sim.js';
import { cleanLoop } from './store.js';
import { weekSummary } from './summary.js';
import { createT3Driver } from './t3.js';
import { createUsage } from './usage.js';
import { newId } from './util.js';

const LABEL = { claude: 'Claude', codex: 'Codex' };

export class UserError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function makeControl() {
  const abort = new AbortController();
  let wake = null;
  return {
    stopRequested: false,
    stopReason: null,
    pauseRequested: false,
    get signal() {
      return abort.signal;
    },
    untilResumed() {
      return new Promise((resolve) => {
        wake = resolve;
      });
    },
    pause() {
      this.pauseRequested = true;
    },
    resume() {
      this.pauseRequested = false;
      wake?.();
      wake = null;
    },
    stop(reason = 'manual') {
      this.stopReason = reason;
      this.stopRequested = true;
      abort.abort();
      wake?.();
      wake = null;
    },
  };
}

function summary(run) {
  const last = run.rounds[run.rounds.length - 1];
  return {
    id: run.id,
    loopId: run.loopId,
    loopName: run.loopName,
    goal: run.goal,
    projectPath: run.projectPath,
    practice: run.practice,
    trigger: run.trigger,
    status: run.status,
    stopReason: run.stopReason,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    round: run.rounds.length,
    maxRounds: run.maxRounds,
    current: run.current,
    turnsUsed: run.turnsUsed,
    lastCarry: last?.carry ? last.carry.length : null,
    error: run.error ? { code: run.error.code, message: run.error.message, role: run.error.role, round: run.error.round } : null,
    agents: run.agents,
  };
}

export function createManager({ store, now = () => new Date(), timing = {}, drivers = {} }) {
  const events = new EventEmitter();
  const usage = createUsage(store, now);
  const active = new Map();
  const sim = drivers.sim || createSimDriver({ delayMs: timing.simDelayMs ?? 1500 });
  const notify = (runId) => events.emit('change', { runId: runId || null });
  const alerts = createAlerts({ store, now, notify: () => notify() });
  const changes = {
    real: createChangeTracker({ store, now }),
    practice: createPracticeTracker({ store, now, sample: sampleChanges }),
  };

  function t3() {
    return drivers.t3 || createT3Driver({ command: store.getSettings().t3Command });
  }

  function driverFor(run) {
    return run.practice ? sim : t3();
  }

  function optionsFor() {
    const settings = store.getSettings();
    return {
      retries: settings.retries,
      retryWaitMs: timing.retryWaitMs ?? settings.retryWaitSec * 1000,
      turnTimeoutMs: timing.turnTimeoutMs ?? settings.turnTimeoutMin * 60_000,
      pollMs: timing.pollMs ?? 15_000,
      schemaPath: store.schemaPath,
    };
  }

  function launch(run) {
    const control = makeControl();
    const tell = alerts.follow(run);
    const ctx = {
      driver: driverFor(run),
      usage,
      control,
      now,
      options: optionsFor(),
      changes: run.practice ? changes.practice : changes.real,
      save: async (r) => {
        store.saveRun(r);
        tell(r);
        notify(r.id);
      },
    };
    const promise = runLoop(run, ctx)
      .catch((error) => {
        run.status = 'error';
        run.stopReason = 'error';
        run.endedAt = now().toISOString();
        run.error = { role: null, round: null, code: 'internal', message: String(error?.message || error), at: run.endedAt };
        store.saveRun(run);
        tell(run);
      })
      .finally(() => {
        active.delete(run.id);
        notify(run.id);
      });
    active.set(run.id, { run, control, promise });
    notify(run.id);
    return run;
  }

  function findLoop(id) {
    const loop = store.getLoops().find((l) => l.id === id);
    if (!loop) throw new UserError('loop_not_found', '루프를 찾지 못했습니다.', 404);
    return loop;
  }

  function activeFor(loopId) {
    for (const entry of active.values()) if (entry.run.loopId === loopId) return entry;
    return null;
  }

  function agentsFor(loop, settings) {
    const first = loop.first === 'codex' ? 'codex' : 'claude';
    const second = first === 'claude' ? 'codex' : 'claude';
    const pick = (key) => ({ key, label: LABEL[key], provider: settings.agents[key].provider, model: settings.agents[key].model });
    return { builder: pick(first), reviewer: pick(second) };
  }

  /** What stands between a loop and a real run, in words for the screen. Empty when it can start. */
  function blockers(loop, settings) {
    const list = [];
    if (settings.practice) return list;
    if (!existsSync(loop.projectPath) || !statSync(loop.projectPath).isDirectory()) {
      list.push({ code: 'folder_missing', message: `프로젝트 폴더를 찾지 못했습니다: ${loop.projectPath}` });
    }
    for (const key of ['claude', 'codex']) {
      if (!settings.agents[key].model) {
        list.push({ code: 'model_missing', message: `연결 설정에서 ${LABEL[key]}의 모델을 정해 주세요.` });
      }
    }
    return list;
  }

  const manager = {
    events,
    usage,

    /** Runs the program left unfinished when it was last closed can no longer be followed; say so on their records. */
    init() {
      for (const run of store.listRuns()) {
        if (!END_STATUSES.has(run.status)) {
          run.status = 'interrupted';
          run.stopReason = 'interrupted';
          run.endedAt = run.endedAt || now().toISOString();
          run.log.push({ at: now().toISOString(), text: '프로그램이 꺼져 멈췄습니다. 이어서 돌릴 수 있습니다.' });
          store.saveRun(run);
          alerts.aboutRun('error', run);
        }
      }
    },

    state() {
      const settings = store.getSettings();
      const loops = store.getLoops();
      const runs = store.listRuns();
      const schedule = store.getSchedule();
      const next = nextSlot(schedule.slots, now());
      return {
        settings,
        usage: usage.snapshot(),
        loops: loops.map((loop) => {
          const mine = runs.filter((r) => r.loopId === loop.id);
          const live = activeFor(loop.id);
          const latest = live ? live.run : mine[0];
          return { ...loop, latest: latest ? summary(latest) : null, blockers: blockers(loop, settings) };
        }),
        runs: runs.slice(0, 60).map(summary),
        schedule: { slots: schedule.slots, log: schedule.log.slice(0, 10), next },
        alerts: alerts.snapshot(),
        dataDir: store.dir,
        now: now().toISOString(),
      };
    },

    getRun(id) {
      const live = active.get(id);
      const run = live ? live.run : store.getRun(id);
      if (!run) throw new UserError('run_not_found', '실행 기록을 찾지 못했습니다.', 404);
      return run;
    },

    /** What 1번 changed in one round, for the "변경 내용 보기" screen. */
    getChanges(id, n) {
      const run = manager.getRun(id);
      const round = run.rounds.find((r) => r.n === Number(n));
      if (!round) throw new UserError('round_not_found', '그 라운드를 찾지 못했습니다.', 404);
      const data = store.getChanges(id);
      const kept = data?.rounds?.[round.n] || null;
      const prev = run.rounds[round.n - 2];
      return {
        run: { id: run.id, loopId: run.loopId, loopName: run.loopName, goal: run.goal, practice: run.practice, status: run.status, projectPath: run.projectPath },
        agents: run.agents,
        round: round.n,
        rounds: run.rounds.map((r) => ({ n: r.n, total: data?.rounds?.[r.n]?.total ?? null, done: r.builder.state === 'done' })),
        builderDone: round.builder.state === 'done',
        reply: round.builder.reply || '',
        findings: prev?.carry || [],
        changes: kept,
      };
    },

    /** The weekly summary screen: the last seven days, all loops or one. */
    summary(loopId) {
      const loops = store.getLoops();
      const id = loops.some((l) => l.id === loopId) ? loopId : null;
      return weekSummary({
        runs: store.listRuns(),
        loops,
        slots: store.getSchedule().slots,
        now: now(),
        practice: store.getSettings().practice,
        loopId: id,
      });
    },

    createLoop(input) {
      const { loop, problems } = cleanLoop({ projectPath: store.getSettings().defaultProject, ...input });
      if (problems.length) throw new UserError('invalid', problems[0].message);
      const saved = { id: newId('loop'), ...loop, createdAt: now().toISOString() };
      store.saveLoops([saved, ...store.getLoops()]);
      if (!store.getSettings().defaultProject) store.saveSettings({ ...store.getSettings(), defaultProject: loop.projectPath });
      notify();
      return saved;
    },

    updateLoop(id, input) {
      const current = findLoop(id);
      const { loop, problems } = cleanLoop(input, current);
      if (problems.length) throw new UserError('invalid', problems[0].message);
      const saved = { ...current, ...loop };
      store.saveLoops(store.getLoops().map((l) => (l.id === id ? saved : l)));
      // The stop rules can be changed while a run is going; the engine reads them again every round.
      const live = activeFor(id);
      if (live) {
        live.run.maxRounds = Math.max(saved.maxRounds, live.run.rounds.length);
        live.run.capPercent = saved.capPercent;
        live.run.stallStop = saved.stallStop;
        live.run.needTests = saved.needTests;
        live.run.needZero = saved.needZero;
        store.saveRun(live.run);
      }
      notify(live?.run.id);
      return saved;
    },

    deleteLoop(id) {
      findLoop(id);
      if (activeFor(id)) throw new UserError('busy', '돌아가는 중인 루프는 지울 수 없습니다. 먼저 멈춰 주세요.', 409);
      store.saveLoops(store.getLoops().filter((l) => l.id !== id));
      const schedule = store.getSchedule();
      const slots = Object.fromEntries(Object.entries(schedule.slots).filter(([, loopId]) => loopId !== id));
      store.saveSchedule({ ...schedule, slots });
      notify();
    },

    startLoop(id, { trigger = 'manual' } = {}) {
      const loop = findLoop(id);
      const settings = store.getSettings();
      if (activeFor(id)) throw new UserError('busy', '이 루프는 이미 돌아가는 중입니다.', 409);
      for (const entry of active.values()) {
        if (!settings.practice && !entry.run.practice && entry.run.projectPath === loop.projectPath) {
          throw new UserError('busy', `같은 폴더에서 '${entry.run.loopName}' 루프가 돌아가는 중입니다. 끝난 뒤 시작해 주세요.`, 409);
        }
      }
      const blocked = blockers(loop, settings);
      if (blocked.length) throw new UserError(blocked[0].code, blocked[0].message, 409);
      const used = usage.percent();
      if (used >= loop.capPercent) {
        throw new UserError('usage_cap', `이번 주 사용량이 ${used}%로, 이 루프의 상한 ${loop.capPercent}%에 닿아 시작하지 않았습니다.`, 409);
      }
      const startedAt = now();
      const id36 = startedAt.getTime().toString(36).slice(-5);
      const run = makeRun(loop, agentsFor(loop, settings), {
        id: newId('run'),
        tag: `#${id36}${Math.random().toString(36).slice(2, 4)}`,
        practice: settings.practice,
        trigger,
        startedAt: startedAt.toISOString(),
      });
      store.saveRun(run);
      return launch(run);
    },

    pauseRun(id) {
      const live = active.get(id);
      if (!live) throw new UserError('not_running', '돌아가는 중이 아닙니다.', 409);
      live.control.pause();
      live.run.pauseAsked = true;
      notify(id);
      return live.run;
    },

    resumeRun(id) {
      const live = active.get(id);
      if (!live) throw new UserError('not_running', '돌아가는 중이 아닙니다.', 409);
      live.run.pauseAsked = false;
      live.control.resume();
      notify(id);
      return live.run;
    },

    async stopRun(id) {
      const live = active.get(id);
      if (!live) throw new UserError('not_running', '돌아가는 중이 아닙니다.', 409);
      live.control.stop();
      await live.promise;
      return live.run;
    },

    /** Picks a stopped run up again from the step it stopped at: after an error, a manual stop or the usage cap. */
    continueRun(id) {
      if (active.has(id)) throw new UserError('busy', '이미 돌아가는 중입니다.', 409);
      const run = store.getRun(id);
      if (!run) throw new UserError('run_not_found', '실행 기록을 찾지 못했습니다.', 404);
      const canContinue = run.status === 'error' || run.status === 'interrupted' || (run.status === 'stopped' && ['manual', 'usage_cap'].includes(run.stopReason));
      if (!canContinue) throw new UserError('ended', '이 실행은 끝나서 이어서 돌릴 수 없습니다. 루프를 새로 시작해 주세요.', 409);
      if (activeFor(run.loopId)) throw new UserError('busy', '이 루프는 이미 돌아가는 중입니다.', 409);
      const loop = store.getLoops().find((l) => l.id === run.loopId);
      if (loop) {
        run.maxRounds = Math.max(loop.maxRounds, run.rounds.length);
        run.capPercent = loop.capPercent;
        run.stallStop = loop.stallStop;
      }
      if (usage.percent() >= run.capPercent) {
        throw new UserError('usage_cap', `이번 주 사용량이 상한 ${run.capPercent}%에 닿아 있습니다. 상한을 올리거나 다음 주에 이어서 돌려 주세요.`, 409);
      }
      run.pauseAsked = false;
      run.log.push({ at: now().toISOString(), text: '멈춘 곳에서 이어서 돌립니다.' });
      return launch(run);
    },

    /** The person has looked at the alerts: the count of new ones goes back to zero. */
    alertsSeen() {
      alerts.seen();
      return alerts.snapshot();
    },

    clearAlerts() {
      alerts.clear();
      return alerts.snapshot();
    },

    /** One made-up alert, so the person can see how an alert arrives. It ignores the switches and quiet hours. */
    testAlert() {
      return alerts.raise('test', { title: '시험 알림', text: '알림은 이렇게 옵니다. 루프가 통과하거나 멈추면 이 자리에 알려 드립니다.' }, { always: true });
    },

    setSchedule(slots) {
      const loopIds = new Set(store.getLoops().map((l) => l.id));
      const schedule = store.getSchedule();
      const clean = cleanSlots(slots, loopIds);
      // A cell that changed hands during its own hour should still start the newly placed loop.
      const fired = Object.fromEntries(Object.entries(schedule.fired).filter(([key]) => clean[key] === schedule.slots[key]));
      store.saveSchedule({ ...schedule, slots: clean, fired });
      notify();
      return clean;
    },

    saveSettings(input) {
      const merged = { ...store.getSettings(), ...input, agents: { ...store.getSettings().agents, ...(input?.agents || {}) } };
      const saved = store.saveSettings(merged);
      notify();
      return saved;
    },

    /** Asks T3 Code whether it is reachable and whether the folder is one of its projects. */
    async check(projectPath) {
      const settings = store.getSettings();
      const folder = String(projectPath || settings.defaultProject || '').trim();
      const result = { practice: settings.practice, folder, folderExists: false, command: false, version: '', server: false, error: null, found: { claude: [], codex: [] } };
      if (folder) result.folderExists = existsSync(folder) && statSync(folder).isDirectory();
      if (settings.practice) return { ...result, command: true, server: true, version: '연습 모드' };
      const checked = await t3().check({ projectPath: folder || undefined });
      result.command = Boolean(checked.command);
      result.version = checked.version || '';
      result.server = Boolean(checked.ok);
      result.error = checked.ok ? null : checked.error;
      if (checked.ok) {
        // Models already in use in this project's threads, newest first, as suggestions for the settings screen.
        const sorted = [...checked.threads].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        for (const thread of sorted) {
          for (const key of ['claude', 'codex']) {
            if (thread.provider === settings.agents[key].provider && thread.model && !result.found[key].includes(thread.model)) {
              if (result.found[key].length < 5) result.found[key].push(thread.model);
            }
          }
        }
        result.threadCount = checked.threads.length;
      }
      return result;
    },

    scheduler: null,

    async close() {
      manager.scheduler?.stopTimer();
      const waits = [];
      for (const entry of active.values()) {
        entry.control.stop('shutdown');
        waits.push(entry.promise);
      }
      await Promise.all(waits);
    },
  };

  manager.scheduler = createScheduler({
    store,
    now,
    each: () => alerts.due(),
    start: async (loopId) => {
      try {
        const run = manager.startLoop(loopId, { trigger: 'schedule' });
        alerts.aboutRun('scheduleStart', run);
        return run;
      } catch (error) {
        // A loop that was meant to start and did not is worth knowing about, so it is told with the errors.
        const loop = store.getLoops().find((l) => l.id === loopId);
        alerts.raise('error', {
          loopId,
          loopName: loop?.name || '',
          title: `${loop?.name || '예약한 루프'} · 예약 시작 못 함`,
          text: `예약한 시간에 시작하지 못했습니다. ${error instanceof UserError ? error.message : '프로그램 안에서 오류가 났습니다.'}`,
        });
        throw error;
      }
    },
  });

  return manager;
}
