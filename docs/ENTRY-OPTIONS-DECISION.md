# PI Bot 入口方案决策:面板 + 工具驱动(保留前端 UI)

日期:2026-12-06。

> **阶段 0 已完成(同日)**:四项验证结论见 `docs/PHASE0-VERIFICATION.md`。本文已按其结论回改:§4.1 第 11 项的 completion 格式(原为官方文档的错误描述)、§5 的阶段 0 / 阶段 1 行、§6 的风险 2 / 5 / 7。后续改动请同时维护两份文档。

**硬约束(用户确认):保留 PI Bot 的前端 UI。** 因此"放弃面板、只做工具"的纯官方形态被排除。

**前提约束:改造只限 PI-Bot 内部,不修改宿主(PI-Desktop 0.24.0)。**

依据:

- 宿主 `docs/spec/07-plugins/03-plugin-api.md:1016-1104`(session collaboration API)
- 宿主 `docs/spec/07-plugins/04-plugin-security.md:72-91`(协作边界)
- 宿主 `apps/desktop/electron/main/services/session-collaboration.ts`(`sender()` 的精确条件)
- 官方参考实现 `pi-plugin-session-orchestrator-0.9.0`(6 个源文件约 900 行,零 UI)
- PI Bot 现有实现(`src/team.js`、`src/message-requests.js`、`src/handoffs.js`、`src/work-admission.js` 等)

## 0. 结论

**采用方案 B:面板 + 工具驱动。**

- **面板保留**为用户主入口与差异化 UI 载体(聊天界面、记忆、角色、仓库、语音、头像、侧栏分类)。
- 派发改由**主助手回合内的工具调用**完成,工具内使用宿主 `session/collaboration/*`;派发/交接/结算/幂等/取消/跳数/权限上限交给宿主账本。
- 规则从代码搬到 **Skill**;协作状态展示可叠加宿主 `sessionCollaborationSidebar` + `contextCards`。
- 可删除约 **500–700 行**自建**派发账本**代码与 **3 类派发状态**;**消息记录与 UI 全部保留**。

不采用:

- **方案 A(面板直驱、继续自建账本)**:拿不到 host-authenticated provenance 与权限天花板,继续与官方插件重叠且实现更弱。
- **纯官方形态(放弃面板)**:与"保留前端 UI"的硬约束冲突。

## 0.1 保留 UI 带来的三个具体后果

这三条直接改变改造边界,必须写进设计:

1. **派发必须经过一次回合。** 面板不能 `spawn`/`send`,只能 `agent/prompt` 启动主助手回合,由模型在回合内调用 PI Bot 的派发工具。→ 保留 UI 的必然代价是多一次模型往返,用"单成员 / 闲聊仍走插件进程直驱"缓解。
2. **富展示仍需读转录。** 宿主 `result` 只给可读段落(标题、终态、报告或失败原因),**没有工具事件、思考过程、耗时、token**。PI Bot 的消息气泡、工具记录、思考折叠、耗时显示仍需 `session/get`。→ 轮询只能**降级**(用 `status` 判状态、终态时读一次转录),不能取消。
3. **消息记录必须保留。** 聊天界面要显示历史(用户消息、Bot 回复、工具记录、引用、表情)。宿主账本只提供 `status` / `result` 投影,不提供完整聊天历史。→ `team.json` 的 `bot.chat` / `room.log` **不能删**;状态瘦身只针对**派发账本**,不针对消息记录。

## 1. 关键事实(决定方案可行性的三条)

1. **`spawn` / `send` 只在插件的活动 Agent 工具调用期间有效**;面板只能用 `status` / `list` / `result` / `cancel`。
   - 校验:`services/session-collaboration.ts:119-126` 的 `sender()` 要求 `pluginContext.sessionId && turnId && invocationId && getActiveTurn(sessionId) === turnId`,否则 `PERMISSION_DENIED`。
   - 面板调用经 `plugin-runtime.ts:2581-2585` 的 `toolInvocations.withoutContext(...)`,必然失败。
