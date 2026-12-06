# superagent — 复现 dsh-superagent 的核心思想

对一个「主动型编码智能体」的框架复现：**把最少的人注意力，换最多的价值。**

原仓库 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 是 DeepSeek Harness 的插件，
依赖一个闭源宿主。这里把它的**领域规则**完整复现成一个可以真正跑起来、点得动、读得懂的单进程系统：
两个运行时依赖（官方 `openai` SDK 用于研判与 worker 的模型调用，`tar` 用于完整状态归档）、Node 原生 `node:sqlite` 与原生 HTTP、
125 个测试、一个七页的控制台。

![总览](docs/shots/overview.png)

## 运行

```bash
npm install                        # 只需要开发期依赖：TypeScript / Vite / React
npm run web:build                  # 构建面板
sh scripts/dev.sh 8888             # http://127.0.0.1:8888（默认 8888，避开常见的 8787 占用）
node scripts/demo-seed.mjs 8888    # 可选：造一份能看懂整条闭环的演示数据
```

`sh scripts/dev.sh [port] [stateDir]` 会在需要时先构建面板；`npm start` 等价于端口 8787、状态目录
`./.superagent`。演示脚本只调用面板用的那套 HTTP API，所以它走的就是真实路径。

不配置任何模型也能跑：研判默认使用**本地启发式判定**（面板上会明确写 `heuristic`）。
要接真模型，设置一组环境变量即可，判定与准入规则的转换逻辑不变：

```bash
DEEPSEEK_API_KEY=...            # 或 SUPERAGENT_LLM_API_KEY + SUPERAGENT_LLM_BASE_URL + SUPERAGENT_LLM_MODEL
npm start
```

状态目录默认 `./.superagent`（`SUPERAGENT_STATE_DIR` 可改）。默认项目使用根目录下的 SQLite；新增项目在 `projects/<id>/` 下拥有独立的 SQLite、来源、设置与工单。监听地址默认 `127.0.0.1`（`HOST` 可改；只有容器里才应该用 `0.0.0.0`）。

## 多项目看板

顶部项目选择器列出所有被监控的仓库；**设置 → 项目 → 新建项目**填写项目名称和一个**已存在的绝对路径**作为项目根目录。
每个项目拥有独立的 SQLite、来源、规则、模型设置与工单，创建后可以直接切换过去。

项目根目录就是 Worker 的 `DSH_SUPERAGENT_ROOT`：它决定 Worker 能读写哪个 checkout。工单产物仍然放在该项目的状态目录
`work/` 下（或执行设置里的「工单产物目录」）。切换项目会重新加载页面，所有页面、搜索、下载和备份都按当前项目取数；
总览会同时显示所有项目的待人工、运行中、未结束与问题计数。

注册表在状态目录的 `projects.json`；默认项目继续使用原有的根级 `superagent.sqlite`，升级不会丢历史工单。
`DSH_SUPERAGENT_ROOT` 只作为**首次创建默认项目**时的初始根目录，之后以面板里的项目根目录为准。

容器里能访问的只有镜像和挂载卷。要把宿主仓库作为一个项目根目录，在 `docker-compose.yml` 的 `volumes` 下加一条
`- /host/repo:/workspace/repo`，然后在设置里填容器内路径 `/workspace/repo`；直接填宿主路径不会存在于容器里。

### 中央 Router

多个项目不必各自暴露一个 webhook URL。使用 **设置 → Router** 的地址：

```text
POST /api/router/github/events
POST /api/router/hook/events
```

- **GitHub**：Router 读取事件里的 `repository.full_name`，路由到唯一一个已启用且配置了该仓库的 GitHub Source；每个仓库在 GitHub 里都填同一个 URL。
- **Hook**：请求头带 `X-Superagent-Project: <项目 id>`；只有一个 Hook Source 时也可以省略。
- 目标项目仍会执行自己的来源启用检查、webhook 密钥校验、delivery id 去重与准入规则。
- 旧的 `/api/sources/<id>/events?project=<id>` 仍保留，适合只想给单个项目配独立入口的部署。

