
/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import {AISummarizer} from '../modules/analyzer/AISummarizer.js';
import {CodeAnalyzer} from '../modules/analyzer/CodeAnalyzer.js';
import {BrowserModeManager} from '../modules/browser/BrowserModeManager.js';
import {CodeCollector} from '../modules/collector/CodeCollector.js';
import {DOMInspector} from '../modules/collector/DOMInspector.js';
import {PageController} from '../modules/collector/PageController.js';
import {CryptoDetector} from '../modules/crypto/CryptoDetector.js';
import {Deobfuscator} from '../modules/deobfuscator/Deobfuscator.js';
import {HookManager} from '../modules/hook/HookManager.js';
import {ReverseTaskStore} from '../reverse/ReverseTaskStore.js';
import {LLMService} from '../services/LLMService.js';
import {DEFAULT_SESSION_ID} from '../session/types.js';
import type {Page} from '../third_party/index.js';
import type {PuppeteerConfig} from '../types/index.js';
import {
  CodeCacheAdapter,
  CodeCompressorAdapter,
  DetailedDataManagerAdapter,
} from '../utils/CacheAdapters.js';
import {getBrowserConfig} from '../utils/config.js';
import {DetailedDataManager} from '../utils/detailedDataManager.js';
import {UnifiedCacheManager} from '../utils/UnifiedCacheManager.js';

const runtimeBySession = new Map<string, JSHookRuntime>();

export interface JSHookRuntime {
  browserManager: BrowserModeManager;
  collector: CodeCollector;
  domInspector: DOMInspector;
  pageController: PageController;
  hookManager: HookManager;
  llmService: LLMService;
  analyzer: CodeAnalyzer;
  summarizer: AISummarizer;
  deobfuscator: Deobfuscator;
  cryptoDetector: CryptoDetector;
  reverseTaskStore: ReverseTaskStore;
  bindPageContext: (resolver: () => Page) => void;
  syncPageContext: (page: Page) => void;
  clearPageContext: () => void;
}

function toCollectorConfig(): PuppeteerConfig {
  const browser = getBrowserConfig();
  return {
    headless: browser.headless!,
    timeout: 30000,
    remoteDebuggingUrl: browser.remoteDebuggingUrl,
    useStealthScripts: browser.useStealthScripts,
  };
}

export function getJSHookRuntime(context: {getSessionId(): string}): JSHookRuntime;
export function getJSHookRuntime(): JSHookRuntime;
export function getJSHookRuntime(context?: {getSessionId(): string}): JSHookRuntime {
  const sessionId = context && typeof context.getSessionId === 'function'
    ? context.getSessionId()
    : DEFAULT_SESSION_ID;
  const existing = runtimeBySession.get(sessionId);
  if (existing) {
    return existing;
  }

  // Build new runtime for this session
  const browserManager = new BrowserModeManager({
    remoteDebuggingUrl: process.env.REMOTE_DEBUGGING_URL,
    remoteDebuggingPort: process.env.REMOTE_DEBUGGING_PORT
      ? Number(process.env.REMOTE_DEBUGGING_PORT)
      : 9222,
    useStealthScripts: process.env.USE_STEALTH_SCRIPTS !== 'false',
    autoLaunch: false,
  });

  const collector = new CodeCollector(toCollectorConfig(), browserManager);
  const domInspector = new DOMInspector(collector);
  const pageController = new PageController(collector);
  const hookManager = new HookManager();
  const llmService = new LLMService();
  const detailedDataManager = DetailedDataManager.getInstance();
  const unifiedCacheManager = UnifiedCacheManager.getInstance();
  const reverseTaskStore = new ReverseTaskStore();

  // Register DetailedDataManager once globally (shared across sessions)
  if (!unifiedCacheManager.hasCache('DetailedDataManager')) {
    unifiedCacheManager.registerCache(new DetailedDataManagerAdapter(detailedDataManager));
  }
  // Register per-session caches with session-scoped names
  const codeCacheAdapter = new CodeCacheAdapter(collector.getCache());
  codeCacheAdapter.name = `CodeCache:${sessionId}`;
  const compressorAdapter = new CodeCompressorAdapter(collector.getCompressor());
  compressorAdapter.name = `CodeCompressor:${sessionId}`;
  unifiedCacheManager.registerCache(codeCacheAdapter);
  unifiedCacheManager.registerCache(compressorAdapter);

  const newRuntime: JSHookRuntime = {
    browserManager,
    collector,
    domInspector,
    pageController,
    hookManager,
    llmService,
    analyzer: new CodeAnalyzer(llmService),
    summarizer: new AISummarizer(llmService),
    deobfuscator: new Deobfuscator(llmService),
    cryptoDetector: new CryptoDetector(llmService),
    reverseTaskStore,
    bindPageContext: (resolver) => {
      collector.setPageResolver(() => resolver());
    },
    syncPageContext: (page) => {
      collector.setPageResolver(() => page);
      browserManager.setCurrentPage(page);
    },
    clearPageContext: () => {
      collector.setPageResolver(undefined);
      browserManager.setCurrentPage(null);
    },
  };

  runtimeBySession.set(sessionId, newRuntime);
  return newRuntime;
}

/**
 * Inject an externally-managed browser into the runtime's BrowserModeManager
 * so it reuses the existing Chrome process instead of spawning its own.
 */
export function attachBrowserToRuntime(sessionId: string, browser: import('puppeteer-core').Browser): void {
  const runtime = runtimeBySession.get(sessionId);
  if (runtime) {
    runtime.browserManager.attachBrowser(browser);
  }
}

async function cleanupRuntime(runtime: JSHookRuntime): Promise<void> {
  try { runtime.hookManager.clearAll(); } catch { /* ignore */ }
  try { runtime.clearPageContext(); } catch { /* ignore */ }
  try { await runtime.collector.close(); } catch { /* ignore */ }
  try { await runtime.browserManager.close(); } catch { /* ignore */ }
}

export async function disposeJSHookRuntime(sessionId: string): Promise<void> {
  const runtime = runtimeBySession.get(sessionId);
  if (runtime) {
    await cleanupRuntime(runtime);
  }
  runtimeBySession.delete(sessionId);
  // Unregister session-scoped caches
  const ucm = UnifiedCacheManager.getInstance();
  ucm.unregisterCache(`CodeCache:${sessionId}`);
  ucm.unregisterCache(`CodeCompressor:${sessionId}`);
}

export async function disposeAllJSHookRuntimes(): Promise<void> {
  const ucm = UnifiedCacheManager.getInstance();
  await Promise.allSettled(
    Array.from(runtimeBySession.entries(), async ([sid, runtime]) => {
      await cleanupRuntime(runtime);
      ucm.unregisterCache(`CodeCache:${sid}`);
      ucm.unregisterCache(`CodeCompressor:${sid}`);
    }),
  );
  runtimeBySession.clear();
}