2. **但面板可以 `agent/prompt` 启动一个回合**,回合内模型可调用 PI Bot 的工具——工具调用期间就能用 `spawn` / `send`。**这条路径不需要宿主改动。**
3. **协作操作是 `read` / `write` 级,不是 `dangerous`** → 不需要 `confirm`,不弹原生同意框。

## 2. 方案对比

| 维度 | 方案 A:面板直驱 | **方案 B:面板 + 工具驱动(采用)** | 纯官方形态(排除) |
| --- | --- | --- | --- |
| 用户入口 | PI Bot 面板 | **PI Bot 面板(不变)** | 宿主会话 |
| 前端 UI | 保留 | **保留(硬约束)** | 放弃 |
| 谁发起派发 | 插件进程 | 主助手模型在回合内调工具 | 主助手模型在回合内调工具 |
| 派发通道 | 自建 `session/create` + `agent/prompt` | **宿主 `spawn` / `send`** | 宿主 `spawn` / `send` |
| 账本 | 自建 4 类状态 | **宿主账本** | 宿主账本 |
| 身份与权限 | 自建校验 | 宿主认证发送方 + 权限天花板 | 同 B |
| 结果判定 | 转录解析 + 两次指纹 | **宿主 `result`**(富展示仍读转录) | 同 B |
| 完成通知 | 自建轮询 | **宿主 completion 回调** | 同 B |
| 规则承载 | 硬编码,每轮重发 | **Skill** | Skill |
| 取消 | 自建 epoch + `agent/abort` | 宿主 `cancel`(保留会话与历史) | 同 B |
| 并发 | 串行/并行链 | 设置项 + 波次 | 同 B |
| 重启恢复 | 自建对账 | 宿主账本持久 | 同 B |
| 可删代码 | 几乎不能 | **约 500–700 行派发账本** | 500–700 行 + 全部 UI |
| 主要代价 | 长期维护更弱的自建编排 | 多一次模型往返 + 迁移期双路径 | 丢掉差异化 UI 与用户习惯 |

## 3. 为什么是 B

- **对 A**:宿主已标准化 delivery / provenance / idempotency / settlement / cancellation / permission ceiling / hop limit,并有官方插件作为唯一 reviewed exception;继续自建等于维护一套更弱的实现。自建防御代码(幂等回执、admission、epoch、needs_review)本质是在补"绕过宿主账本"的代价。
- **对纯官方形态**:官方 0.6.0 删面板是因为它没有记忆、角色/仓库绑定、语音、头像——UI 对它不是价值。PI Bot 的差异化恰恰在 UI 与长期记忆。
- **B 的本质**:取官方形态的**机制**(工具 + 账本 + Skill + 宿主展示),不取它的**入口**(无面板)。

## 4. 改造边界

### 4.1 做(全部在 PI-Bot 内)

