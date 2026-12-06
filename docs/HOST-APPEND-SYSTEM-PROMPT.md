# 宿主新增会话级 `appendSystemPrompt`:改动方案、风险与兼容

日期:2026-12-06(第三版,四项遗留问题已全部核实)。

目标:让插件(PI Bot)能在**创建或配置会话时**写入一段会话级系统提示词,使助手身份、规则、能力清单固定在系统提示词里,而不是每轮拼进用户消息。

本文基于 `vsd269/PI-Desktop` 的 `main` 分支源码梳理。若实际安装的宿主来自上游 `vastsa/PI-Desktop` 且版本更新,行号可能不同,结论仍适用。

## 0. 结论摘要

| 决策项 | 结论 |
| --- | --- |
| 参数名 | `appendSystemPrompt`(仅追加,**不提供 replace**) |
| 出现位置 | `session/create` 的 input、`session/configure` 的 config |
| 风险等级 | `write`(**不要**定为 `dangerous`) |
| 持久化 | 会话记录新增可空列;不设置即与今天行为完全一致 |
| 权限 | 复用 `desktop.control`,不新增权限项 |
| 实现方式 | 主进程把会话级内容合并进 `customSystemPrompt.append`,复用现有链路 |
| 改动面 | **6 个文件;agent-runtime / sidecar / pi harness 全部无需改动** |
| 合并位置 | 基础提示词之后、**项目指令链(AGENTS.md)之前**;mode 提示词在**最后** |
| 隔离性 | **已核实**:插件无法触碰 `replace`,无法绕过 plan/goal 硬约束 |
| 压缩保留 | **已核实**:系统提示词与压缩解耦,压缩后保留 |
| native-pi | **已核实**:不生效,需在宿主侧拒绝或标记 |
| 大小上限 | 会话级 32 KiB;与文件级合并后总量 ≤ 64 KiB |
| 兼容策略 | 旧会话零影响;插件侧做**能力探测 + 降级** |
| 新 ADR | `docs/adr/0307-plugin-session-append-system-prompt.md`(当前最大编号 306) |

## 1. 现状链路(已核实)

### 1.1 从控制面到持久化

| # | 环节 | 文件与位置 |
| --- | --- | --- |
| 1 | 控制面操作目录 | `apps/desktop/electron/main/mcp-control.ts:210`(session/create)、`:216`(session/configure) |
| 2 | 工具参数 schema | 同文件 `pi_session_create` / `pi_session_configure` 的 `objectSchema` |
| 3 | 调用分发 | `mcp-control.ts:773`(过滤 pluginOnly)、`:1171` / `:1194`(`controller.invoke`) |
| 4 | dangerous 同意 | `apps/desktop/electron/main/plugin-desktop-consent.ts`;规则见 `docs/adr/0208-plugin-desktop-control-native-consent.md` |
| 5 | 会话类型 | `packages/shared/src/types/sessions.ts:26-52`(`SessionSummary`) |
| 6 | 持久化 | `crates/host-core/src/sessions.rs`:`SessionSummary` 结构 `:99-113`、INSERT `:975`、SELECT `:1115` |
| 7 | 迁移机制 | `crates/host-core/src/db/migrations.rs`、`db/schema.rs`;可参考 `db/session_collaboration_migration.rs` |
| 8 | 启动解析 | `apps/desktop/electron/main/runtime/session-launch.ts`:`resolveAgentRuntimeLaunch` `:254`、`loadCustomSystemPrompt(projectPath)` `:379`、传入 `sidecarParams.customSystemPrompt` `:627` |
| 9 | 配置下一回合 | `apps/desktop/electron/main/runtime/sidecar.ts:358-365`(`configureModel` → host `session.configure`)、`:607`(`sidecar.configure`) |
| 10 | 规范 | `docs/spec/03-runtime/02-agent-runtime.md` §7.0.1(`:1251` 起) |

