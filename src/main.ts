/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import './polyfill.js';

import type {Channel} from './browser.js';
import {ensureBrowserConnected, ensureBrowserLaunched, resolveAutoConnectTarget} from './browser.js';
import {executeKnowledgeCliCommand, parseArguments} from './cli.js';
import {features} from './features.js';
import {loadIssueDescriptions} from './issue-descriptions.js';
import {logger, saveLogsToFile} from './logger.js';
import {McpContext} from './McpContext.js';
import {McpResponse} from './McpResponse.js';
import {SessionRegistry, DEFAULT_SESSION_ID} from './session/index.js';
import type {BrowserSessionConfig} from './session/index.js';
import {
  McpServer,
  StdioServerTransport,
  type CallToolResult,
  SetLevelRequestSchema,
} from './third_party/index.js';
import * as jshookAnalyzerTools from './tools/analyzer.js';
import * as advisorTools from './tools/advisor.js';
import * as browserSessionTools from './tools/browser-session.js';
import {initBrowserSessionTools} from './tools/browser-session.js';
import {ToolCategory} from './tools/categories.js';
import * as jshookCollectorTools from './tools/collector.js';
import * as consoleTools from './tools/console.js';
import * as debuggerTools from './tools/debugger.js';
import * as diagnosticsTools from './tools/diagnostics.js';
import * as jshookDomTools from './tools/dom.js';
import * as frameTools from './tools/frames.js';
import * as jshookHookTools from './tools/hook.js';
import * as networkTools from './tools/network.js';
import * as jshookPageTools from './tools/page.js';
import * as pagesTools from './tools/pages.js';
import * as jshookRebuildTools from './tools/rebuild.js';
import {getJSHookRuntime, attachBrowserToRuntime, disposeJSHookRuntime, disposeAllJSHookRuntimes} from './tools/runtime.js';
import * as screenshotTools from './tools/screenshot.js';
import * as scriptTools from './tools/script.js';
import * as jshookStealthTools from './tools/stealth.js';
import * as orchestratorTools from './tools/orchestrator.js';
import * as taskTools from './tools/task.js';
import * as taskManagerTools from './tools/task-manager.js';
import type {ToolDefinition} from './tools/ToolDefinition.js';
import {ToolRegistry} from './tools/ToolRegistry.js';
import * as websocketTools from './tools/websocket.js';
import * as workflowTools from './tools/workflows.js';
import {ErrorCodes, formatError} from './utils/errors.js';
import {TokenBudgetManager} from './utils/TokenBudgetManager.js';
import {ToolExecutionScheduler} from './utils/ToolExecutionScheduler.js';

// If moved update release-please config
// x-release-please-start-version
const VERSION = '2.0.3';
// x-release-please-end

export const args = parseArguments(VERSION);

if (await executeKnowledgeCliCommand(args)) {
  process.exit(0);
}

const logFile = args.logFile ? saveLogsToFile(args.logFile) : undefined;

logger(`Starting Chrome DevTools MCP Server v${VERSION}`);
const server = new McpServer(
  {
    name: 'chrome_devtools',
    title: 'Chrome DevTools MCP server',
    version: VERSION,
  },
  {capabilities: {logging: {}}},
);
server.server.setRequestHandler(SetLevelRequestSchema, () => {
  return {};
});

// Per-session context cache (keyed by session ID)
const contextBySession = new Map<string, McpContext>();
const contextInitPromises = new Map<string, Promise<McpContext>>();
let defaultSessionInitPromise: Promise<void> | undefined;

async function initDefaultSession(): Promise<void> {
  if (sessionRegistry.hasSession(DEFAULT_SESSION_ID)) return;

  const devtools = args.experimentalDevtools ?? false;
  const extraArgs: string[] = (args.chromeArg ?? []).map(String);
  if (args.proxyServer) {
    extraArgs.push(`--proxy-server=${args.proxyServer}`);
  }

  const autoConnectTarget =
    !args.browserUrl && !args.wsEndpoint && args.autoConnect
      ? await resolveAutoConnectTarget()
      : undefined;

  const config: BrowserSessionConfig =
    args.browserUrl || args.wsEndpoint || autoConnectTarget
      ? {
          mode: 'connect',
          browserURL: args.browserUrl ?? autoConnectTarget?.browserURL,
          wsEndpoint: args.wsEndpoint ?? autoConnectTarget?.wsEndpoint,
          wsHeaders: args.wsHeaders,
          devtools,
        }
      : {
          mode: 'launch',
          headless: args.headless,
          executablePath: args.executablePath,
          channel: args.channel as Channel,
          isolated: args.isolated,
          viewport: args.viewport,
          args: extraArgs,
          acceptInsecureCerts: args.acceptInsecureCerts,
          devtools,
        };

  sessionRegistry.createSession(config, DEFAULT_SESSION_ID);
}

