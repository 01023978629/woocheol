// Alerts: a short note each time a loop passes, stops, fails, waits for an answer, starts on schedule or goes
// back a round. They are kept in a small file and shown inside the program; the page can also hand them to the
// computer's own notifications. Nothing here sends anything off this computer.

import { reasonOf } from './summary.js';
import { newId } from './util.js';

export const ALERT_KINDS = ['passed', 'stopped', 'error', 'needsInput', 'scheduleStart', 'roundBack'];

export const DEFAULT_ALERTS = {
  events: { passed: true, stopped: true, error: true, needsInput: true, scheduleStart: true, roundBack: false },
  desktop: false,
  quiet: { on: true, start: 23, end: 8 },
};

const LIMITS = new Set(['max_rounds', 'stall', 'usage_cap']);
const KEEP = 100;

const hour = (value, fallback) => (Number.isInteger(value) && value >= 0 && value <= 23 ? value : fallback);
const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback);

/** Alert settings cleaned to what the screen offers; anything missing keeps the value it had. */
export function cleanAlerts(input, base = DEFAULT_ALERTS) {
  const src = input && typeof input === 'object' ? input : {};
  const events = {};
  for (const kind of ALERT_KINDS) events[kind] = bool(src.events?.[kind], base.events[kind]);
  return {
    events,
    desktop: bool(src.desktop, base.desktop),
    quiet: {
      on: bool(src.quiet?.on, base.quiet.on),
      start: hour(src.quiet?.start, base.quiet.start),
      end: hour(src.quiet?.end, base.quiet.end),
    },
  };
}

/** Whether `date` falls inside the quiet hours. The hours may run past midnight (23 to 8). */
export function inQuiet(date, quiet) {
  if (!quiet.on || quiet.start === quiet.end) return false;
  const h = date.getHours();
  return quiet.start < quiet.end ? h >= quiet.start && h < quiet.end : h >= quiet.start || h < quiet.end;
}

/** The next time the quiet hours end after `date`. */
export function quietEnd(date, quiet) {
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), quiet.end);
  if (end <= date) end.setDate(end.getDate() + 1);
  return end;
}

/** The words of an alert about a run. Written here, never copied from what an agent said. */
export function runAlert(kind, run) {
  const n = run.rounds.length;
  const name = run.loopName;
  switch (kind) {
    case 'passed':
      return { title: `${name} · 통과`, text: `라운드 ${n}에서 통과했습니다. 확인만 하면 됩니다.` };
    case 'stopped': {
      const why =
        run.stopReason === 'max_rounds'
          ? `최대 횟수 ${run.maxRounds}번을 다 돌았지만 통과하지 못했습니다.`
          : run.stopReason === 'stall'
            ? `고칠 점이 줄지 않아 라운드 ${n}에서 멈췄습니다.`
            : `사용량이 상한 ${run.capPercent}%에 닿아 멈췄습니다.`;
      return { title: `${name} · 멈춤`, text: why };
    }
    case 'error':
      return run.status === 'interrupted'
        ? { title: `${name} · 꺼져서 멈춤`, text: '프로그램이 꺼져 멈췄습니다. 이어서 돌릴 수 있습니다.' }
        : { title: `${name} · 오류로 멈춤`, text: `라운드 ${n || 1}에서 멈췄습니다. 이유: ${reasonOf(run)}. 이어서 돌릴 수 있습니다.` };
    case 'needsInput': {
      const role = run.waiting?.role === 'reviewer' ? 'reviewer' : 'builder';
      const who = `${role === 'builder' ? '1번' : '2번'} ${run.agents?.[role]?.label || ''}`.trim();
      return { title: `${name} · 답을 기다림`, text: `${who} 스레드가 답을 기다립니다. T3 Code에서 답해 주세요.` };
    }
    case 'scheduleStart':
      return { title: `${name} · 예약 시작`, text: '예약한 시간이 되어 돌기 시작했습니다.' };
    case 'roundBack': {
      const back = run.rounds[n - 2];
      const count = back?.carry ? back.carry.length : 0;
      return { title: `${name} · 라운드 ${n - 1} 되돌아감`, text: `고칠 점 ${count}건이 있어 1번에게 되돌아갔습니다. 지금 라운드 ${n}입니다.` };
    }
    default:
      return { title: name, text: '' };
  }
}