### 1.2 复用判定

`packages/agent-runtime/src/sidecar.ts:209-227` 决定复用,`DesktopAgentRuntime.matches()`(`packages/agent-runtime/src/runtime.ts`)中包含:

```ts
// Editing SYSTEM.md / APPEND_SYSTEM.md retires the runtime so the next
// prompt recomposes from the fresh content.
safeJson(this.customSystemPrompt ?? null) === safeJson(config.customSystemPrompt ?? null)
```

**结论:把会话级内容合并进 `customSystemPrompt.append`,就自动获得"改了即生效",无需修改 `matches()`。**

### 1.3 系统提示词组装(完整顺序)

`packages/agent-runtime/src/runtime.ts` 的 `composeSystemPrompt()`:

```ts
const composed = composeModeSystemPrompt(this.mode, [
  this.baseSystemPrompt,
  ...(this.customSystemPrompt?.append ? [this.customSystemPrompt.append] : []),
  ...(optionalToolsPrompt ? [optionalToolsPrompt] : []),
  ...(projectPrompt ? [projectPrompt] : []),      // AGENTS.md 链
  ...(memoryPrompt ? [memoryPrompt] : []),
  ...(resumablePrompt ? [resumablePrompt] : []),
].join("\n\n"));
```

`packages/agent-runtime/src/mode-prompts.ts`:

```ts
export function composeModeSystemPrompt(mode, basePrompt = DEFAULT_RUNTIME_SYSTEM_PROMPT) {
  return [basePrompt.trim(), modeSystemPrompt(mode)].filter(Boolean).join("\n\n");
}
```

**完整顺序**:

```
baseSystemPrompt(人格行 + 操作规则)
  → customSystemPrompt.append        ← 会话级 append 落在这里
  → optionalToolsPrompt
  → 项目指令链(AGENTS.md)
  → 项目记忆
  → 子代理委派提示
  → mode 提示词(agent / plan / goal)   ← 最后
```

`append` 是普通字符串块,由桌面侧组装,**无需 pi harness 改动**。

### 1.4 `replace` 的隔离(已核实)

`runtime.ts` 构造器:

```ts
// A custom SYSTEM.md replaces only the product persona line, never the
// operational rules in the default parts: tool guidance, delegation
// steering and scratch mechanics keep the desktop working (issue #542).
this.baseSystemPrompt = [
  (opts.customSystemPrompt?.replace ?? opts.systemPrompt ?? DEFAULT_RUNTIME_SYSTEM_PROMPT).trim(),
  ...defaultSystemPromptParts.slice(1),
].join("\n\n");
```

- `replace` 只替换 `defaultSystemPromptParts` 的**第一段**(产品人格行),`slice(1)` 的操作规则始终保留。
- 会话级 append 走 `append` 通道,**完全不触碰 `replace`**,因此插件无法替换人格块或操作规则。**隔离成立。**
- 控制面未暴露 `opts.systemPrompt`(session/create 无该参数),不存在旁路。

### 1.5 压缩与系统提示词(已核实)

三处机制共同保证身份在压缩后保留:

1. **构造时写入**:`initialState.messages = initialSystemTranscript(this.composeSystemPrompt(), tools, this.liveSessionContext().messages)`——每次运行时构造都重新 compose。
2. **消息替换时带回**:`setAgentMessages()` → `syncSystemTools(rebuildSystemTranscript(this.agent.state.messages, messages), tools)`;而 `rebuildSystemTranscript` 的实现是:

   ```ts
   // durable projection 不含 system;用上游 replay 还原有效 sections 和工具集合
   if (messages.some((m) => m.role === "system")) return messages;
   const system = currentSystemMessage(previous);
   return system ? [system, ...messages] : messages;
   ```

   即:传入的切片不含 system 消息时,把当前 system 消息补回。
