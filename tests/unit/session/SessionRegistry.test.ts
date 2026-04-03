/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'node:assert';
import {afterEach, describe, it} from 'node:test';

import {SessionRegistry} from '../../../src/session/SessionRegistry.js';
import {DEFAULT_SESSION_ID} from '../../../src/session/types.js';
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

describe('SessionRegistry', () => {
  let registry: SessionRegistry;

  afterEach(async () => {
    // Avoid actual browser cleanup — sessions hold mocked BrowserManagers
  });

  it('createSession registers and retrieves a session', () => {
    registry = new SessionRegistry();
    const session = registry.createSession(connectConfig, 'sess1');
    assert.strictEqual(session.id, 'sess1');
    assert.strictEqual(registry.hasSession('sess1'), true);
    assert.strictEqual(registry.getSession('sess1'), session);
    assert.strictEqual(registry.getSessionOrThrow('sess1'), session);
  });

  it('createSession throws on duplicate id', () => {
    registry = new SessionRegistry();
    registry.createSession(connectConfig, 'dup');
    assert.throws(
      () => registry.createSession(connectConfig, 'dup'),
      /Session already exists: dup/,
    );
  });

  it('createSession auto-generates id from browserURL', () => {
    registry = new SessionRegistry();
    const session = registry.createSession({
      mode: 'connect',
      browserURL: 'http://192.168.1.5:9333',
    });
    assert.strictEqual(session.id, '192.168.1.5_9333');
  });

  it('createSession auto-generates id from wsEndpoint', () => {
    registry = new SessionRegistry();
    const session = registry.createSession({
      mode: 'connect',
      wsEndpoint: 'ws://localhost:9222/devtools/browser/abc',
    });
    assert.strictEqual(session.id, 'localhost_9222');
  });

  it('createSession falls back to timestamp-based id', () => {
    registry = new SessionRegistry();
    const session = registry.createSession(launchConfig);
    assert.ok(session.id.startsWith('session_'));
  });

  it('getSessionOrThrow throws for missing session', () => {
    registry = new SessionRegistry();
    assert.throws(
      () => registry.getSessionOrThrow('nope'),
      /Session not found: nope/,
    );
  });

  it('listSessions returns all sessions', () => {
    registry = new SessionRegistry();
    registry.createSession(connectConfig, 'a');
    registry.createSession(launchConfig, 'b');
    const list = registry.listSessions();
    assert.strictEqual(list.length, 2);
    const ids = list.map(s => s.id).sort();
    assert.deepStrictEqual(ids, ['a', 'b']);
  });

  it('resolveSessionId returns explicit or active', () => {
    registry = new SessionRegistry();
    assert.strictEqual(registry.resolveSessionId(), DEFAULT_SESSION_ID);
    assert.strictEqual(registry.resolveSessionId('custom'), 'custom');
  });

  it('setActiveSessionId validates existence', () => {
    registry = new SessionRegistry();
    assert.throws(
      () => registry.setActiveSessionId('ghost'),
      /Session not found: ghost/,
    );
    registry.createSession(connectConfig, 'real');
    registry.setActiveSessionId('real');
    assert.strictEqual(registry.getActiveSessionId(), 'real');
  });

  it('removeSession rejects default session', async () => {
    registry = new SessionRegistry();
    registry.createSession(launchConfig, DEFAULT_SESSION_ID);
    await assert.rejects(
      async () => registry.removeSession(DEFAULT_SESSION_ID),
      /Cannot remove default session/,
    );
  });

  it('removeSession disposes and deletes non-default session', async () => {
    registry = new SessionRegistry();
    const session = registry.createSession(connectConfig, 'removable');
    // Mock browserManager.close to avoid real browser interaction
    let closeCalled = false;
    session.browserManager.close = async () => { closeCalled = true; };
    registry.setActiveSessionId('removable');

    await registry.removeSession('removable');
    assert.strictEqual(closeCalled, true);
    assert.strictEqual(registry.hasSession('removable'), false);
    // Active falls back to default
    assert.strictEqual(registry.getActiveSessionId(), DEFAULT_SESSION_ID);
  });

  it('removeSession rejects when in-flight requests exist without force', async () => {
    registry = new SessionRegistry();
    const session = registry.createSession(connectConfig, 'busy');
    session.browserManager.close = async () => {};
    session.beginRequest(); // 1 in-flight
    await assert.rejects(
      async () => registry.removeSession('busy'),
      /in-flight request/,
    );
    // Force works
    await registry.removeSession('busy', {force: true});
    assert.strictEqual(registry.hasSession('busy'), false);
  });

  it('beginRequest delegates to session', () => {
    registry = new SessionRegistry();
    const session = registry.createSession(connectConfig, 'req');
    const release = registry.beginRequest('req');
    assert.strictEqual(session.inFlightRequests, 1);
    release();
    assert.strictEqual(session.inFlightRequests, 0);
  });

  it('closeAll disposes all sessions and resets state', async () => {
    registry = new SessionRegistry();
    const s1 = registry.createSession(connectConfig, 'x');
    const s2 = registry.createSession(launchConfig, 'y');
    let closed = 0;
    s1.browserManager.close = async () => { closed++; };
    s2.browserManager.close = async () => { closed++; };
    registry.setActiveSessionId('x');

    await registry.closeAll();
    assert.strictEqual(closed, 2);
    assert.strictEqual(registry.listSessions().length, 0);
    assert.strictEqual(registry.getActiveSessionId(), DEFAULT_SESSION_ID);
  });

  it('ensureSession creates default if missing', async () => {
    registry = new SessionRegistry();
    const session = await registry.ensureSession(DEFAULT_SESSION_ID);
    assert.strictEqual(session.id, DEFAULT_SESSION_ID);
    assert.strictEqual(session.isDefault, true);
  });

  it('ensureSession throws for non-default missing session', async () => {
    registry = new SessionRegistry();
    await assert.rejects(
      async () => registry.ensureSession('nonexistent'),
      /Session not found: nonexistent/,
    );
  });
});
