#!/usr/bin/env node
/**
 * 造一份能看懂整条闭环的演示数据。
 *
 * 用法：node scripts/demo-seed.mjs [baseUrl]
 *
 * 它只调用面板用的同一套 HTTP API（发消息 / 停止工单），不直接写数据库，所以它演示的就是真实路径：
 * 发帖 → 触发 → 门禁 → 研判 → 工单 → worker → 验收话题。
 */

const base = (process.argv[2] ?? process.env.SUPERAGENT_URL ?? 'http://127.0.0.1:8888').replace(/\/$/, '')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const auth = process.env.SUPERAGENT_AUTH_PASSWORD
  ? { authorization: `Basic ${Buffer.from(`${process.env.SUPERAGENT_AUTH_USER || 'superagent'}:${process.env.SUPERAGENT_AUTH_PASSWORD}`).toString('base64')}` }
  : {}

const call = async (path, body) => {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${path} → ${response.status} ${text}`)
  return text ? JSON.parse(text) : undefined
}

/** 以某个人的身份在某个房间说一句话。 */
const say = async (room, actor, actorName, text, addressed) =>
  call('/api/sources/forum/posts', { room, actor, actorName, text, human: true, ...(addressed ? { addressed } : {}) })

const state = await call('/api/state')
if (state.policyVersion === undefined) throw new Error('这个地址不是 superagent 面板')
const overview = await call('/api/overview')
if (overview.load.open > 0 || overview.flow.received > 0) {
  console.log('已经有数据了，跳过。要重来：停掉服务，删掉状态目录，再启动。')
  process.exit(0)
}

const mode = state.mode
console.log(`== 正在造演示数据（${base}，接受模式 ${mode}）`)

// 1. 不点名的消息 → 推断候选 → observe 下记成「本该接单」
await say('design', 'lin', 'Lin', '页脚的间距看起来不太对齐，顺手调整一下')
await wait(2600)

// 2. 点名 + 明确要求 → 接单；worker 需要确认 → 工单进入「等待回答」
await say('design', 'mei', 'Mei', '@superagent 请修复页脚文案，需要确认一下写 2025 还是 2026', 'mention')
await wait(3200)

// 3. 点名 + 明确要求 → 接单 → worker 完成 → 结果在「验收」房间开话题 → 工单进入「等待验收」
await say('general', 'mei', 'Mei', '@superagent 请修复页脚「隐私政策」链接的错别字', 'mention')
await wait(3400)

// 4. 同一房间里的追问 → 扇出到那张工单的 worker，不进研判
await say('general', 'lin', 'Lin', '顺便把页脚的年份也改一下')
await wait(3200)

// 5. 不点名的消息落在一个「只收点名」的房间 → 连候选都不是（研判里会看到 noMention）
await say('support', 'mei', 'Mei', '这个标题有错别字')
await wait(2200)

// 6. 再来一张工单，然后由人在面板上停掉它 → 「最近结束」里有东西可看
await say('support', 'mei', 'Mei', '@superagent 请修复页脚文案的错别字，并删除最下面的版权行', 'mention')
await wait(3400)
const open = await call('/api/tickets?filter=open')
const stopTarget = open.items.find(ticket => ticket.title.includes('版权'))
if (stopTarget) {
  await call(`/api/tickets/${stopTarget.id}/stop`, { reason: '需求取消' })
  await wait(1200)
}

const after = await call('/api/overview')
console.log(`== 完成：待人工 ${after.needsPerson.length} 张，未结束 ${after.load.open} 张，24 小时触发 ${after.flow.received} 条`)
for (const ticket of after.needsPerson) console.log(`   · ${ticket.stage.stage}/${ticket.stage.action ?? '-'} ${ticket.title}`)
console.log(`   打开 ${base} 看「总览 / 执行」`)
