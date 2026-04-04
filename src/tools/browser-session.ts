/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {SessionRegistry} from '../session/SessionRegistry.js';
import {DEFAULT_SESSION_ID, type BrowserSessionConfig} from '../session/types.js';
import {zod} from '../third_party/index.js';

import {ToolCategory} from './categories.js';
import {defineTool, type Context} from './ToolDefinition.js';

interface BrowserSessionToolsAccessor {
  registry: SessionRegistry;
  getContextForSession: (sessionId: string) => Promise<Context>;
  disposeSessionContext: (sessionId: string) => Promise<void>;
}

let registryAccessor: BrowserSessionToolsAccessor | undefined;

export function initBrowserSessionTools(
  accessor: BrowserSessionToolsAccessor,
): void {
  registryAccessor = accessor;
}

function getRegistryAccessor(): BrowserSessionToolsAccessor {
  if (!registryAccessor) {
    throw new Error('Browser session tools not initialized');
  }
  return registryAccessor;
}

export const browserConnect = defineTool({
  name: 'browser_connect',
  description:
    'Connect to a remote Chrome browser via debugging URL or WebSocket endpoint. Creates a new browser session.',
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    selfManagedContext: true,
  },
  schema: {
    browserSessionId: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Custom session ID. Auto-generated from endpoint if omitted.',
      ),
    browserUrl: zod
      .string()
      .optional()
      .describe('Chrome debugging URL (e.g., http://127.0.0.1:9222)'),
    wsEndpoint: zod.string().optional().describe('WebSocket endpoint URL'),
    wsHeaders: zod
      .record(zod.string(), zod.string())
      .optional()
      .describe('Headers for WebSocket connection'),
    setActive: zod
      .boolean()
      .optional()
      .describe('Set as the active session (default: true)'),
  },
  handler: async (request, response) => {
    const {registry, getContextForSession, disposeSessionContext} = getRegistryAccessor();
    const params = request.params;

    if (!params.browserUrl && !params.wsEndpoint) {
      throw new Error('Either browserUrl or wsEndpoint is required');
    }

    if (params.browserSessionId === DEFAULT_SESSION_ID) {
      throw new Error(`Cannot use reserved session ID "${DEFAULT_SESSION_ID}". Omit browserSessionId to auto-generate.`);
    }

    const config: BrowserSessionConfig = {
      mode: 'connect',
      browserURL: params.browserUrl,
      wsEndpoint: params.wsEndpoint,
      wsHeaders: params.wsHeaders,
    };

    const session = registry.createSession(config, params.browserSessionId);
    try {
      const browser = await session.ensureBrowser();
      await getContextForSession(session.id);

      if (params.setActive !== false) {
        registry.setActiveSessionId(session.id);
      }

      const pages = await browser.pages();

      response.appendResponseLine(
        JSON.stringify(
          {
            browserSessionId: session.id,
            state: session.state,
            active: registry.getActiveSessionId() === session.id,
            pagesCount: pages.length,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      // Rollback: clean up context/runtime then remove session
      try { await disposeSessionContext(session.id); } catch { /* ignore */ }
      try { await registry.removeSession(session.id, {force: true}); } catch { /* ignore */ }
      throw error;
    }
  },
});

export const browserLaunch = defineTool({
  name: 'browser_launch',
  description:
    'Launch a new local Chrome browser instance. Creates a new browser session. Use this when no browser is running — no manual Chrome startup needed.',
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    selfManagedContext: true,
  },
  schema: {
    browserSessionId: zod
      .string()
      .min(1)
      .optional()
      .describe('Custom session ID. Auto-generated if omitted.'),
    headless: zod
      .boolean()
      .optional()
      .describe('Run in headless mode (default: true)'),
    executablePath: zod.string().optional().describe('Path to Chrome executable'),
    channel: zod
      .enum(['stable', 'canary', 'beta', 'dev'])
      .optional()
      .describe('Chrome release channel'),
    isolated: zod
      .boolean()
      .optional()
      .describe('Use isolated profile (default: true)'),
    args: zod.array(zod.string()).optional().describe('Additional Chrome arguments'),
    setActive: zod
      .boolean()
      .optional()
      .describe('Set as the active session (default: true)'),
  },
  handler: async (request, response) => {
    const {registry, getContextForSession, disposeSessionContext} = getRegistryAccessor();
    const params = request.params;

    if (params.browserSessionId === DEFAULT_SESSION_ID) {
      throw new Error(`Cannot use reserved session ID "${DEFAULT_SESSION_ID}". Omit browserSessionId to auto-generate.`);
    }

    const config: BrowserSessionConfig = {
      mode: 'launch',
      headless: params.headless ?? true,
      executablePath: params.executablePath,
      channel: params.channel,
      isolated: params.isolated ?? true,
      args: params.args,
    };

    const session = registry.createSession(config, params.browserSessionId);
    try {
      const browser = await session.ensureBrowser();
      await getContextForSession(session.id);

      if (params.setActive !== false) {
        registry.setActiveSessionId(session.id);
      }

      const pages = await browser.pages();

      response.appendResponseLine(
        JSON.stringify(
          {
            browserSessionId: session.id,
            state: session.state,
            active: registry.getActiveSessionId() === session.id,
            pagesCount: pages.length,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      // Rollback: clean up context/runtime then remove session
      try { await disposeSessionContext(session.id); } catch { /* ignore */ }
      try { await registry.removeSession(session.id, {force: true}); } catch { /* ignore */ }
      throw error;
    }
  },
});

export const browserList = defineTool({
  name: 'browser_list',
  description: 'List all browser sessions with their status.',
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: true,
    selfManagedContext: true,
  },
  schema: {},
  handler: async (_request, response) => {
    const {registry} = getRegistryAccessor();
    const sessions = registry.listSessions();
    const activeId = registry.getActiveSessionId();

    response.appendResponseLine(
      JSON.stringify(
        {
          activeSessionId: activeId,
          sessions: sessions.map(session => ({
            id: session.id,
            state: session.state,
            isDefault: session.isDefault,
            active: session.id === activeId,
            mode: session.config.mode,
            endpoint:
              session.config.browserURL ??
              session.config.wsEndpoint ??
              'local',
            createdAt: session.createdAt,
            lastUsedAt: session.lastUsedAt,
          })),
        },
        null,
        2,
      ),
    );
  },
});

export const browserSelect = defineTool({
  name: 'browser_select',
  description:
    'Switch the active browser session. Subsequent tool calls will use this session.',
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    selfManagedContext: true,
  },
  schema: {
    browserSessionId: zod
      .string()
      .min(1)
      .describe('The session ID to activate'),
  },
  handler: async (request, response) => {
    const {registry} = getRegistryAccessor();
    registry.setActiveSessionId(request.params.browserSessionId);

    response.appendResponseLine(
      JSON.stringify(
        {
          activeSessionId: registry.getActiveSessionId(),
        },
        null,
        2,
      ),
    );
  },
});

export const browserDisconnect = defineTool({
  name: 'browser_disconnect',
  description: 'Disconnect from a browser session and clean up resources.',
  annotations: {
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    selfManagedContext: true,
  },
  schema: {
    browserSessionId: zod
      .string()
      .optional()
      .describe('Session to disconnect. Defaults to active session.'),
    force: zod
      .boolean()
      .optional()
      .describe('Force disconnect even if requests are in-flight (default: false)'),
  },
  handler: async (request, response) => {
    const {registry, disposeSessionContext} = getRegistryAccessor();
    const sessionId =
      request.params.browserSessionId ?? registry.getActiveSessionId();

    if (sessionId === DEFAULT_SESSION_ID) {
      throw new Error(
        'Cannot disconnect the default session. Use browser_connect to create additional sessions.',
      );
    }

    // Remove session first (validates in-flight requests), then clean up context/runtime
    await registry.removeSession(sessionId, {force: request.params.force});
    await disposeSessionContext(sessionId);

    response.appendResponseLine(
      JSON.stringify(
        {
          disconnected: sessionId,
          activeSessionId: registry.getActiveSessionId(),
        },
        null,
        2,
      ),
    );
  },
});