async function getContextForSession(sessionId: string): Promise<McpContext> {
  if (
    sessionId === DEFAULT_SESSION_ID &&
    !sessionRegistry.hasSession(DEFAULT_SESSION_ID)
  ) {
    // Use singleton promise to prevent concurrent default session creation
    if (!defaultSessionInitPromise) {
      defaultSessionInitPromise = initDefaultSession().finally(() => {
        defaultSessionInitPromise = undefined;
      });
    }
    await defaultSessionInitPromise;
  }

  const session = sessionRegistry.getSessionOrThrow(sessionId);
  const browser = await session.ensureBrowser();
  session.lastUsedAt = Date.now();

  const existingContext = contextBySession.get(sessionId);
  if (existingContext && existingContext.browser === browser) {
    return existingContext;
  }

  // Use per-session init lock to prevent concurrent McpContext creation
  const pending = contextInitPromises.get(sessionId);
  if (pending) {
    return pending;
  }

  const initPromise = (async () => {
    // Dispose old context if browser changed
    existingContext?.dispose();

    const devtools = args.experimentalDevtools ?? false;
    const newContext = await McpContext.from(
      browser,
      logger,
      {
        experimentalDevToolsDebugging: devtools,
        experimentalIncludeAllPages: args.experimentalIncludeAllPages,
      },
      undefined,
      sessionId,
    );

    contextBySession.set(sessionId, newContext);

    // Inject the browser into JSHookRuntime so it reuses the same
    // Chrome process instead of spawning a second one.
    getJSHookRuntime(newContext);
    attachBrowserToRuntime(sessionId, browser);

    return newContext;
  })();

  contextInitPromises.set(sessionId, initPromise);
  try {
    return await initPromise;
  } finally {
    contextInitPromises.delete(sessionId);
  }
}
export {getContextForSession};

async function disposeSessionContext(sessionId: string): Promise<void> {
  const ctx = contextBySession.get(sessionId);
  if (ctx) {
    ctx.dispose();
    contextBySession.delete(sessionId);
  }
  await disposeJSHookRuntime(sessionId);
}

async function disposeAllSessionContexts(): Promise<void> {
  for (const [id, ctx] of contextBySession) {
    ctx.dispose();
  }
  contextBySession.clear();
  await disposeAllJSHookRuntimes();
}

const logDisclaimers = () => {
  console.error(
    `JSReverser-MCP exposes content of the browser instance to the MCP clients allowing them to inspect,
debug, and modify any data in the browser or DevTools.
Avoid sharing sensitive or personal information that you do not want to share with MCP clients.`,
  );
};

const toolScheduler = new ToolExecutionScheduler();
const tokenBudgetManager = TokenBudgetManager.getInstance();
const sessionRegistry = new SessionRegistry();
export {sessionRegistry};
initBrowserSessionTools({
  registry: sessionRegistry,
  getContextForSession,
  disposeSessionContext,
});
const toolCanonicalSourceOverrides: Record<string, string> = {};