3. **切 mode 时重算**:`setMode()` 调 `setAgentSystemPrompt(this.composeSystemPrompt())`;`replaceSystemPrompt` 只替换 system 消息的 `content`,保留命名 sections 与工具状态,内容未变时直接返回。

`replaceSystemPrompt` 的注释还说明:append 内容按**未渲染内容**读写,不会把 sections 再嵌入 content 造成重复。

**结论:系统提示词与压缩解耦,压缩后身份保留。** 仍建议补一条回归测试,因为压缩输入由 pi-agent-core 的 `prepareCompaction` / `compact` 决定。

### 1.6 native-pi 会话(已核实)

- `packages/agent-runtime/src/native-pi-session.ts` 有独立运行时(`NativePiRuntime`、`nativePiService`、自己的 `runtimes` Map),**不走 `DesktopAgentRuntime`**。
- 该文件导入上游 `DefaultResourceLoader`;规范 §7.0.1 明确:"Native-pi sessions keep resolving them through the upstream `DefaultResourceLoader` as before"、"Native `SYSTEM.md` / `APPEND_SYSTEM.md` resolution in a native-pi session is unaffected: it stays with the upstream loader."
- native-pi 有自己的只读判定:`structuralReadOnlyReason`、`ownershipReadOnlyReason`、`provider-unavailable`,只读时抛 `NATIVE_PI_*` 错误。

**结论:会话级 `appendSystemPrompt` 对 native-pi 会话不生效**(字段不会被 native 路径读取,且不会报错——这是最危险的形态:静默失效)。PI Bot 用 `session/create` 创建的是 desktop 会话,不受影响。

## 2. 改动文件清单

### 2.1 必改(6 个)

| 文件 | 改动 | 备注 |
| --- | --- | --- |
| `packages/shared/src/types/sessions.ts` | `SessionSummary` 增加 `appendSystemPrompt?: string` | 需持久化,放 Summary |
| `crates/host-core/src/sessions.rs` | 结构体加字段 + `#[serde(default)]`;INSERT/SELECT 增列;create/configure 入参;校验(长度、UTF-8、控制字符) | 照 `thinking_level` / `permission_mode` 的 default 写法(`:110-113`) |
| `crates/host-core/src/db/migrations.rs`(必要时含 `db/schema.rs`) | 新增可空列迁移 | 只加可空列,不做回填 |
| `apps/desktop/electron/main/runtime/session-launch.ts` | 在 `:379` 之后读取 `session.appendSystemPrompt`,与文件级 `append` **拼接**后传入 `sidecarParams.customSystemPrompt` | **唯一的逻辑改动点** |
| `apps/desktop/electron/main/mcp-control.ts` | `spec(...)` 参数列表 + `pi_session_create` / `pi_session_configure` schema 增加可选字段;**对非 desktop 来源会话拒绝或标记** | `session/configure` 因含 permissionMode 仍为 `dangerous` |
| `apps/desktop/electron/main/runtime/sidecar.ts` | `configureModel` / `sidecar.configure` 传递新字段,使"下一回合生效" | |

### 2.2 明确**不需要**改动

| 文件 | 原因 |
| --- | --- |
| `packages/agent-runtime/src/sidecar.ts` | `customSystemPrompt` 已在参数类型(`:111`)与转发(`:220`、`:287`)中 |
| `packages/agent-runtime/src/runtime.ts` | `matches()` 已比较 `customSystemPrompt`;`composeSystemPrompt()` 已按顺序插入 `append` |
| `packages/agent-runtime/src/mode-prompts.ts` | mode 提示词已在最后追加 |
| `packages/agent-runtime/src/system-transcript.ts` | 压缩与系统消息重建机制已完备 |
| pi harness(`@earendil-works/pi-agent-core` / `pi-ai` / `pi-coding-agent` 0.87.1) | `append` 只是字符串块,由桌面侧组装 |
| `apps/desktop/electron/main/plugin-desktop-consent.ts` | 新字段为 `write` 级,不触发 dangerous 同意框 |

