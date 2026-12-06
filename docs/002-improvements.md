# 002 改进清单

本文件记录本仓库相对于两个参照物还差什么、先补什么。判断依据只有三条：

1. **原型** `deepseek-ai/dsh-superagent-prototype`（docs/000–008）写了但本仓库没落地的规则；
2. 本仓库自己声明了、却没生效的配置（声明与行为不一致）；
3. 让本仓库从「能观察」变成「能干活」所必需的最小改动。

只列有证据的项。每条给出：现状 → 证据（文件:行号）→ 动作 → 验收。
标注 `[已验证]` 的项都已用 `grep` / 跑测试 / 读代码确认过。

> 阅读提示：第 1–7 节保留写作时的现状，是当时的判断；第 8 节起是后续完成情况。两者冲突时以第 8 节及以后为准。

---

## 0. 结论摘要

| 级别 | 项 | 一句话 |
|---|---|---|
| **P0** | `git init` | 当前不是 git 仓库，没有版本历史，改坏了无法回滚 |
| **P0** | CI 三连 | `npm test` / `tsc --noEmit` / `web:build` 没有自动化闸门 |
| **P1** | `workerCommand` 后端 | 内建 worker 是桩，不改仓库；插槽留好了但没人用 |
| **P1** | 真 Source | 只有 forum + hook，没有 GitHub/Feishu |
| **P1** | CLI | 只有 HTTP API，运维得手搓 curl |
| **P2** | 4 个声明未生效的限额 | `acknowledgementWords` / `noteWords` / `textPage` / `routeItems` 是死配置 |
| **P2** | 「人的消息多用 1 个槽位」 | 原型与 Python 版都有，本仓库该分支不可达 |
| **P2** | 迁移框架 | 只有 `PRAGMA table_info` 补列，跨版本升级没有路径 |
| **P3** | 提示词外置 | 提示词是代码常量，没有 `prompts/` 目录与版本 |
| **P3** | UI 多语言 | `FieldSpec` 有 `Localized {zh,en}`，界面只有中文 |
| **P3** | 面板搜索/验收链路 | 有 `/api/search`，但没有关键词命中高亮与历史对比 |

---

## 1. P0 · 工程基线

### 1.1 `git init` `[已验证]`

**现状** 不是 git 仓库，`git log` 返回 128。57 个源文件、9,243 行代码没有一处版本历史。

**证据**

```
$ cd /Users/tangmeijian/repo/superAgent && git log --oneline
fatal: not a git repository (or any of the parent directories): .git
```

`.gitignore` 已经写好了（`node_modules/ dist/ .superagent/ *.log`），说明作者本来就打算纳入版本管理，只是没执行。

**动作**

```bash
cd /Users/tangmeijian/repo/superAgent
git init
git add -A && git commit -m "chore: initial import of the reproduction, 21 tests green"
git tag v0.1.0-repro
```

**验收** 在有 21 个测试全绿的状态下打第一个 tag；之后每个 P1/P2 项一个 commit。

> 这一项必须排第一。后面所有改动都依赖「能回滚」这个前提，否则补规则时没人敢动 `core/`。

### 1.2 CI 三连 `[已验证]`

**现状** `package.json` 已有 `check: node --test tests/*.spec.ts && npm run web:build`，但只在本地手动跑。

**证据** `package.json:17`。另 `tsc --noEmit` 没有纳入 `check`。

**动作** 加 `.github/workflows/check.yml`：Node 22 + `npm ci` + `npm run check` + `npx tsc --noEmit`。

**验收** 推一个故意失败的 commit，CI 变红；恢复后变绿。

---

## 2. P1 · 从「能观察」到「能干活」

### 2.1 接一个真实的 `workerCommand` 后端 `[已验证]`

**现状** 内建 worker 只做三件事：读输入 → 写 `RESULT.md` → 报 `ready`。它**不改仓库**，报告里也直说这一点。这是有意的诚实桩，但也意味着当前系统不能产生任何真实产出。

**证据** `src/app/executor.ts:152-157`（`workerCommand` 为空时直接返回 `{code:0, stdout:''}`），`src/app/executor.ts:202`（`demoSummary` 自述"内建 worker 不修改仓库"）。

插槽本身是完备的：`src/app/executor.ts:153-154` 已透传三个环境变量 —

```
DSH_SUPERAGENT_TICKET   工单 id
DSH_SUPERAGENT_DIR      该工单的工作目录
INPUT                   最近一条输入文本
```

