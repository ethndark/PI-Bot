# 宿主 session collaboration 评估:PI Bot 的派发、交接、结算能替换多少

日期:2026-12-06。基于本地 `D:\git\PI-Desktop` **0.24.0** 源码与规范。

依据文件:

- `docs/spec/07-plugins/03-plugin-api.md:1016-1104`(session collaboration API)
- `docs/adr/0239-session-collaboration-messages.md`(ADR 0239,含 D446 与"回执身份与派发身份分离"修正案)
- `docs/spec/07-plugins/04-plugin-security.md:72-75`(协作边界)
- `apps/desktop/electron/main/session-collaboration-control.ts:10-44`(6 个操作的目录定义)
- `apps/desktop/electron/main/mcp-control.ts:806`(走 `internal:session-collaboration` 通道)

## 0. 结论

1. **bot↔bot 的派发、交接、结算、结果读取、取消、重启对账,大部分可以换成宿主账本。** 粗估可替换 **500–700 行**核心可靠性代码,以及 4 类状态(`messageBotRequests` / `workClaims` / `workBatches` / `executionLog`)。
2. **但有一条决定性约束:面板不能 spawn/send。** PI Bot 的主力路径(用户在自己面板发消息 → 插件进程派发)**不在**可替换范围内,除非把流程改造成"面板 → 管理员回合 → 工具调用内派发"。
3. **三处语义冲突必须先决策**:模型选择(需 `availableForSubagents` opt-in)、权限上限语义、批量合并与 PI Bot 轮次模型。
4. **一个重要保留项**:宿主 `result` 只给"可读段落"(标题、终态、报告或失败原因),**没有工具事件、思考过程、耗时**。PI Bot 的 UI 仍需 `session/get` 读转录,所以 `inspect` 不能完全替换。

## 1. 宿主提供了什么

### 1.1 六个操作

全部经 `pi.desktop.invoke({ operation, args: [input] })`,需要 `desktop.control`,风险等级 `write`,通道 `internal:session-collaboration`。

| 操作 | 输入 | 语义 |
| --- | --- | --- |
| `session/collaboration/spawn` | `{task, title?, modelKey?, notifyOnCompletion?, idempotencyKey?}` | 创建真实 durable 目标会话并投递首个任务,返回 `sessionId` + 投递 `messageId` |
| `session/collaboration/send` | `{sessionId, content, kind?: "task"\|"message", notifyOnCompletion?, delivery?, idempotencyKey?}` | 向已有 Session ID 双向投递,**复用该会话的 project / model / context / permission 配置** |
| `session/collaboration/list` | `{}` | 最多 100 个可接收消息的非删除 Agent 会话;只含 id、title、status、更新时间、可读 provider/model 标签、有界创建链接;**不含转录、项目路径、凭据、消息预览** |
| `session/collaboration/status` | `{sessionId}` | 有界状态投影,不加载完整转录 |
| `session/collaboration/result` | `{sessionId, messageId?, turnId?}` | 有界结果投影,不加载完整转录 |
| `session/collaboration/cancel` | `{sessionId, messageId?}` | 只中断精确的排队投递或绑定回合,**保留目标会话与历史** |

### 1.2 关键语义(逐条,带出处)

**身份与认证**

- Session ID 是唯一会话身份;message ID 标识**投递与幂等**,不是第二种工作身份(ADR 0239)。
- 宿主从**关联的插件工具调用**认证发送方 Session ID,插件无法伪造发送者(ADR 0239)。
- broker 注入 `pluginId`、源 `sessionId`、源 `turnId` 与调用身份;**插件参数不能提供或覆盖这些值**。

**绑定与结果**

- 每条投递在执行前**绑定到真实的 durable turn**,结果从该 turn 的**持久终态**派生(ADR 0239)——这正是"轮询助手文本无法确定回合结果"的解法。
- `status` / `result` 是有界投影,不加载完整转录。

**权限与边界**

- 已有目标保持自己的 project / model / context / permissions;新会话继承发起项目与权限模式。
- 消息**永远不能把目标抬到发起操作授权上限之上**。
- 宿主强制:源权限上限、Agent 模式目标、收件箱上限、幂等、**有界自主跳数**,并**拒绝 worker 再创建 worker**。
- 并发由调用插件自定;宿主记录创建者 provenance,**不设固定并发上限**。

**调用范围(决定性)**