### 2.3 建议同步

| 文件 | 改动 |
| --- | --- |
| `docs/adr/0307-plugin-session-append-system-prompt.md` | 新 ADR:动机、只 append 不 replace、风险等级、合并顺序、兼容、native-pi 限制 |
| `docs/spec/03-runtime/02-agent-runtime.md` §7.0.1 | 增补会话级 append 的来源、位置,以及 native-pi 不适用 |
| `docs/spec/07-plugins/03-plugin-api.md` | `desktop.control` 能力说明补"可写入会话级系统提示词" |
| `docs/spec/07-plugins/13-plugin-permissions-matrix.md` | 说明 `desktop.control` 影响面扩大;若安全评审要求,新增细分权限 |
| `docs/plugin-development.md` | 操作目录与参数说明 |
| `packages/plugin-sdk/src/index.ts` | 若 desktop 调用有类型化参数,补类型 |

### 2.4 测试

| 文件 | 覆盖 |
| --- | --- |
| `crates/host-core/src/sessions.rs` 单测 / `db/tests.rs` | 迁移后旧行可读、NULL 语义、长度校验、create/configure 往返 |
| `apps/desktop/test/session-create.test.mjs` | 新字段被接受并落库 |
| `apps/desktop/test/mcp-control.test.mjs` | schema 接受新字段;`session/configure` 仍要求 confirm |
| `apps/desktop/test/plugin-desktop-control.test.mjs` | 插件经 `desktop.control` 写入不弹逐次同意框 |
| `packages/agent-runtime/src/custom-system-prompt.test.ts` | 合并顺序:会话级 append 位于基础提示词之后、项目指令之前、mode 之后 |
| 新增(建议) | 改写后 runtime 被 retire 并重新组装;**压缩后身份仍在**;plan/goal 下身份不覆盖 mode 约束;native-pi 会话被拒绝或标记 |

## 3. 接口形态建议

`session/create` 的 input 增加:

```ts
appendSystemPrompt: stringSchema(
  "Appended to this session's system prompt for every turn. Max 32 KiB. " +
  "Cannot replace the base prompt or the runtime's operational rules. " +
  "Not supported for native-pi sessions."
)
```

`session/configure` 的 config 增加同名字段;传空字符串表示清除。

明确**不提供**:

- 不提供 `replaceSystemPrompt`:`replace` 会替换产品人格块,让插件抹掉宿主操作规则与工具指引,风险与收益不成比例(且已核实 `replace` 与 `append` 是两条独立通道)。
- 不提供按回合覆盖:会话级固定更利于缓存与可预期;一次性指令走 `agent/prompt`。

## 4. 合并策略

在 `session-launch.ts` 中,建议:

```
customSystemPrompt = {
  ...fileLevel,                                  // SYSTEM.md / APPEND_SYSTEM.md
  append: [fileLevel.append, sessionLevel].filter(Boolean).join("\n\n")
}
```

- 文件级在前、会话级在后:两者都是"追加",会话级更具体。
- 合并后仍在项目指令链(AGENTS.md)**之前**,保持"用户仓库指令拥有最后发言权"。
- **mode 提示词在最后追加**(`composeModeSystemPrompt` = `[basePrompt.trim(), modeSystemPrompt(mode)]`),因此 plan/goal 的硬约束不会被身份覆盖。
- 总量上限 64 KiB(与 `MAX_PROMPT_BYTES` 一致),会话级单独上限 32 KiB;超限按 UTF-8 安全截断(参考 `limitUtf8`)。
- 会话级 append **不依赖 `projectPath`**:`loadCustomSystemPrompt` 需要项目路径,会话级来自会话记录,因此无项目会话也能有身份,跨仓库会话同样适用。
- **改写有代价**:系统消息时间戳会推进(`nextSystemTimestamp`),此前回合的 usage 失效、前缀缓存失效。所以身份应"创建时写入、长期不变"。