stdout 成为报告摘要，非零退出码记 `failed` 报告（`executor.ts:158-161`）。

**动作** 二选一，推荐 A：

- **A（借 Python 版）** 把 `super-agent/superagent/agents/worker.py` 的 ReAct 循环（321 行）包成 `bin/worker-agent`，实现 `workerCommand` 协议。它已具备：模型调用 → 工具分发（shell/read_file/write_file/list_dir）→ 超过 5 秒转后台任务 → `job_output` 唤醒下一轮 → 通过 `report/ask` 对外说话。
- **B（零成本）** `workerCommand` 指向任意 agent CLI（如 `pi -p "$INPUT"`），先把闭环走通，再谈质量。

**注意** 域层一行都不用改——这正是「执行器在领域之外」的意思。

**验收** 在面板发一条「把 README 里的错别字 X 改成 Y」，工单结束时文件真的被改了，且 `ready` 报告里的摘要是模型写的而不是 `demoSummary`。

### 2.2 接一个真实 Source

**现状** 只有两种 `SourceKind`：`forum`（产品内建对话区）、`hook`（通用 webhook）。

**证据** `src/app/runtime.ts:65-66` 只 `register` 了这两个。

**动作** 按 `SourceKind` 契约（`src/app/sources/kind.ts`）实现 `github`：
`validate` → `scopes`（新 Issue / 新 PR / 评论 / 默认分支 CI，对应 docs/002 的四行准入表）→ `scope` → `post`（发评论）→ 轮询或 webhook 入。

**验收** 发一条 Issue 触发工单，工单结束在 Issue 里留下评论；面板「来源」页能显示读取位置与丢弃计数。

### 2.3 CLI

**现状** 只有 10 个 HTTP 端点（`src/app/http.ts:164-173`），没有命令行入口。

**证据** `/api/state | health | overview | sources | threads | decisions | tickets | settings | settings/history | search`

**动作** 加 `bin/sa`，薄封装上述端点：`sa status` / `sa say --sender alice --mention "..."` / `sa stop <ticket>` / `sa retry <ticket>` / `sa answer <ticket> "..."`。
可直接借 `super-agent/superagent/cli.py`（155 行）的命令划分。

**验收** 不打开面板也能走完「发消息 → 看决定 → 停工单 → 回答 → 完成」。

---

## 3. P2 · 与原型对齐的规则缺口

### 3.1 四个声明未生效的限额 `[已验证]`

**现状** `src/app/limits.ts` 定义了 11 个限额，其中 4 个**除定义处外没有任何引用**：

| 常量 | 值 | 原型对应规则 | 引用点 |
|---|---|---|---|
| `acknowledgementWords` | 100 | 对人的确认消息 ≤100 词（docs/002） | **无** |
| `noteWords` | 100 | 备注 ≤100 词 | **无** |
| `textPage` | 4000 | 资源文本分页 4000 字符（docs/007） | **无** |
| `routeItems` | 20 | `orchestrator_route` 接受 1–20 条决定（docs/007） | **无** |

**证据**

```bash
grep -rn "acknowledgementWords\|noteWords\|textPage\|routeItems" src/ | grep -v limits.ts
# 空
grep -rn "chatMessage" src/ | grep -v limits.ts
# src/app/http.ts:106,144   ← 唯一真正生效的
```

**动作** 逐个落地：`acknowledgementWords` / `noteWords` 在 `core/replies.ts` 与 `policy.ts` 的校验里截断；`textPage` 在 `views.ts` 的资源读取里分页；`routeItems` 在 `src/app/router.ts` 里拒绝超量。

**验收** 加 4 个测试：超 100 词的 ack 被截断、超 4000 字符的读取返回 `chars` 字段、21 条 route 被拒。

> 这是「声明与行为不一致」，比缺功能更危险：读者会以为规则已经生效。

### 3.2 「人的消息可多用 1 个槽位」未实现 `[已验证]`

**现状** 原型与 Python 版都为人的消息留了一个额外槽位（`WorkerSlots.try_acquire(priority=True)`），保证「槽位满时人的追问仍能推进」。本仓库没有。

**证据**

```ts
// src/app/executor.ts:100
if (this.turns.size >= settings.executor.maxWorkers && !this.turns.has(ticket.id)) throw new Later(5_000, 'No worker slot')
// src/app/executor.ts:126
if (this.turns.size > settings.executor.maxWorkers) throw new Later(2_000, 'No worker slot')
```

