// Shared set-up for the tests: a throwaway data folder, a manager with fast timings, and a way to wait.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManager } from '../src/manager.js';
import { createSimDriver } from '../src/sim.js';
import { createStore } from '../src/store.js';

export function tempDir(t, prefix = 'loop-ai-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const FAST = { simDelayMs: 2, retryWaitMs: 2, pollMs: 2, turnTimeoutMs: 5000 };

/** A manager in practice mode, so whole runs finish in a few milliseconds without calling anyone. */
export function practiceManager(t, extra = {}) {
  const store = createStore(tempDir(t));
  store.saveSettings({ ...store.getSettings(), practice: true, ...(extra.settings || {}) });
  const manager = createManager({
    store,
    timing: { ...FAST, ...(extra.timing || {}) },
    now: extra.now,
    drivers: extra.drivers || { sim: createSimDriver({ delayMs: extra.simDelayMs ?? 2 }) },
  });
  t.after(() => manager.close());
  return { store, manager };
}

export async function untilEnded(manager, runId, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const run = manager.getRun(runId);
    if (['passed', 'stopped', 'error', 'interrupted'].includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  throw new Error(`run ${runId} did not end in ${ms} ms (status ${manager.getRun(runId).status})`);
}

export async function until(check, ms = 5000) {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  throw new Error('condition was not met in time');
}