- `spawn` 与 `send` **仅在插件的活动 Agent 工具调用期间有效**。
- 用户可见的插件面板**可以用 `cancel`**(以自己的插件身份),但**不能用该路径 send 或 spawn**。
- 渲染进程可读单独的侧栏协作投影,但插件面板不能在该网关之外调用变更操作。

**完成回调与批量**

- 完成回调是宿主自有的 `completion` 消息,链接到源投递,**在真实目标回合 settle 后最多创建一次**,包括因应用重启被 fenced 为 `interrupted` 的投递。
- 完成回执在目标会话的 turn 队列中被提升(ADR 0265),在下一个回合边界运行,**排在用户先前排队的输入之前**;绝不注入另一个会话的运行中回合。
- 内容是**可读段落**:worker 标题、终态、非空报告或失败原因。**没有 JSON 信封、空错误字段或传输 ID**。
- 批量:只合并**兼容且未认领**的完成回执,开始接收方回合时**冻结有序成员**;每条原投递与回执仍可独立寻址;**一旦认领不可变**(ADR 0239 修正案)。
- 显式 `send` 可用 `delivery: "immediate"` 请求优先,永不批量;默认 `queue` 追加在已排队输入之后。
- 回调是**会话数据,不是新的用户授权**;completion 消息不触发另一个回调。
- D446:completion 通知的首次 settled 回复可以无可见文本且无工具调用,不触发 silent-turn 恢复。

**模型**

- 命名 `modelKey` 需要该模型自身的 `availableForSubagents` opt-in;未启用则 `PERMISSION_DENIED`,**在创建 worker 之前**就拒绝。
- 显式写默认模型自己的 key 视为继承而非选择。
- 省略 `modelKey` 选第一个可用于 AI 委派的 ready 模型;一个都没有则 `MODEL_NOT_CONFIGURED`,**不回退默认模型**。

## 2. 决定性约束:面板不能 spawn/send

规范原文:

> `spawn` and `send` are valid only during the plugin's active Agent tool invocation. … A user-facing plugin panel may use `cancel` with its own plugin identity, but cannot use that path to send or spawn work.

对照 PI Bot 的两条派发路径:

| PI Bot 路径 | 发生位置 | 能否用协作 API |
| --- | --- | --- |
| 用户在面板发消息 → `team.group.send` → `coordinate` → `nativePlan`(agent/prompt)→ `resolvePlan` → `admitBatch` → `enqueue` → `execute`(agent/prompt) | **插件进程内**,不是工具调用 | ❌ 不能 |
| 模型在回合中调 `message_bot` → `dispatchMessageBot` → `enqueue` → `execute` | **Agent 工具调用内** | ✅ 可以 |

**改造选项**:把面板路径改成"面板 → `agent/prompt`(管理员会话)→ 管理员模型调用 PI Bot 的派发工具 → 工具内 `send`/`spawn`"。这样 source 是管理员会话,worker 用 `send` 投递到 PI Bot 预建的 per-bot 会话(保留各自 `workDir`)。

代价:多一次模型往返(管理员必须"决定"派发),与"快路径"目标冲突。建议只对**确实需要多成员协作**的请求走这条;单成员/闲聊仍走插件进程内的直接派发。

## 3. 逐项对照

