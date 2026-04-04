# Custom Fork 备忘录

> 内部文档，记录本 fork 相对上游的定制内容、Bug 修复、合并流程。

## Git 工作流

```
origin     = NoOne-hub/JSReverser-MCP     (上游开源)
my-origin  = SevenMrs/JSReverser-MCP      (个人 fork)

main             ← 纯跟踪 origin/main，不放自定义代码
custom-develop   ← 所有定制改动在此分支
tag: custom      ← 定制快照（合并上游前的基线）
```

**上游更新流程：**
```bash
git fetch origin
git checkout main && git merge origin/main
git checkout custom-develop && git merge main
# 解决冲突后 build + test
```

## 定制内容清单

### 1. 多浏览器会话管理（核心定制）

**设计文档：** `docs/guides/multi-browser-design.md`

新增/改动文件：
| 文件 | 改动 |
|------|------|
| `src/session/BrowserSession.ts` | 会话实体：状态机(active/disconnected/closing)、引用计数、生命周期 |
| `src/session/SessionRegistry.ts` | 会话注册表：创建/查找/切换/销毁/closeAll |
| `src/session/types.ts` | 类型定义：BrowserSessionConfig, BrowserSessionState |
| `src/session/index.ts` | 模块导出 |
| `src/tools/browser-session.ts` | 5 个 MCP 工具：browser_connect/launch/disconnect/list/select |
| `src/main.ts` | 入口改造：per-session context cache, init lock, async dispose chain |
| `src/tools/runtime.ts` | getJSHookRuntime 按 sessionId 隔离，支持无参调用向后兼容 |

新增 MCP 工具：
- `browser_connect` — 连接远程浏览器并创建会话
- `browser_launch` — 启动新浏览器实例
- `browser_disconnect` — 断开/销毁指定会话
- `browser_list` — 列出所有活跃会话
- `browser_select` — 切换当前活跃会话

### 2. Bug 修复（Codex 深度分析发现）

| # | 严重度 | 文件 | 问题 | 修复 |
|---|--------|------|------|------|
| 1 | Critical | `browser-session.ts` | disconnect 顺序错误：先清理 context 再 removeSession，in-flight 校验被绕过 | 先 removeSession（校验 in-flight）再 disposeContext |
| 2 | Critical | `SessionRegistry.ts` | TOCTOU 竞态：disconnectSession 检查 inFlightRequests 后、dispose 前可能有新请求进入 | 先设 state=closing 阻止新请求，失败回滚 |
| 3 | Critical | `main.ts` | 并发 getContextForSession 可能创建多个 McpContext | 添加 per-session contextInitPromises Map |
| 4 | High | `browser-session.ts` | connect/launch 失败时不清理已创建的 session | 添加 rollback: disposeSessionContext + removeSession(force) |
| 5 | High | `browser-session.ts` | 可以用 "default" 作为自定义 sessionId | 校验并拒绝保留 ID |
| 6 | High | `runtime.ts` | disposeJSHookRuntime 只删 Map 条目不清理资源 | 添加 cleanupRuntime: clearAll + close collector/browserManager |
| 7 | High | `main.ts` | gracefulShutdown 中 closeAll 先于 disposeAllSessionContexts | 改为 disposeAll → closeAll 正确顺序 |
| 9 | Medium | `BrowserSession.ts` | 断开重连后 state 停留在 disconnected | ensureBrowser 成功后恢复 active |

### 3. 上游合并 (v2.0.5)

**合并来源：** `origin/jsreverser-mcp-v2.0.5`（22 commits, +14638/-3963 行）

获得的新功能：
- **orchestrator** — 逆向任务编排（暂停/恢复/跳步/重试）
- **task/task-manager** — 任务创建/搜索/标签/归档/清理
- **advisor** — 逆向阶段建议
- **workflows** — 参数蓝图驱动的标准化流程
- **diagnostics** — 环境诊断
- **knowledge base** — 抖音 a_bogus / 京东 h5st 等参数逆向蓝图
- **agent guidance** — 工具返回时附带下一步建议和降级方案

冲突解决记录：
| 文件 | 冲突 | 解决方式 |
|------|------|----------|
| `src/main.ts` | 双方 import 不同 | 合并两侧：保留 session 工具 + 上游 advisor/knowledge |
| `src/browser.ts` | launchBrowser 赋值遗漏 | 补充 `this.browser = launchedBrowser` 赋值 |
| `scripts/generate-docs.ts` | 工具列表不同 | 合并两侧所有工具到 modules 数组 |
| `docs/reference/tool-reference.md` | 自动生成内容 | 接受上游版本，构建后自动覆盖 |

### 4. 代码质量修复

- `src/browser.ts` — `page.resize()` (内部 API) → `page.setViewport()` (公共 API)
- `src/tools/runtime.ts` — `getJSHookRuntime(context)` 当 context 缺少 `getSessionId` 时 fallback 到默认会话（向后兼容）
- `.gitignore` — 排除 `.idea/` 和测试临时文件

## 已知未修复项（Low/Medium）

| 项 | 说明 | 原因 |
|----|------|------|
| McpContext.dispose() dialog listener 泄漏 | 页面 dialog 监听器没有 removeListener | 影响小，仅多会话频繁创建销毁时累积 |
| selfManagedContext 类型空洞 | context 被 cast 为 McpContext 但可能是 undefined | 运行时由 self-managed 工具自己管理，实际不触发 |
| DetailedDataManager 跨会话共享 | 单例模式，所有会话共享同一个实例 | 数据按 key 隔离，实际不冲突 |
| UnifiedCacheManager.unregisterCache 不清除数据 | 只取消注册适配器，不 flush | 等上游修复或有实际内存问题再处理 |
| closeAll 不等待 in-flight 请求 | 直接关闭，可能中断进行中的工具调用 | shutdown 场景下可接受 |

## 测试状态

```
521 tests, 0 failures
```