### 跨项目对话

新的 **对话** 页面把各项目的房间和最近消息放在一起，但保持只读：

```text
GET /api/conversations
GET /api/conversations?project=<id>&source=forum&room=general
```

- 左侧按项目聚合房间，右侧显示最近消息或选中房间的消息；
- 每条消息带项目、房间和话题标签；
- 点击「在项目中打开」会切到该项目的来源页，回复仍写回原项目；
- 这是聚合视图，不共享对话 Source，也不改变 Trigger、Thread、Ticket 或权限归属。

**设置 → Router** 是这个入口的配置与监控面板：

- 复制 GitHub / Hook 的中央 URL；
- 看收到、已存储、重复、已过滤、已忽略与错误计数；
- 看每个项目、每个 Source 的路由键（GitHub 仓库、Hook 线程）与最近结果；
- 每行「配置来源」会切到该项目并打开 Sources，改完立即影响下一批事件；
- 看最近 200 条入口事件；记录写入 `router-events.json`，重启后仍在。

### 用容器运行

```bash
docker compose up --build
# http://127.0.0.1:8787
```

镜像只发布到本机回环地址；状态放在 Docker 命名卷 `superagent-state`（可用面板的「状态备份」导出）。容器收到 SIGTERM 后停止接收请求、关闭空闲连接，并在 15 秒内退出；Compose 给它 30 秒。容器内以 `node` 用户运行，根文件系统只读，`/tmp` 为 tmpfs，并丢弃全部 capabilities。`HOST=0.0.0.0` 是为了端口映射，宿主端口仍绑定在 `127.0.0.1`。**这不是多用户/角色权限系统**；局域网或公网开放时，用下面的 Basic 认证和 TLS，并保持 `HOST` 的暴露面最小。

反向代理或隧道转发的 `Host` 默认会被拒绝。要放行，把它写进 `SUPERAGENT_ALLOWED_HOSTS`（逗号分隔，可带端口；不带端口时同一主机的任意端口都放行）：

```bash
SUPERAGENT_ALLOWED_HOSTS=panel.example.com,superagent.internal npm start
```

Host 白名单不是认证。需要访问控制时设置 Basic 认证：

```bash
SUPERAGENT_AUTH_USER=mei SUPERAGENT_AUTH_PASSWORD='a-long-password' npm start
```

设置密码后，面板和 `/api/*` 都需要浏览器 Basic 认证；`/api/healthz` 保持开放，供容器健康检查使用。`SUPERAGENT_AUTH_USER` 默认 `superagent`。Basic 凭据在 HTTP 上是明文传输的，公网部署必须由 TLS 反向代理终结，并在接入层补登录、限流与审计。它仍然不是多用户/角色系统。

`sa` 和 `scripts/demo-seed.mjs` 也读取同一组 `SUPERAGENT_AUTH_USER` / `SUPERAGENT_AUTH_PASSWORD`，无需额外参数。

入站 webhook 可以不用面板口令，而用独立的 `SUPERAGENT_WEBHOOK_TOKEN`：请求 URL 带 `?token=…`，或带 `X-Superagent-Webhook-Token` 头。它只放行 `/api/sources/<id>/events`；GitHub 的 `X-Hub-Signature-256` 仍应同时开启。

### 密钥加密

面板保存的模型密钥与来源密钥可以用 `SUPERAGENT_SECRET_KEY` 加密后写入 SQLite：

```bash
SUPERAGENT_SECRET_KEY='a-long-random-secret' npm start
```

设置后使用 AES-256-GCM；旧库里的明文密钥仍能读取，下一次保存时自动转为密文。**这个 key 不会随数据库或备份保存**，丢失后已加密的密钥无法恢复；请与备份分开保管。worker/预备命令的环境里会移除 `SUPERAGENT_AUTH_*` 与 `SUPERAGENT_SECRET_KEY`。

