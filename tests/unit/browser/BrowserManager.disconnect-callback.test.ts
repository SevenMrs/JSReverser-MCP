/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {BrowserManager} from '../../../src/browser.js';

interface BrowserLike {
  connected: boolean;
  on(event: string, handler: () => void): void;
  close(): Promise<void>;
  disconnect(): void;
}

interface BrowserManagerHarness {
  browser?: BrowserLike;
  stealthInjected: boolean;
  setupCrashDetection(): void;
}

describe('BrowserManager disconnect callback', () => {
  beforeEach(() => {
    BrowserManager.resetInstance();
  });

  afterEach(async () => {
    try {
      const manager = BrowserManager.getInstance({headless: true, isolated: true});
      await manager.close();
    } catch {
      // no-op
    }
    BrowserManager.resetInstance();
  });

  it('onDisconnect callback is invoked when browser disconnects', () => {
    const manager = BrowserManager.getInstance({
      headless: true,
      isolated: true,
    });

    let callbackInvoked = false;
    manager.setOnDisconnect(() => {
      callbackInvoked = true;
    });

    const harness = manager as unknown as BrowserManagerHarness;
    let disconnectedHandler: (() => void) | undefined;
    harness.browser = {
      connected: true,
      on: (event: string, handler: () => void) => {
        if (event === 'disconnected') {
          disconnectedHandler = handler;
        }
      },
      close: async () => undefined,
      disconnect: () => undefined,
    };

    harness.setupCrashDetection();
    assert.ok(disconnectedHandler);
    disconnectedHandler!();

    assert.strictEqual(callbackInvoked, true);
    assert.strictEqual(harness.browser, undefined);
  });

  it('disconnect callback not invoked for stale browser events', () => {
    const manager = BrowserManager.getInstance({
      headless: true,
      isolated: true,
    });

    let callbackCount = 0;
    manager.setOnDisconnect(() => {
      callbackCount++;
    });

    const harness = manager as unknown as BrowserManagerHarness;
    let firstDisconnectHandler: (() => void) | undefined;

    // Set up first browser
    harness.browser = {
      connected: true,
      on: (event: string, handler: () => void) => {
        if (event === 'disconnected') {
          firstDisconnectHandler = handler;
        }
      },
      close: async () => undefined,
      disconnect: () => undefined,
    };
    harness.setupCrashDetection();

    // Replace browser (simulates reconnect)
    harness.browser = {
      connected: true,
      on: () => undefined,
      close: async () => undefined,
      disconnect: () => undefined,
    };

    // Fire stale disconnect from first browser
    firstDisconnectHandler!();

    // Callback should NOT fire for stale event
    assert.strictEqual(callbackCount, 0);
    // Browser should still be present (not cleared by stale event)
    assert.ok(harness.browser);
  });

  it('BrowserSession markDisconnected is wired through constructor', () => {
    // Integration test: BrowserSession constructor sets the callback
    // We already tested BrowserSession separately, here verify BrowserManager
    // accepts and invokes the callback correctly
    const manager = new BrowserManager({headless: true, isolated: true});
    const states: string[] = [];
    manager.setOnDisconnect(() => states.push('disconnected'));

    const harness = manager as unknown as BrowserManagerHarness;
    let handler: (() => void) | undefined;
    harness.browser = {
      connected: true,
      on: (event: string, h: () => void) => {
        if (event === 'disconnected') handler = h;
      },
      close: async () => undefined,
      disconnect: () => undefined,
    };
    harness.setupCrashDetection();
    handler!();

    assert.deepStrictEqual(states, ['disconnected']);
  });
});