## 5. 风险与对策

| # | 风险 | 影响 | 对策 |
| --- | --- | --- | --- |
| 1 | **提示词注入面扩大**:插件可写入影响所有回合的系统提示词 | 插件可越过"只在用户消息里说话"的边界 | 只 append 不 replace(**已核实两条通道独立**);不触碰运行时操作规则;32 KiB 上限;调用审计(ADR 0208 已要求按插件 id + 操作审计) |
| 2 | **风险等级误定为 dangerous** | ADR 0208 要求 dangerous 每次弹原生同意框且不允许"允许到退出",写入身份会变成每会话弹窗 | 定为 `write`;`session/configure` 因含 permissionMode 仍为 dangerous |
| 3 | **权限范围扩大未声明** | `desktop.control` 现有授权语义未覆盖"影响系统提示词" | 权限矩阵与插件 API 文档显式说明;若安全评审不接受,新增 `agent.prompt.inject.session`(High),代价是用户需重新授权 |
| 4 | **改写会 retire 运行时** | `matches()` 比较 `customSystemPrompt`,内容一变就 `dispose()` 并重建 agent | 这是**期望行为**(保证生效);文档说明"改身份会重启该会话 agent,历史从 `session.get` 恢复";避免高频改写 |
| 5 | **提示词膨胀** | 与 AGENTS.md、Skill 目录、项目记忆叠加后首字延迟上升 | 32 KiB 上限;UI 展示当前会话提示词体积;不自动叠加历史 |
| 6 | **缓存与 usage 失效** | `nextSystemTimestamp` 推进使旧 usage 失效、前缀缓存失效 | 身份创建时写入、长期不变;把 configure 改写当低频操作;UI 提示"改身份会使本会话缓存失效" |
| 7 | **压缩后身份丢失** | `agent/compact` 是否保留系统提示词 | **已核实:保留**(构造时 `initialSystemTranscript` 写入;消息替换经 `rebuildSystemTranscript` 补回;切 mode 重算)。仍需一条回归测试 |
| 8 | **mode 规则冲突** | plan/goal 的约束与身份指令冲突 | **已核实:mode 提示词在最后**,身份无法绕过 plan/goal 的"不许写文件 / 必须 SubmitPlan/SubmitGoal";反之身份里与 mode 冲突的指令会被压过。身份文案不应写与 mode 冲突的强指令 |
| 9 | **fork / moveProject 语义** | `session/fork` 是否继承、`session/moveProject` 换项目后身份是否仍适用 | 建议:fork 继承;moveProject 保留但提示,由插件决定是否重写 |
| 10 | **native-pi 静默失效** | `source: 'pi-native'` 不走桌面组装,字段被忽略且不报错 | **已核实:不生效**。宿主在 `session/create` / `configure` 对非 desktop 来源**拒绝或标记**;`SessionSummary.readOnlyReason` / `capabilities` 可承载该标记 |
| 11 | **并发写入** | 多窗口同时 configure 同一会话 | 沿用现有会话写入串行化;后写覆盖并审计 |
| 12 | **回滚** | 宿主回退后已写入的会话失去身份 | 迁移只加可空列;**插件侧必须有降级路径**(见 §6) |

## 6. 旧会话兼容方案

### 6.1 宿主侧:零影响

1. **新列可空,默认 NULL**;读取路径 `#[serde(default)]`,与 `thinking_level` / `permission_mode` 写法一致(`sessions.rs:110-113`)。
2. **不设置即完全等价于今天**:不追加任何内容,组装顺序不变。
3. **不做任何回填**:不从 `.pi/APPEND_SYSTEM.md`、历史 prompt 或转录推断会话身份。
4. **旧宿主读新库**:只多一列,忽略即可。
5. **回滚**:只需忽略或删列,无需数据迁移。

### 6.2 插件侧:能力探测 + 降级(关键)