### 备份与恢复

**设置 → 历史 → 状态备份** 下载的是当前项目的一致性 SQLite 快照（包含 WAL 中已提交的数据，也包含密钥与工单内容，请妥善保管）。普通备份只含 SQLite；**完整备份（含工作目录）**同时包含该项目状态目录内的 `RESULT.md`、`worker.log` 等；完整备份使用随包的跨平台 `tar` 实现，不依赖宿主机命令。若执行器目录配置在状态目录之外，需要单独备份该目录。默认项目的完整备份会带上根级的 `projects.json`，但不会递归其他项目的状态目录；每个项目请分别导出完整备份。
恢复时先停止进程：SQLite 备份替换状态目录里的 `superagent.sqlite`；完整备份解压后，把其中的 `superagent.sqlite` 与 `work/` 一起放回状态目录。删除同目录的 `superagent.sqlite-wal` / `superagent.sqlite-shm`，再启动。容器里状态在命名卷 `superagent-state`，可以 `docker cp` 取出/放回，或先导出一份。

### 不开面板也能干活：`sa`

```bash
./bin/sa projects                        # 看板监控的项目
./bin/sa --project <id> status           # 某个项目的规则版本、模式、槽位、健康
./bin/sa status                          # 默认项目的规则版本、模式、槽位、健康
./bin/sa mode auto                       # observe → auto，开始真的开工单
./bin/sa say --mention "@agent 请修复标题的错别字"
./bin/sa decisions                       # 看判了什么、为什么
./bin/sa tickets                         # 开着的工单
./bin/sa ticket <id>                     # 一张工单：阶段、授权、每轮、输入
./bin/sa answer <id> "确认可以"
./bin/sa stop <id> --reason "方向不对"
./bin/sa result <id>                    # 打印该工单的 RESULT.md
./bin/sa log <id>                       # 打印最后一轮 worker.log
./bin/sa backup ./backup.sqlite         # 一致性快照
./bin/sa test-llm judge                 # 当前 AI 端点是否可用
```

`sa` 只是 HTTP API 的一层薄封装（`SUPERAGENT_URL` 改地址，`--project` 或 `SUPERAGENT_PROJECT` 选项目，`--json` 输出原始负载），没有自己的状态，
面板看到什么它就看到什么。`./bin/sa help` 列出全部命令。

## 三十秒看懂这条闭环

1. 打开面板 → **来源** → 在「综合讨论」里发一条：`@superagent 请修复页脚「隐私政策」链接的错别字`
2. **研判** 页出现一条决定：接单，强度「明确」，命中规则 `copy`
3. **执行** 页出现一张工单：先排队、再运行、然后进入「等待验收」（它的结果在「验收」房间里开了一个话题）
4. 点工单 → 看授权（Mandate：受理方式、强度、范围、规则、策略版本）→ 点「验收通过」
5. 工单以「已合并」结束；中途任何一条人在同一房间的追问，都会回到这张工单的 worker，而不是新开一张

默认接受模式是 `observe`：**推断类候选会被完整研判，但只记录「本该接单」，不开工**。要看真正的自动化，
把 **设置 → 评估 → 接受模式** 切到 `auto`，然后在「设计评审」里发一条不点名的消息。

## 七个页面回答三个问题

| 页面 | 回答 | 截图 |
| --- | --- | --- |
| 总览 | 现在有没有事需要我？系统是否健康、正在做什么？ | [overview](docs/shots/overview.png) |
| 对话 | 跨项目有哪些房间和最近消息？打开后回到原项目 | — |
| 来源 | 每条事件从哪来、被谁读到、回复写回哪里 | [source](docs/shots/source.png) |
| 触发 | 一个线程里的事件、去向与订阅 | [trigger](docs/shots/trigger.png) |
| 研判 | 每一次决定的理由、强度与命中规则 | [eval](docs/shots/eval.png) |
| 执行 | 工单的授权、阶段、投递与动作 | [execution](docs/shots/execution.png) |
| 设置 | 规则、准入表、接受模式、执行环境与版本历史 | [settings](docs/shots/settings.png) |

