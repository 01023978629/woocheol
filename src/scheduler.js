// The weekly timetable: seven days by twenty-four hours, each cell holding at most one loop.
// While the program is on, a loop starts once during its hour. An hour the program slept through is skipped.

import { mondayIndex, ymd } from './util.js';

export const DAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'];

export function slotKey(day, hour) {
  return `${day}-${hour}`;
}

/** Keeps only well-formed cells that point at a loop that still exists. */
export function cleanSlots(slots, loopIds) {
  const clean = {};
  if (!slots || typeof slots !== 'object') return clean;
  for (const [key, loopId] of Object.entries(slots)) {
    const m = /^([0-6])-(\d{1,2})$/.exec(key);
    if (!m || Number(m[2]) > 23) continue;
    if (typeof loopId !== 'string' || !loopIds.has(loopId)) continue;
    clean[slotKey(Number(m[1]), Number(m[2]))] = loopId;
  }
  return clean;
}

/** The next cell that will fire after `from`, looking one week ahead. */
export function nextSlot(slots, from) {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours());
  for (let i = 1; i <= 7 * 24; i += 1) {
    const at = new Date(start.getTime());
    at.setHours(start.getHours() + i);
    const loopId = slots[slotKey(mondayIndex(at), at.getHours())];
    if (loopId) return { at: at.toISOString(), loopId, day: mondayIndex(at), hour: at.getHours() };
  }
  return null;
}

export function createScheduler({ store, now = () => new Date(), start, each = null }) {
  let timer = null;

  /** Looks at the clock once. Returns what it did, mainly so tests can see it. */
  async function tick() {
    const t = now();
    // Anything else that goes by the clock, such as alerts held during quiet hours.
    if (each) each(t);
    const key = slotKey(mondayIndex(t), t.getHours());
    const schedule = store.getSchedule();
    const loopId = schedule.slots[key];
    if (!loopId) return null;
    const stamp = `${ymd(t)} ${String(t.getHours()).padStart(2, '0')}`;
    if (schedule.fired[key] === stamp) return null;
    schedule.fired[key] = stamp;
    let entry;
    try {
      const run = await start(loopId);
      entry = { at: t.toISOString(), key, loopId, started: true, runId: run.id };
    } catch (error) {
      entry = { at: t.toISOString(), key, loopId, started: false, reason: String(error?.message || error) };
    }
    schedule.log = [entry, ...schedule.log].slice(0, 50);
    // Read again before saving: the timetable may have been edited on screen while the loop started.
    const latest = store.getSchedule();
    store.saveSchedule({ slots: latest.slots, fired: { ...latest.fired, [key]: stamp }, log: schedule.log });
    return entry;
  }

  return {
    tick,
    startTimer(everyMs = 30_000) {
      if (timer) return;
      timer = setInterval(() => {
        tick().catch(() => {});
      }, everyMs);
      timer.unref?.();
      tick().catch(() => {});
    },
    stopTimer() {
      clearInterval(timer);
      timer = null;
    },
  };
}
