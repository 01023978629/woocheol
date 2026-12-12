// Everything the program remembers lives in one folder of small JSON files (default ~/.loop-ai).
// Files are written to a temporary name first and then renamed, so a crash never leaves half a file.

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ALERTS, cleanAlerts } from './alerts.js';
import { VERDICT_SCHEMA } from './verdict.js';
import { clamp } from './util.js';

export const DEFAULT_SETTINGS = {
  t3Command: 't3',
  practice: false,
  defaultProject: '',
  agents: {
    claude: { provider: 'claudeAgent', model: '' },
    codex: { provider: 'codex', model: '' },
  },
  weeklyTurnBudget: 100,
  retries: 2,
  retryWaitSec: 20,
  turnTimeoutMin: 60,
  theme: 'dark',
  alerts: DEFAULT_ALERTS,
};

function text(value, max, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.replace(/\u0000/g, '').trim().slice(0, max);
}

export function cleanSettings(input, base = DEFAULT_SETTINGS) {
  const src = input && typeof input === 'object' ? input : {};
  const agent = (key) => ({
    provider: text(src.agents?.[key]?.provider, 80, base.agents[key].provider) || DEFAULT_SETTINGS.agents[key].provider,
    model: text(src.agents?.[key]?.model, 120, base.agents[key].model),
  });
  return {
    t3Command: text(src.t3Command, 400, base.t3Command) || 't3',
    practice: typeof src.practice === 'boolean' ? src.practice : base.practice,
    defaultProject: text(src.defaultProject, 600, base.defaultProject),
    agents: { claude: agent('claude'), codex: agent('codex') },
    weeklyTurnBudget: clamp(src.weeklyTurnBudget, 4, 5000, base.weeklyTurnBudget),
    retries: clamp(src.retries, 0, 5, base.retries),
    retryWaitSec: clamp(src.retryWaitSec, 0, 600, base.retryWaitSec),
    turnTimeoutMin: clamp(src.turnTimeoutMin, 1, 720, base.turnTimeoutMin),
    theme: src.theme === 'light' || src.theme === 'dark' ? src.theme : base.theme,
    alerts: cleanAlerts(src.alerts, base.alerts || DEFAULT_ALERTS),
  };
}

/** Rules of one loop, cleaned to the ranges the screens offer. Returns the problems instead of throwing. */
export function cleanLoop(input, base = {}) {
  const src = { ...base, ...(input && typeof input === 'object' ? input : {}) };
  const loop = {
    name: text(src.name, 60),
    goal: text(src.goal, 4000),
    projectPath: text(src.projectPath, 600),
    first: src.first === 'codex' ? 'codex' : 'claude',
    maxRounds: clamp(src.maxRounds, 2, 9, 3),
    capPercent: clamp(src.capPercent, 10, 100, 60),
    stallStop: src.stallStop !== false,
    needTests: src.needTests !== false,
    needZero: src.needZero !== false,
  };
  const problems = [];
  if (!loop.goal) problems.push({ field: 'goal', message: '목표를 적어 주세요.' });
  if (!loop.projectPath) problems.push({ field: 'projectPath', message: '작업할 프로젝트 폴더를 적어 주세요.' });
  if (!loop.name) loop.name = loop.goal.split(/\r?\n/)[0].slice(0, 24) || '새 루프';
  return { loop, problems };
}

export function createStore(dir = process.env.LOOP_AI_HOME || join(homedir(), '.loop-ai')) {
  const runsDir = join(dir, 'runs');
  const changesDir = join(dir, 'changes');
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(changesDir, { recursive: true });

  const file = (name) => join(dir, name);

  function read(name, fallback) {
    try {
      return JSON.parse(readFileSync(file(name), 'utf8'));
    } catch {
      return fallback;
    }
  }

  let seq = 0;
  function write(name, value, pretty = true) {
    seq += 1;
    const tmp = `${file(name)}.${process.pid}.${seq}.tmp`;
    writeFileSync(tmp, pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value), 'utf8');
    renameSync(tmp, file(name));
  }

  const schemaPath = file('verdict.schema.json');
  write('verdict.schema.json', VERDICT_SCHEMA);

  return {
    dir,
    schemaPath,

    getSettings() {
      return cleanSettings(read('settings.json', {}));
    },
    saveSettings(next) {
      const settings = cleanSettings(next, this.getSettings());
      write('settings.json', settings);
      return settings;
    },

    getLoops() {
      const loops = read('loops.json', []);
      return Array.isArray(loops) ? loops : [];
    },
    saveLoops(loops) {
      write('loops.json', loops);
    },

    getSchedule() {
      const s = read('schedule.json', {});
      return {
        slots: s.slots && typeof s.slots === 'object' ? s.slots : {},
        fired: s.fired && typeof s.fired === 'object' ? s.fired : {},
        log: Array.isArray(s.log) ? s.log : [],
      };
    },
    saveSchedule(schedule) {
      write('schedule.json', schedule);
    },

    getUsage() {
      const u = read('usage.json', {});
      return { weekStart: typeof u.weekStart === 'string' ? u.weekStart : '', turns: Number(u.turns) || 0 };
    },
    saveUsage(usage) {
      write('usage.json', usage);
    },

    /** Alerts already raised, newest first, and the time up to which the person has seen them. */
    getAlerts() {
      const a = read('alerts.json', {});
      return {
        items: Array.isArray(a.items) ? a.items.filter((item) => item && typeof item.showAt === 'string') : [],
        seenAt: typeof a.seenAt === 'string' ? a.seenAt : '',
      };
    },
    saveAlerts(alerts) {
      write('alerts.json', alerts);
    },

    saveRun(run) {
      write(join('runs', `${run.id}.json`), run);
    },
    getRun(id) {
      if (!/^[A-Za-z0-9-]+$/.test(String(id))) return null;
      return read(join('runs', `${id}.json`), null);
    },
    listRuns() {
      const runs = [];
      for (const name of readdirSync(runsDir)) {
        if (!name.endsWith('.json')) continue;
        const run = read(join('runs', name), null);
        if (run?.id) runs.push(run);
      }
      runs.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
      return runs;
    },
    deleteRun(id) {
      if (!/^[A-Za-z0-9-]+$/.test(String(id))) return;
      rmSync(file(join('runs', `${id}.json`)), { force: true });
      rmSync(file(join('changes', `${id}.json`)), { force: true });
    },

    /** What 1번 changed in each round of a run, kept apart from the run record because it can be large. */
    saveChanges(id, data) {
      if (!/^[A-Za-z0-9-]+$/.test(String(id))) return;
      write(join('changes', `${id}.json`), data, false);
    },
    getChanges(id) {
      if (!/^[A-Za-z0-9-]+$/.test(String(id))) return null;
      return read(join('changes', `${id}.json`), null);
    },
  };
}