### 可分享的定位

筛选和来源房间/话题都在 hash 的查询参数里，可以直接复制地址栏给同事；浏览器前进/后退会恢复：

```text
#/execution?filter=person
#/eval?filter=accept
#/trigger?filter=subscribed
#/source/forum?room=review&topic=<话题名>
```

工单抽屉的「查看来源」会自动生成带 `room` / `topic` 的地址。

## 代码地图

```text
src/core/          领域层：不碰 I/O，不知道「房间」「PR」是什么
  model.ts         Trigger / Thread / Evaluation / Decision / Mandate / Ticket / Assignment
  part.ts          EnginePart：五个部件共享的读取与拒绝
  intake.ts        事件入库、去重、线程关联、订阅扇出、排队研判
  evals.ts         线程级研判：批处理、门禁取强度、超时重排、决定
  tickets.ts       工单生命周期：创建、订阅、输入、恢复、重试、停止、结束
  assignments.ts   派工与 worker 报告
  replies.ts       渠道写入的四条规则
  engine.ts        唯一事务入口 + 五个角色接口（Pick）
  stage.ts         工单阶段表（自上而下，第一行匹配即成立）
  reasons.ts       决定理由的代码与模板
src/app/           适配层：Store / Effects / Outbox / Registry / Sources / Assessor / Executor / Runtime
  projects.ts      项目注册表（projects.json）与项目摘要
  host.ts          每个项目一个独立 Runtime，按请求选择；中央入口路由
  router-monitor.ts 中央入口的持久化事件记录与计数
  store.ts         SQLite；JSON 记录 + 少量索引列（active / open）
  effects.ts       持久化副作用队列（提交后执行、指数退避、Later 不记失败）
  outbox.ts        回复回执的唯一写入者；同工单同会话保序
  policy.ts        设置校验、策略版本、门禁、准入表、Mandate 复核、评估→决定的转换
  assessor.ts      研判者：LLM + 本地启发式两条实现
  executor.ts      worker：目录、准备命令、报告、review 线程
  sources/         forum（内建对话）+ hook（Webhook）+ github（Issue/PR/评论/CI），都是真正的 Source
src/web/           React 控制台（七个页面、一套设计变量）
tests/             125 个测试：领域规则 + 端到端闭环
docs/              核心思想解读、复现对照、截图
DESIGN.md          面板的设计变量与规则
```

## AI 接口：在面板里设置

**设置 → AI 接口**，研判者与 worker 各一套（地址 / 模型 / 密钥），保存**立即生效，不用重启**。

| 字段 | 说明 |
| --- | --- |
| API 地址 | OpenAI 兼容的 base，如 `https://api.deepseek.com/v1`；留空则回退环境变量，再回退 OpenAI |
| 模型 | 如 `deepseek-chat`；**填了密钥就必须填模型**，否则这一端被忽略 |
| API 密钥 | 只写不读：保存后面板拿不到它，留空＝不改，点「清除密钥」＝下一个保存移除 |

优先级就一条：**面板里同时有密钥和模型时用面板，否则用环境变量，两者都没有就用内置启发式**。
页面底部会直接写「当前研判：llm · deepseek-chat · 看板配置」，看得出是不是生效了。

每个端点旁有**测试连接**：它用已保存的地址、模型与密钥发一次极小的请求，返回模型名与往返毫秒数；失败时直接显示提供方错误。修改后先保存再测试，测试不会替你做一次研判。

密钥不会出现在两个地方，这是有测试保障的：面板的 `GET /api/settings` 只返回 `hasKey` 与末四位，
**设置历史表里存的也是脱敏后的 JSON**。所以密钥只存在状态目录的 SQLite 里（明文，按本地单用户设计取舍）。