第 100 行在 `>=` 处已挡住，`turns.size` 永远不可能 `> maxWorkers`，**第 126 行是死代码**——人的消息并没有拿到额外槽位，只是投递路径上多了一次永远不成立的判断。

**动作** 引入显式 `extra` 槽位（照 `super-agent/superagent/executor.py:15-38` 的 `WorkerSlots` 实现）：`deliver` 路径允许在 `size === maxWorkers` 时占用唯一一个 `extra`，`launch` 路径不允许。

**验收** 测试：3 个工单占满 3 槽时，第 4 张工单的人的消息仍能投递并推进一轮；自动事件则继续等待。

### 3.3 迁移框架

**现状** 只有一次性补列，没有版本化升级路径。

**证据** `src/app/store.ts:113` — `PRAGMA table_info(forum_message)` 后按列名补列。

**动作** 建 `src/app/migration.ts`：`meta` 表存 `schema` 版本号，按 `1→2→3` 顺序执行不可逆的迁移函数，启动时先跑迁移再 `passes.start()`。参考原型 `src/app/migration.ts`（616 行）的分段方式，但不必照抄长度。

**验收** 用 v1 的 SQLite 文件启动 v2 代码，数据完整保留，且 `meta.schema` 被更新。

### 3.4 与原型的三处结构性差异（可接受，但要写进文档）

这三处不是缺陷，是本仓库与原型的不同选择，**建议补进 `docs/001-reproduction.md` 的「简化与理由」表**，避免后来者误以为是 bug：

1. 原型 `Trigger.threads: ThreadRef[]`（一条事件可属多个线程，主线程负责评估）；本仓库是单线程模型。
2. 原型 `followupOwners()` 是 `model.ts` 里的纯函数；本仓库同名同位置（`src/core/model.ts`）——**这一处是对齐的**，值得保留。
3. 原型有 `Assignments` 的 `turnEnded` 与 `noWait` 守卫（主 Session 的 shell 命令不许 `sleep`）；本仓库无主 Session 概念，自然也不需要。

---

## 4. P3 · 提示词与界面

### 4.1 提示词外置与版本化

**现状** 提示词是代码常量：`ADMISSION_INSTRUCTION`（定义于 `src/app/assessor.ts:135`）、规则 `instruction`（`src/app/policy.ts:36-56`）、理由模板（`src/core/reasons.ts`）。没有 `prompts/` 目录。

**代价** 改一句提示词要发版；团队无法覆盖；原型「Prompt 版本 + 团队 section」的能力完全缺失。

**动作** 建 `prompts/{admission,rules,replies}.md`，启动时读入 `runtime`，缺失则回退到内置默认；改动走 `settings_version` 表（已存在，`store.ts:105`）记录修订。

**验收** 改 `prompts/admission.md` 不改代码，研判行为随之变化，且「设置 → 历史」能看到这次改动。

### 4.2 UI 多语言

**现状** `FieldSpec.label` 与 `SourceKind.title` 已经是 `Localized {zh, en}`（`src/app/sources/kind.ts:5`），但 `src/web/` 的页面文案是中文常量。

**动作** 把 `ui.tsx` 与各页面的中文抽到 `src/web/locales/{zh,en}.ts`，加一个 `useLocale()`。**只做这两件事**，不要引第三方 i18n 库。

**验收** 英文模式下六个页面无中文残留（`docs/` 与领域术语对照表除外）。

### 4.3 验收链路可视化

**现状** 工单 `ready` 时 `onResult` 会在 forum 里开一个验收话题并绑定（`src/app/executor.ts:175-177`），面板能看到，但没有「从触发到工单到结果」的一条时间线。

**动作** 工单详情抽屉里加一条纵向时间线：Trigger → Eval/Decision（含 reason 与命中规则）→ Assignment（含每轮起止）→ Input → Report → 结束原因。数据全在 `store` 里，只是没渲染。

**验收** 任意一张已结束的工单，能在抽屉里复述它的完整来龙去脉，不用跳页。

---

## 5. 不建议做的事

保持「复现」这个定位，以下是有意不做的，写在这里防止后续被当成 TODO：

