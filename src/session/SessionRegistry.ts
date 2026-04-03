/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {BrowserSession} from './BrowserSession.js';
import {DEFAULT_SESSION_ID, type BrowserSessionConfig} from './types.js';

export class SessionRegistry {
  private sessions = new Map<string, BrowserSession>();
  private activeSessionId: string = DEFAULT_SESSION_ID;

  getActiveSessionId(): string {
    return this.activeSessionId;
  }

  setActiveSessionId(id: string): void {
    if (!this.sessions.has(id)) {
      throw new Error(`Session not found: ${id}`);
    }
    this.activeSessionId = id;
  }

  listSessions(): BrowserSession[] {
    return Array.from(this.sessions.values());
  }

  hasSession(id: string): boolean {
    return this.sessions.has(id);
  }

  getSession(id: string): BrowserSession | undefined {
    return this.sessions.get(id);
  }

  getSessionOrThrow(id: string): BrowserSession {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error(`Session not found: ${id}`);
    }
    return session;
  }

  createSession(config: BrowserSessionConfig, id?: string): BrowserSession {
    const sessionId = id ?? this.generateSessionId(config);
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session already exists: ${sessionId}`);
    }

    const session = new BrowserSession(
      sessionId,
      config,
      sessionId === DEFAULT_SESSION_ID,
    );
    this.sessions.set(sessionId, session);
    return session;
  }

  resolveSessionId(explicitId?: string): string {
    return explicitId ?? this.activeSessionId;
  }

  async ensureSession(id: string): Promise<BrowserSession> {
    const existing = this.sessions.get(id);
    if (existing) {
      return existing;
    }

    if (id === DEFAULT_SESSION_ID) {
      return this.createSession({mode: 'launch'}, DEFAULT_SESSION_ID);
    }

    throw new Error(`Session not found: ${id}`);
  }

  async disconnectSession(id: string, opts?: {force?: boolean}): Promise<void> {
    const session = this.getSessionOrThrow(id);

    // Mark closing first to prevent new requests via beginRequest() gate
    session.state = 'closing';

    if (!opts?.force && session.inFlightRequests > 0) {
      // Rollback state if we can't disconnect
      session.state = 'active';
      throw new Error(
        `Cannot disconnect session "${id}" with ${session.inFlightRequests} in-flight request(s).`,
      );
    }

    await session.dispose();
    if (this.activeSessionId === id) {
      this.activeSessionId = DEFAULT_SESSION_ID;
    }
  }

  async removeSession(id: string, opts?: {force?: boolean}): Promise<void> {
    if (id === DEFAULT_SESSION_ID) {
      throw new Error('Cannot remove default session');
    }

    await this.disconnectSession(id, opts);
    this.sessions.delete(id);
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.sessions.values(), async session => {
        await session.dispose();
      }),
    );
    this.sessions.clear();
    this.activeSessionId = DEFAULT_SESSION_ID;
  }

  beginRequest(id: string): () => void {
    return this.getSessionOrThrow(id).beginRequest();
  }

  private generateSessionId(config: BrowserSessionConfig): string {
    if (config.browserURL) {
      try {
        const url = new URL(config.browserURL);
        return `${url.hostname}_${url.port}`;
      } catch {
        // fall through
      }
    }
    if (config.wsEndpoint) {
      try {
        const url = new URL(config.wsEndpoint);
        return `${url.hostname}_${url.port}`;
      } catch {
        // fall through
      }
    }
    return `session_${Date.now()}`;
  }
}
