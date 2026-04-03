/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert';
import {describe, it} from 'node:test';

/**
 * Import a fresh copy of runtime.ts to avoid module-level singleton leaking
 * between test files.
 */
async function importFreshRuntime(tag: string) {
  return import(`../../../src/tools/runtime.js?isolation=${tag}_${Date.now()}`);
}

describe('JSHookRuntime session isolation', () => {
  it('different session IDs produce distinct runtime instances', async () => {
    const mod = await importFreshRuntime('distinct');
    const runtimeA = mod.getJSHookRuntime({getSessionId: () => 'sess-a'});
    const runtimeB = mod.getJSHookRuntime({getSessionId: () => 'sess-b'});

    assert.notStrictEqual(runtimeA, runtimeB);
    assert.notStrictEqual(runtimeA.collector, runtimeB.collector);
    assert.notStrictEqual(runtimeA.hookManager, runtimeB.hookManager);
  });

  it('same session ID returns cached runtime', async () => {
    const mod = await importFreshRuntime('cached');
    const first = mod.getJSHookRuntime({getSessionId: () => 'same'});
    const second = mod.getJSHookRuntime({getSessionId: () => 'same'});
    assert.strictEqual(first, second);
  });

  it('disposeJSHookRuntime removes only the target session', async () => {
    const mod = await importFreshRuntime('dispose');
    const runtimeA = mod.getJSHookRuntime({getSessionId: () => 'keep'});
    mod.getJSHookRuntime({getSessionId: () => 'remove'});

    await mod.disposeJSHookRuntime('remove');

    // 'keep' still exists
    const stillThere = mod.getJSHookRuntime({getSessionId: () => 'keep'});
    assert.strictEqual(stillThere, runtimeA);

    // 'remove' gets a fresh instance
    const fresh = mod.getJSHookRuntime({getSessionId: () => 'remove'});
    assert.notStrictEqual(fresh, runtimeA);
  });

  it('disposeAllJSHookRuntimes clears everything', async () => {
    const mod = await importFreshRuntime('disposeAll');
    const rtA = mod.getJSHookRuntime({getSessionId: () => 'x'});
    const rtB = mod.getJSHookRuntime({getSessionId: () => 'y'});

    await mod.disposeAllJSHookRuntimes();

    // Both should produce new instances
    const newA = mod.getJSHookRuntime({getSessionId: () => 'x'});
    const newB = mod.getJSHookRuntime({getSessionId: () => 'y'});
    assert.notStrictEqual(newA, rtA);
    assert.notStrictEqual(newB, rtB);
  });

  it('no-arg getJSHookRuntime uses default session ID', async () => {
    const mod = await importFreshRuntime('noarg');
    const defaultRt = mod.getJSHookRuntime();
    const explicitDefault = mod.getJSHookRuntime({getSessionId: () => 'default'});
    assert.strictEqual(defaultRt, explicitDefault);
  });
});
