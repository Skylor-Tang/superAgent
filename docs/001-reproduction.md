# 001 复现对照

本仓库把原项目（`deepseek-ai/dsh-superagent-prototype`）的**领域规则**逐条复现，把宿主、来源与执行器换成
可运行、可观察的等价物。本文给出三样东西：原模块 → 本模块的对照、每一处简化的理由、以及怎么扩展。

## 1. 模块对照

| 原项目 | 本仓库 | 说明 |
| --- | --- | --- |
| `src/core/model.ts` | `src/core/model.ts` | 概念与纯谓词逐条对应；删掉了为兼容旧数据而存在的 `'listed'`/`authority` 分支 |
| `src/core/part.ts` | `src/core/part.ts` | `EnginePart` 同形，`queueForEval`/`leftToWorkers`/`thread` 等共享读取 |
| `src/core/intake.ts` | `src/core/intake.ts` | 去重、过滤、相关、扇出、排队的顺序与判断条件一致；新增「把来源的线程事实随事件写入」 |
| `src/core/evals.ts` | `src/core/evals.ts` | 批处理、最强触发、直接研判、`REQUEUES=2`、超时改约、策略变更重估、已受理去重，全部保留 |
| `src/core/tickets.ts` | `src/core/tickets.ts` | 创建、绑定、attach、wake、letGo、refuse、retry、restart、unfinished、end，逐个对应 |
| `src/core/assignments.ts` | `src/core/assignments.ts` | 报告、投递、已读、回合结束、重启恢复、追问归属 |
| `src/core/replies.ts` | `src/core/replies.ts` | 四种用途（确认/回答/结果/提问）各自的放行规则与幂等 id |
| `src/core/engine.ts` | `src/core/engine.ts` | 唯一事务入口 + 五个角色 `Pick`；命令式命名与过去式回调的约定保留 |
| `src/core/stage.ts` | `src/core/stage.ts` | 阶段表顺序原样 |
| `src/core/reasons.ts` | `src/core/reasons.ts` | 理由码 + 模板；面板按代码措辞（`reasonZh`） |
| `src/app/runtime.ts` | `src/app/runtime.ts` | 组装根；启动时恢复被中断的派工，同样「最老的工单优先」 |
| `src/app/store.ts` | `src/app/store.ts` | 一库一 Store；JSON 记录 + `active`/`open` 索引列；嵌套 `atomic` |
| `src/app/effects.ts` | `src/app/effects.ts` | 持久队列；同 kind/key 覆盖负载且不改队列顺序；`Later` 不计失败 |
| `src/app/outbox.ts` | `src/app/outbox.ts` | 回执唯一写入者；同工单同会话保序；只有「永远收不到」才丢弃 |
| `src/app/policy.ts` | `src/app/policy.ts` | 设置校验、策略版本哈希、门禁、准入表、`revalidate`、`policyEffects`、`assessmentOutcome` |
| `src/app/assessment.ts` | `src/app/assessor.ts` | `MasterAssessor` 改名；`request` 入队 → 判定 → `decide`，截止时间从投递算起 |
| `src/executor/dsh.ts` | `src/app/executor.ts` | 一个工单一个目录、准备命令、worker 槽位、报告、`workerCommand` |
| `src/sources/kind.ts` + `registry.ts` | `src/app/sources/kind.ts` + `src/app/registry.ts` | `SourceKind` 协议、配置校验、接收范围、渠道、关闭线程 |
| `src/sources/github*.ts`、`feishu*.ts` | `src/app/sources/github.ts`、`forum.ts`、`hook.ts` | 三个真来源：GitHub、产品内建对话（含话题）与 Webhook；飞书未复现 |
| `src/client/**` | `src/web/**` | 六页控制台，同一条「三个问题」的信息结构 |
| `src/kv.ts` | `src/app/store.ts` 的 `kv*` | 键值记录直接按前缀读取，没有单独的 `KV` 注册表 |
| `docs/000`–`docs/008` | `docs/000-core-ideas.md`、本文件 | 思想解读 + 对照；不复制原文 |

