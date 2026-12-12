// The usage cap. T3 Code shows a subscription's usage on its own screens but gives scripts no way to read it,
// so this program counts what it can see for sure: the agent calls it made itself this week, measured
// against a weekly budget the person sets. The week starts on Monday, in local time.

import { weekStart } from './util.js';

export function createUsage(store, now = () => new Date()) {
  function current() {
    const week = weekStart(now());
    const saved = store.getUsage();
    return saved.weekStart === week ? saved : { weekStart: week, turns: 0 };
  }

  return {
    add(turns = 1) {
      const usage = current();
      usage.turns += turns;
      store.saveUsage(usage);
      return usage;
    },
    snapshot() {
      const usage = current();
      const budget = store.getSettings().weeklyTurnBudget;
      return {
        weekStart: usage.weekStart,
        turns: usage.turns,
        budget,
        percent: Math.min(999, Math.round((usage.turns / budget) * 100)),
      };
    },
    percent() {
      return this.snapshot().percent;
    },
  };
}
