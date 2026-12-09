/**
 * 设置：九个分组，各自独立保存。
 *
 * 左侧是分组导航，右侧只放当前分组；每个分组独立留版本，所以两个人同时改不同分组不会互相覆盖。保存条只在有改动
 * 时出现，并说明会影响到什么。
 */
import { useEffect, useMemo, useState } from 'react'
import { activeProject, api, setProject, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { useLocale } from '../locale.tsx'
import { useDirtyDraft } from '../dirty.ts'
import { ago, Btn, Card, CardHead, Confirm, Empty, Icon, LoadError, Segmented, copyText, fullTime, useDomain } from '../ui.tsx'
import type { FieldSpec, LlmEndpointView, SecretView, SettingsView } from '../types.ts'
import type { MessageKey } from '../locales/zh.ts'

type Group = 'project' | 'router' | 'policy' | 'eval' | 'executor' | 'sources' | 'llm' | 'history' | 'health'

/** The sections, in the order a person sets the system up: what may be done, how it is judged, and by which model. */
const GROUPS: { value: Group; label: MessageKey; hint: MessageKey; icon: string }[] = [
  { value: 'policy', label: 'st.group.policy', hint: 'st.group.policy.hint', icon: 'eval' },
  { value: 'eval', label: 'st.group.eval', hint: 'st.group.eval.hint', icon: 'trigger' },
  { value: 'executor', label: 'st.group.executor', hint: 'st.group.executor.hint', icon: 'execution' },
  { value: 'llm', label: 'st.group.llm', hint: 'st.group.llm.hint', icon: 'globe' },
  { value: 'sources', label: 'st.group.sources', hint: 'st.group.sources.hint', icon: 'source' },
  { value: 'project', label: 'st.group.project', hint: 'st.group.project.hint', icon: 'overview' },
  { value: 'router', label: 'st.group.router', hint: 'st.group.router.hint', icon: 'conversations' },
  { value: 'history', label: 'st.group.history', hint: 'st.group.history.hint', icon: 'file' },
  { value: 'health', label: 'st.group.health', hint: 'st.group.health.hint', icon: 'shield' },
]

export function SettingsPage({ notify, state, param, go, switchProject }: PageProps) {
  const { t } = useLocale()
  const sourceFocus = param?.startsWith('sources:') ? param.slice('sources:'.length) : undefined
  const groupOf = (value: string | undefined): Group | undefined => value === 'sources' || sourceFocus ? 'sources'
    : GROUPS.find(item => item.value === value)?.value
  const [group, setGroup] = useState<Group>(() => groupOf(param) ?? 'policy')
  const reveal = (): void => {
    if (!window.matchMedia('(max-width: 1080px)').matches) return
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
  const current = GROUPS.find(item => item.value === group)!

  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label={t('st.groups')}>
        {GROUPS.map((item, index) => (
          <div key={item.value} style={{ display: 'contents' }}>
            {index === 7 ? <div className="sep" /> : null}
            <button type="button" aria-current={group === item.value ? 'true' : undefined} onClick={() => choose(item.value)}>
              <Icon name={item.icon} size={15} />{t(item.label)}
            </button>
          </div>
        ))}
        <div className="sep" />
        <button type="button" onClick={() => go('overview')}><Icon name="arrow" size={15} />{t('st.backOverview')}</button>
      </nav>

      <div>
        <div className="s-head">
          <h2>{t(current.label)}</h2>
          <p>{t(current.hint)}{data ? ` · ${t('st.revision', { revision: data.revision })}` : ''}</p>
        </div>
        <div className="settings-panel" id="settings-panel">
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
    </div>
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
  const tone = (result: string): 'teal' | 'red' | 'amber' | 'neutral' =>
    result === 'stored' ? 'teal' : result === 'error' ? 'red' : result === 'duplicate' ? 'amber' : 'neutral'
  const counters = data?.counters ?? { received: 0, stored: 0, duplicate: 0, filtered: 0, ignored: 0, errors: 0 }

  return (
    <>
      <Card>
        <CardHead title={t('rt.endpoints')} hint={t('rt.hint')}
          right={<div className="row" style={{ gap: 6 }}><Btn size="sm" variant="ghost" onClick={() => go('settings', 'sources')}>{t('nav.source')}</Btn><Btn size="sm" variant="ghost" onClick={router.reload}>{t('rt.refresh')}</Btn></div>} />
        <div className="card-body stack">
          <div className="router-endpoint">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="eyebrow" style={{ marginBottom: 4 }}>{t('rt.github')}</div>
              <code className="mono truncate" title={github}>{github}</code>
            </div>
            <Btn size="sm" onClick={() => void copy(github)}>{t('rt.copy')}</Btn>
          </div>
          <div className="router-endpoint">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="eyebrow" style={{ marginBottom: 4 }}>{t('rt.hook')}</div>
              <code className="mono truncate" title={hook}>{hook}</code>
            </div>
            <Btn size="sm" onClick={() => void copy(hook)}>{t('rt.copy')}</Btn>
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
                <span className="k">{text}</span><b className="v">{counters[key]}</b>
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
                    <td data-label={t('rt.column.project')}><div className="row-title">{route.projectName}</div><div className="row-sub">{route.projectId}</div></td>
                    <td data-label={t('rt.column.source')}><div className="mono">{route.kind}</div>{route.sourceId !== route.kind ? <div className="row-sub">{route.sourceId}</div> : null}</td>
                    <td data-label={t('rt.column.identifier')} className="mono">{route.identifier}</td>
                    <td data-label={t('rt.column.enabled')}>
                      <span className={`tag-mini ${route.enabled ? 'teal' : ''}`}>{route.enabled ? t('rt.enabled') : t('rt.disabled')}</span>
                    </td>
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
                    <td data-label={t('rt.column.result')}><span className={`tag-mini ${tone(event.result) === 'neutral' ? '' : tone(event.result)}`}>{label(event.result)}</span></td>
                    <td data-label={t('rt.column.detail')} className="muted">
                      {event.error ? <span className="err">{event.error}</span> : event.identifier ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </>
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
    <>
      <Card>
        <CardHead title={t('st.project.current')} hint={t('st.project.saveNote')} />
        <div className="card-body stack">
          {!data ? (projects.error ? <LoadError message={projects.error} onRetry={projects.reload} /> : <div className="loading">{t('st.loading')}</div>) : null}
          {data ? (
            <>
              <div className="row spread wrap">
                <div>
                  <div style={{ fontWeight: 600 }}>{current?.name ?? t('st.project.empty')}</div>
                  <div className="row-sub">{current?.id}</div>
                </div>
                <span className="faint mono truncate" style={{ maxWidth: 360, fontSize: 11 }} title={current?.root}>{current?.root}</span>
              </div>
              <div className="grid-form">
                <div className="field">
                  <label htmlFor="project-name">{t('st.project.name')}</label>
                  <input id="project-name" value={name} placeholder={t('st.project.name.placeholder')} onChange={event => setName(event.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="project-root">{t('st.project.root')}</label>
                  <input id="project-root" value={root} placeholder={t('st.project.root.placeholder')} onChange={event => setRoot(event.target.value)} />
                  <div className="hint">{t('st.project.root.hint')}</div>
                </div>
              </div>
              {current?.error ? <div className="tl-note err">{t('st.project.error')}：{current.error}</div> : null}
              <SaveBar dirty={dirty} note={t('st.project.saveNote')} busy={busy}
                onReset={() => { setName(current?.name ?? ''); setRoot(current?.root ?? '') }} onSave={() => void save()} />
            </>
          ) : null}
        </div>
      </Card>

      <Card>
        <CardHead title={t('st.project.existing')} hint={t('ov.portfolio.hint')} />
        <div className="card-body tight">
          <div className="conv-rooms">
            {data?.projects.map(project => (
              <button key={project.id} type="button" className="conv-room" aria-current={project.id === currentId ? 'true' : undefined}
                onClick={() => { if (project.id !== currentId) switchProject ? switchProject(project.id) : (setProject(project.id), window.location.reload()) }}>
                <span className="r-mark" aria-hidden="true" />
                <span className="r-text">
                  <span className="r-name">{project.name}{project.id === currentId ? ` · ${t('ov.portfolio.current')}` : ''}</span>
                  <span className="r-sub mono">{project.root}</span>
                </span>
                <span className="row" style={{ gap: 5 }}>
                  {project.needsPerson ? <span className="tag-mini signal">{project.needsPerson}</span> : null}
                  {project.problems ? <span className="tag-mini">{project.problems}</span> : null}
                  {project.error ? <span className="tag-mini signal">{t('st.project.error')}</span> : null}
                </span>
              </button>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <CardHead title={t('st.project.create')} hint={t('st.project.create.hint')} />
        <div className="card-body stack">
          <div className="grid-form">
            <div className="field">
              <label htmlFor="new-project-name">{t('st.project.name')}</label>
              <input id="new-project-name" value={newName} placeholder={t('st.project.name.placeholder')} onChange={event => setNewName(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="new-project-root">{t('st.project.root')}</label>
              <input id="new-project-root" value={newRoot} placeholder={t('st.project.root.placeholder')} onChange={event => setNewRoot(event.target.value)} />
            </div>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Btn size="sm" variant="primary" disabled={!newName.trim() || !newRoot.trim() || creating} onClick={() => void create()}>
              {creating ? t('st.saving') : t('st.project.create.action')}
            </Btn>
          </div>
        </div>
      </Card>
    </>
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
      <span className="mini-dot amber" aria-hidden="true" />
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
    <>
      <p className="muted" style={{ fontSize: 12, margin: 0 }}>{t('st.policy.hint')}</p>

      <div className="settings-block">
        <div className="section-label">{t('st.rules')}</div>
        {value.rules.map((rule, index) => (
          <div className="rule-card" key={rule.id}>
            <div className="r-head">
              <label className="switch">
                <input type="checkbox" checked={rule.enabled} aria-label={`${t('st.rule.enabled')} ${rule.name}`} onChange={event => {
                  const rules = [...value.rules]
                  rules[index] = { ...rule, enabled: event.target.checked }
                  setValue({ ...value, rules })
                }} />
                <span className="track" />
              </label>
              <input className="rule-name" value={rule.name} aria-label={t('st.rule.name')} onChange={event => {
                const rules = [...value.rules]
                rules[index] = { ...rule, name: event.target.value }
                setValue({ ...value, rules })
              }} />
              <span className="rid">{rule.id}</span>
              <Btn size="sm" variant="quiet" onClick={() => setValue({ ...value, rules: value.rules.filter(item => item.id !== rule.id) })}>
                {t('st.delete')}
              </Btn>
            </div>
            <textarea value={rule.instruction} aria-label={t('st.rule.instruction')} onChange={event => {
              const rules = [...value.rules]
              rules[index] = { ...rule, instruction: event.target.value }
              setValue({ ...value, rules })
            }} />
          </div>
        ))}
        <Btn size="sm" className="rule-add" onClick={() => {
          const used = new Set(value.rules.map(rule => rule.id))
          let index = value.rules.length + 1
          while (used.has(`rule-${index}`)) index++
          setValue({
            ...value,
            rules: [...value.rules, { id: `rule-${index}`, name: t('st.rule.new'), enabled: true, instruction: t('st.rule.newInstruction') }],
          })
        }}><Icon name="check" size={12} />{t('st.rule.add')}</Btn>
      </div>

      <div className="settings-block">
        <div className="section-label">{t('st.allow.lists')}</div>
        <p className="muted" style={{ fontSize: 11.5, margin: '0 0 10px' }}>{t('st.allow.lists.hint')}</p>
        <div className="row wrap" style={{ marginBottom: 12 }}>
          <Segmented value={sourceId} options={data.sources.map(source => ({ value: source.id, label: pick(source.title) }))} onChange={setSourceId} />
        </div>
        {!sourceId ? <Empty title={t('st.empty.sources')} /> : (
          <>
            <div className="section-label">{t('st.allow.who')}</div>
            <div className="stack tight" style={{ marginBottom: 18 }}>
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

            <div className="section-label">{t('st.table')}</div>
            <table className="admission">
              <thead><tr><th>{t('st.table.scope')}</th><th>{t('st.table.listedUnaddressed')}</th><th>{t('st.table.unlistedAddressed')}</th><th>{t('st.table.unlistedUnaddressed')}</th></tr></thead>
              <tbody>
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
            <div className="faint" style={{ fontSize: 11, margin: '8px 0 18px' }}>{t('st.table.note')}</div>

            <div className="section-label">{t('st.bots')}</div>
            <p className="muted" style={{ fontSize: 11.5, margin: '0 0 10px' }}>{t('st.bots.hint')}</p>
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
          </>
        )}
      </div>

      <SaveBar dirty={dirty} note={t('st.save.policy.note')} busy={busy}
        onReset={() => setValue(structuredClone(data.settings.policy))} onSave={() => void save(value)} />
    </>
  )
}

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
      <div className="card-body stack">
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>{t('st.eval.hint')}</p>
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
          <label htmlFor="eval-timeout">{t('st.eval.timeout')}</label>
          <input id="eval-timeout" type="number" min={10} max={3600} value={value.timeoutSeconds}
            onChange={event => setValue({ ...value, timeoutSeconds: Number(event.target.value) })} />
          <div className="hint">{t('st.eval.timeout.hint')}</div>
        </div>
        <div className="tl-note ok">{t('st.eval.explicit')}</div>
      </div>
      <div className="card-body" style={{ paddingTop: 0 }}>
        <SaveBar dirty={dirty} note={t('st.save.eval.note')} busy={busy}
          onReset={() => setValue(structuredClone(data.settings.eval))} onSave={() => void save(value)} />
      </div>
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
      <div className="card-body stack">
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>{t('st.ex.hint')}</p>
        <div className="grid-form">
          <div className="field">
            <label htmlFor="ex-slots">{t('st.ex.slots')}</label>
            <input id="ex-slots" type="number" min={1} max={10} value={value.maxWorkers}
              onChange={event => setValue({ ...value, maxWorkers: Number(event.target.value) })} />
            <div className="hint">{t('st.ex.slots.hint')}</div>
          </div>
          <div className="field">
            <label htmlFor="ex-dir">{t('st.ex.dir')}</label>
            <input id="ex-dir" value={value.directory} placeholder={t('st.ex.dir.placeholder')}
              onChange={event => setValue({ ...value, directory: event.target.value })} />
            <div className="hint">{t('st.ex.dir.hint')}</div>
          </div>
        </div>
        <div className="field">
          <label htmlFor="ex-prepare">{t('st.ex.prepare')}</label>
          <input id="ex-prepare" value={value.prepare} placeholder={t('st.ex.prepare.placeholder')}
            onChange={event => setValue({ ...value, prepare: event.target.value })} />
          <div className="hint">{t('st.ex.prepare.hint')}</div>
        </div>
        <div className="field">
          <label htmlFor="ex-worker">{t('st.ex.worker')}</label>
          <textarea id="ex-worker" value={value.workerCommand} placeholder={t('st.ex.worker.placeholder')}
            onChange={event => setValue({ ...value, workerCommand: event.target.value })} />
          <div className="hint">
            {t('st.ex.env')}<span className="mono">DSH_SUPERAGENT_TICKET</span>{t('st.ex.envSep')}<span className="mono">DSH_SUPERAGENT_DIR</span>{t('st.ex.envSep')}<span className="mono">INPUT</span>{t('st.ex.envNote')}
          </div>
        </div>
        <div className="tl-note">{t('st.ex.builtin')}</div>
      </div>
      <div className="card-body" style={{ paddingTop: 0 }}>
        <SaveBar dirty={dirty} note={t('st.save.ex.note')} busy={busy}
          onReset={() => setValue(structuredClone(data.settings.executor))} onSave={() => void save(value)} />
      </div>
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
      <div className="card-body stack">
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>{t('st.src.note')}</p>
        <div className="row wrap">
          <Segmented value={sourceId} options={data.sources.map(item => ({ value: item.id, label: `${pick(item.title)} · ${item.id}` }))} onChange={setSourceId} />
        </div>
        {!source ? <Empty title={t('st.empty.sources')} /> : (
          <>
            <div className="row spread wrap">
              <div className="row" style={{ gap: 8 }}>
                <span style={{ fontWeight: 600 }}>{pick(source.title)}</span>
                <span className="tag-mini mono">{source.kind}</span>
              </div>
              <label className="switch">
                <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
                <span className="track" />
                <span>{enabled ? t('st.src.enabled') : t('st.src.disabled')}</span>
              </label>
            </div>
            {source.problem ? <div className="tl-note err">{source.problem}</div> : null}
            <div className="grid-form">
              {source.fields.map(field => (
                <FieldEditor key={field.key} field={field} value={config[field.key]} secret={source.secrets[field.key]}
                  onChange={next => setConfig(current => ({ ...current, [field.key]: next }))} />
              ))}
            </div>
            <SaveBar dirty={dirty} note={t('st.src.saveNote', { id: sourceId })} busy={busy}
              onReset={() => { setEnabled(stored?.enabled ?? true); setConfig({ ...(stored?.config ?? {}) }) }}
              onSave={() => void save(block)} />
          </>
        )}
      </div>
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
          <div className="row wrap" style={{ gap: 14 }}>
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
    <div className="stack" style={{ gap: 12 }}>
      <div className="section-label">{t(label)}</div>
      <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>{t(hint)}</p>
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
      <div className="card-body stack">
        <div className="tl-note">{t('llm.status', { name: data.judge.name, detail: data.judge.detail })}</div>
        {fields('judge', 'llm.judge', 'llm.judge.hint', data.settings.llm.judge)}
        <div className="sep" />
        {fields('worker', 'llm.worker', 'llm.worker.hint', data.settings.llm.worker)}
        <div className="hint">{t('llm.workerNote')}</div>
        <div className="tl-note warn">{t('llm.fallback')}</div>
      </div>
      <div className="card-body" style={{ paddingTop: 0 }}>
        <SaveBar dirty={dirty} note={t('st.save.llm.note')} busy={busy}
          onReset={() => setValue(stored)} onSave={() => void save(value)} />
      </div>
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
        <CardHead title={t('st.health.table')} hint={t('st.group.health.hint')} right={
          <Btn size="sm" variant="ghost" onClick={health.reload}>{t('st.health.refresh')}</Btn>
        } />
        <div className="card-body stack">
          <div className="grid-form">
            <div className="tl-note">
              <div className="row spread"><span>{t('st.health.pending')}</span><b className="num">{state?.pendingEffects ?? 0}</b></div>
              <div className="faint" style={{ fontSize: 11 }}>{t('st.health.pending.hint')}</div>
            </div>
            <div className={`tl-note ${state?.problems ? 'err' : 'ok'}`}>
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
                          {source ? <button type="button" className="text-link mono" onClick={() => go('source', source)}>{row.id}</button> : row.id}
                        </td>
                        <td data-label={t('st.health.owner')} className="muted">{row.owner}</td>
                        <td data-label={t('st.health.state')}>
                          <span className={`tag-mini ${row.state === 'error' ? 'signal' : 'teal'}`}>{row.state === 'error' ? t('st.health.problem') : t('st.health.ok')}</span>
                        </td>
                        <td data-label={t('st.health.failures')} className="num">{row.failures}</td>
                        <td data-label={t('st.health.message')} className="muted">{row.message ?? '—'}</td>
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
            <div className="stat"><span className="k">{t('st.storage.db')}</span><span className="v">{bytesLabel(storage.bytes)}</span></div>
            <div className="stat"><span className="k">{t('st.storage.wal')}</span><span className="v">{bytesLabel(storage.walBytes)}</span></div>
            <div className="stat"><span className="k">{t('st.storage.shm')}</span><span className="v">{bytesLabel(storage.shmBytes)}</span></div>
          </div>
          <div className="grid-form">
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
        <CardHead title={t('st.backup.title')} hint={t('st.history.hint')} />
        <div className="card-body stack">
          <p className="muted" style={{ fontSize: 11.5, margin: 0, maxWidth: 620 }}>{t('st.backup.hint')}</p>
          <div className="row wrap" style={{ gap: 6 }}>
            <a className="btn sm" href={api.projectUrl('/api/backup')} download>{t('st.backup.download')}</a>
            <a className="btn sm" href={api.projectUrl('/api/backup?full=1')} download>{t('st.backup.full')}</a>
          </div>
          <span className="faint" style={{ fontSize: 11 }}>{t('st.backup.fullHint')}</span>
          <div className="sep" />
          <div className="row spread wrap" style={{ gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600 }}>{t('st.prune.title')}</div>
              <div className="muted" style={{ fontSize: 11.5, maxWidth: 520 }}>{t('st.prune.hint')}</div>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <input type="number" min={1} max={3650} value={days} onChange={event => setDays(event.target.value)}
                aria-label={t('st.prune.days')} style={{ width: 80 }} />
              <Btn size="sm" variant="ghost-danger" disabled={pruning} onClick={() => setConfirmPrune(true)}>{t('st.prune.action')}</Btn>
            </div>
          </div>
        </div>
      </Card>

      <Card>
        <CardHead title={t('st.group.history')} hint={t('st.history.hint')} />
        <div className="card-body">
          {!history.data?.length ? <Empty title={t('st.history.empty')} /> : (
            <div className="history">
              {history.data.map(row => (
                <div className="h" key={row.revision}>
                  <span className="mono faint" style={{ width: 44 }}>#{row.revision}</span>
                  <span className="tag-mini">{row.origin}</span>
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