| # | 改造项 | 说明 |
| --- | --- | --- |
| 1 | 新增派发工具 | 参考官方 `SessionTask` 的 action 设计,保留 PI Bot 需要的:`spawn` / `send` / `status` / `result` / `cancel` / `list` / `models`(可选 `supervise` / `wait`)。工具内走 `pi.desktop.invoke` |
| 2 | 规则搬到 Skill | `contributes.skills` + `agent.prompt.inject` 权限(High,需用户授权)。把 `ADMIN_RULES` / `WORKER_RULES` 改写成 skill 文档,参考官方 `development-team.md` 的结构(Host facts / 分阶段 / gate 检查清单) |
| 3 | 面板派发路径切换 | 面板 → `agent/prompt` 主助手会话 → 主助手模型调派发工具 → 工具内 `spawn` / `send`。**单成员 / 闲聊仍走插件进程直驱** |
| 4 | 观察路径改用宿主投影 | 面板用 `status` / `list` / `result` / `cancel`(已核实面板可调)判定状态;**富展示仍用 `session/get` 读转录** |
| 5 | **派发账本瘦身(范围收窄)** | 只删除或只读化**派发类**状态:`messageBotRequests` / `workClaims` / `workBatches`。**保留** `bot.chat` / `room.log` 消息记录与 `executionLog` 的 UI 视图。参考官方 `state.js` 原则:"References and review notes are UI history, never session authorization or execution state" |
| 6 | 并发改设置项 | `contributes.settings` 增加 `maxConcurrentSessions`(默认 8,1–32);用宿主 `list` 的 `createdBySession` 计数;超限 `LIMIT_EXCEEDED`;skill 教"分波次" |
| 7 | 能力探测 + 降级 | `pi.desktop.listOperations()` 缓存成 Set(官方 `runtime.js` `ensureOperation` 做法);缺操作时提示升级宿主,并**降级回方案 A 路径** |
| 8 | 展示叠加宿主机制 | `contributes.sessionCollaborationSidebar: true` + `contributes.contextCards`(需 `ui.contextCards` 权限),作为**附加**视图,不替代 PI Bot 自己的 UI |
| 9 | 下线 `@` 自动再派发 | 宿主拒绝 worker 再创建 worker;`group-relay.delegate` 必须移除 |
| 10 | 多仓库用 `send` 而非 `spawn` | `spawn` 继承发起项目;必须 `send` 到 PI Bot 预建的 per-bot 会话以保留各自 `workDir` |
| 11 | **UI 渲染宿主 completion 报告** | 主助手会话会收到宿主生成的 completion 消息。**真实格式(0.24.0,`report_text.rs`)**:`<target_title 或 "Worker"> · <status>` 单行 + 换行 + 裸 report(trim 后非空时)+ 换行 + 裸 error(仅 `failed` / `interrupted` / `cancelled`、非空且 ≠ report);report 为该 turn 最后一条 assistant 文本,按**字符**硬截断 12,000;批量时空行分隔并带 `origin.completionSources`(上限 8 条 / 64KiB)。**UI 必须读 `message.sessionMessage` provenance 判定,不解析文本**;`kind === "completion"` 时把首行渲染成标题条,其余按 report / error 分段,有 `completionSources` 时展开为多条。**官方 skill / README 描述的 `Sub-session report` / `Session:` / `Status:` / `Delivery:` / `Report:` / `Error:` 在 0.24.0 不存在,不得照抄**(见 `docs/PHASE0-VERIFICATION.md` §4.6) |

### 4.2 不做(明确排除)

1. **不改宿主**:不申请 `appendSystemPrompt`,不做任何宿主侧改动。
2. **不做会话级系统提示词**:Skill + brief 已承载角色与上下文。
3. **不删任何前端 UI**:聊天界面、记忆面板、角色/仓库管理、语音、头像、侧栏分类、备份恢复、隐私 Bot 全部保留;93 个 renderer 文件保留。
4. **不删消息记录**:`bot.chat` / `room.log` 是 UI 的数据源。
5. **不迁基础设施**:本次不迁 `contributes.mcpServers`、`pi.speech`、`pi.browser`、`pi.usage.listTurns`(后续独立议题)。
6. **不重做记忆系统**。

### 4.3 保留(明确不动)

- **全部前端 UI** 与消息记录(`bot.chat` / `room.log`)
- 记忆系统(`src/memory.js` + `src/upstream/memory.mjs`)、能力包、Skill 导入
- 头像库与取景、语音栈、侧栏分类 / 部门、备份与恢复、隐私 Bot
- `bot ↔ session ↔ workDir` 映射(必须保留:宿主 `list` 不含 projectPath)
- 群聊 / 房间模型(语义可能降级:群聊 = 一组预建会话 + 主助手;派发由主助手工具完成)
- `executionLog` 作为 UI 的执行记录视图(数据来源可改为宿主账本投影,但 UI 保留)

## 5. 分阶段路径

