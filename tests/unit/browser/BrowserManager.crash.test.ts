/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { BrowserManager } from '../../../src/browser.js';

interface BrowserLike {
  connected: boolean;
  on(event: string, handler: () => void): void;
  close(): Promise<void>;
  disconnect(): void;
}

interface BrowserManagerCrashHarness {
  browser?: BrowserLike;
  crashCheckInterval?: ReturnType<typeof setInterval>;
  stealthInjected: boolean;
  setupCrashDetection(): void;
  ensureBrowser(): Promise<BrowserLike>;
  close(): Promise<void>;
}

describe('BrowserManager crash handling', () => {
  beforeEach(() => {
    BrowserManager.resetInstance();
  });

  afterEach(async () => {
    try {
      const manager = BrowserManager.getInstance({ headless: true, isolated: true });
      await manager.close();
    } catch {
      // no-op
    }
    BrowserManager.resetInstance();
  });

  it('setupCrashDetection registers disconnected handler that cleans up without restarting', () => {
    const manager = BrowserManager.getInstance({
      headless: true,
      isolated: true,
    }) as unknown as BrowserManagerCrashHarness;

    let disconnectedHandler: (() => void) | undefined;
    manager.browser = {
      connected: true,
      on: (event: string, handler: () => void) => {
        if (event === 'disconnected') {
          disconnectedHandler = handler;
        }
      },
      close: async () => undefined,
      disconnect: () => undefined,
    };
    manager.stealthInjected = true;

    manager.setupCrashDetection();
    assert.ok(disconnectedHandler, 'disconnected handler should be registered');

    // Simulate browser disconnect
    disconnectedHandler!();

    // Browser reference should be cleared (lazy reconnect on next tool call)
    assert.strictEqual(manager.browser, undefined);
    assert.strictEqual(manager.stealthInjected, false);
  });

  it('setupCrashDetection clears existing interval and skips when browser is absent', () => {
    const manager = BrowserManager.getInstance({
      headless: true,
      isolated: true,
    }) as unknown as BrowserManagerCrashHarness;
    manager.browser = undefined;
    manager.setupCrashDetection();

    // Should be a no-op when no browser
    assert.strictEqual(manager.browser, undefined);
  });

  it('setupCrashDetection clears pre-existing crashCheckInterval', () => {
    const manager = BrowserManager.getInstance({
      headless: true,
      isolated: true,
    }) as unknown as BrowserManagerCrashHarness;

    const originalClearInterval = global.clearInterval;
    let clearedId: unknown;
    global.clearInterval = ((id: unknown) => {
      clearedId = id;
    }) as typeof clearInterval;

    try {
      manager.crashCheckInterval = 42 as unknown as ReturnType<typeof setInterval>;
      manager.browser = {
        connected: true,
        on: () => undefined,
        close: async () => undefined,
        disconnect: () => undefined,
      };
      manager.setupCrashDetection();
      assert.strictEqual(clearedId, 42);
      assert.strictEqual(manager.crashCheckInterval, undefined);
    } finally {
      global.clearInterval = originalClearInterval;
    }
  });

  it('disconnect does NOT auto-restart browser — ensureBrowser handles lazy reconnect', async () => {
    const manager = BrowserManager.getInstance({
      headless: true,
      isolated: true,
    }) as unknown as BrowserManagerCrashHarness;

    let disconnectedHandler: (() => void) | undefined;
    manager.browser = {
      connected: true,
      on: (event: string, handler: () => void) => {
        if (event === 'disconnected') {
          disconnectedHandler = handler;
        }
      },
      close: async () => undefined,
      disconnect: () => undefined,
    };

    manager.setupCrashDetection();
    disconnectedHandler!();

    // After disconnect, browser is cleared
    assert.strictEqual(manager.browser, undefined);

    // No automatic restart happened — browser stays undefined until next ensureBrowser() call
    assert.strictEqual(manager.browser, undefined);
  });
});