## 2. 逐条对齐的规则（节选）

下面这些行为都有测试或可在面板上直接观察到，且与原文档一致：

| 规则 | 在本仓库哪里 | 怎么验证 |
| --- | --- | --- |
| 同一 Trigger 受理两次只产生一张工单 | `Evals.accepted` + `ignore(startedTicket)` | `core.spec` 的「duplicate Trigger」 |
| 一个线程同时只跑一个研判，期间到达的触发合并进下一批 | `Evals.start` 的 `pending` 缓冲 | `core.spec` 的「second Trigger while an Eval runs」 |
| 研判超时重排两次，第三次记 `unavailable` | `Evals.expire` | `core.spec` 的「nobody answers」 |
| 追问扇出到工单，不进研判；主会话只能停 | `Intake.receive` + `followupOwners` + `Evals.decide` 的 `leftToWorkers` | `core.spec` 的「belongs to that Ticket's worker」 |
| 退回一次后重新成为候选 | `Evals.handback` | `core.spec` 的「hand-back」 |
| 名单外的人喊停 → 记 `stopNotExplicit` 忽略 | `Evals.decideEval` | `core.spec` 的「a stop needs an explicit request」 |
| 人工停止 → 撤回授权，此后什么也收不到 | `Tickets.stop` / `end(by: 'human')` | `core.spec` 的「a person's stop」 |
| 已结束工单被人的消息按原授权恢复 | `Intake` 的 `resumes` + `Tickets.wake` | `core.spec` 的「resumes under its unchanged Mandate」 |
| 授权在新策略下不再成立 → 工单保持结束，消息回到研判 | `revalidate` + `refuse` + `letGo` | `core.spec` 的「Mandate the Policy no longer holds」 |
| 策略变更通知受影响的工单、不取消它们、不改 Mandate | `policyEffects` + `policyChanged` | `core.spec` 的「Policy change is delivered」 |
| `observe` 模式把正面研判记成「本该接单」 | `assessmentOutcome` | `core.spec` 的「observe mode」 |
| `off` 模式下推断类候选不存在 | `settingsPolicy.gate` + `admitsInferred` | `tests/pipeline.spec` 的「unlisted sender」 |
| 暂停：停止派工/研判/回复，但仍记录触发 | `settings.paused` + `evaluateDue` + `Later` | `tests/pipeline.spec` 的「paused runtime」 |
| 出站消息保序、失败重试、只有永远收不到才丢弃 | `outbox.ts` + `Store.receiptBehind` | 面板「来源 → 被丢弃的回复」与回执 |
| 健康项三次连续失败才报错，自己的下一次成功清除 | `health.ts` | 面板「系统问题」 |

## 3. 简化与理由

### 3.1 宿主 → 单进程

原项目是 DeepSeek Harness 的插件：Session、turn、steering、工具注册都由宿主提供。本仓库是单进程，
用**同步领域 + 异步适配**重现同样的形状：

- 「主 Session」= `MasterAssessor`（研判）+ `Router`（只为「停」这一种路由）；
- 「Session turn」= 一次 `LocalExecutor.turn()`；
- 「steering / inbox」= 领域输入（`TicketInput`），语义等价：投递 → 已读 → 回合结束。

这样做的代价是没有真实的模型会话隔离与工具沙箱；换来的是**任何人在本机 `npm start` 就能观察完整语义**。

### 3.2 来源：GitHub / 飞书 → 论坛 + Webhook

保留的性质：读位置、监听范围、准入表行、渠道、丢弃自己的消息、话题（Feishu 的 chat + topic 模型）。
去掉的性质：CLI 包装、分页与限流、真实身份的解析。

`forum` 的「验收房间」是 PR 的类比：worker 报告 `ready` 之前，先在验收房间开一个话题并把工单绑定上去，
于是工单进入 `person/review`；话题被关闭（面板「验收通过」）时，来源报告 `threadClosed`，工单以 `merged` 结束。
这条链路让「跟随线程 / 等验收 / 合并结束 / 关闭后仍可被追问恢复」全部可见可点。

