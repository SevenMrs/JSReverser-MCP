# Multi-Browser Session Architecture Design

## Executive Summary

Introduce a `SessionRegistry` layer that owns multiple `BrowserSession` instances, each with its own `BrowserManager`, `McpContext`, and `JSHookRuntime`. Route every browser-scoped tool call to a resolved session via explicit context propagation (no AsyncLocalStorage). Backward compatibility is preserved by a reserved `default` session that mirrors current single-browser behavior.

## Decision Log

| Decision | Chosen | Rejected | Rationale |
|----------|--------|----------|-----------|
| Session context propagation | Explicit via McpContext | AsyncLocalStorage | ALS breaks in Puppeteer event handlers, timers, and adds invisible coupling |
| BrowserManager ownership | Normal class, owned by BrowserSession | Internal Map singleton | Keeps BrowserManager single-responsibility; multi-session logic in SessionRegistry |
| Global manager isolation | Session-namespaced keys | Per-session instances | Avoids N instance multiplication; isolation via key prefix is sufficient |
| Runtime resolution | `getJSHookRuntime(context)` with session map | Global singleton with per-request swap | Explicit, race-free, inspectable; 31 call sites are mechanical changes |
| Session state model | 3 states: active/disconnected/closing | 6 states | Lazy init via ensureBrowser() makes idle/connecting unnecessary |
| Tool schema approach | No global schema injection | Add browserSessionId to all tools | Only management tools carry browserSessionId; routing via context resolver |

## Session Model

### Identity
- `browserSessionId: string` — user-provided or auto-generated from endpoint (`host_port`)
- Reserved: `"default"` — auto-created, mirrors current CLI behavior

### Lifecycle
```
[not exist] --create/launch--> [active] --disconnect--> [disconnected]
                                  |                          |
                                  +---close/force----------->+--remove--> [not exist]
                                  |
                              [closing] --done--> [not exist]
```

### States
```typescript
type BrowserSessionState = 'active' | 'disconnected' | 'closing';
```

- `active`: Browser connected or will lazily connect on next tool call
- `disconnected`: Browser gone, session metadata preserved, can reconnect
- `closing`: Being torn down, reject new requests

### Routing Priority
1. `params.browserSessionId` (explicit, management tools only)
2. `SessionRegistry.activeSessionId` (selected pointer)
3. `"default"` (backward compatibility fallback)

Session ID is frozen at request ingress before scheduler queueing — concurrent calls cannot be re-routed mid-flight.

## Core Types

### BrowserSession
```typescript
// src/session/types.ts
export interface BrowserSessionConfig {
  mode: 'connect' | 'launch';
  browserURL?: string;
  wsEndpoint?: string;
  wsHeaders?: Record<string, string>;
  headless?: boolean;
  executablePath?: string;
  channel?: 'stable' | 'canary' | 'beta' | 'dev';
  isolated?: boolean;
  viewport?: { width: number; height: number };
  args?: string[];
  acceptInsecureCerts?: boolean;
  devtools?: boolean;
}

export interface BrowserSession {
  id: string;
  state: BrowserSessionState;
  createdAt: number;
  lastUsedAt: number;
  inFlightRequests: number;
  isDefault: boolean;
  config: BrowserSessionConfig;

  // Owned instances
  browserManager: BrowserManager;
  context?: McpContext;
  runtime?: JSHookRuntime;
}
```

### SessionRegistry
```typescript
// src/session/SessionRegistry.ts
export class SessionRegistry {
  private sessions = new Map<string, BrowserSession>();
  private activeSessionId = 'default';

  getActiveSessionId(): string;
  setActiveSessionId(id: string): void;

  listSessions(): BrowserSession[];
  getSession(id: string): BrowserSession | undefined;
  getSessionOrThrow(id: string): BrowserSession;

  createSession(config: BrowserSessionConfig, id?: string): BrowserSession;
  ensureDefaultSession(): Promise<BrowserSession>;
  ensureSession(id: string): Promise<BrowserSession>;

  disconnectSession(id: string, opts?: { force?: boolean }): Promise<void>;
  removeSession(id: string): Promise<void>;
  closeAll(): Promise<void>;

  beginRequest(id: string): () => void;  // ref-counting for in-flight guard
}
```

## State Isolation Matrix