1. **探测**:用 `app/getVersion`(read 级,控制面已有)判断宿主版本;或用一次探测调用(写入空 `appendSystemPrompt`)按是否被拒绝/忽略判定。
2. **支持时**:身份写入 `appendSystemPrompt`,后续每轮只发"任务 + 增量"。
3. **不支持时降级**:身份放在会话**第一条消息**,后续每轮不再复述;规则与能力清单改用打包 Skill(系统提示词只留一行目录,按需加载)。
4. **不要静默混用**:同一会话内不要一部分身份在系统提示词、一部分在消息里。
5. **版本声明**:`manifest.json` 的 `engines.piDesktop` 提升到引入该能力的版本,同时保留降级路径。
6. **native-pi 会话**:插件若把 native-pi 会话纳入管理,必须检测来源并走降级路径,不能假定身份已生效。

## 7. 建议实施顺序

1. **host-core**:加列 + 读写 + 校验 + 单测(可独立合并,不影响行为)。
2. **类型 + 合并逻辑**:shared types、`session-launch.ts` 合并、`sidecar.ts` 传递 + 顺序测试。
3. **控制面**:spec + schema + 来源校验 + 测试。
4. **ADR 0307** 与权限矩阵、§7.0.1 文档。
5. **PI Bot 侧**:能力探测 → 身份写入 → 降级路径 → 回归。

第 2、3 步必须一起发布,否则会出现"能写入但不生效"的中间态。第 1 步与第 5 步可并行。

## 8. 核实状态

### 8.1 已核实(全部关键项)

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 复用判定 | 已比较 `customSystemPrompt`,无需改动 | `sidecar.ts:209-227`、`runtime.ts` `matches()` |
| 最终组装点 | 桌面侧 `composeSystemPrompt()`,`append` 为字符串块,无需 harness 改动 | `runtime.ts` |
| mode 包裹 | mode 提示词在**最后**追加;身份无法绕过 plan/goal 约束 | `mode-prompts.ts` `composeModeSystemPrompt` |
| 压缩保留 | 保留:构造时写入 + 消息替换时补回 + 切 mode 重算 | `runtime.ts` `initialSystemTranscript` / `setAgentMessages`、`system-transcript.ts` `rebuildSystemTranscript` |
| `replace` 隔离 | `replace` 只替换人格行,操作规则(`slice(1)`)始终保留;append 不触碰 replace | `runtime.ts` 构造器 |
| native-pi | 独立运行时 + 上游 `DefaultResourceLoader`,会话级字段**不生效** | `native-pi-session.ts`、规范 §7.0.1 |
| 改写代价 | 系统消息时间戳推进 → 旧 usage 与缓存失效 | `system-transcript.ts` `nextSystemTimestamp` |

### 8.2 仍建议补充验证(不阻塞实施)

1. 压缩回归测试:确认 pi-agent-core 的 `prepareCompaction` / `compact` 输出的 entries 不含 system 时,`rebuildSystemTranscript` 确实补回(代码路径已确认,建议用测试固定)。
2. plan/goal 下身份文案的写法:身份里避免与 mode 硬约束冲突的强指令。
3. `native-pi` 是否值得单独支持:当前建议只做"拒绝或标记",不做实现。
4. 是否需要运行时 Skill 注册:当前 Skill 只能通过 manifest 静态贡献(`contributes.skills` + `agent.prompt.inject`,上限 32 个 / 128 KiB / description 240 字符),无法按用户创建的角色动态生成。会话级 `appendSystemPrompt` 已覆盖主要场景,建议先不做。

## 9. 与 PI Bot 的关系

本文只描述宿主改动。PI Bot 侧的对应改造(身份结构化、每轮只发增量、群历史改为按需检索、规划改用宿主 `mode: plan`)属于插件侧方案,见 `docs/PRODUCT-CONCEPT.md` 的后续修订。