| 阶段 | 内容 | 可独立发布 | 风险 |
| --- | --- | --- | --- |
| 0 · 验证 | ① activation scope;② `availableForSubagents` 的开启方式;③ 非协作创建会话的 `status` / `result` 返回;④ completion 消息在 UI 侧的渲染需求 | ✅ **已完成** | 低 |
| 1 · 观察路径 + 规则搬 Skill | ① **用宿主 `status` 替代"450ms 轮询翻转录 + 两次指纹一致"**(阶段 0 证明面板自驱会话的 `status` 也可用,含 `waiting_permission`);只在需要内容与终态时读一次 `session/get`;② `ADMIN_RULES` / `WORKER_RULES` → `skills/*.md`,新增 `agent.prompt.inject` 权限 | ✅ | 低(需授权新权限) |
| 2 · 新增派发工具 | 工具 + 能力探测 + 降级;**不改面板路径** | ✅ | 低 |
| 3 · 面板路径切换 | 多成员协作改为"主助手回合 + 工具";单成员 / 闲聊保留直驱 | ✅ | 中(语义变化) |
| 4 · 派发账本瘦身 | 删除 `messageBotRequests` / `workClaims` / `workBatches`;旧记录只读化 | — | 中(迁移) |
| 5 · 清理 | 并发设置项 + 波次;清理 `group-stop` / `coordination` 中已被宿主取代的部分 | ✅ | 低 |

## 6. 风险与前置条件

