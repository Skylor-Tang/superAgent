/**
 * 设置：五个分组，一个保存条。
 *
 * 每个分组独立保存并各自留版本，所以两个人同时改不同分组不会互相覆盖；保存条只在有改动时出现，并说明会影响到什么。
 */
import { useEffect, useMemo, useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { Btn, Card, CardHead, Chip, Empty, Icon, Segmented, ago, fullTime, text } from '../ui.tsx'
import type { FieldSpec, SettingsView } from '../types.ts'

type Group = 'policy' | 'eval' | 'executor' | 'sources' | 'history'

const GROUPS: { value: Group; label: string; hint: string }[] = [
  { value: 'policy', label: '规则与策略', hint: '哪些工作算「主动接单」，以及谁能发起' },
  { value: 'eval', label: '评估', hint: '接受模式与研判超时' },
  { value: 'executor', label: '执行', hint: '并发、目录与 worker 命令' },
  { value: 'sources', label: '来源', hint: '每个来源的配置与启用状态' },
  { value: 'history', label: '版本历史', hint: '每次保存都留下一条不可变记录' },
]

export function SettingsPage({ notify }: PageProps) {
  const [group, setGroup] = useState<Group>('policy')
  const view = useQuery(() => api.settings(), [], 0)
  const data = view.data

  return (
    <>
      <div className="grid side-main">
        <Card>
          <CardHead title="分组" hint={data ? `当前修订 ${data.revision}` : undefined} />
          <div className="card-body tight">
            <div className="list">
              {GROUPS.map(item => (
                <button key={item.value} className={`list-row ${group === item.value ? 'selected' : ''}`} onClick={() => setGroup(item.value)}>
                  <span className="grow">
                    <span className="title">{item.label}</span>
                    <span className="sub">{item.hint}</span>
                  </span>
                  <Icon name="chevron" size={14} className="faint" />
                </button>
              ))}
            </div>
            <div className="card-foot">
              <div className="row spread"><span>策略版本</span><span className="mono">{data?.policyVersion.slice(0, 10) ?? '…'}</span></div>
              <div className="row spread"><span>研判者</span><span className="mono">{data?.judge.name ?? '…'}</span></div>
              <div className="row spread"><span>状态目录</span><span className="mono truncate" style={{ maxWidth: 150 }} title={data?.stateDir}>{data?.stateDir}</span></div>
            </div>
          </div>
        </Card>

        <div>
          {!data ? <Card><div className="loading">读取设置…</div></Card> : null}
          {data && group === 'policy' ? <PolicyForm data={data} notify={notify} reload={view.reload} /> : null}
          {data && group === 'eval' ? <EvalForm data={data} notify={notify} reload={view.reload} /> : null}
          {data && group === 'executor' ? <ExecutorForm data={data} notify={notify} reload={view.reload} /> : null}
          {data && group === 'sources' ? <SourcesForm data={data} notify={notify} reload={view.reload} /> : null}
          {data && group === 'history' ? <History /> : null}
        </div>
      </div>
    </>
  )
}

/* ---------------------------------------------------------------- 保存条 */

function SaveBar({ dirty, note, onSave, onReset, busy }: {
  dirty: boolean; note: string; onSave: () => void; onReset: () => void; busy?: boolean
}) {
  if (!dirty) return null
  return (
    <div className="savebar">
      <span className="grow">{note}</span>
      <Btn size="sm" onClick={onReset}>放弃改动</Btn>
      <Btn size="sm" variant="primary" onClick={onSave} disabled={busy}>{busy ? '保存中…' : '保存'}</Btn>
    </div>
  )
}

const useSaver = (block: string, revision: number, notify: (text: string, error?: boolean) => void, reload: () => void) =>
  async (value: unknown) => {
    try {
      const result = await api.saveSettings(block, value, revision)
      notify(`已保存 · 修订 ${result.revision} · 策略 ${result.policyVersion.slice(0, 8)}`)
      reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : '保存失败', true)
    }
  }

/* ---------------------------------------------------------------- 规则与策略 */

function PolicyForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const [value, setValue] = useState(() => structuredClone(data.settings.policy))
  const [sourceId, setSourceId] = useState(data.sources[0]?.id ?? '')
  const revision = data.revision
  const save = useSaver('policy', revision, notify, reload)
  const dirty = JSON.stringify(value) !== JSON.stringify(data.settings.policy)
  const part = value.sources[sourceId] ?? { allowed: [], bots: [], admission: {} }

  const setPart = (next: Partial<typeof part>) => {
    setValue(current => ({ ...current, sources: { ...current.sources, [sourceId]: { ...current.sources[sourceId] ?? { allowed: [], bots: [], admission: {} }, ...next } } }))
  }

  return (
    <Card>
      <CardHead title="规则与策略" hint="规则变化会通知到受影响的在办工单，但不会取消它们" />
      <div className="card-body stack">
        <div className="section-title"><h3>评估规则</h3><span className="hint">每次研判对每条启用规则各判一次，命中与否都留档</span></div>
        <div className="settings-grid">
          {value.rules.map((rule, index) => (
            <div className="rule" key={rule.id}>
              <div className="head">
                <label className="switch">
                  <input type="checkbox" checked={rule.enabled} onChange={event => {
                    const rules = [...value.rules]
                    rules[index] = { ...rule, enabled: event.target.checked }
                    setValue({ ...value, rules })
                  }} />
                  <span className="track" />
                </label>
                <input className="name" style={{ border: 0, background: 'transparent', padding: 0, height: 'auto', width: 220 }}
                  value={rule.name} onChange={event => {
                    const rules = [...value.rules]
                    rules[index] = { ...rule, name: event.target.value }
                    setValue({ ...value, rules })
                  }} aria-label="规则名称" />
                <span className="id">{rule.id}</span>
                <span className="spacer" />
                <Btn size="sm" variant="ghost" onClick={() => setValue({ ...value, rules: value.rules.filter(item => item.id !== rule.id) })}>
                  删除
                </Btn>
              </div>
              <textarea value={rule.instruction} onChange={event => {
                const rules = [...value.rules]
                rules[index] = { ...rule, instruction: event.target.value }
                setValue({ ...value, rules })
              }} aria-label="规则说明" />
            </div>
          ))}
        </div>
        <div className="row">
          <Btn size="sm" onClick={() => setValue({
            ...value,
            rules: [...value.rules, { id: `rule-${value.rules.length + 1}`, name: '新规则', enabled: true, instruction: '描述这一类工作的边界。' }],
          })}><Icon name="check" size={12} />添加规则</Btn>
        </div>

        <div className="sep" />
        <div className="section-title"><h3>每个来源的名单</h3><span className="hint">身份只在来源内部有效，不跨来源映射</span></div>
        <div className="row wrap">
          <Segmented
            value={sourceId}
            options={data.sources.map(source => ({ value: source.id, label: text(source.title) }))}
            onChange={setSourceId}
          />
        </div>
        {!sourceId ? <Empty title="还没有来源" /> : (
          <div className="grid cols-2">
            <div className="stack tight">
              <div className="section-title"><h3>允许发起的人</h3></div>
              {part.allowed.map((entry, index) => (
                <div className="row" key={index} style={{ gap: 6 }}>
                  <input value={entry.id} placeholder="身份 id" aria-label="身份 id" onChange={event => {
                    const allowed = [...part.allowed]
                    allowed[index] = { ...entry, id: event.target.value }
                    setPart({ allowed })
                  }} />
                  <input value={entry.name ?? ''} placeholder="显示名" aria-label="显示名" onChange={event => {
                    const allowed = [...part.allowed]
                    allowed[index] = { ...entry, name: event.target.value }
                    setPart({ allowed })
                  }} />
                  <Btn size="sm" variant="ghost" onClick={() => setPart({ allowed: part.allowed.filter((_, i) => i !== index) })}>删除</Btn>
                </div>
              ))}
              <Btn size="sm" onClick={() => setPart({ allowed: [...part.allowed, { id: '', name: '' }] })}>添加身份</Btn>
              <div className="faint" style={{ fontSize: 11 }}>名单内的人点名智能体，就是「明确请求」，任何模式下都会接单。</div>
            </div>
            <div className="stack tight">
              <div className="section-title"><h3>准入表</h3></div>
              <table className="admission">
                <thead><tr><th>接收范围</th><th>名单内未点名</th><th>名单外点名</th><th>名单外未点名</th></tr></thead>
                <tbody>
                  {data.sources.find(source => source.id === sourceId)?.fields.some(field => field.type === 'rows') ? null : null}
                  {rowsOf(data, sourceId).map(row => (
                    <tr key={row}>
                      <td className="mono">{row}</td>
                      {(['listedUnaddressed', 'unlistedAddressed', 'unlistedUnaddressed'] as const).map(cell => (
                        <td key={cell}>
                          <select
                            value={part.admission?.[row]?.[cell] ?? (cell === 'listedUnaddressed' ? 'inferred' : 'ignore')}
                            onChange={event => setPart({
                              admission: { ...part.admission, [row]: { ...part.admission?.[row], [cell]: event.target.value } },
                            })}
                            aria-label={`${row} ${cell}`}
                          >
                            {(cell === 'unlistedAddressed' ? ['explicit', 'inferred', 'ignore'] : ['inferred', 'ignore']).map(option => (
                              <option key={option} value={option}>{ADMISSION_ZH[option] ?? option}</option>
                            ))}
                          </select>
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!rowsOf(data, sourceId).length ? <tr><td colSpan={4} className="faint">这个来源在设置页还没有配置接收范围</td></tr> : null}
                </tbody>
              </table>
              <div className="faint" style={{ fontSize: 11 }}>
                未点名的消息只有在该范围「接收全部消息」时才进入准入表；否则只看点名与名单。
              </div>
            </div>
          </div>
        )}

        <div className="section-title"><h3>机器人名单</h3><span className="hint">只产生「推断」候选，永不能明确请求或停止</span></div>
        <div className="stack tight">
          {(part.bots ?? []).map((entry, index) => (
            <div className="row" key={index} style={{ gap: 6 }}>
              <input value={entry.id} placeholder="机器人 id" aria-label="机器人 id" onChange={event => {
                const bots = [...part.bots ?? []]
                bots[index] = { ...entry, id: event.target.value }
                setPart({ bots })
              }} />
              <input value={entry.name ?? ''} placeholder="显示名" aria-label="机器人显示名" onChange={event => {
                const bots = [...part.bots ?? []]
                bots[index] = { ...entry, name: event.target.value }
                setPart({ bots })
              }} />
              <Btn size="sm" variant="ghost" onClick={() => setPart({ bots: (part.bots ?? []).filter((_, i) => i !== index) })}>删除</Btn>
            </div>
          ))}
          <Btn size="sm" onClick={() => setPart({ bots: [...part.bots ?? [], { id: '', name: '' }] })}>添加机器人</Btn>
        </div>
      </div>
      <SaveBar dirty={dirty} note="保存会生成新的策略版本；受影响的在办工单会收到一条变更输入" busy={false}
        onReset={() => setValue(structuredClone(data.settings.policy))} onSave={() => void save(value)} />
    </Card>
  )
}

/** The three admission values, in the panel's language; the stored value stays the code the Policy reads. */
const ADMISSION_ZH: Record<string, string> = { explicit: '明确请求', inferred: '推断候选', ignore: '忽略' }

const rowsOf = (data: SettingsView, sourceId: string): string[] => {
  const source = data.sources.find(item => item.id === sourceId)
  const rooms = (source?.config?.rooms ?? source?.config?.threads) as { id: string }[] | undefined
  return Array.isArray(rooms) ? rooms.map(room => room.id) : []
}

/* ---------------------------------------------------------------- 评估 */

function EvalForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const [value, setValue] = useState(() => structuredClone(data.settings.eval))
  const save = useSaver('eval', data.revision, notify, reload)
  const dirty = JSON.stringify(value) !== JSON.stringify(data.settings.eval)
  return (
    <Card>
      <CardHead title="评估" hint="接受模式决定「推断类候选」能不能真的开工" />
      <div className="card-body stack">
        <div className="field">
          <label>接受模式</label>
          <Segmented
            value={value.mode}
            options={[
              { value: 'off', label: 'off · 不接推断' },
              { value: 'observe', label: 'observe · 只记录' },
              { value: 'auto', label: 'auto · 自动接单' },
            ]}
            onChange={mode => setValue({ ...value, mode })}
          />
          <div className="hint">
            {value.mode === 'off' && '推断类候选根本不会出现：未点名、名单外、机器人的消息都不处理。'}
            {value.mode === 'observe' && '推断类候选会被完整研判，正面的结论记成「本该接单」，但不会开工。先跑几天再切 auto。'}
            {value.mode === 'auto' && '推断类候选在命中至少一条已启用规则、且方向已经明确时，直接开工。'}
          </div>
        </div>
        <div className="field" style={{ maxWidth: 260 }}>
          <label>研判超时（秒）</label>
          <input type="number" min={10} max={3600} value={value.timeoutSeconds}
            onChange={event => setValue({ ...value, timeoutSeconds: Number(event.target.value) })} />
          <div className="hint">超时后触发会重新排队两次，第三次记为「未完成」并请人处理。</div>
        </div>
        <div className="tl-note">
          明确请求在任何模式下都直接生效：它是名单内的人点名智能体说出的话，不需要模式批准。
        </div>
      </div>
      <SaveBar dirty={dirty} note="模式变化会重启进行中的研判，并通知受影响的在办工单" busy={false}
        onReset={() => setValue(structuredClone(data.settings.eval))} onSave={() => void save(value)} />
    </Card>
  )
}

/* ---------------------------------------------------------------- 执行 */

function ExecutorForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const [value, setValue] = useState(() => structuredClone(data.settings.executor))
  const save = useSaver('executor', data.revision, notify, reload)
  const dirty = JSON.stringify(value) !== JSON.stringify(data.settings.executor)
  return (
    <Card>
      <CardHead title="执行" hint="执行环境由面板持有：发给主会话的文字不能改这里的命令" />
      <div className="card-body stack">
        <div className="grid cols-2">
          <div className="field">
            <label>并发槽位</label>
            <input type="number" min={1} max={10} value={value.maxWorkers}
              onChange={event => setValue({ ...value, maxWorkers: Number(event.target.value) })} />
            <div className="hint">人的消息可以额外占用一个槽位，所以新工作不会挡住已有工单。</div>
          </div>
          <div className="field">
            <label>工单根目录</label>
            <input value={value.directory} placeholder="留空＝<stateDir>/work"
              onChange={event => setValue({ ...value, directory: event.target.value })} />
            <div className="hint">每个工单一个目录，目录名由标题与短 id 组成。</div>
          </div>
        </div>
        <div className="field">
          <label>准备命令（可选）</label>
          <input value={value.prepare} placeholder="例如 git worktree add …"
            onChange={event => setValue({ ...value, prepare: event.target.value })} />
          <div className="hint">第一次派工前运行一次；失败会让工单进入「失败」阶段并保留输出。</div>
        </div>
        <div className="field">
          <label>Worker 命令（可选）</label>
          <textarea value={value.workerCommand} placeholder="留空＝内建演示 worker。可以写任何在工单目录里执行的命令，标准输出会成为报告。"
            onChange={event => setValue({ ...value, workerCommand: event.target.value })} />
          <div className="hint">
            环境变量：<span className="mono">DSH_SUPERAGENT_TICKET</span>、<span className="mono">DSH_SUPERAGENT_DIR</span>、<span className="mono">INPUT</span>（最近一条输入文本）。
          </div>
        </div>
        <div className="tl-note">
          内建 worker 不会修改仓库：它写一份 RESULT.md 并如实报告。要接入真实 agent，把它的 CLI 写进 worker 命令即可，
          域层不需要任何改动。
        </div>
      </div>
      <SaveBar dirty={dirty} note="保存只影响之后启动的派工" busy={false}
        onReset={() => setValue(structuredClone(data.settings.executor))} onSave={() => void save(value)} />
    </Card>
  )
}

/* ---------------------------------------------------------------- 来源 */

function SourcesForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const [sourceId, setSourceId] = useState(data.sources[0]?.id ?? '')
  const source = data.sources.find(item => item.id === sourceId)
  const stored = data.settings.sources[sourceId]
  const [enabled, setEnabled] = useState(stored?.enabled ?? true)
  const [config, setConfig] = useState<Record<string, unknown>>(() => ({ ...(stored?.config ?? {}) }))

  useEffect(() => {
    setEnabled(stored?.enabled ?? true)
    setConfig({ ...(stored?.config ?? {}) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceId, data.revision])

  const revision = data.revision
  const save = useSaver(`source:${sourceId}`, revision, notify, reload)
  const dirty = !!source && (JSON.stringify(config) !== JSON.stringify(stored?.config ?? {}) || enabled !== (stored?.enabled ?? true))
  const block = useMemo(() => ({ enabled, config }), [enabled, config])

  return (
    <Card>
      <CardHead title="来源" hint="来源只管「读到什么」，它读到的消息能不能开工由策略决定" />
      <div className="card-body stack">
        <Segmented value={sourceId} options={data.sources.map(item => ({ value: item.id, label: `${text(item.title)} · ${item.id}` }))} onChange={setSourceId} />
        {!source ? <Empty title="还没有来源" /> : (
          <>
            <div className="row spread">
              <div>
                <div style={{ fontWeight: 500 }}>{text(source.title)} <span className="mono faint">{source.kind}</span></div>
                <div className="muted" style={{ fontSize: 12 }}>每个来源实例是自己的配置；关闭后它的事件不再进入系统，待发回复会等待而不丢弃。</div>
              </div>
              <label className="switch">
                <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
                <span className="track" />
                <span>{enabled ? '已启用' : '已停用'}</span>
              </label>
            </div>
            {source.problem ? <div className="tl-note err">{source.problem}</div> : null}
            <div className="settings-grid">
              {source.fields.map(field => (
                <FieldEditor key={field.key} field={field} value={config[field.key]} onChange={next => setConfig(current => ({ ...current, [field.key]: next }))} />
              ))}
            </div>
          </>
        )}
      </div>
      <SaveBar dirty={dirty} note={`保存 ${sourceId} 的配置`} busy={false}
        onReset={() => { setEnabled(stored?.enabled ?? true); setConfig({ ...(stored?.config ?? {}) }) }}
        onSave={() => void save(block)} />
    </Card>
  )
}

const asLocalized = (value: unknown): { zh: string; en: string } | string | undefined =>
  typeof value === 'string' ? value : (value && typeof value === 'object' ? value as { zh: string; en: string } : undefined)

function FieldEditor({ field, value, onChange }: { field: FieldSpec; value: unknown; onChange: (next: unknown) => void }) {
  const label = text(asLocalized(field.label))
  const hint = text(asLocalized(field.hint))
  if (field.type === 'switch') {
    return (
      <div className="field">
        <label>{label}</label>
        <label className="switch">
          <input type="checkbox" checked={!!value} onChange={event => onChange(event.target.checked)} />
          <span className="track" />
          <span className="muted" style={{ fontSize: 11.5 }}>{value ? '开' : '关'}</span>
        </label>
        {hint ? <div className="hint">{hint}</div> : null}
      </div>
    )
  }
  if (field.type === 'rows') {
    const rows = Array.isArray(value) ? value as Record<string, unknown>[] : []
    const columns = field.rows ?? []
    return (
      <div className="field">
        <label>{label}</label>
        <div className="table-editor">
          {rows.map((row, index) => (
            <div className="r" key={index}>
              {columns.map(column => column.type === 'switch' ? (
                <label className="switch" key={column.key}>
                  <input type="checkbox" checked={!!row[column.key]} onChange={event => {
                    const next = [...rows]
                    next[index] = { ...row, [column.key]: event.target.checked }
                    onChange(next)
                  }} />
                  <span className="track" /><span style={{ fontSize: 11.5 }}>{text(asLocalized(column.label))}</span>
                </label>
              ) : (
                <input key={column.key} value={String(row[column.key] ?? '')} placeholder={column.placeholder ?? text(asLocalized(column.label))}
                  aria-label={text(asLocalized(column.label))}
                  onChange={event => {
                    const next = [...rows]
                    next[index] = { ...row, [column.key]: event.target.value }
                    onChange(next)
                  }} />
              ))}
              <Btn size="sm" variant="ghost" onClick={() => onChange(rows.filter((_, i) => i !== index))}>删除</Btn>
            </div>
          ))}
          <Btn size="sm" onClick={() => onChange([...rows, Object.fromEntries(columns.map(column => [column.key, column.type === 'switch' ? true : '']))])}>
            添加一行
          </Btn>
        </div>
        {hint ? <div className="hint">{hint}</div> : null}
      </div>
    )
  }
  return (
    <div className="field">
      <label>{label}</label>
      <input type={field.type === 'number' ? 'number' : 'text'} value={String(value ?? '')} placeholder={field.placeholder}
        onChange={event => onChange(field.type === 'number' ? Number(event.target.value) : event.target.value)} />
      {hint ? <div className="hint">{hint}</div> : null}
    </div>
  )
}

/* ---------------------------------------------------------------- 历史 */

function History() {
  const history = useQuery(() => api.history(), [], 0)
  return (
    <Card>
      <CardHead title="版本历史" hint="每次保存都是一条不可变记录，保存时声明自己基于哪个修订" />
      <div className="card-body">
        {!history.data?.length ? <Empty title="还没有保存记录" /> : (
          <div className="history">
            {history.data.map(row => (
              <div className="h" key={row.revision}>
                <span className="mono faint" style={{ width: 44 }}>#{row.revision}</span>
                <Chip tone="line">{row.origin}</Chip>
                <span style={{ flex: 1 }}>{row.summary}</span>
                <span className="faint" title={fullTime(row.at)}>{ago(row.at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  )
}