| # | Coupling Point | File | Current | Target | Migration |
|---|---------------|------|---------|--------|-----------|
| 1 | BrowserManager singleton | `browser.ts:26,269` | Module global | Per-session instance, public constructor | Remove singleton; SessionRegistry creates instances |
| 2 | Global `context` | `main.ts:68` | `let context` | Per-session via SessionRegistry | `registry.ensureSession(id).context` |
| 3 | JSHookRuntime singleton | `runtime.ts:29` | `let runtime` | `Map<sessionId, JSHookRuntime>` | `getJSHookRuntime(context)` resolves by session |
| 4 | Global page binding | `main.ts:168` | Rebinds one runtime | Per-session (runtime is per-session) | Natural isolation after runtime split |
| 5 | TokenBudgetManager | `TokenBudgetManager.ts:52` | Global instance | Global with session-namespaced keys | Add `sessionId` param to `recordToolCall/getStats` |
| 6 | DetailedDataManager | `detailedDataManager.ts:43` | Global instance | Global with `${sessionId}:${detailId}` keys | Add `sessionId` param + `clearSession()` |
| 7 | UnifiedCacheManager | `UnifiedCacheManager.ts:65` | Global instance | Global with `${sessionId}:` adapter prefix | Add `sessionId` param + `clearSession()` |
| 8 | sessionSnapshots | `tools/page.ts:19` | Global map | `${sessionId}:${snapshotId}` keys | Add session prefix + `clearSessionSnapshots()` |
| 9 | BrowserModeManager cache | `BrowserModeManager.ts:28` | Static | **Keep global** (host capability cache) | No change needed |
| 10 | StealthScripts2025 options | `StealthScripts2025.ts:237` | Static | `Map<sessionId, options>` | Per-session options map |

## New Tools

### `browser_launch`
Launch a new local Chrome browser instance.
```typescript
schema: {
  browserSessionId: z.string().optional(),     // auto-generated if omitted
  headless: z.boolean().optional(),            // default true
  executablePath: z.string().optional(),
  channel: z.enum(['stable','canary','beta','dev']).optional(),
  isolated: z.boolean().optional(),            // default true
  viewport: z.object({width: z.number(), height: z.number()}).optional(),
  args: z.array(z.string()).optional(),
  setActive: z.boolean().optional(),           // default true
}
// Returns: { browserSessionId, state, endpoint, pagesCount }
```

### `browser_connect`
Connect to an existing remote Chrome browser.
```typescript
schema: {
  browserSessionId: z.string().optional(),
  browserUrl: z.string().optional(),           // one of browserUrl/wsEndpoint required
  wsEndpoint: z.string().optional(),
  wsHeaders: z.record(z.string()).optional(),
  setActive: z.boolean().optional(),           // default true
}
// Returns: { browserSessionId, state, endpoint, pagesCount }
```

### `browser_list`
List all browser sessions.
```typescript
schema: {
  includeDisconnected: z.boolean().optional(), // default true
}
// Returns: { activeSessionId, sessions: [{id, state, endpoint, pagesCount, isDefault, lastUsedAt}] }
```

### `browser_select`
Switch the active browser session.
```typescript
schema: {
  browserSessionId: z.string(),
}
// Returns: { activeSessionId, session: {...} }
```

### `browser_disconnect`
Disconnect/remove a browser session.
```typescript
schema: {
  browserSessionId: z.string().optional(),     // default: active session
  force: z.boolean().optional(),               // default false; reject if in-flight requests
  remove: z.boolean().optional(),              // default true; false keeps session for reconnect
}
// Returns: { disconnected, removed, fallbackActiveSessionId }
```

## JSHookRuntime Migration

### Current (singleton)
```typescript
let runtime: JSHookRuntime | undefined;
export function getJSHookRuntime(): JSHookRuntime { ... }
```

### Target (per-session map)
```typescript
const runtimeBySession = new Map<string, JSHookRuntime>();

export function getJSHookRuntime(context: { getSessionId(): string }): JSHookRuntime {
  const sessionId = context.getSessionId();
  let runtime = runtimeBySession.get(sessionId);
  if (!runtime) {
    runtime = buildRuntimeForSession(sessionId);
    runtimeBySession.set(sessionId, runtime);
  }
  return runtime;
}

export async function disposeJSHookRuntime(sessionId: string): Promise<void> {
  const runtime = runtimeBySession.get(sessionId);
  if (!runtime) return;
  await runtime.dispose?.();
  runtimeBySession.delete(sessionId);
}
```