| # | 风险 | 对策 |
| --- | --- | --- |
| 1 | **多一次模型往返**,与"快路径"目标冲突 | 单成员 / 闲聊保留插件进程直驱;只有多成员协作走工具路径 |
| 2 | **模型选择受 `availableForSubagents` 约束**:仅影响 **`spawn`**——命名 `modelKey` 未 opt-in 直接 `PERMISSION_DENIED`;省略则选第一个委派模型,没有则失败且**不回退默认**。**`send` 复用目标会话的 model / project / context / permission,不需要 `modelKey`,完全绕开该限制** | 主路径用 `send` 到预建 per-bot 会话;PI Bot 默认不使用 `spawn`,仅在检测到 opt-in 时使用;提供 `models` action,未开启时明确提示而非静默失败 |
| 3 | **`spawn` 继承发起项目** | 多仓库一律 `send` 到预建 per-bot 会话 |
| 4 | **worker 不能 spawn worker** | `@` 自动再派发与 `group-relay.delegate` 下线 |
| 5 | ~~**激活范围(#2377)**~~ | **阶段 0 已排除**:`SESSION_READ_DESKTOP_OPERATIONS` 只含 `session/list`、`session/get`、`session/listMessages`、`session/listRevisions`,协作读操作完全不做范围检查、结果也不被过滤;PI Bot 无 scope 声明 → 视为全局激活。多仓库下 `status` / `result` / `list` 不会被拒 |
| 6 | **保留 UI ⇒ 轮询只能降级不能取消** | 用 `status` 判状态、终态时读一次转录取富展示;把 450ms 轮询的内容从"翻转录 + 指纹"换成轻量投影 |
| 7 | **completion 消息的 UI 渲染** | 格式已由源码确定(见 §4.1 第 11 项与 `docs/PHASE0-VERIFICATION.md` §4),可直接实现:读 `sessionMessage` provenance,与用户消息视觉区分;**不要照抄官方 skill / README 的字段描述**。真实宿主实测降级为上线后的回归验证 |
| 8 | **群聊语义重定位** | 从"插件进程编排 + `runSummary` 汇总"变成"主助手工具派发 + 宿主 completion 回调";`runSummary` 可能不再需要,但群聊 UI 仍需显示汇总消息 |
| 9 | **迁移期双路径** | 阶段 2–3 期间新旧路径并存;用能力探测 + 明确开关控制,不要静默混用 |
| 10 | **旧数据** | `messageBotRequests` / `workClaims` / `workBatches` 只读化,不删除,便于回滚 |
| 11 | **新增两个权限** | `agent.prompt.inject`(High)、`ui.contextCards`;需要用户重新授权,应在发布说明中说明 |
| 12 | **`result` 内容有限** | 无工具事件 / 思考 / 耗时 / token → 富展示仍需 `session/get` |

## 7. 验收标准

| 指标 | 目标 |
| --- | --- |
| 自建**派发账本**代码 | 删除 ≥ 500 行(`message-requests` / `handoffs` / `work-admission` / `group-stop` / `group-results` 大部分) |
| `team.json` 派发状态 | 移除 `messageBotRequests` / `workClaims` / `workBatches` 的写入 |
| 消息记录 | **完整保留**(UI 数据源) |
| 前端 UI | **零删除**;新增 completion 报告渲染 |
| 每轮 prompt 中的规则文本 | 0(规则全部在 Skill,按需加载) |
| 结果判定延迟 | 消除"两次指纹一致"的 0.25–2.5s |
| `needs_review` 出现率 | 显著下降(结果由宿主 turn 终态派生) |
| 派发路径 | 多成员协作 100% 走宿主 `spawn` / `send`;单成员 / 闲聊 0 额外模型往返 |
| 降级可用性 | 宿主不支持协作 API 时,插件仍能按方案 A 正常工作 |

## 8. 与既有文档的关系

- `docs/PRODUCT-CONCEPT.md`:需要按"仓库 → 角色"两层模型重写;本文的入口决策是它的前置。
- `docs/PHASE0-VERIFICATION.md`:阶段 0 四项验证的完整证据(宿主源码行号、completion 格式、`inspectOnce` 边界缺陷)。本文的阶段划分与风险表以其结论为准。
- `docs/HOST-APPEND-SYSTEM-PROMPT.md`:降级为**可选增强**。走 Skill + brief 路线后,会话级系统提示词不再是前置依赖。
- `docs/HOST-SESSION-COLLABORATION-EVALUATION.md`:本文的方案 B 即其"阶段 2–4",并把"面板路径改造"从"需评估"定为"采用,仅限多成员协作"。

## 9. 阶段 1 观察路径实施记录(2026-12-06)

按用户决定:**阶段 1 拆开发布,先只做观察路径**(不需要新权限);**规则搬 Skill 留到下一批**,三处旁路模型调用(汇总、私聊规划、规划修复)暂时保留 prompt 内规则,到阶段 3 随路径切换一起消除。因此"每轮 prompt 中的规则文本 = 0"在阶段 1 之后应读作"**agent 回合内**的规则文本 = 0"。

已实现(`src/team.js`):

| 改动 | 内容 |
| --- | --- |
| `hostOperations()` | 用 `pi.desktop.listOperations()` 探测操作目录并缓存为 Set;**只有成功读取才缓存**,失败下次轮询可重试 |
| `hostStatus(sessionId)` | 调 `session/collaboration/status`(`args:[{sessionId}]`);操作缺失、读取失败或返回无 `status` 时返回 `null`,调用方回退旧路径 |
| `poll()` 状态判定 | 仍以 `agent/getStatus` 判定"是否在跑"与 turn 身份(保留"另一个 turn 在跑 → `needs_review`"的保护);sidecar 不再运行时再问宿主投影,**仅当 `status ∈ {completed, failed, cancelled}` 时**标记 `hostSettled` |
| `inspectFinal(job)` | 宿主已确认终态(且宿主在读 status 前会 `drain()` 冲刷转录)→ 读一次完整转录即可,只在仍有 `streaming` / `pending` 行时重试(最多 4 次、间隔 250ms);**不再要求两次指纹一致** |
| `settle()` | `options.hostSettled` 为真时走 `inspectFinal`,否则走原有 `inspect`(指纹路径) |
| 进度读取降频 | 进度文本仍需读转录,但从每 500ms 一次降到每 `progressMs`(默认 1500ms)一次;状态仍每 500ms 判定。`progressReads` 按任务记录读取时刻,并在 `settle` 与每轮 `poll` 结束时清理 |

安全边界:`idle`(宿主尚未分类的 turn)、`running`、`waiting_permission` 一律走旧的指纹路径,因此**最坏情况等同改动前**;提前结算的风险由既有 `reconcile()` 兜底修复。

验证:`node scripts/check.cjs` → PASS(251 文件);`npm test` → **431 项全绿,0 失败,0 跳过**(新增 `tests/observation-status.cjs` 7 项;`tests/work-upgrade.cjs` 的轮询用例按新节奏更新并断言降频)。

本批未做:规则搬 Skill 与 `agent.prompt.inject` 权限(同日完成,见第 10 节);旁路规则清理留待阶段 3。

## 10. 阶段 1 第二批实施记录:规则搬 Skill + 权限自检(2026-12-06)

按用户决定:**授权是硬前提,不做静默降级**;由于插件**无法读取宿主的授权状态**(`pi.plugin` 只有 `getId / getManifest / getSettings / setSettings / getDataPath`,SDK 也没有 permissions 命名空间),改为**面板提供「规则自检」按钮**,由用户主动触发一次探测回合来确认,并在失败时给出中文指引。

### 10.1 规则承载

| 位置 | 内容 |
| --- | --- |
| `skills/dispatch-admin.md` | 主助手规则:硬限制、JSON 派发协议、团队管理动作、原生 Agent 模式、团队协议、不可信输入 |
| `skills/execution-worker.md` | 执行成员规则:任务执行要求 + 团队协议 |
| `manifest.json` | `permissions` 增加 `agent.prompt.inject`(高危,需用户重新授权);`contributes.skills` 声明两个技能 |
| `scripts/package.cjs` | 打包清单纳入 `skills/`(已验证两个文件都在包内) |

宿主机制(0.24.0):提示词里只注入技能目录(`id / name / description`),正文由模型用 `Skill` 工具按需加载;缺少 `agent.prompt.inject` 时技能被**整体跳过**且只记审计(`plugin-runtime.ts:3884-3894`)。技能 id 为 `<pluginId>/<skillId>`,即 `local.pi-bot/dispatch-admin`、`local.pi-bot/execution-worker`。

### 10.2 提示词改动

回合内(走 `agent/prompt` / `nativePlan`)的提示词不再包含规则原文,只保留一句指针:

```
Before anything else, call the Skill tool with the exact id "<id>" and follow it for this whole task.
```

改动点:`nativePlan` 附件分支、群聊规划与修复、执行成员提示词、执行提醒、私聊规划与修复,以及 `group-results.collect`(它经 `nativePlan` 派发,原先会漏规则)。

**旁路保留规则**(用户已确认):`team.js:747` 汇总、`team.js:887/890` 私聊规划与修复仍用 `ADMIN_RULES` / `WORKER_RULES` 常量——它们走 `pi.agent.complete`,没有 agent 回合,`Skill` 工具不存在。阶段 3 随路径切换一起消除。

因此验收标准应读作:**agent 回合内的规则文本 = 0**;旁路仍有权重文本,由阶段 3 收尾。

### 10.3 权限自检

- 后端 `Team.skillCheck()`:先校验清单是否声明权限与技能(未声明则**不消耗模型调用**直接返回);再在专用自检会话里发一次探测回合,要求模型只调用 `Skill` 工具加载 `local.pi-bot/execution-worker` 并回复 `SKILL_LOADED` / `SKILL_MISSING`;回合结束后读转录判定。
- 判定:出现 `Skill` 工具调用 → 已生效;回复 `SKILL_MISSING` → 权限未授予或宿主过旧,给出三步中文指引;读不到证据或调用失败 → 如实报告"没有读到明确结果 / 自检没有完成",不猜测。
- 面板入口:设置 → 关于 PI Bot → **规则与权限 → 开始自检**(明确提示"每次自检消耗一次模型调用")。
- 路由:`main.js` 新增 `team.skill.check`(含 `onRendererCall` 白名单)。

已知限制:自检只能区分"能加载 / 不能加载",**无法区分"未授权"与"宿主过旧"**,因此指引同时覆盖两者;`engines.piDesktop` 仍为 `>=0.18.0`,未抬门槛,旧宿主由自检结果提示升级。

### 10.4 验证

`node scripts/check.cjs` → PASS(252 文件);`npm test` → **441 项全绿,0 失败,0 跳过**。新增 `tests/skill-rules.cjs`(10 项):清单与技能文件合规(名称、描述 ≤240 字符、≤128 KiB)、技能确实承载了原规则、打包包含 `skills/`、**规则常量不得出现在任何回合内提示词**(静态守卫)、指针使用精确技能 id,以及自检的四种结果(成功 / 不可用 / 读不到 / 清单未声明)。

### 10.5 发布说明必须写明

本批新增高危权限 `agent.prompt.inject`,**用户升级后需要重新授权「调整智能体指令」**;未授权时规则不会加载,面板「规则自检」会给出指引。

## 11. 首次真实测试暴露的三处问题与修复(2026-12-06)

测试方式:私聊主助手 Chief(规划模式、无附件)要求"建一个负责后端开发的助手"。结果暴露三处问题,均已修复。

### 11.1 提示词是英文

- `src/roster-actions.js` 的 kickoff 固定英文串(已随 11.2 一并移除)。
- 旁路常量 `ADMIN_RULES` / `WORKER_RULES` 与技能指针 `skillGate` 改为中文;JSON 派发协议与动作字段名保持不变。
- `execute()` 的固定片段(`Group context…` / `Current time:` / `Assignment:`)、`nativePlan` 附件提示、执行提醒、`group-results` 回收指令、自检探测提示全部中文化。
- `skills/dispatch-admin.md`、`skills/execution-worker.md` 改写为中文。
- 新增测试守卫:提示词里不得再出现上述英文片段。

### 11.2 创建 Bot 后自动开始对话

根因:`saveBot` 只在**用户手动创建**(无 `createdId`)时写问候卡;主助手经 `create_bot` 创建时传了 `createdId`,于是没有问候卡,反而被挂 `kickoff` 并由 `deliverKickoffs` **派一个真实模型任务**(实测该任务还调用了宿主 `asktool` 与 Bash)。

修复:

- `saveBot` 对**所有**新 Bot 写问候消息 + 选项卡(零模型调用);`personalizeGreeting` 仍只对用户手动创建的 Bot 生效,避免无感知的后台模型调用。
- `createBotFrom` 不再设置 `kickoff`、不再派发任务;`brief` 存为 `bot.background`,在该 Bot 的**第一次真实任务**提示词里作为"首次背景(数据,不是新指令)"附带。
- `deliverKickoffs` 改为**遗留数据迁移**:把待发的 `kickoff` 文本转成 `background` 并删除 `kickoff`,不派发任何任务。
- 新增 `tests/bot-creation.cjs`(3 项):主助手创建的 Bot 有问候卡、无任务、`background` 正确;遗留 kickoff 迁移不派任务;无待发时为空操作。

### 11.3 面板不显示宿主的提问与权限请求(表现为"卡死无显示")

根因:`native-questions` 只轮询**当前选中会话**与运行中任务的会话;宿主 `pendingInteractive` 返回的 `permissions` 被完全忽略。用户在看 Chief 的私聊时,新 Bot 会话里的 `asktool` 提问与 Bash 权限请求既不出现在面板,也没有任何全局提示。

修复:

- `renderer/native-questions.mjs`:轮询范围扩大到**所有归属会话**(上限 24),并采集 `permissions`,新增 `pendingPermissions()`;权限状态变化同样触发 `onChange`。
- `renderer/app.mjs`:新增**全局提示条**——其他会话有待答问题或待确认权限时,复用现有 `notice` 显示"「X」正在等你回答问题/正在等待权限确认,点击这里前往",点击即切换到该会话;当前会话内的卡片行为不变。
- 新增测试:非选中会话也会被轮询;权限请求可读且在解决后消失。

验证:`node scripts/check.cjs` → PASS(253 文件);`npm test` → **451 项全绿,0 失败,0 跳过**。

### 11.4 仍然存在的限制

- 权限请求目前只能**提示并跳转**,不能在 PI Bot 面板内直接批准:宿主的 `tool/resolvePermission` 是 `dangerous` 操作,需要 `confirm` 与宿主原生对话框。
- 主助手在**私聊 + 规划模式 + 无附件**时仍走旁路 `pi.agent.complete`,不加载 `dispatch-admin` 技能(按第 9 节的决定,阶段 3 消除)。要验证主助手技能,需在**群聊**或**私聊 Agent 模式**下测试。