环境变量仍然可用，适合 CI 或不想把密钥交给面板的场景：

```bash
export SUPERAGENT_LLM_API_KEY=...            # 或 DEEPSEEK_API_KEY / OPENAI_API_KEY
export SUPERAGENT_LLM_BASE_URL=https://api.deepseek.com/v1   # 可选，默认按 key 推断
export SUPERAGENT_LLM_MODEL=deepseek-chat                     # 可选
```

## 接一个真实的 worker

`bin/worker-agent` 就是 `workerCommand` 的协议实现：执行器给它环境变量（`DSH_SUPERAGENT_TICKET`、
`DSH_SUPERAGENT_DIR`、`DSH_SUPERAGENT_ROOT`、`INPUT`，以及上一条面板设置的 `SUPERAGENT_LLM_*`），其中 `DSH_SUPERAGENT_ROOT` 对应当前面板的项目根目录；
它的 stdout 成为报告摘要，非零退出记 `failed`。

```bash
export DSH_SUPERAGENT_ROOT=/path/to/your/repo                 # 默认项目的初始根目录；之后可在 设置 → 项目 修改
npm start
# 设置 → 执行：Worker 命令 = /绝对路径/bin/worker-agent
# 设置 → AI 接口 → Worker：模型与密钥
```

worker 想用比研判更强的模型时，在执行里覆盖即可（执行器是 `sh -c`）：

```bash
SUPERAGENT_LLM_MODEL=deepseek-reasoner /绝对路径/bin/worker-agent
```

Windows 的 Git Bash 不会把无扩展名的 shebang 脚本当作可执行文件；把 worker 命令写成
`node "C:\绝对路径\bin\worker-agent.ts"` 即可。

它在一轮里最多做 8 步：读 → 改 → 自己验证 → 用一段话汇报改了什么。文件工具以 `DSH_SUPERAGENT_ROOT` 为根，
`../` 这种越界路径会被拒绝并回给模型，而不是被跟随；`shell` 仍可按绝对路径运行程序，所以这是受信任执行边界，
不是安全沙箱——要隔离请给 worker 使用独立的 OS 账号或容器。没配 key 时它直接以退出码 2 失败并说明原因，不会伪装成做完了。

## 面板语言

左下角有一个语言开关（`中文` / `English`），选择记在浏览器里，默认跟随浏览器语言。

文案在 `src/web/locales/zh.ts` 与 `en.ts` 两张表里，`useLocale()` 取词，没有引第三方 i18n 库。
`en.ts` 写成 `satisfies Record<MessageKey, string>`，所以「zh 加了键、en 没翻」是编译错误，
不是英文模式下才发见的空白。七个页面全部迁完；`tests/locales.spec.ts` 会扫一面板源码，
哪一行在英文模式下还会出中文，它直接报出行号。

英文模式下仍会是中文的只有**数据**：工单标题、消息原文、房间名、worker 摘要，以及人写的规则名称/说明。
阶段、决定、理由代码、事件、规则命中与准入值都在 `src/web/ui.tsx` 的领域词表里随界面语言切换；左下角开关用语言自己的文字自称。

接口本来就发 `Localized {zh,en}` 的值（来源标题、设置字段名）走 `pick()`，跟着当前语言变。

## 提示词在文件里

研判的措辞不再写在代码里。`prompts/` 下三个文件，`SUPERAGENT_PROMPTS_DIR` 可以换位置：

| 文件 | 作用 |
|---|---|
| `admission.md` | 研判者读的指令本身：什么算「方向已定」、什么样的请求要 ignore |
| `rules.md` | 这个团队自己的规则含义，拼在指令之后 |
| `replies.md` | 确认语该怎么写（一句话、用对方语言、不写计划） |