### 3.3 研判：LLM + 本地启发式

`Judge` 是一个接口。`llmJudge` 用 OpenAI 兼容的 `/chat/completions` + 严格 JSON schema；`heuristicJudge`
用动词、目标词与规则关键词做确定性判断，供无 provider 时运行与测试使用。

两者输出同一个 `Assessment`，再经同一个 `assessmentOutcome` 变成决定。所以**换成模型不会改变任何授权语义**，
只是把「判断」换了一个来源。面板始终显示当前用的是哪一个，避免让人误以为有模型在思考。

### 3.4 执行器：内建桩 + 可插拔命令

内建 worker 会：读输入 → 写 `RESULT.md` → 报告 `ready` → 由领域规则决定要不要结束工单。
它**不改仓库**，报告里也直说这一点。要接真实 agent，把命令写进 `executor.workerCommand`：

```text
环境变量：DSH_SUPERAGENT_TICKET（工单 id）、DSH_SUPERAGENT_DIR（目录）、INPUT（最近一条输入文本）
标准输出会成为报告摘要；非零退出码会记成 failed 报告。
```

域层不需要任何改动——这正是「执行器在领域之外」的意思。

### 3.5 没有复现的部分（有意）

| 原项目能力 | 为什么没有 | 替代 |
| --- | --- | --- |
| 子 agent / 后台作业 30 分钟窗口 | 依赖宿主 | 回合同步完成，语义上等价于「无后台」 |
| 会话预设与 `noWait` 守卫 | 依赖宿主 | 不存在主会话阻塞问题 |
| 完整的提示词版本编辑器 | 需要一套编辑器 | `prompts/` 可改、载入会记版本；团队分段仍以文件为准 |
| GitHub 通知游标、CI 指纹 | 依赖真实 API | 来源状态目录保留在 `kv`；当前 GitHub 以 webhook 入站 |

## 4. 怎么扩展

### 加一个来源

实现 `SourceKind`（`src/app/sources/kind.ts`）：`validate` / `scopes` / `scope`，再按需实现 `send`、`post`、
`close`。然后 `runtime.registry.register(kind)`，并在设置里加一个 `source:<id>` 块。准入表的行由
`scopes()` 返回，策略不需要知道来源的业务词汇。

```ts
export const mySource: SourceKind = {
  id: 'my-source',
  title: { zh: '我的来源', en: 'My source' },
  description: { zh: '…', en: '…' },
  fields: [{ key: 'endpoint', label: { zh: '地址', en: 'Endpoint' }, type: 'text' }],
  validate: raw => ({ kind: 'my-source', endpoint: String((raw as { endpoint?: string })?.endpoint ?? '') }),
  scopes: config => [{ id: 'default', label: '默认', observed: false }],
  scope: (config, trigger) => trigger.meta?.scope === 'default'
    ? { listened: true, observed: false, row: 'default' }
    : { listened: false, reason: 'noSuchScope' },
  async send(ctx, config, message) { /* 写回渠道 */ return 'sent' },
}
```

### 换研判者

实现 `Judge`（`src/app/assessor.ts`）并传给 `new Runtime({ judge })`。约束只有一条：返回符合 `Assessment`
结构的 JSON，并且**必须对每条启用规则各给一次判断**，否则 `assessmentOutcome` 会拒绝（这是有意的，
它防止模型只回答「想接」而跳过规则）。

### 接真实执行器

把 agent CLI 写进 `executor.workerCommand`。工单目录里有 `assignment.md`（授权、范围、规则），
命令的标准输出就是报告摘要。如果要基于结果开 review 话题，修改 `Runtime.openReview` 即可——
那是适配层，不是领域。

### 加一个新面板页

新建 `src/web/pages/*.tsx`，实现 `PageProps`（`src/web/page.ts`），在 `pages/index.ts` 导出、在 `app.tsx`
的 `PAGES` 里加一项，并在 API 里加一个视图。视图一律只读 Store（`src/app/views.ts`），命令一律走 Engine 的角色接口。