| 不做 | 原因 |
|---|---|
| 子 agent / 后台作业 30 分钟窗口 | 依赖宿主；本仓库的合同步完成，语义等价于「无后台」 |
| 多 Session 并发隔离与工具沙箱 | 需要真实宿主；`workerCommand` 插槽已经给了外部进程的隔离边界 |
| 云端 Loop + 端侧 daemon（BYOM） | 与「单进程可观察」的目标冲突 |
| 事件溯源 / CQRS 重构 | 当前 `atomic()` + JSON 记录足够，重构只会让复现变难读 |
| 把面板做成暗色模式 | DESIGN.md 已明确拒绝：这是白天用来巡视的台面 |

---

## 6. 建议的实施顺序

```
1. git init + tag                          ← 半天，解锁后续一切
2. CI 三连                                  ← 半天
3. 4 个死限额落地 + 4 个测试                  ← 1 天，纯加约束，风险最低
4. extra 槽位 + 测试                         ← 1 天，动 executor，需 3 的测试网
5. workerCommand 后端（借 Python 的 worker.py）← 3–5 天，第一次产生真实产出
6. 真 Source（GitHub）                       ← 3 天，第一次接真实世界
7. 迁移框架                                  ← 1 天，等 schema 真的要改时再做
8. 提示词外置 → CLI → 面板时间线 → i18n      ← 按需
```

第 3、4 项做完，本仓库与原型在**授权语义**上就没有已知偏差了；第 5 项做完，它才第一次不只是「能观察」。

---

## 7. 复现本文件的核对命令

```bash
cd /Users/tangmeijian/repo/superAgent

# 基线：21 个测试
npm test

# 类型与构建
npx tsc --noEmit && npm run web:build

# 死配置：应出现在强制点上，不再只有定义（本文件写作时为空，已接上）
grep -rn "acknowledgementWords\|noteWords\|textPage\|routeItems" src/ | grep -v limits.ts

# 不可达分支：`maxWorkers` 的判定已收成 `slotOpen()`（executor.ts），launch 与 deliver 共用
grep -n "maxWorkers" src/app/executor.ts

# 领域层与原型同名（应输出 10 个文件、零差异）
diff <(ls /path/to/dsh-proto/src/core) <(ls src/core)
```

---

## 8. 实施进度（本次）

| 项 | 状态 | 证据 |
|---|---|---|
| 1.1 `git init` + tag | 已做 | tag `v0.1.0-repro`；之后每项一个 commit |
| 1.2 CI 三连 | 已做 | `.github/workflows/check.yml`；`npm run check` 现在含 `tsc --noEmit` |
| 2.1 `workerCommand` 后端 | 已做 | `bin/worker-agent`；`tests/worker.spec.ts` 6 项，含一次真端到端 |
| 2.2 真 Source（GitHub） | 已做 | `src/app/sources/github.ts`；`tests/github.spec.ts` 8 项，含「Issue → 工单 → 回到该 Issue 留评论」 |
| 2.3 CLI | 已做 | `bin/sa`，14 条命令（含 `sa mode auto`，否则闭环走不完） |
| 3.1 四个死限额 | 已做 | `tests/limits.spec.ts` 4 项 |
| 3.2 extra 槽位 | 已做 | `slotOpen()`；`tests/slots.spec.ts` 2 项，含真 Runtime 端到端 |
| 3.3 迁移框架 | 已做 | `src/app/migration.ts`；`tests/migration.spec.ts` 4 项，含 v1 文件升级与失败回滚 |
| 4.1 提示词外置 | 已做 | `prompts/*.md` + `src/app/prompts.ts`；`tests/prompts.spec.ts` 5 项，改动落成 `prompts` 修订 |
| 4.2 UI 多语言 | 已做 | `src/web/locale.tsx` + `locales/{zh,en}.ts`（`satisfies` 编译期强制完整）+ 语言开关；六个页面全部迁完，`NOT_YET_MIGRATED` 已清空。`tests/locales.spec.ts` 3 项 + 真实浏览器核对 |
| 4.3 面板时间线 | 已做 | `storyOf()`（`src/web/pages/execution.tsx`），数据只多返回 `origin.at` |

落地时与本文件的两处偏离，写在这里而不是改上面的判断：

1. **`noteWords` 落在 `core/tickets.ts`，不在 `policy.ts`。** `policy.ts` 校验的是设置，不是工单备注；真正的入口是
   `Tickets.note()`。为了让域层不反向依赖 `app/`，两个词数上限提升到 `src/core/caps.ts`，`app/limits.ts` 再导出，
   仍然只有一处定义。
