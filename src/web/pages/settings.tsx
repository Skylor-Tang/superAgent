/**
 * 设置：五个分组，一个保存条。
 *
 * 每个分组独立保存并各自留版本，所以两个人同时改不同分组不会互相覆盖；保存条只在有改动时出现，并说明会影响到什么。
 */
import { useEffect, useMemo, useState } from 'react'
import { activeProject, api, setProject, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { useLocale } from '../locale.tsx'
import { useDirtyDraft } from '../dirty.ts'
import { Btn, Card, CardHead, Chip, Confirm, Empty, Icon, LoadError, Segmented, copyText, useDomain, ago, fullTime } from '../ui.tsx'
import type { FieldSpec, LlmEndpointView, SecretView, SettingsView } from '../types.ts'
import type { MessageKey } from '../locales/zh.ts'

type Group = 'project' | 'router' | 'policy' | 'eval' | 'executor' | 'sources' | 'llm' | 'history' | 'health'

/** The sections, in the order a person sets the system up: what may be done, how it is judged, and by which model. */
const GROUPS: { value: Group; label: MessageKey; hint: MessageKey }[] = [
  { value: 'project', label: 'st.group.project', hint: 'st.group.project.hint' },
  { value: 'router', label: 'st.group.router', hint: 'st.group.router.hint' },
  { value: 'policy', label: 'st.group.policy', hint: 'st.group.policy.hint' },
  { value: 'eval', label: 'st.group.eval', hint: 'st.group.eval.hint' },
  { value: 'executor', label: 'st.group.executor', hint: 'st.group.executor.hint' },
  { value: 'llm', label: 'st.group.llm', hint: 'st.group.llm.hint' },
  { value: 'sources', label: 'st.group.sources', hint: 'st.group.sources.hint' },
  { value: 'history', label: 'st.group.history', hint: 'st.group.history.hint' },
  { value: 'health', label: 'st.group.health', hint: 'st.group.health.hint' },
]

export function SettingsPage({ notify, state, param, go, switchProject }: PageProps) {
  const { t } = useLocale()
  const sourceFocus = param?.startsWith('sources:') ? param.slice('sources:'.length) : undefined
  const groupOf = (value: string | undefined): Group | undefined => value === 'sources' || sourceFocus ? 'sources'
    : GROUPS.find(item => item.value === value)?.value
  const [group, setGroup] = useState<Group>(() => groupOf(param) ?? 'policy')
  const reveal = (): void => {
    if (!window.matchMedia('(max-width: 860px)').matches) return
    window.setTimeout(() => document.getElementById('settings-panel')?.scrollIntoView({ block: 'start' }), 50)
  }
  useEffect(() => {
    const next = groupOf(param)
    if (next) { setGroup(next); reveal() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [param])
  const choose = (value: Group): void => {
    setGroup(value)
    window.location.hash = `#/settings/${value}`
    reveal()
  }
  const view = useQuery(() => api.settings(), [], 0)
  const data = view.data

  return (
    <>
      <div className="grid side-main">
        <Card>
          <CardHead title={t('st.groups')} hint={data ? t('st.revision', { revision: data.revision }) : undefined} />
          <div className="card-body tight">
            <div className="list">
              {GROUPS.map(item => (
                <button key={item.value} className={`list-row ${group === item.value ? 'selected' : ''}`} onClick={() => choose(item.value)}>
                  <span className="grow">
                    <span className="title">{t(item.label)}</span>
                    <span className="sub">{t(item.hint)}</span>
                  </span>
                  <Icon name="chevron" size={14} className="faint" />
                </button>
              ))}
            </div>
            <div className="card-foot">
              <div className="row spread"><span>{t('st.policyVersion')}</span><span className="mono">{data?.policyVersion.slice(0, 10) ?? '…'}</span></div>
              <div className="row spread"><span>{t('st.judge')}</span><span className="mono">{data?.judge.name ?? '…'}</span></div>
              <div className="row spread"><span>{t('st.stateDir')}</span><span className="mono truncate" style={{ maxWidth: 150 }} title={data?.stateDir}>{data?.stateDir}</span></div>
            </div>
          </div>
        </Card>

        <div id="settings-panel">
          {!data ? <Card>{view.error ? <LoadError message={view.error} onRetry={view.reload} /> : <div className="loading">{t('st.loading')}</div>}</Card> : null}
          {data ? (
            <>
              {/* Keep every group mounted: switching sections must not throw away an unsaved draft. */}
              <div hidden={group !== 'project'}><ProjectForm notify={notify} reload={view.reload} switchProject={switchProject} /></div>
              <div hidden={group !== 'router'}><RouterPanel notify={notify} go={go} /></div>
              <div hidden={group !== 'policy'}><PolicyForm data={data} notify={notify} reload={view.reload} /></div>
              <div hidden={group !== 'eval'}><EvalForm data={data} notify={notify} reload={view.reload} /></div>
              <div hidden={group !== 'executor'}><ExecutorForm data={data} notify={notify} reload={view.reload} /></div>
              <div hidden={group !== 'llm'}><LlmForm data={data} notify={notify} reload={view.reload} /></div>
              <div hidden={group !== 'sources'}><SourcesForm data={data} notify={notify} reload={view.reload} focus={sourceFocus} /></div>
              <div hidden={group !== 'history'}><History notify={notify} reload={view.reload} /></div>
              <div hidden={group !== 'health'}><HealthPanel state={state} go={go} storage={data.storage} /></div>
            </>
          ) : null}
        </div>
      </div>
    </>
  )
}

/* ---------------------------------------------------------------- 中央 Router */

function RouterPanel({ notify, go }: { notify: (text: string, error?: boolean) => void; go: PageProps['go'] }) {
  const { t } = useLocale()
  const router = useQuery(() => api.router(), [], 3_000)
  const data = router.data
  const github = `${window.location.origin}/api/router/github/events`
  const hook = `${window.location.origin}/api/router/hook/events`
  const copy = async (text: string) => {
    try { await copyText(text); notify(t('rt.copied')) }
    catch { notify(t('rt.copyFailed'), true) }
  }
  const configure = (projectId: string): void => {
    // Source settings are project-scoped. Select the project, land on Sources, and let the shell loads from that state.
    setProject(projectId)
    window.location.hash = '#/settings/sources'
    window.location.reload()
  }
  const label = (result: string): string => t(`rt.result.${result}` as MessageKey)
  const tone = (result: string): 'teal' | 'red' | 'amber' | 'line' =>
    result === 'stored' ? 'teal' : result === 'error' ? 'red' : result === 'duplicate' ? 'amber' : 'line'
  const counters = data?.counters ?? { received: 0, stored: 0, duplicate: 0, filtered: 0, ignored: 0, errors: 0 }

  return (
    <div className="stack">
      <Card>
        <CardHead title={t('st.group.router')} hint={t('rt.hint')}
          right={<div className="row" style={{ gap: 6 }}><Btn size="sm" variant="ghost" onClick={() => go('settings', 'sources')}>{t('nav.source')}</Btn><Btn size="sm" variant="ghost" onClick={router.reload}>{t('rt.refresh')}</Btn></div>} />
        <div className="card-body stack">
          <div className="grid cols-2">
            <div className="router-endpoint">
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="section-title"><h3>{t('rt.github')}</h3></div>
                <code className="mono truncate" title={github}>{github}</code>
              </div>
              <Btn size="sm" onClick={() => void copy(github)}>{t('rt.copy')}</Btn>
            </div>
            <div className="router-endpoint">
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="section-title"><h3>{t('rt.hook')}</h3></div>
                <code className="mono truncate" title={hook}>{hook}</code>
              </div>
              <Btn size="sm" onClick={() => void copy(hook)}>{t('rt.copy')}</Btn>
            </div>
          </div>
          <div className="tl-note">
            <span className="mono">X-Superagent-Project</span>
            <span className="muted"> · {t('st.router.hook.hint')}</span>
          </div>
          {router.error ? <LoadError message={router.error} onRetry={router.reload} /> : null}
        </div>
      </Card>

      <Card>
        <CardHead title={t('rt.traffic')} hint={counters.lastAt ? fullTime(counters.lastAt) : t('rt.empty.recent')} />
        <div className="card-body">
          <div className="router-stats">
            {([
              ['received', t('rt.received')], ['stored', t('rt.stored')], ['duplicate', t('rt.duplicate')],
              ['filtered', t('rt.filtered')], ['ignored', t('rt.ignored')], ['errors', t('rt.errors')],
            ] as const).map(([key, text]) => (
              <div className={`router-stat ${key === 'errors' && counters.errors ? 'problem' : ''}`} key={key}>
                <span className="k">{text}</span><b className="v num">{counters[key]}</b>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <CardHead title={t('rt.routes')} hint={t('rt.routes.hint')} />
        <div className="card-body tight scroll-x">
          {!data?.routes.length ? <Empty title={t('rt.empty.routes')} /> : (
            <table className="rows responsive">
              <thead><tr>
                <th>{t('rt.column.project')}</th><th>{t('rt.column.source')}</th><th>{t('rt.column.identifier')}</th>
                <th>{t('rt.column.enabled')}</th><th>{t('rt.column.last')}</th><th className="right">{t('rt.column.action')}</th>
              </tr></thead>
              <tbody>
                {data.routes.map(route => (
                  <tr key={`${route.projectId}:${route.sourceId}`}>
                    <td data-label={t('rt.column.project')}><div className="primary">{route.projectName}</div><div className="secondary mono">{route.projectId}</div></td>
                    <td data-label={t('rt.column.source')}><div className="mono">{route.kind}</div>{route.sourceId !== route.kind ? <div className="secondary mono">{route.sourceId}</div> : null}</td>
                    <td data-label={t('rt.column.identifier')} className="mono">{route.identifier}</td>
                    <td data-label={t('rt.column.enabled')}><Chip tone={route.enabled ? 'teal' : 'line'}>{route.enabled ? t('rt.enabled') : t('rt.disabled')}</Chip></td>
                    <td data-label={t('rt.column.last')} className="faint nowrap">
                      {route.lastResult ? <>{label(route.lastResult)} · {ago(route.lastAt, t)}</> : '—'}
                      {route.lastError ? <div className="err">{route.lastError}</div> : null}
                    </td>
                    <td data-label={t('rt.column.action')} className="right">
                      <Btn size="sm" variant="ghost" onClick={() => configure(route.projectId)}>{t('rt.configure')}</Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card>
        <CardHead title={t('rt.recent')} hint={t('rt.recent.hint')} />
        <div className="card-body tight scroll-x">
          {!data?.recent.length ? <Empty title={t('rt.empty.recent')} /> : (
            <table className="rows responsive">
              <thead><tr>
                <th>{t('rt.column.time')}</th><th>{t('rt.column.source')}</th><th>{t('rt.column.project')}</th>
                <th>{t('rt.column.result')}</th><th>{t('rt.column.detail')}</th>
              </tr></thead>
              <tbody>
                {data.recent.slice(0, 50).map((event, index) => (
                  <tr key={`${event.at}-${index}`}>
                    <td data-label={t('rt.column.time')} className="faint nowrap">{fullTime(event.at)}</td>
                    <td data-label={t('rt.column.source')} className="mono">{event.source}{event.sourceId && event.sourceId !== event.source ? ` · ${event.sourceId}` : ''}</td>
                    <td data-label={t('rt.column.project')} className="mono">{event.projectName ?? event.projectId ?? '—'}</td>
                    <td data-label={t('rt.column.result')}><Chip tone={tone(event.result)}>{label(event.result)}</Chip></td>
                    <td data-label={t('rt.column.detail')} className="secondary">
                      {event.error ? <span className="err">{event.error}</span> : event.identifier ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </div>
  )
}

/* ---------------------------------------------------------------- 项目 */

/**
 * The project registry is independent of a Runtime's settings: it names the checkout a worker may act in and the state
 * directory that belongs to it. Changing the root here is effective on the next worker turn, not after a restart.
 */
function ProjectForm({ notify, reload, switchProject }: { notify: (text: string, error?: boolean) => void; reload: () => void; switchProject?: (id: string) => void }) {
  const { t } = useLocale()
  const projects = useQuery(() => api.projects(), [], 5_000)
  const data = projects.data
  const currentId = data && data.projects.some(project => project.id === activeProject()) ? activeProject() : data?.defaultId
  const current = data?.projects.find(project => project.id === currentId)
  const [name, setName] = useState('')
  const [root, setRoot] = useState('')
  const [newName, setNewName] = useState('')
  const [newRoot, setNewRoot] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (!current) return
    setName(current.name)
    setRoot(current.root)
  }, [current?.id, current?.name, current?.root])

  const save = async () => {
    if (!current || busy) return
    setBusy(true)
    try {
      await api.updateProject(current.id, { name, root })
      notify(t('st.project.saved'))
      projects.reload()
      reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('st.project.failed'), true)
    } finally { setBusy(false) }
  }

  const create = async () => {
    if (creating) return
    setCreating(true)
    try {
      const project = await api.createProject(newName, newRoot)
      setProject(project.id)
      notify(t('st.project.created'))
      window.location.reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('st.project.failed'), true)
      setCreating(false)
    }
  }

  const dirty = !!current && (name !== current.name || root !== current.root)
  useDirtyDraft(dirty)

  return (
    <div className="stack">
      <Card>
        <CardHead title={t('st.group.project')} hint={t('st.group.project.hint')} />
        <div className="card-body stack">
          {!data ? (projects.error ? <LoadError message={projects.error} onRetry={projects.reload} /> : <div className="loading">{t('st.loading')}</div>) : null}
          {data ? (
            <>
              <div className="row spread wrap">
                <div>
                  <div style={{ fontWeight: 500 }}>{current?.name ?? t('st.project.empty')}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>{current?.id}</div>
                </div>
                <span className="faint mono truncate" style={{ maxWidth: 360, fontSize: 11 }} title={current?.root}>{current?.root}</span>
              </div>
              <div className="grid cols-2">
                <div className="field">
                  <label>{t('st.project.name')}</label>
                  <input value={name} placeholder={t('st.project.name.placeholder')} onChange={event => setName(event.target.value)} />
                </div>
                <div className="field">
                  <label>{t('st.project.root')}</label>
                  <input value={root} placeholder={t('st.project.root.placeholder')} onChange={event => setRoot(event.target.value)} />
                  <div className="hint">{t('st.project.root.hint')}</div>
                </div>
              </div>
              {current?.error ? <div className="tl-note err">{t('st.project.error')}：{current.error}</div> : null}
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <Btn size="sm" variant="ghost" disabled={!dirty || busy}
                  onClick={() => { setName(current?.name ?? ''); setRoot(current?.root ?? '') }}>{t('st.discard')}</Btn>
                <Btn size="sm" variant="primary" disabled={!dirty || busy} onClick={() => void save()}>{busy ? t('st.saving') : t('st.project.save')}</Btn>
              </div>
              <div className="sep" />
              <div className="section-title project-list-title"><h3>{t('st.project.existing')}</h3><span className="hint">{t('ov.portfolio.hint')}</span></div>
              <div className="list">
                {data.projects.map(project => (
                  <button key={project.id} type="button" className={`list-row ${project.id === currentId ? 'selected' : ''}`}
                    onClick={() => { if (project.id !== currentId) switchProject ? switchProject(project.id) : (setProject(project.id), window.location.reload()) }}>
                    <span className="grow">
                      <span className="title">{project.name}{project.id === currentId ? ` · ${t('ov.portfolio.current')}` : ''}</span>
                      <span className="sub mono truncate">{project.root}</span>
                    </span>
                    <span className="row" style={{ gap: 6 }}>
                      {project.needsPerson ? <Chip tone="orange">{project.needsPerson}</Chip> : null}
                      {project.problems ? <Chip tone="red">{project.problems}</Chip> : null}
                      {project.error ? <Chip tone="red">{t('st.project.error')}</Chip> : null}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </Card>

      <Card>
        <CardHead title={t('st.project.create')} hint={t('st.project.create.hint')} />
        <div className="card-body stack">
          <div className="grid cols-2">
            <div className="field">
              <label>{t('st.project.name')}</label>
              <input value={newName} placeholder={t('st.project.name.placeholder')} onChange={event => setNewName(event.target.value)} />
            </div>
            <div className="field">
              <label>{t('st.project.root')}</label>
              <input value={newRoot} placeholder={t('st.project.root.placeholder')} onChange={event => setNewRoot(event.target.value)} />
            </div>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Btn size="sm" variant="primary" disabled={!newName.trim() || !newRoot.trim() || creating} onClick={() => void create()}>
              {creating ? t('st.saving') : t('st.project.create.action')}
            </Btn>
          </div>
        </div>
      </Card>
    </div>
  )
}

/* ---------------------------------------------------------------- 保存条 */

function SaveBar({ dirty, note, onSave, onReset, busy }: {
  dirty: boolean; note: string; onSave: () => void; onReset: () => void; busy?: boolean
}) {
  const { t } = useLocale()
  useDirtyDraft(dirty)
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  if (!dirty) return null
  return (
    <div className="savebar">
      <span className="grow">{note}</span>
      <Btn size="sm" onClick={onReset}>{t('st.discard')}</Btn>
      <Btn size="sm" variant="primary" onClick={onSave} disabled={busy}>{busy ? t('st.saving') : t('st.save')}</Btn>
    </div>
  )
}

const useSaver = (block: string, revision: number, notify: (text: string, error?: boolean) => void, reload: () => void, afterSave?: () => void) => {
  const { t } = useLocale()
  const [busy, setBusy] = useState(false)
  const save = async (value: unknown): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const result = await api.saveSettings(block, value, revision)
      notify(t('st.saved', { revision: result.revision, policy: result.policyVersion.slice(0, 8) }))
      reload()
      afterSave?.()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('st.saveFailed'), true)
    } finally {
      setBusy(false)
    }
  }
  return { save, busy }
}

/* ---------------------------------------------------------------- 规则与策略 */

function PolicyForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const { t, pick } = useLocale()
  const domain = useDomain()
  const [value, setValue] = useState(() => structuredClone(data.settings.policy))
  const [sourceId, setSourceId] = useState(data.sources[0]?.id ?? '')
  const revision = data.revision
  const { save, busy } = useSaver('policy', revision, notify, reload)
  const dirty = JSON.stringify(value) !== JSON.stringify(data.settings.policy)
  const part = value.sources[sourceId] ?? { allowed: [], bots: [], admission: {} }

  const setPart = (next: Partial<typeof part>) => {
    setValue(current => ({ ...current, sources: { ...current.sources, [sourceId]: { ...current.sources[sourceId] ?? { allowed: [], bots: [], admission: {} }, ...next } } }))
  }

  return (
    <Card>
      <CardHead title={t('st.group.policy')} hint={t('st.policy.hint')} />
      <div className="card-body stack">
        <div className="section-title"><h3>{t('st.rules')}</h3><span className="hint">{t('st.rules.hint')}</span></div>
        <div className="settings-grid">
          {value.rules.map((rule, index) => (
            <div className="rule" key={rule.id}>
              <div className="head">
                <label className="switch">
                  <input type="checkbox" checked={rule.enabled} aria-label={`${t('st.rule.enabled')} ${rule.name}`} onChange={event => {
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
                  }} aria-label={t('st.rule.name')} />
                <span className="id">{rule.id}</span>
                <span className="spacer" />
                <Btn size="sm" variant="ghost" onClick={() => setValue({ ...value, rules: value.rules.filter(item => item.id !== rule.id) })}>
                  {t('st.delete')}
                </Btn>
              </div>
              <textarea value={rule.instruction} onChange={event => {
                const rules = [...value.rules]
                rules[index] = { ...rule, instruction: event.target.value }
                setValue({ ...value, rules })
              }} aria-label={t('st.rule.instruction')} />
            </div>
          ))}
        </div>
        <div className="row">
          <Btn size="sm" onClick={() => {
            const used = new Set(value.rules.map(rule => rule.id))
            let index = value.rules.length + 1
            while (used.has(`rule-${index}`)) index++
            setValue({
              ...value,
              rules: [...value.rules, { id: `rule-${index}`, name: t('st.rule.new'), enabled: true, instruction: t('st.rule.newInstruction') }],
            })
          }}><Icon name="check" size={12} />{t('st.rule.add')}</Btn>
        </div>

        <div className="sep" />
        <div className="section-title"><h3>{t('st.allow.lists')}</h3><span className="hint">{t('st.allow.lists.hint')}</span></div>
        <div className="row wrap">
          <Segmented
            value={sourceId}
            options={data.sources.map(source => ({ value: source.id, label: pick(source.title) }))}
            onChange={setSourceId}
          />
        </div>
        {!sourceId ? <Empty title={t('st.empty.sources')} /> : (
          <div className="stack">
            <div className="stack tight">
              <div className="section-title"><h3>{t('st.allow.who')}</h3></div>
              {part.allowed.map((entry, index) => (
                <div className="row" key={index} style={{ gap: 6 }}>
                  <input value={entry.id} placeholder={t('st.allow.id')} aria-label={t('st.allow.id')} onChange={event => {
                    const allowed = [...part.allowed]
                    allowed[index] = { ...entry, id: event.target.value }
                    setPart({ allowed })
                  }} />
                  <input value={entry.name ?? ''} placeholder={t('st.allow.name')} aria-label={t('st.allow.name')} onChange={event => {
                    const allowed = [...part.allowed]
                    allowed[index] = { ...entry, name: event.target.value }
                    setPart({ allowed })
                  }} />
                  <Btn size="sm" variant="ghost" onClick={() => setPart({ allowed: part.allowed.filter((_, i) => i !== index) })}>{t('st.delete')}</Btn>
                </div>
              ))}
              <Btn size="sm" onClick={() => setPart({ allowed: [...part.allowed, { id: '', name: '' }] })}>{t('st.allow.add')}</Btn>
              <div className="faint" style={{ fontSize: 11 }}>{t('st.allow.note')}</div>
            </div>
            <div className="stack tight">
              <div className="section-title"><h3>{t('st.table')}</h3></div>
              <table className="admission">
                <thead><tr><th>{t('st.table.scope')}</th><th>{t('st.table.listedUnaddressed')}</th><th>{t('st.table.unlistedAddressed')}</th><th>{t('st.table.unlistedUnaddressed')}</th></tr></thead>
                <tbody>
                  {data.sources.find(source => source.id === sourceId)?.fields.some(field => field.type === 'rows') ? null : null}
                  {rowsOf(data, sourceId).map(row => (
                    <tr key={row}>
                      <td className="mono">{row}</td>
                      {(['listedUnaddressed', 'unlistedAddressed', 'unlistedUnaddressed'] as const).map(cell => (
                        <td key={cell} data-label={t(`st.table.${cell}` as const)}>
                          <select
                            value={part.admission?.[row]?.[cell] ?? (cell === 'listedUnaddressed' ? 'inferred' : 'ignore')}
                            onChange={event => setPart({
                              admission: { ...part.admission, [row]: { ...part.admission?.[row], [cell]: event.target.value } },
                            })}
                            aria-label={`${row} ${cell}`}
                          >
                            {(cell === 'unlistedAddressed' ? ['explicit', 'inferred', 'ignore'] : ['inferred', 'ignore']).map(option => (
                              <option key={option} value={option}>{domain.admissionLabel[option] ?? option}</option>
                            ))}
                          </select>
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!rowsOf(data, sourceId).length ? <tr><td colSpan={4} className="faint">{t('st.table.empty')}</td></tr> : null}
                </tbody>
              </table>
              <div className="faint" style={{ fontSize: 11 }}>
                {t('st.table.note')}
              </div>
            </div>
          </div>
        )}

        <div className="section-title"><h3>{t('st.bots')}</h3><span className="hint">{t('st.bots.hint')}</span></div>
        <div className="stack tight">
          {(part.bots ?? []).map((entry, index) => (
            <div className="row" key={index} style={{ gap: 6 }}>
              <input value={entry.id} placeholder={t('st.bots.id')} aria-label={t('st.bots.id')} onChange={event => {
                const bots = [...part.bots ?? []]
                bots[index] = { ...entry, id: event.target.value }
                setPart({ bots })
              }} />
              <input value={entry.name ?? ''} placeholder={t('st.bots.name')} aria-label={t('st.bots.name')} onChange={event => {
                const bots = [...part.bots ?? []]
                bots[index] = { ...entry, name: event.target.value }
                setPart({ bots })
              }} />
              <Btn size="sm" variant="ghost" onClick={() => setPart({ bots: (part.bots ?? []).filter((_, i) => i !== index) })}>{t('st.delete')}</Btn>
            </div>
          ))}
          <Btn size="sm" onClick={() => setPart({ bots: [...part.bots ?? [], { id: '', name: '' }] })}>{t('st.bots.add')}</Btn>
        </div>
      </div>
      <SaveBar dirty={dirty} note={t('st.save.policy.note')} busy={busy}
        onReset={() => setValue(structuredClone(data.settings.policy))} onSave={() => void save(value)} />
    </Card>
  )
}

/** The three admission values, in the panel's language; the stored value stays the code the Policy reads. */

const rowsOf = (data: SettingsView, sourceId: string): string[] => {
  const source = data.sources.find(item => item.id === sourceId)
  if (source?.scopes.length) return source.scopes.map(scope => scope.id)
  const rooms = (source?.config?.rooms ?? source?.config?.threads) as { id: string }[] | undefined
  return Array.isArray(rooms) ? rooms.map(room => room.id) : []
}

/* ---------------------------------------------------------------- 评估 */

function EvalForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const { t } = useLocale()
  const [value, setValue] = useState(() => structuredClone(data.settings.eval))
  const { save, busy } = useSaver('eval', data.revision, notify, reload)
  const dirty = JSON.stringify(value) !== JSON.stringify(data.settings.eval)
  return (
    <Card>
      <CardHead title={t('st.group.eval')} hint={t('st.eval.hint')} />
      <div className="card-body stack">
        <div className="field">
          <label>{t('st.eval.mode')}</label>
          <Segmented
            value={value.mode}
            options={[
              { value: 'off', label: t('st.eval.off') },
              { value: 'observe', label: t('st.eval.observe') },
              { value: 'auto', label: t('st.eval.auto') },
            ]}
            onChange={mode => setValue({ ...value, mode })}
          />
          <div className="hint">
            {value.mode === 'off' && t('st.eval.off.note')}
            {value.mode === 'observe' && t('st.eval.observe.note')}
            {value.mode === 'auto' && t('st.eval.auto.note')}
          </div>
        </div>
        <div className="field" style={{ maxWidth: 260 }}>
          <label>{t('st.eval.timeout')}</label>
          <input type="number" min={10} max={3600} value={value.timeoutSeconds}
            onChange={event => setValue({ ...value, timeoutSeconds: Number(event.target.value) })} />
          <div className="hint">{t('st.eval.timeout.hint')}</div>
        </div>
        <div className="tl-note">
          {t('st.eval.explicit')}
        </div>
      </div>
      <SaveBar dirty={dirty} note={t('st.save.eval.note')} busy={busy}
        onReset={() => setValue(structuredClone(data.settings.eval))} onSave={() => void save(value)} />
    </Card>
  )
}

/* ---------------------------------------------------------------- 执行 */

function ExecutorForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const { t } = useLocale()
  const [value, setValue] = useState(() => structuredClone(data.settings.executor))
  const { save, busy } = useSaver('executor', data.revision, notify, reload)
  const dirty = JSON.stringify(value) !== JSON.stringify(data.settings.executor)
  return (
    <Card>
      <CardHead title={t('st.group.executor')} hint={t('st.ex.hint')} />
      <div className="card-body stack">
        <div className="grid cols-2">
          <div className="field">
            <label>{t('st.ex.slots')}</label>
            <input type="number" min={1} max={10} value={value.maxWorkers}
              onChange={event => setValue({ ...value, maxWorkers: Number(event.target.value) })} />
            <div className="hint">{t('st.ex.slots.hint')}</div>
          </div>
          <div className="field">
            <label>{t('st.ex.dir')}</label>
            <input value={value.directory} placeholder={t('st.ex.dir.placeholder')}
              onChange={event => setValue({ ...value, directory: event.target.value })} />
            <div className="hint">{t('st.ex.dir.hint')}</div>
          </div>
        </div>
        <div className="field">
          <label>{t('st.ex.prepare')}</label>
          <input value={value.prepare} placeholder={t('st.ex.prepare.placeholder')}
            onChange={event => setValue({ ...value, prepare: event.target.value })} />
          <div className="hint">{t('st.ex.prepare.hint')}</div>
        </div>
        <div className="field">
          <label>{t('st.ex.worker')}</label>
          <textarea value={value.workerCommand} placeholder={t('st.ex.worker.placeholder')}
            onChange={event => setValue({ ...value, workerCommand: event.target.value })} />
          <div className="hint">
            {t('st.ex.env')}<span className="mono">DSH_SUPERAGENT_TICKET</span>{t('st.ex.envSep')}<span className="mono">DSH_SUPERAGENT_DIR</span>{t('st.ex.envSep')}<span className="mono">INPUT</span>{t('st.ex.envNote')}
          </div>
        </div>
        <div className="tl-note">
          {t('st.ex.builtin')}
          
        </div>
      </div>
      <SaveBar dirty={dirty} note={t('st.save.ex.note')} busy={busy}
        onReset={() => setValue(structuredClone(data.settings.executor))} onSave={() => void save(value)} />
    </Card>
  )
}

/* ---------------------------------------------------------------- 来源 */

function SourcesForm({ data, notify, reload, focus }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void; focus?: string }) {
  const { t, pick } = useLocale()
  const [sourceId, setSourceId] = useState(focus && data.sources.some(item => item.id === focus) ? focus : data.sources[0]?.id ?? '')
  const source = data.sources.find(item => item.id === sourceId)
  const stored = source ? { enabled: source.enabled, config: source.config } : undefined
  const [enabled, setEnabled] = useState(stored?.enabled ?? true)
  const [config, setConfig] = useState<Record<string, unknown>>(() => ({ ...(stored?.config ?? {}) }))
  const [syncRevision, setSyncRevision] = useState<number>()

  useEffect(() => {
    setEnabled(stored?.enabled ?? true)
    setConfig({ ...(stored?.config ?? {}) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceId])
  useEffect(() => { if (focus && data.sources.some(source => source.id === focus)) setSourceId(focus) }, [focus])

  const revision = data.revision
  const { save, busy } = useSaver(`source:${sourceId}`, revision, notify, reload, () => setSyncRevision(revision + 1))
  useEffect(() => {
    if (syncRevision === undefined || data.revision < syncRevision) return
    setEnabled(stored?.enabled ?? true)
    setConfig({ ...(stored?.config ?? {}) })
    setSyncRevision(undefined)
  }, [data.revision, syncRevision, stored])
  const dirty = !!source && (JSON.stringify(config) !== JSON.stringify(stored?.config ?? {}) || enabled !== (stored?.enabled ?? true))
  const block = useMemo(() => ({ enabled, config }), [enabled, config])

  return (
    <Card>
      <CardHead title={t('st.group.sources')} hint={t('st.src.hint')} />
      <div className="card-body stack">
        <Segmented value={sourceId} options={data.sources.map(item => ({ value: item.id, label: `${pick(item.title)} · ${item.id}` }))} onChange={setSourceId} />
        {!source ? <Empty title={t('st.empty.sources')} /> : (
          <>
            <div className="row spread">
              <div>
                <div style={{ fontWeight: 500 }}>{pick(source.title)} <span className="mono faint">{source.kind}</span></div>
                <div className="muted" style={{ fontSize: 12 }}>{t('st.src.note')}</div>
              </div>
              <label className="switch">
                <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
                <span className="track" />
                <span>{enabled ? t('st.src.enabled') : t('st.src.disabled')}</span>
              </label>
            </div>
            {source.problem ? <div className="tl-note err">{source.problem}</div> : null}
            <div className="settings-grid">
              {source.fields.map(field => (
                <FieldEditor key={field.key} field={field} value={config[field.key]} secret={source.secrets[field.key]}
                  onChange={next => setConfig(current => ({ ...current, [field.key]: next }))} />
              ))}
            </div>
          </>
        )}
      </div>
      <SaveBar dirty={dirty} note={t('st.src.saveNote', { id: sourceId })} busy={busy}
        onReset={() => { setEnabled(stored?.enabled ?? true); setConfig({ ...(stored?.config ?? {}) }) }}
        onSave={() => void save(block)} />
    </Card>
  )
}

const asLocalized = (value: unknown): { zh: string; en: string } | string | undefined =>
  typeof value === 'string' ? value : (value && typeof value === 'object' ? value as { zh: string; en: string } : undefined)

function FieldEditor({ field, value, onChange, secret }: {
  field: FieldSpec; value: unknown; onChange: (next: unknown) => void; secret?: SecretView
}) {
  const { t, pick } = useLocale()
  const label = pick(asLocalized(field.label))
  const hint = pick(asLocalized(field.hint))
  if (field.secret) {
    return (
      <div className="field">
        <label>{label}</label>
        <input type="password" value={typeof value === 'string' ? value : ''} autoComplete="off"
          placeholder={value === null ? t('src.secret.willClear')
            : secret?.has ? t('src.secret.saved', { hint: secret.hint }) : t('src.secret.empty')}
          onChange={event => onChange(event.target.value)} />
        <div className="row" style={{ gap: 6 }}>
          <Btn size="sm" variant="ghost" disabled={!secret?.has || value === null}
            onClick={() => onChange(null)}>{t('src.secret.clear')}</Btn>
          {hint ? <span className="hint">{hint}</span> : null}
        </div>
      </div>
    )
  }
  if (field.type === 'switch') {
    return (
      <div className="field">
        <label>{label}</label>
        <label className="switch">
          <input type="checkbox" checked={!!value} onChange={event => onChange(event.target.checked)} />
          <span className="track" />
          <span className="muted" style={{ fontSize: 11.5 }}>{value ? t('st.src.on') : t('st.src.off')}</span>
        </label>
        {hint ? <div className="hint">{hint}</div> : null}
      </div>
    )
  }
  if (field.type === 'rows') {
    const columns = field.rows ?? []
    // A map of switches, such as GitHub's four entry points, is edited as toggles rather than as rows to add or remove.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const map = value as Record<string, unknown>
      return (
        <div className="field">
          <label>{label}</label>
          <div className="stack tight">
            {columns.map(column => (
              <label className="switch" key={column.key}>
                <input type="checkbox" checked={!!map[column.key]} onChange={event => onChange({ ...map, [column.key]: event.target.checked })} />
                <span className="track" />
                <span style={{ fontSize: 11.5 }}>{pick(asLocalized(column.label))}</span>
              </label>
            ))}
          </div>
          {hint ? <div className="hint">{hint}</div> : null}
        </div>
      )
    }
    const rows = Array.isArray(value) ? value as Record<string, unknown>[] : []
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
                  <span className="track" /><span style={{ fontSize: 11.5 }}>{pick(asLocalized(column.label))}</span>
                </label>
              ) : (
                <label className="row-field" key={column.key}>
                  <span>{pick(asLocalized(column.label))}</span>
                  <input value={String(row[column.key] ?? '')} placeholder={column.placeholder ?? pick(asLocalized(column.label))}
                    aria-label={pick(asLocalized(column.label))}
                    onChange={event => {
                      const next = [...rows]
                      next[index] = { ...row, [column.key]: event.target.value }
                      onChange(next)
                    }} />
                </label>
              ))}
              <Btn size="sm" variant="ghost" onClick={() => onChange(rows.filter((_, i) => i !== index))}>{t('st.delete')}</Btn>
            </div>
          ))}
          <Btn size="sm" onClick={() => onChange([...rows, Object.fromEntries(columns.map(column => [column.key, column.type === 'switch' ? true : '']))])}>
            {t('st.rows.add')}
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

/* ---------------------------------------------------------------- AI 接口 */

interface EndpointDraft { baseUrl: string; model: string; apiKey: string | null }

/** A stored endpoint as a form value. The key never arrives, so the draft starts empty and empty means "keep it". */
const draftOf = (view: LlmEndpointView): EndpointDraft => ({ baseUrl: view.baseUrl, model: view.model, apiKey: '' })

function LlmForm({ data, notify, reload }: { data: SettingsView; notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const { t } = useLocale()
  const stored = { judge: draftOf(data.settings.llm.judge), worker: draftOf(data.settings.llm.worker) }
  const [value, setValue] = useState(stored)
  const [syncRevision, setSyncRevision] = useState<number>()
  const [testing, setTesting] = useState<'judge' | 'worker' | undefined>()
  const { save, busy } = useSaver('llm', data.revision, notify, reload, () => setSyncRevision(data.revision + 1))
  const dirty = JSON.stringify(value) !== JSON.stringify(stored)
  useEffect(() => {
    if (syncRevision === undefined || data.revision < syncRevision) return
    setValue({ judge: draftOf(data.settings.llm.judge), worker: draftOf(data.settings.llm.worker) })
    setSyncRevision(undefined)
  }, [data.revision, syncRevision, data.settings.llm])

  const patch = (name: 'judge' | 'worker', part: Partial<EndpointDraft>): void => {
    setValue(current => name === 'judge'
      ? { ...current, judge: { ...current.judge, ...part } }
      : { ...current, worker: { ...current.worker, ...part } })
  }

  const test = async (name: 'judge' | 'worker'): Promise<void> => {
    setTesting(name)
    try {
      const result = await api.testLlm(name)
      notify(result.ok
        ? t('llm.test.ok', { model: result.model, ms: result.latencyMs ?? 0 })
        : t('llm.test.fail', { error: result.error ?? 'unknown' }), !result.ok)
    } catch (error) {
      notify(t('llm.test.fail', { error: error instanceof Error ? error.message : 'unknown' }), true)
    } finally { setTesting(undefined) }
  }

  const fields = (name: 'judge' | 'worker', label: MessageKey, hint: MessageKey, view: LlmEndpointView) => (
    <div className="stack" style={{ gap: 10 }}>
      <div className="section-title"><h3>{t(label)}</h3><span className="hint">{t(hint)}</span></div>
      <div className="field" style={{ maxWidth: 460 }}>
        <label htmlFor={`llm-${name}-url`}>{t('llm.baseUrl')}</label>
        <input id={`llm-${name}-url`} value={value[name].baseUrl} placeholder="https://api.deepseek.com/v1"
          onChange={event => patch(name, { baseUrl: event.target.value })} />
        <div className="hint">{t('llm.baseUrl.hint')}</div>
      </div>
      <div className="field" style={{ maxWidth: 260 }}>
        <label htmlFor={`llm-${name}-model`}>{t('llm.model')}</label>
        <input id={`llm-${name}-model`} value={value[name].model} placeholder="deepseek-chat"
          onChange={event => patch(name, { model: event.target.value })} />
        <div className="hint">{t('llm.model.hint')}</div>
      </div>
      <div className="field" style={{ maxWidth: 460 }}>
        <label htmlFor={`llm-${name}-key`}>{t('llm.key')}</label>
        <input id={`llm-${name}-key`} type="password" value={value[name].apiKey ?? ''} autoComplete="off"
          placeholder={value[name].apiKey === null ? t('llm.key.willClear')
            : view.hasKey ? t('llm.key.saved', { hint: view.keyHint }) : t('llm.key.empty')}
          onChange={event => patch(name, { apiKey: event.target.value })} />
        <div className="row" style={{ gap: 6 }}>
          <Btn size="sm" variant="ghost" disabled={!view.hasKey || value[name].apiKey === null}
            onClick={() => patch(name, { apiKey: null })}>{t('llm.key.clear')}</Btn>
          <span className="hint">{t('llm.needsModel')}</span>
        </div>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <Btn size="sm" variant="ghost" disabled={testing !== undefined} onClick={() => void test(name)}>
          {testing === name ? t('llm.test.busy') : t('llm.test')}
        </Btn>
        <span className="hint">{t('llm.test.hint')}</span>
      </div>
    </div>
  )

  return (
    <Card>
      <CardHead title={t('st.group.llm')} hint={t('st.group.llm.hint')} />
      <div className="card-body stack">
        <div className="tl-note">{t('llm.status', { name: data.judge.name, detail: data.judge.detail })}</div>
        {fields('judge', 'llm.judge', 'llm.judge.hint', data.settings.llm.judge)}
        <div className="sep" />
        {fields('worker', 'llm.worker', 'llm.worker.hint', data.settings.llm.worker)}
        <div className="hint">{t('llm.workerNote')}</div>
        <div className="tl-note warn">{t('llm.fallback')}</div>
      </div>
      <SaveBar dirty={dirty} note={t('st.save.llm.note')} busy={busy}
        onReset={() => setValue(stored)} onSave={() => void save(value)} />
    </Card>
  )
}

/** A byte count a person can read at a glance; the exact path is still available below it. */
const bytesLabel = (value: number): string => value >= 1024 * 1024
  ? `${(value / 1024 / 1024).toFixed(1)} MB`
  : `${Math.max(0, Math.round(value / 1024))} KB`

function HealthPanel({ state, go, storage }: {
  state: PageProps['state']; go: PageProps['go']; storage: SettingsView['storage']
}) {
  const { t } = useLocale()
  const health = useQuery(() => api.health(), [], 4_000)
  const rows = health.data ?? []
  return (
    <>
    <Card>
      <CardHead title={t('st.group.health')} hint={t('st.group.health.hint')} right={
        <Btn size="sm" variant="ghost" onClick={health.reload}>{t('st.health.refresh')}</Btn>
      } />
      <div className="card-body stack">
        <div className="grid cols-2">
          <div className="tl-note">
            <div className="row spread"><span>{t('st.health.pending')}</span><b className="num">{state?.pendingEffects ?? 0}</b></div>
            <div className="faint" style={{ fontSize: 11 }}>{t('st.health.pending.hint')}</div>
          </div>
          <div className={`tl-note ${state?.problems ? 'err' : ''}`}>
            <div className="row spread"><span>{t('st.health.state')}</span>
              <b>{state?.problems ? t('st.health.problem') : t('st.health.ok')}</b></div>
            <div className="faint" style={{ fontSize: 11 }}>{state?.problems ? `${state.problems} ×` : t('status.okHint')}</div>
          </div>
        </div>
        {health.error ? <LoadError message={health.error} onRetry={health.reload} /> : !rows.length ? <Empty title={t('st.health.empty')} /> : (
          <div className="scroll-x">
            <table className="rows responsive">
              <thead><tr><th>{t('st.health.part')}</th><th>{t('st.health.owner')}</th><th>{t('st.health.state')}</th><th>{t('st.health.failures')}</th><th>{t('st.health.message')}</th><th className="right">{t('st.health.at')}</th></tr></thead>
              <tbody>
                {rows.map(row => {
                  const source = row.id.startsWith('source:') ? row.id.slice('source:'.length)
                    : row.id.startsWith('sync:') ? row.id.slice('sync:'.length) : undefined
                  return (
                  <tr key={row.id}>
                    <td data-label={t('st.health.part')} className="mono">
                      {source ? <button className="chip line" style={{ border: 0, cursor: 'pointer' }} onClick={() => go('source', source)}>{row.id}</button> : row.id}
                    </td>
                    <td data-label={t('st.health.owner')} className="secondary">{row.owner}</td>
                    <td data-label={t('st.health.state')}><Chip tone={row.state === 'error' ? 'red' : 'teal'}>{row.state === 'error' ? t('st.health.problem') : t('st.health.ok')}</Chip></td>
                    <td data-label={t('st.health.failures')} className="num">{row.failures}</td>
                    <td data-label={t('st.health.message')} className="secondary">{row.message ?? '—'}</td>
                    <td data-label={t('st.health.at')} className="right faint nowrap">{row.at ? fullTime(row.at) : '—'}</td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
    <Card>
      <CardHead title={t('st.storage.title')} hint={t('st.storage.hint')} />
      <div className="card-body stack">
        <div className="stat-row">
          <div><div className="faint" style={{ fontSize: 10.5 }}>{t('st.storage.db')}</div><div className="num" style={{ fontSize: 20, fontWeight: 600 }}>{bytesLabel(storage.bytes)}</div></div>
          <div><div className="faint" style={{ fontSize: 10.5 }}>{t('st.storage.wal')}</div><div className="num" style={{ fontSize: 20, fontWeight: 600 }}>{bytesLabel(storage.walBytes)}</div></div>
          <div><div className="faint" style={{ fontSize: 10.5 }}>{t('st.storage.shm')}</div><div className="num" style={{ fontSize: 20, fontWeight: 600 }}>{bytesLabel(storage.shmBytes)}</div></div>
        </div>
        <div className="grid cols-3">
          {([
            ['triggers', 'st.storage.triggers'], ['threads', 'st.storage.threads'], ['tickets', 'st.storage.tickets'],
            ['decisions', 'st.storage.decisions'], ['events', 'st.storage.events'], ['receipts', 'st.storage.receipts'],
          ] as const).map(([key, label]) => (
            <div key={key} className="row spread" style={{ fontSize: 11.5 }}>
              <span className="muted">{t(label)}</span><b className="num">{storage.counts[key]}</b>
            </div>
          ))}
        </div>
        <div className="faint mono truncate" style={{ fontSize: 10.5 }} title={storage.file}>{storage.file}</div>
      </div>
    </Card>
    </>
  )
}

function History({ notify, reload }: { notify: (text: string, error?: boolean) => void; reload: () => void }) {
  const { t } = useLocale()
  const history = useQuery(() => api.history(), [], 0)
  const [days, setDays] = useState('30')
  const [confirmPrune, setConfirmPrune] = useState(false)
  const [pruning, setPruning] = useState(false)
  const prune = async () => {
    setConfirmPrune(false)
    setPruning(true)
    try {
      const result = await api.pruneReceipts(Number(days))
      notify(t('st.prune.done', { count: result.deleted }))
      history.reload()
      reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('st.prune.failed'), true)
    } finally {
      setPruning(false)
    }
  }
  return (
    <>
    <Card>
      <CardHead title={t('st.group.history')} hint={t('st.history.hint')} />
      <div className="card-body row wrap spread">
        <div>
          <div style={{ fontWeight: 500 }}>{t('st.backup.title')}</div>
          <div className="muted" style={{ fontSize: 11.5, maxWidth: 520 }}>{t('st.backup.hint')}</div>
        </div>
        <span className="row wrap" style={{ gap: 6 }}>
          <a className="btn sm" href={api.projectUrl('/api/backup')} download>{t('st.backup.download')}</a>
          <a className="btn sm" href={api.projectUrl('/api/backup?full=1')} download>{t('st.backup.full')}</a>
        </span>
      </div>
      <div className="card-body" style={{ paddingTop: 0, borderTop: 0 }}>
        <span className="faint" style={{ fontSize: 11 }}>{t('st.backup.fullHint')}</span>
      </div>
      <div className="card-body row wrap spread" style={{ borderTop: '1px solid var(--line)' }}>
        <div>
          <div style={{ fontWeight: 500 }}>{t('st.prune.title')}</div>
          <div className="muted" style={{ fontSize: 11.5, maxWidth: 520 }}>{t('st.prune.hint')}</div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <input type="number" min={1} max={3650} value={days} onChange={event => setDays(event.target.value)}
            aria-label={t('st.prune.days')} style={{ width: 76 }} />
          <Btn size="sm" variant="danger" disabled={pruning} onClick={() => setConfirmPrune(true)}>{t('st.prune.action')}</Btn>
        </div>
      </div>
      <div className="card-body" style={{ borderTop: '1px solid var(--line)' }}>
        {!history.data?.length ? <Empty title={t('st.history.empty')} /> : (
          <div className="history">
            {history.data.map(row => (
              <div className="h" key={row.revision}>
                <span className="mono faint" style={{ width: 44 }}>#{row.revision}</span>
                <Chip tone="line">{row.origin}</Chip>
                <span style={{ flex: 1 }}>{row.summary}</span>
                <span className="faint" title={fullTime(row.at)}>{ago(row.at, t)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
    <Confirm
      open={confirmPrune}
      danger
      title={t('st.prune.confirm.title')}
      body={t('st.prune.confirm.body', { days })}
      confirmLabel={t('st.prune.confirm')}
      onCancel={() => setConfirmPrune(false)}
      onConfirm={() => void prune()}
    />
    </>
  )
}

