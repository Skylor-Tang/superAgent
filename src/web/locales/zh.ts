/**
 * The panel's words, in Chinese. This file is the inventory: a key that is not here cannot be used, and `en.ts` must
 * answer every key here, so a half-translated screen is a type error rather than something a reader finds in English mode.
 *
 * Domain vocabulary is deliberately not here. A Decision's reason, a stage's name and a rule's instruction are the
 * system's own words about its own concepts; translating them per language would mean two vocabularies for one domain.
 * They stay in `ui.tsx` as the glossary the panel already has.
 */
export const zh = {
  'app.mark': 'Superagent',
  'app.sub': '监督台 · 主动型智能体',
  'app.nav': '主导航',
  'app.language': '语言',

  'rail.policyVersion': '策略版本',
  'rail.judge': '研判',
  'rail.pendingEffects': '待处理效果',

  'nav.overview': '总览',
  'nav.overview.lede': '先看需要你的工单，再看系统健康与最近变化',
  'nav.source': '来源',
  'nav.source.lede': '每条事件从哪来、被谁读到、回复写回哪里',
  'nav.trigger': '触发',
  'nav.trigger.lede': '线程里的事件、去向与订阅关系',
  'nav.eval': '研判',
  'nav.eval.lede': '每一次决定、它的理由与命中的规则',
  'nav.execution': '执行',
  'nav.execution.lede': '工单的授权、阶段、投递与处理动作',
  'nav.settings': '设置',
  'nav.settings.lede': '策略、评估、执行与来源；每次保存都留版本',

  'search.placeholder': '搜索触发、线程、工单',
  'search.aria': '搜索',
  'search.tickets': '工单',
  'search.threads': '线程',
  'search.triggers': '触发',
  'search.empty': '没有匹配的记录',

  'status.paused': '已暂停',
  'status.running': '运行中',
  'status.pausedHint': '暂停会停止派工、评估与回复，但仍继续记录触发',
  'status.mode': '模式',
  'status.modeHint': '接受模式决定推断类候选是否会被接单',
  'status.problems': '{count} 个问题',
  'status.ok': '无问题',
  'status.problemsHint': '有一个部分连续失败，需要查看',
  'status.okHint': '没有连续失败',

  'offline': '无法连接服务',
  'retry': '重试',
} as const

/** Every key the panel can ask for. */
export type MessageKey = keyof typeof zh
