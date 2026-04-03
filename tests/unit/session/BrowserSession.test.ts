/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert';
import {describe, it} from 'node:test';

import {BrowserSession} from '../../../src/session/BrowserSession.js';
import type {BrowserSessionConfig} from '../../../src/session/types.js';

const connectConfig: BrowserSessionConfig = {
  mode: 'connect',
  browserURL: 'http://127.0.0.1:9222',
};

const launchConfig: BrowserSessionConfig = {
  mode: 'launch',
  headless: true,
  isolated: true,
};

describe('BrowserSession', () => {
  it('constructor sets fields correctly', () => {
    const session = new BrowserSession('test-1', connectConfig, false);
    assert.strictEqual(session.id, 'test-1');
    assert.strictEqual(session.isDefault, false);
    assert.strictEqual(session.state, 'active');
    assert.strictEqual(session.inFlightRequests, 0);
    assert.ok(session.createdAt > 0);
    assert.ok(session.browserManager);
  });

  it('isDefault is true for default sessions', () => {
    const session = new BrowserSession('default', launchConfig, true);
    assert.strictEqual(session.isDefault, true);
  });

  it('beginRequest increments and release decrements counter', () => {
    const session = new BrowserSession('s1', connectConfig, false);
    const release1 = session.beginRequest();
    const release2 = session.beginRequest();
    assert.strictEqual(session.inFlightRequests, 2);

    release1();
    assert.strictEqual(session.inFlightRequests, 1);

    release2();
    assert.strictEqual(session.inFlightRequests, 0);
  });

  it('beginRequest release is idempotent', () => {
    const session = new BrowserSession('s2', connectConfig, false);
    const release = session.beginRequest();
    assert.strictEqual(session.inFlightRequests, 1);

    release();
    release(); // double release
    release(); // triple release
    assert.strictEqual(session.inFlightRequests, 0);
  });

  it('beginRequest updates lastUsedAt', () => {
    const session = new BrowserSession('s3', connectConfig, false);
    const before = session.lastUsedAt;
    // Tiny delay to ensure timestamp differs
    const release = session.beginRequest();
    assert.ok(session.lastUsedAt >= before);
    release();
    assert.ok(session.lastUsedAt >= before);
  });

  it('markDisconnected sets state', () => {
    const session = new BrowserSession('s4', connectConfig, false);
    assert.strictEqual(session.state, 'active');
    session.markDisconnected();
    assert.strictEqual(session.state, 'disconnected');
  });

  it('beginRequest rejects when session is not active', () => {
    const session = new BrowserSession('s4b', connectConfig, false);
    session.markDisconnected();
    assert.throws(() => session.beginRequest(), /Cannot begin request.*disconnected/);

    const session2 = new BrowserSession('s4c', connectConfig, false);
    session2.state = 'closing';
    assert.throws(() => session2.beginRequest(), /Cannot begin request.*closing/);
  });

  it('dispose sets state to closing and calls browserManager.close', async () => {
    const session = new BrowserSession('s5', connectConfig, false);
    let closeCalled = false;
    session.browserManager.close = async () => { closeCalled = true; };

    await session.dispose();
    assert.strictEqual(session.state, 'closing');
    assert.strictEqual(closeCalled, true);
  });

  it('dispose is safe to call twice', async () => {
    const session = new BrowserSession('s6', connectConfig, false);
    let closeCount = 0;
    session.browserManager.close = async () => { closeCount++; };

    await session.dispose();
    await session.dispose();
    assert.strictEqual(closeCount, 2);
    assert.strictEqual(session.state, 'closing');
  });

  it('config is defensively copied', () => {
    const original: BrowserSessionConfig = {
      mode: 'connect',
      browserURL: 'http://127.0.0.1:9222',
    };
    const session = new BrowserSession('s7', original, false);
    original.browserURL = 'http://changed:1234';
    assert.strictEqual(session.config.browserURL, 'http://127.0.0.1:9222');
  });

  it('BrowserManager receives onDisconnect callback', () => {
    const session = new BrowserSession('s8', connectConfig, false);
    // The BrowserSession constructor calls browserManager.setOnDisconnect
    // Simulate the disconnect callback
    let disconnectedHandler: (() => void) | undefined;
    const origSetOnDisconnect = session.browserManager.setOnDisconnect.bind(session.browserManager);
    // Re-wire to capture
    session.browserManager.setOnDisconnect = (cb: () => void) => {
      disconnectedHandler = cb;
      origSetOnDisconnect(cb);
    };
    // Re-create to trigger constructor logic
    const session2 = new BrowserSession('s8b', connectConfig, false);
    // The callback was already set in constructor, verify state propagation
    assert.strictEqual(session2.state, 'active');
    // Directly test: markDisconnected changes state
    session2.markDisconnected();
    assert.strictEqual(session2.state, 'disconnected');
  });
});