export function createAlerts({ store, now = () => new Date(), notify = () => {} }) {
  let checked = now().toISOString();

  /** Keeps one alert. An event that is switched off keeps nothing; quiet hours hold it until they end. */
  function raise(kind, fields, { always = false } = {}) {
    const prefs = store.getSettings().alerts;
    if (!always && !prefs.events[kind]) return null;
    const t = now();
    const hold = !always && inQuiet(t, prefs.quiet);
    const alert = {
      id: newId('alert'),
      at: t.toISOString(),
      showAt: (hold ? quietEnd(t, prefs.quiet) : t).toISOString(),
      kind,
      loopId: fields.loopId || null,
      loopName: fields.loopName || '',
      runId: fields.runId || null,
      title: String(fields.title || '').slice(0, 120),
      text: String(fields.text || '').slice(0, 400),
    };
    const data = store.getAlerts();
    store.saveAlerts({ ...data, items: [alert, ...data.items].slice(0, KEEP) });
    notify();
    return alert;
  }

  const aboutRun = (kind, run) => raise(kind, { loopId: run.loopId, loopName: run.loopName, runId: run.id, ...runAlert(kind, run) });

  return {
    raise,
    aboutRun,

    /**
     * Returns a function to call each time a run is saved. It compares the run with how it last looked and
     * raises the alerts that the difference calls for. A stop the person asked for raises none.
     */
    follow(run) {
      let status = run.status;
      let rounds = run.rounds.length;
      return (r) => {
        if (r.rounds.length > rounds) {
          // A round going back is told when the next round starts, so the last round of a run that then
          // stops is told once, as the stop.
          if (r.rounds[r.rounds.length - 2]?.result === 'back') aboutRun('roundBack', r);
          rounds = r.rounds.length;
        }
        if (r.status === status) return;
        status = r.status;
        if (r.status === 'passed') aboutRun('passed', r);
        else if (r.status === 'stopped' && LIMITS.has(r.stopReason)) aboutRun('stopped', r);
        else if (r.status === 'error') aboutRun('error', r);
        else if (r.status === 'waiting_input') aboutRun('needsInput', r);
      };
    },

    /** What the screens get: alerts whose time has come, how many are new, and how many quiet hours still hold. */
    snapshot() {
      const data = store.getAlerts();
      const t = now().toISOString();
      const shown = data.items.filter((a) => a.showAt <= t).sort((a, b) => (a.showAt < b.showAt ? 1 : a.showAt > b.showAt ? -1 : 0));
      const held = data.items.filter((a) => a.showAt > t);
      return {
        items: shown.slice(0, 30),
        unread: shown.filter((a) => a.showAt > data.seenAt).length,
        seenAt: data.seenAt,
        held: held.length,
        nextRelease: held.length ? held.map((a) => a.showAt).sort()[0] : null,
      };
    },

    seen() {
      const data = store.getAlerts();
      store.saveAlerts({ ...data, seenAt: now().toISOString() });
      notify();
    },

    clear() {
      const data = store.getAlerts();
      const t = now().toISOString();
      // Alerts that quiet hours still hold have not been shown yet, so they stay.
      store.saveAlerts({ ...data, items: data.items.filter((a) => a.showAt > t), seenAt: t });
      notify();
    },

    /** Called on the clock: tells the screens when held alerts have come due since the last look. */
    due() {
      const t = now().toISOString();
      const any = store.getAlerts().items.some((a) => a.showAt > checked && a.showAt <= t);
      checked = t;
      if (any) notify();
      return any;
    },
  };
}