### Impact: 10 files, 31 call sites
All tool handlers already receive `context` — change is mechanical:
```diff
- const runtime = getJSHookRuntime();
+ const runtime = getJSHookRuntime(context);
```

Files: `analyzer.ts`(8), `collector.ts`(3), `debugger.ts`(1), `dom.ts`(3), `hook.ts`(4), `page.ts`(7), `pages.ts`(1), `rebuild.ts`(1), `script.ts`(1), `stealth.ts`(2)

## Tool Routing (main.ts)

```typescript
// Simplified flow
server.registerTool(tool.name, schema, async (params) => {
  // 1. Freeze session at ingress
  const sessionId = isBrowserManagementTool(tool.name)
    ? params.browserSessionId ?? registry.getActiveSessionId()
    : registry.getActiveSessionId();

  return toolScheduler.execute(tool.annotations.readOnlyHint, async () => {
    // 2. Ref-count for in-flight guard
    const release = registry.beginRequest(sessionId);
    try {
      // 3. Ensure session + context
      const session = await registry.ensureSession(sessionId);
      const context = await ensureContextForSession(session);

      // 4. Bind runtime page context (per-session, no cross-contamination)
      getJSHookRuntime(context).bindPageContext(() => context.getSelectedPage());

      // 5. Execute tool handler
      const response = new McpResponse();
      await tool.handler({ params }, response, context);

      // 6. Record token usage (session-namespaced)
      const content = await response.handle(tool.name, context);
      TokenBudgetManager.getInstance().recordToolCall(sessionId, tool.name, params, content);

      return { content };
    } finally {
      release();
    }
  });
});
```

## Implementation Steps

### Step 1: De-singleton BrowserManager
- **File**: `src/browser.ts`
- Remove module-level `let browserManager` and static `getInstance/resetInstance`
- Make constructor public
- No behavior change; tests update to construct directly

### Step 2: Session types + SessionRegistry
- **New**: `src/session/types.ts`, `src/session/BrowserSession.ts`, `src/session/SessionRegistry.ts`
- 3-state lifecycle, request ref-counting, default session support
- Default session uses CLI-derived config from current `main.ts:70-97`

### Step 3: McpContext session awareness
- **File**: `src/McpContext.ts`
- Add `session: BrowserSession` field and `getSessionId()` accessor
- Update `McpContext.from()` to accept session reference

### Step 4: JSHookRuntime per-session
- **File**: `src/tools/runtime.ts`
- Replace singleton with session map
- `getJSHookRuntime(context)` signature
- Add `disposeJSHookRuntime(sessionId)`

### Step 5: Update 31 tool call sites
- **Files**: 10 tool files in `src/tools/`
- Mechanical: `getJSHookRuntime()` → `getJSHookRuntime(context)`

### Step 6: Namespace global managers
- **Files**: `TokenBudgetManager.ts`, `detailedDataManager.ts`, `UnifiedCacheManager.ts`
- Add `sessionId` parameter to key methods
- Add `clearSession(sessionId)` for cleanup

### Step 7: Main.ts routing integration
- **File**: `src/main.ts`
- Replace global `context` with SessionRegistry
- Freeze session at ingress, resolve context per-session
- Shutdown: `registry.closeAll()`

### Step 8: Browser session management tools
- **New**: `src/tools/browser-session.ts`
- `browser_launch`, `browser_connect`, `browser_list`, `browser_select`, `browser_disconnect`

### Step 9: Namespace page snapshots + stealth options
- **File**: `src/tools/page.ts` — prefix snapshot keys with sessionId
- **File**: `src/modules/stealth/StealthScripts2025.ts` — per-session options map

### Step 10: Tests + docs
- Unit tests for SessionRegistry, routing, runtime isolation
- Update existing tests for public BrowserManager constructor
- `npm run docs` for new tools

## Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| Race on selected session during concurrent calls | High | Freeze sessionId at ingress before scheduler |
| Hidden cross-session state via fallback paths | High | Session-namespaced keys + clearSession on disconnect |
| Memory leak from per-session timers/caches | High | Explicit dispose() chain on session teardown |
| 31 call site changes introduce typos | Medium | TypeScript compiler catches missing `context` arg |
| Test fragility from singleton removal | Medium | Provide `resetForTests()` helpers |
| Default session backward compatibility | Medium | Extensive compatibility tests with zero-config usage |
