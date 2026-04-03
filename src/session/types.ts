/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

export type BrowserSessionState = 'active' | 'disconnected' | 'closing';

export interface BrowserSessionConfig {
  mode: 'connect' | 'launch';
  browserURL?: string;
  wsEndpoint?: string;
  wsHeaders?: Record<string, string>;
  headless?: boolean;
  executablePath?: string;
  channel?: 'stable' | 'canary' | 'beta' | 'dev';
  isolated?: boolean;
  userDataDir?: string;
  viewport?: {
    width: number;
    height: number;
  };
  args?: string[];
  acceptInsecureCerts?: boolean;
  devtools?: boolean;
  useStealthScripts?: boolean;
}

export const DEFAULT_SESSION_ID = 'default';