2. **2.1 用 Node 重写，而不是包 Python 版。** 本仓库没有那份 `worker.py`，包一个不存在的参照物无法验收。
   现在 `src/worker/agent.ts` 把模型作为参数注入，所以「改文件 + 模型写摘要」这条验收可以在没有 key 的情况下用
   stub provider 完整跑通（`tests/worker.spec.ts` 最后一项）。

## 9. 下一步

第 8 节表里的十一项全部完成，没有遗留的 P0/P1/P2。

## 10. 本轮新增：看板可设置 AI 接口

本文件原本建议把模型配置留在环境变量里。实际用起来有两个问题：要改模型必须重启进程，
而且「为什么我的 key 没生效」在面板里看不出来。所以新增一节 **设置 → AI 接口**。

| 决定 | 理由 |
| --- | --- |
| 研判者与 worker 各一套端点 | 判断要便宜且严格，干活要强；两者用同一个模型是浪费 |
| 面板优先，环境变量兜底 | 面板里同时有密钥与模型才算数；否则回退环境变量，再不然回退内置启发式 |
| 密钥只写不读 | `GET /api/settings` 只返回 `hasKey` 与末四位；**设置历史表存的是脱敏 JSON** |
| 留空＝不改，`null`＝清除 | 面板拿不到密钥，所以空值不能表示清零，只能表示不动 |
| 立即生效 | 研判者从常量改为每调用一次现算（`Runtime.judge` 是 getter），不必重启 |
| worker 端点注入子进程环境 | 执行器本来就是 `sh -c` 加环境变量，`worker-agent` 不需要知道配置从哪来 |

**证据** `tests/llm.spec.ts` 7 项：校验、优先级与来源、`workerEnv` 映射、密钥不进入面板与历史、
留空保留 / `null` 清除、看板配置的研判者真的被调用（stub provider 收到请求并产生决定）、
worker 端点真的出现在子进程环境里。另在真实浏览器上核对：面板保存后研判者立即变为
`llm · stub-model · 看板配置`，清除密钥后回退 `heuristic`，刷新后密钥输入框仍为空。

## 11. 模型调用改用官方 `openai` SDK

原先 judge（`assessor.ts`）与 worker（`worker/openai.ts`）各写了一份 chat-completions，问题有三：重复实现、
worker 那条**没有超时**、429 与错误信息全靠自己拼。现在两处都走官方 SDK，`baseURL` 指向任意 OpenAI 兼容网关
（包括现在用的本地网关），换厂商不改协议。

四个决定，写在这里以便后来者不要"顺手改回去"：

| 决定 | 理由 |
|---|---|
| judge 用 `maxRetries: 0` | 重试在**持久化 effect 层**（`assessment` 2s→60s 退避，跨重启有效）。进程内再重试会两次吃掉 Eval 的 120s 期限，然后同样失败 |
| worker 用 `maxRetries: 1` + 120s 超时 | 一个回合没有域层死线，中途一次连接重置值得重试；停止靠执行器的 abort，不靠时钟 |
| 域层继续校验模型输出 | schema 只管形状；"每条启用规则恰好判一次"仍由域层拒绝（这次实测就拒过一次） |
| `ASSESS_SCHEMA` 的 `as unknown as` 收成具名常量 | `as const` 是深度只读，SDK 要可变 `Record`；cast 只擦掉 `readonly`，附 `SAFETY:` 说明 |

**没有替换的**：GitHub 官方 SDK（`@octokit` 未引入；`X-Hub-Signature-256` 已在 webhook 入口校验）、hook sink、
面板与 CLI 的 `fetch` 封装。它们都不涉及模型协议，换库收益低。

**代价**：打破了"零运行时依赖"的定位，README 已如实改写。

**证据**：115 个测试全绿（stub provider 驱动的是 SDK 路径，不是旧的手写路径）；真实网关端到端跑通——研判判出
accept 并给了中文理由，worker（GLM）改了演示仓库第 9 行、自己 `grep` 确认后写报告，`git diff` 为 1 增 1 删。

## 12. Source 的默认配置由 kind 自己给出

加 GitHub Source 时踩到一个坑：`seed()` 只在全新数据库上跑（`settingsRevision() > 0` 就返回），所以这个 kind 在
**任何已经播种过的库上都是隐形的**——代码里注册了，但 `/api/sources` 不列、面板看不到、准入表里没有这一行。
`instances()` 遍历的是**已存的配置块**，没有块的 kind 根本不会出现。