| PI Bot 机制 | 位置 | 宿主等价物 | 可替换性 |
| --- | --- | --- | --- |
| `message_bot` 派发 + `request_id` 幂等 + signature | `src/message-requests.js` | `send`/`spawn` + `idempotencyKey` + 宿主账本 | ✅ 工具内派发可替换 |
| `admitting → accepted` 两阶段 + 写队列内提交 | `message-requests.js:61-93` | 账本在执行前绑定真实 durable turn | ✅ |
| `reconcileRequests` 重启对账 | `message-requests.js:19-26` | 账本持久;completion 在重启 fenced 后仍最多创建一次 | ✅ |
| `check_delegation` 工具 / `delegationStatus` | `src/tools.js`、`message-requests.js:27-34` | `status` / `result` 有界投影 | ✅ |
| `handoffs.check` 祖先环检测 | `src/handoffs.js:12-15` | 有界自主跳数 + 拒绝 worker 再建 worker | ✅ |
| `handoffs.settled` / `returned` / `resume` 交接续跑 | `src/handoffs.js:17-53` | completion 回调 + 目标队列提升(ADR 0265)+ 批量合并 | ✅ 语义更简单 |
| `admit` / `admitBatch` + `workClaims` / `workBatches` | `src/work-admission.js` | 账本幂等 + 批量合并(冻结成员、每条仍可寻址) | ✅ |
| `inspectOnce` / `inspect` 转录解析 + 两次指纹稳定 | `src/team.js:591-617` | `status` / `result` 从 turn 终态派生 | ◐ **大部分**,但缺工具事件/思考/耗时 |
| `needs_review` / `not_started` 判定与自动提醒 | `src/team.js:618-648` | turn 终态 + 分类错误码 | ✅ 大部分 |
| `group-stop` epoch / `assertCurrent` | `src/group-stop.js` | 账本绑定 turn;`cancel` 精确到投递/回合 | ✅ |
| `job.cancel` / `agent/abort` | `src/team.js:813` | `cancel`(保留会话与历史) | ✅ |
| `execution-log`(512 条 metadata) | `src/execution-log.js` | 宿主账本(provenance / delivery) | ◐ 宿主账本为权威,PI Bot 只留 UI 视图 |
| `privacy.assertMessage` / `assertRun` + per-bot `permissionMode` | `src/privacy.js`、`src/coordination.js` | 源权限上限;目标不得高于发起操作上限 | ◐ 语义不同(见 §5) |
| per-bot `modelKey` 选择 | `src/team.js:216` | 需 `availableForSubagents` opt-in;省略则选第一个委派模型;无可用则失败 | ⚠ 语义冲突 |
| 每 Bot 独立 `workDir` 的会话 | `src/team.js:535-559` | `send` 复用目标会话配置;`spawn` 继承发起项目 | ✅ 用 `send` 到自建会话即可保留 workDir;**不要用 spawn** |
| 群聊内 `@` 自动再派发 / `group-relay.delegate` | `src/team.js:657-663` | 宿主拒绝 worker 再建 worker + 跳数上限 | ✅ 顺带必须下线(与既有结论一致) |
| **面板发起的派发** | `main.js` `team.group.send` / `team.private.send` | 面板不能 spawn/send | ❌ **不可替换**(除非按 §2 改造) |
| 群聊 / 房间、成员、`replyMode`、串并行链 | `src/team.js`、`src/coordination.js` | 宿主无对应概念(协作是 session↔session) | ❌ 保留 |
| 记忆、能力、Skill、MCP、语音、头像、UI | — | — | ❌ 保留(PI Bot 独有价值) |

## 4. 可替换量估算

**可移除或大幅简化**

- `src/message-requests.js`(95 行):账本、signature、两阶段提交、reconcile、`delegationStatus`
- `src/handoffs.js`(66 行):`check` / `attach` / `settled` / `returned` / `resume` / `recover`
- `src/work-admission.js`(78 行):`admit` / `admitBatch` / `validateClaims` / `validateBatches`
- `src/group-stop.js`(42 行)、`src/group-results.js`(48 行)、`src/execution-log.js`(47 行)
- `src/team.js` 中 `inspectOnce` / `inspect` / `settle` / `poll` / `reconcile` / `enqueue` 的大部分
- 状态:`state.messageBotRequests`、`state.workClaims`、`state.workBatches`、`state.executionLog`,以及 `jobs` 的派发相关字段

**粗估:500–700 行核心可靠性代码 + 4 类状态。**

**必须保留**

- 面板发起的派发(自己的 `session/create` + `agent/prompt`)
- 群聊 / 房间模型、成员管理、串并行链
- 记忆、能力、Skill、MCP、语音、UI
- `session/get` 读取工具事件 / 思考 / 耗时(宿主 `result` 不提供)

## 5. 语义冲突与风险