三个文件各自独立：缺哪个就用内置文本回退那个，所以没有 `prompts/` 目录时行为与以前逐字相同。
改文件不需要改代码，重启即生效；**每次改动会在「设置 → 版本历史」里留下一条 `prompts` 修订**，标明改了哪个文件。
哪些来自文件、哪些在吃回退，看「健康」里的 `prompts` 一行。

## 接一个真实的 Source

GitHub 实例默认关闭，因为写回需要凭据。开启它的四步，全在面板里：

1. **来源 → GitHub**：仓库填 `owner/name`，句柄填消息里要 @ 的那个名字（如 `superagent`）。
2. 打开需要的入口：新 Issue / 新 PR / 评论 / 默认分支 CI。没打开的入口连 Trigger 都不会产生。
3. 填一个 token（只需 `issues:write`）；留空则回复进入等待，而不是失败。
4. 在 GitHub 仓库设置里把 webhook 指向 `POST /api/sources/github/events`，选这四种事件。非默认项目加上 `?project=<项目 id>`；每个项目有自己的 Source 配置与 webhook。
5. 可在 GitHub 实例里填 **Webhook 密钥**；填了以后每个事件都必须带合法的 `X-Hub-Signature-256`，否则请求被拒。

入站事件按 GitHub 的 delivery id 去重，所以重投一次 webhook 不会多一张工单；出站把结果作为评论发回它
原来所在的 Issue/PR，CI 线程没有评论框，回复直接记 `gone`。两种判断由 Source 自己做：默认分支以外的 CI
不读，跑通的 CI 也不读（绿的构建不提任何请求）。

> 本地默认按 `localhost` 守卫；真实 webhook 经隧道或反向代理时，把接入层转发的 Host 加进
> `SUPERAGENT_ALLOWED_HOSTS`，并在 GitHub 实例里设置 Webhook 密钥。启用 Basic 认证后，webhook URL
> 可使用 `SUPERAGENT_WEBHOOK_TOKEN` 的 `?token=…`，或带同样的 Basic 凭据/由反向代理注入
> `Authorization`；签名密钥仍应同时开启。公网部署仍应由接入层完成鉴权与限流。

## 验证

```bash
npm test        # 125 个测试
npx tsc --noEmit
npm run web:build
```

- `tests/core.spec.ts`：门禁与准入表、批处理、订阅归属、退回、停止、恢复、Mandate 复核、策略变更、超时、阶段表、幂等
- `tests/pipeline.spec.ts`：真 SQLite 上跑完整闭环（房间发帖 → 决定 → 工单 → worker → 回复、暂停、恢复）
- `tests/projects.spec.ts`：项目注册、隔离、根目录校验、中央路由与跨项目对话 API
- `tests/router.spec.ts`：中央 Router 的计数与最近事件在重启后保留

## 这是复现，不是原项目

- 宿主被替换成单进程 Node 应用；原项目的 Session / 插件 / 面板宿主在这里不存在，对应能力用等价物实现（见
  [复现对照](docs/001-reproduction.md)）。
- Source 从 GitHub / 飞书换成**论坛对话区 + Webhook**：不需要任何第三方账号就能跑通全链路，同时保留
  「Source 是可插拔协议」这个要点。
- 内建 worker 是**诚实的桩**：它写 `RESULT.md`、如实报告，但不改文件。仓库里另带了 `bin/worker-agent`——一个真正的
  worker（模型 + `read_file` / `write_file` / `list_dir` / `shell` 四个工具，见下一节）。域层一行都不用改。
- 原项目里由 DeepSeek Harness 提供的「主 Session」在这里是进程内的一段代码（研判者 + 路由者），
  它同样没有实现权限，只有「判」与「路由」两种动作。

## 文档

- [核心思想解读](docs/000-core-ideas.md)：为什么这样切分领域、每条规则挡住什么、哪些概念被刻意拒绝
- [复现对照](docs/001-reproduction.md)：原仓库模块 → 本仓库模块，简化与理由，以及怎么扩展
- [设计说明](DESIGN.md)：面板的设计变量、组件规则与验收要点