修法是把默认值挪到契约上，而不是继续散落在 `runtime.ts`：

| 决定 | 理由 |
|---|---|
| `SourceKind.defaults?()` 返回 `{ enabled, config }` | 「一个新实例长什么样」是 kind 自己的知识，加一个 Source 仍然是改一个文件 |
| 启动时补齐缺失的块，而不是重跑 seed | seed 的语义是「全新库的初始状态」；补齐的语义是「这个 kind 还没被配置过」，两者不同 |
| 只补缺失，绝不覆盖 | 已配置的实例（含人设的开关与仓库名）不会被一次重启改掉；实测重启前后 `revision` 都是 17 |
| 填充记为 `sync` 修订 | 与其余播种一致，设置历史里看得出这一块是什么时候来的 |

`seed()` 现在只管 policy / eval / executor；三个 Source 的 24 行字面量删掉了。

**证据** `tests/sources.spec.ts` 5 项：每个已注册 kind 的默认值自身必须能通过自己的 `validate`、并至少给出一个接收范围；
删掉 `source:github` 块后重启必须把它补回来且 `problem` 为空；已配置的块重启后不被覆盖。
第 2 项在去掉 `ensureSourceBlocks()` 调用时会失败（已验证）。

## 13. 模型输出不合规时，先问一次再记给人

线上出现的现象：一句「你当前的工作目录是哪个」在研判页变成 `未完成 · llm: Exactly one assessment for every enabled rail…`
（原话见 `policy.ts`），并且健康里堆着 `Eval … has finished or a later eval replaced it`。这是两件事。

**第一件：域层拒绝了模型的输出。** 契约要求每条启用规则各判一次，模型返回的 `rule_assessments` 没覆盖全部三条
（copy / visual / test）。原因是旧的 schema 只约束「是数组、元素形状对」，不约束条数——而网关普遍不严格执行
`strict`，光靠 schema 挡不住。

**第二件：拒绝之后还在重试。** `assess()` 先记录 `unavailable`、再 `throw`，effect 层于是按退避重试；但这次 Eval
已经被决定了，重试必然撞上上面的报错——纯粹的噪音与浪费，重试永远不可能成功。

修法三处，按顺序：

| 改动 | 做法 |
|---|---|
| 把违约变成可区分的错误 | 新增 `AssessmentRefused`（`policy.ts`），`assessmentOutcome` 用它替代普通 `Error` |
| 让 schema 表达「每条规则一次」 | `assessSchema(ruleIds)`：`minItems`/`maxItems` = 启用数，`rule_id` 用 `enum` 限定为启用 id。`uniqueItems` 故意没用——它不在所有厂商的结构化输出子集里，为了不冒「请求被拒」的险，唯一性交给域层检查 |
| 一次修复轮 + 区分两类失败 | `judgeOnce()`：被拒 → 带着 `complaint()`（点名漏判/多判的规则 id）再问一次；再被拒 → 记 `unavailable` 且**不重试**。提供方失败（网络/5xx）→ 不记录任何决定，抛给 effect 重试，让 Eval 自己的时钟走「过期两次 → 记未完成」这条既有路径 |

`Judge.judge()` 因此多了一个可选的 `note` 参数；修复说明通过请求体的 `repair` 字段交给模型，不占用响应 schema。

**证据** `tests/assessor.spec.ts` 5 项：漏判 → 恰好两次调用、第二次带抱怨、用的是修正后的答案；始终漏判 → 恰好两次调用、
记 `unavailable`、效果队列清空（不再重试）；提供方失败 → 一个决定都不记、效果仍在队列里；以及线级检查——请求体的
`minItems`/`enum` 只含启用规则，第一次没有 `repair`、第二次有。115 个测试全绿。

**第四类，实测时才暴露**：`engine.decide` 自己也会抛 `UserError` ——「这个 Eval 已经结束，或被更新的 Eval 顶替」。
它不是提供方故障，也不会因为重试而改变，但按上面的分类会被当成临时失败反复重试（健康里那条
`Eval … has finished or a later eval replaced it` 就是它）。现在把「域层拒绝」单列为终止条件：不记录决定、不重试、
也不报健康失败——因为那个 Trigger 已经归更新的 Eval 所有，它自己会给出决定。

对应测试用确定性方式复现这个竞态：让判官停在门后面，期间手工 `decide` 该 Trigger，再放行——断言只问了一次、
只留一个决定、队列无残留、健康无失败。