| # | 冲突 | 说明 | 决策点 |
| --- | --- | --- | --- |
| 1 | **模型选择** | PI Bot:`bot.modelKey` 优先,否则 `isDefault`。宿主:命名 key 需 `availableForSubagents` opt-in,未启用直接 `PERMISSION_DENIED`;省略则选第一个委派模型,没有则失败且**不回退默认** | 是否引导用户在宿主开启委派模型?未开启时 UI 如何提示? |
| 2 | **权限上限语义** | 宿主是"不得把目标抬到发起操作上限之上"(天花板继承)。PI Bot 是"按 Bot 独立授权 + per-bot `permissionMode`" | 两者是否可叠加?若 Bot 权限高于管理员,宿主会拒绝——这可能正是想要的 |
| 3 | **批量合并 vs 轮次模型** | 宿主按"兼容且未认领的完成回执"合并成一条消息一个回合;PI Bot 有 `roundId`、`summarize`、`group-reports`、`deliverRoundReports` | 合并后 PI Bot 的"本轮汇总"还要不要?合并边界由宿主决定,PI Bot 无法控制 |
| 4 | **并发** | 宿主不设上限;PI Bot 的 `memberChains` / `roomExecutionChains`(串行/并行)仍需保留 | 无冲突,但要明确"并发策略仍是插件责任" |
| 5 | **worker 不能再 spawn** | 宿主拒绝 worker 创建 worker | PI Bot 的 `@` 自动再派发、`group-relay.delegate` 必须下线 |
| 6 | **spawn 继承发起项目** | 多仓库场景下 `spawn` 会让 worker 落在发起方项目 | 必须用 `send` 到预建的 per-bot 会话;`spawn` 只用于"同项目临时 worker" |
| 7 | **`list` 不含 projectPath** | 无法从宿主列表反查工作目录 | PI Bot 仍需自己维护 bot↔session↔workDir 映射 |
| 8 | **`result` 内容有限** | 只有标题、终态、报告/失败原因;**无工具事件、思考、耗时、token** | UI 仍需 `session/get`;`inspect` 只能部分替换 |
| 9 | **面板可调用范围未明确** | 规范只明确面板可用 `cancel`;`status` / `result` / `list` 是否允许面板调用未说明 | **必须验证**——决定"能否用 status/result 替换轮询" |
| 10 | **双真相** | 宿主账本成为权威后,`team.json` 不再是唯一真相 | 状态一致性策略要重写;不能再假设"team.json 说了算" |
| 11 | **迁移与回滚** | 旧的 `messageBotRequests` / `workClaims` / `workBatches` 记录如何处理 | 需要一次性迁移或"旧记录只读 + 新流量走宿主" |

## 6. 建议路径(分阶段)

**阶段 0 · 验证(必须先做)**

1. 读 `apps/desktop/electron/main/session-collaboration-control.ts` 与 broker,确认**面板可调用的操作集**(除 `cancel` 外,`status` / `result` / `list` 是否可用)。
2. 确认 `availableForSubagents` 的 UI 入口与用户感知。
3. 确认 `result` 的实际字段,评估 UI 缺口。

**阶段 1 · 只读替换(收益最大、风险最低)**

用 `status` / `result` 替代 `inspect` 的转录解析,**前提是阶段 0 确认面板可调用**。直接消除"两次指纹一致才认定完成"的 0.25–2.5s 延迟,以及 `needs_review` / "Task input is outside the bounded evidence window" 这类不确定性。若面板不可调用,则此阶段只能覆盖工具内路径。

**阶段 2 · 工具内派发**

`message_bot` 内部改用 `send` / `spawn` + `idempotencyKey`;删除 `message-requests.js` 的账本、signature、两阶段提交与 `reconcileRequests`。

**阶段 3 · 交接与批次**

用 completion 回调 + 宿主批量替代 `handoffs.settled` / `resume` 与 `work-admission` 的批次;下线 `@` 自动再派发与 `group-relay.delegate`。

**阶段 4 · 面板路径改造(需评估)**

评估"面板 → 管理员回合 → 派发工具 → 协作 send"是否值得:收益是面板路径也能用宿主账本;代价是多一次模型往返,与快路径目标冲突。建议只对"确实需要多成员"的请求启用。

**阶段 5 · 清理**

移除 `execution-log` / `group-stop` / `coordination` 中已被宿主取代的部分;`team.json` 状态瘦身。

## 7. 未确认项

1. 面板可调用的操作集(除 `cancel` 外)——**阶段 0 的关键**。
2. `availableForSubagents` opt-in 的开启方式与 UI 提示。
3. `result` 的确切字段与是否含 token/耗时。
4. 宿主账本与 `team.json` 双写时的一致性策略(谁为准、如何对账)。
5. 旧 `messageBotRequests` / `workClaims` / `workBatches` 的迁移或只读化方案。
6. 宿主账本是否提供导出/备份路径(PI Bot 现有完整备份与恢复需要覆盖)。

## 8. 对 PI Bot 定位的含义