function createTraceId(toolName: string): string {
  return `${toolName}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function withTraceIdContent(content: CallToolResult['content'], traceId: string): CallToolResult['content'] {
  return [
    {
      type: 'text',
      text: JSON.stringify({traceId}, null, 2),
    },
    ...content,
  ];
}

function logToolEvent(traceId: string, toolName: string, phase: string, details: Record<string, unknown> = {}): void {
  logger(JSON.stringify({
    type: 'tool_event',
    traceId,
    tool: toolName,
    phase,
    ...details,
  }));
}

function registerTool(tool: ToolDefinition): void {
  if (
    tool.annotations.category === ToolCategory.NETWORK &&
    args.categoryNetwork === false
  ) {
    return;
  }
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      inputSchema: tool.schema,
      annotations: tool.annotations,
    },
    async (params): Promise<CallToolResult> => {
      return toolScheduler.execute(tool.annotations.readOnlyHint, async () => {
        const traceId = createTraceId(tool.name);
        const startedAt = Date.now();
        let releaseRequest: (() => void) | undefined;
        try {
          logToolEvent(traceId, tool.name, 'request', {params});

          let context: McpContext | undefined;
          if (tool.annotations.selfManagedContext) {
            // Self-managed tools (browser session tools) handle their own context
            logToolEvent(traceId, tool.name, 'self_managed_context');
          } else {
            const sessionId = sessionRegistry.resolveSessionId();
            releaseRequest = sessionRegistry.beginRequest(sessionId);
            context = await getContextForSession(sessionId);
            logToolEvent(traceId, tool.name, 'context_resolved');
            await context.detectOpenDevToolsWindows();
            getJSHookRuntime(context).bindPageContext(() => context!.getSelectedPage());
          }

          const response = new McpResponse();
          await tool.handler(
            {
              params,
            },
            response,
            context as McpContext,
          );
          try {
            const content = context
              ? await response.handle(tool.name, context)
              : await response.handleWithoutContext(tool.name);
            const wrapped = withTraceIdContent(content, traceId);
            tokenBudgetManager.recordToolCall(tool.name, params, content);
            logToolEvent(traceId, tool.name, 'success', {durationMs: Date.now() - startedAt});
            return {
              content: wrapped,
            };
          } catch (error) {
            const formatted = formatError(error, ErrorCodes.TOOL_EXECUTION_ERROR, {
              tool: tool.name,
              traceId,
            });
            tokenBudgetManager.recordToolCall(tool.name, params, formatted);
            logToolEvent(traceId, tool.name, 'response_error', {durationMs: Date.now() - startedAt, error: formatted});

            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({traceId, ...formatted}, null, 2),
                },
              ],
              isError: true,
            };
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logToolEvent(traceId, tool.name, 'handler_error', {error: message, durationMs: Date.now() - startedAt});
          throw err;
        } finally {
          releaseRequest?.();
        }
      });
    },
  );
}

function isToolDefinition(value: unknown): value is ToolDefinition {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ToolDefinition>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.description === 'string' &&
    typeof candidate.handler === 'function' &&
    typeof candidate.annotations === 'object' &&
    candidate.annotations !== null &&
    typeof candidate.schema === 'object' &&
    candidate.schema !== null
  );
}

function asTools(module: object): ToolDefinition[] {
  return Object.values(module).filter(isToolDefinition);
}

const toolSources: Array<{source: string; tools: ToolDefinition[]}> = [
  {source: 'console', tools: asTools(consoleTools)},
  {source: 'debugger', tools: asTools(debuggerTools)},
  {source: 'diagnostics', tools: asTools(diagnosticsTools)},
  {source: 'advisor', tools: asTools(advisorTools)},
  {source: 'frames', tools: asTools(frameTools)},
  {source: 'network', tools: asTools(networkTools)},
  {source: 'pages', tools: asTools(pagesTools)},
  {source: 'browserSession', tools: asTools(browserSessionTools)},
  {source: 'screenshot', tools: asTools(screenshotTools)},
  {source: 'script', tools: asTools(scriptTools)},
  {source: 'orchestrator', tools: asTools(orchestratorTools)},
  {source: 'task', tools: asTools(taskTools)},
  {source: 'taskManager', tools: asTools(taskManagerTools)},
  {source: 'jshookCollector', tools: asTools(jshookCollectorTools)},
  {source: 'jshookAnalyzer', tools: asTools(jshookAnalyzerTools)},
  {source: 'jshookHook', tools: asTools(jshookHookTools)},
  {source: 'jshookStealth', tools: asTools(jshookStealthTools)},
  {source: 'jshookDom', tools: asTools(jshookDomTools)},
  {source: 'jshookPage', tools: asTools(jshookPageTools)},
  {source: 'jshookRebuild', tools: asTools(jshookRebuildTools)},
  {source: 'websocket', tools: asTools(websocketTools)},
  {source: 'workflow', tools: asTools(workflowTools)},
];

const tools = toolSources.flatMap((entry) =>
  entry.tools.map((tool) => ({
    source: entry.source,
    tool,
  })),
);

function applyCanonicalSelection(allTools: Array<{source: string; tool: ToolDefinition}>): ToolDefinition[] {
  const selected = new Map<string, {source: string; tool: ToolDefinition}>();
  for (const entry of allTools) {
    const existing = selected.get(entry.tool.name);
    if (!existing) {
      selected.set(entry.tool.name, entry);
      continue;
    }

    const preferSource = toolCanonicalSourceOverrides[entry.tool.name];
    if (preferSource && entry.source === preferSource) {
      selected.set(entry.tool.name, entry);
    }
  }
  return Array.from(selected.values()).map((entry) => entry.tool);
}

const registry = new ToolRegistry();
registry.registerMany(applyCanonicalSelection(tools));

const registeredTools = registry.values();
registeredTools.sort((a, b) => {
  return a.name.localeCompare(b.name);
});

for (const tool of registeredTools) {
  const aliases = registry.aliasesFor(tool.name);
  if (aliases.length > 0) {
    tool.aliases = aliases;
  }
  registerTool(tool);
  for (const alias of aliases) {
    registerTool({
      ...tool,
      name: alias,
      aliases: [],
      description: `${tool.description} (alias of ${tool.name})`,
    });
  }
}

if (features.issues) {
  await loadIssueDescriptions();
}
const transport = new StdioServerTransport();
await server.connect(transport);
logger('Chrome DevTools MCP Server connected');
logDisclaimers();

// Ensure Chrome cleanup on MCP server exit
function shutdownBrowser(): void {
  for (const session of sessionRegistry.listSessions()) {
    try {
      session.browserManager.forceKillProcess();
    } catch {
      // already dead
    }
  }
}

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger(`Received ${signal}, shutting down...`);
  disposeAllSessionContexts()
    .catch(() => {})
    .then(() => sessionRegistry.closeAll())
    .catch(() => {})
    .finally(() => {
      process.exit(0);
    });
  setTimeout(() => process.exit(1), 3000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('exit', shutdownBrowser);
