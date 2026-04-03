/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {BrowserManager, type BrowserManagerConfig} from '../browser.js';

import type {BrowserSessionConfig, BrowserSessionState} from './types.js';

export class BrowserSession {
  readonly id: string;
  readonly config: BrowserSessionConfig;
  readonly isDefault: boolean;

  readonly browserManager: BrowserManager;
  state: BrowserSessionState = 'active';
  readonly createdAt: number;
  lastUsedAt: number;
  inFlightRequests = 0;

  context?: unknown;
  runtime?: unknown;

  constructor(id: string, config: BrowserSessionConfig, isDefault: boolean) {
    this.id = id;
    this.config = {...config};
    this.isDefault = isDefault;
    this.browserManager = new BrowserManager(this.toBrowserManagerConfig(config));
    this.browserManager.setOnDisconnect(() => this.markDisconnected());
    this.createdAt = Date.now();
    this.lastUsedAt = this.createdAt;
  }

  async ensureBrowser() {
    this.lastUsedAt = Date.now();
    const browser = await this.browserManager.ensureBrowser();
    // Restore state after successful reconnect
    if (this.state === 'disconnected') {
      this.state = 'active';
    }
    return browser;
  }

  beginRequest(): () => void {
    if (this.state !== 'active') {
      throw new Error(`Cannot begin request on session "${this.id}" in state "${this.state}"`);
    }
    this.lastUsedAt = Date.now();
    this.inFlightRequests += 1;

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;

      if (this.inFlightRequests > 0) {
        this.inFlightRequests -= 1;
      }
      this.lastUsedAt = Date.now();
    };
  }

  async dispose(): Promise<void> {
    this.state = 'closing';
    await this.browserManager.close();
  }

  markDisconnected(): void {
    this.state = 'disconnected';
  }

  private toBrowserManagerConfig(
    config: BrowserSessionConfig,
  ): BrowserManagerConfig {
    return {
      headless: config.headless,
      executablePath: config.executablePath,
      channel: config.channel,
      isolated: config.isolated,
      userDataDir: config.userDataDir,
      browserURL: config.browserURL,
      wsEndpoint: config.wsEndpoint,
      wsHeaders: config.wsHeaders,
      useStealthScripts: config.useStealthScripts,
      acceptInsecureCerts: config.acceptInsecureCerts,
      viewport: config.viewport,
      args: config.args,
      devtools: config.devtools,
    };
  }
}