宿主已经标准化了"跨会话派发 + 结算 + 幂等 + 取消 + 跳数 + 权限上限",并配有官方 `pi.session-orchestrator` 插件作为唯一 reviewed exception。PI Bot 继续自建这套机制,不仅重复,而且得不到 host-authenticated 的 provenance 与权限天花板。

**PI Bot 的差异化应转向宿主不做的事**:长期记忆、角色模板、跨仓库契约同步、团队 UI 编排、复盘与复利。派发与结算应当尽量交给宿主账本。

## 9. 核验结果:面板可调用范围(2026-12-06)

### 9.1 结论

| 操作 | 风险 | 面板可调用 | 依据 |
| --- | --- | --- | --- |
| `status` | read | ✅ | `services/session-collaboration.ts:286-288`,无 `sender()` 校验 |
| `list` | read | ✅ | `:289-291` |
| `result` | read | ✅ | `:292-296` |
| `cancel` | write | ✅ | `:297-305`,只用 `pluginId`,`sourceSessionId` 可选 |
| `spawn` | write | ❌ | `:306-308` 调用 `sender(input)` |
| `send` | write | ❌ | 同上 |

- 入口只要求 `input.source === "plugin"` 且有 `pluginContext.pluginId`(`:275-277`),**不要求工具调用上下文**。
- `sender()`(`:119-126`)的精确条件:

  ```ts
  if (!context?.sessionId || !context.turnId || !context.invocationId
    || deps.getActiveTurn(context.sessionId) !== context.turnId) {
    fail("PERMISSION_DENIED", "Sending requires an active, host-authenticated Agent tool invocation");
  }
  ```

- 面板调用经 `plugin-runtime.ts:2581-2585` 的 `toolInvocations.withoutContext(...)`,因此没有 in-flight tool → `spawn` / `send` 必然失败。
- 协作操作是 `read` / `write`,不是 `dangerous` → **不需要 `confirm`,不弹原生同意框**(`plugin-runtime.ts:6036` 只对 dangerous 生效)。

### 9.2 `status` 到底是什么

`readSessionCollaboration()`(`:19-33`):host `session.collaboration.status` **加上 sidecar `agent.getStatus` 实时合并**;运行中则 status 为 `waiting_permission`(`pendingToolConfirmations > 0`)或 `running`,并带 `observedAt`。

读取前先 `await drain()`(`:287` / `:290` / `:293`)——排空完成回调投递,所以读到的是最新状态,**不需要 PI Bot 的"两次指纹一致"稳定判定**。

### 9.3 能否替换 450ms 轮询

**可以替换的部分:状态与完成判定**

- 不再需要 `agent/getStatus` + `inspectOnce` 自行拼接
- 不再需要"两次指纹一致"的稳定判定(0.25–2.5s 延迟消失)
- 大部分 `needs_review` / "Task input is outside the bounded evidence window" / "No task result was recorded" 消失
- 单次开销从"翻转录(100 条/页、最多 100 页、64 KiB contentLimit)"降为一次轻量投影

**不能替换的部分**

1. **仍是拉取,不是推送**。轮询本身还在,只是每次便宜得多。真正消除轮询要靠 `pi.events` 的 `session:turnEnded`(PI Bot 已订阅,但目前只用于唤醒)。
2. **`result` 内容不足**:可读段落(标题、终态、报告或失败原因),**无工具事件、思考、耗时、token**。富展示仍需 `session/get`。
3. **只覆盖经 collaboration 派发的投递**:面板路径用 `agent/prompt` 自驱的会话不在账本里。

### 9.4 阶段 1 的两个前置未知

1. 对**非协作创建**的会话,`session.collaboration.status` / `result` 返回什么(空投递?仅会话状态?)——决定面板路径能否受益。
2. **激活范围**:`plugin-runtime.ts:6031` 的 `assertDesktopSessionScope`(#2377)会拒绝目标会话属于 scope 外项目,`list` 会被过滤。多仓库下 PI Bot 的 activation scope 是否覆盖所有目标项目。

### 9.5 建议的阶段 1 形态

- 保留 450ms 轮询节奏,但把每次内容从"翻转录 + 指纹"换成 `status`(轻量投影)
- 收到 `session:turnEnded` 事件或 `status` 进入终态时,再按需 `result` + 一次 `session/get` 取富展示
- 面板路径(自驱会话)暂时保留现有 `inspect`,直到阶段 4 改造完成
