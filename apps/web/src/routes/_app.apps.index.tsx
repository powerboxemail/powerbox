import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Blocks, ChevronRight, MessageSquareCode, Plus, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { appsCopy, modeText, type AppsOverview, type TemplateSummary } from '../apps-model'
import { scopeText } from '../ui/apps'
import { AppIcon } from '../ui/app-icon'
import { ago } from '../ui/data'
import { toast } from '../ui/toast'

export const Route = createFileRoute('/_app/apps/')({
  loader: () => api<AppsOverview>('apps'),
  staleTime: 0,
  component: AppsPage,
})

function Missing({ bindings }: { bindings: AppsOverview['bindings'] }) {
  if (!bindings.loader)
    return (
      <p className="notice warn" role="status">
        Apps need the Cloudflare Workers Paid plan, so they’re turned off. Your mail works as usual. Upgrade the account,
        then deploy again, and apps start running.
      </p>
    )
  if (!bindings.ai)
    return (
      <p className="notice warn" role="status">
        Apps that use AI need the Workers AI binding (AI). Add it in <code>wrangler.jsonc</code>, or set <code>LLM_URL</code> to use another model service, and deploy again.
      </p>
    )
  return null
}

function WorkspaceSettings({ overview }: { overview: AppsOverview }) {
  const router = useRouter()
  const c = overview.config
  const [timezone, setTimezone] = useState(c.timezone)
  const [days, setDays] = useState(String(c.quarantineDays))
  const [models, setModels] = useState(c.models)
  const [busy, setBusy] = useState(false)
  const detected = Intl.DateTimeFormat().resolvedOptions().timeZone
  const save = async () => {
    setBusy(true)
    try {
      await api('apps/config', {
        timezone: timezone.trim(),
        quarantineDays: Math.max(1, Math.min(365, Number(days) || 30)),
        models: Object.fromEntries(Object.entries(models).map(([k, v]) => [k, v.trim()])),
      })
      toast('Settings saved', { type: 'success' })
      await router.invalidate()
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card">
      <div>
        <h2>Workspace</h2>
        <p className="hint">Shared by every app.</p>
      </div>
      <form
        className="settingsForm"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field>
          <FieldLabel>Time zone</FieldLabel>
          <Input value={timezone} onValueChange={setTimezone} spellCheck={false} />
          <FieldDescription>
            Schedules like daily digests use it.
            {detected && detected !== timezone && (
              <>
                {' '}
                <Button className="link" onClick={() => setTimezone(detected)}>
                  Use {detected}
                </Button>
              </>
            )}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel>Keep quarantined mail for (days)</FieldLabel>
          <Input inputMode="numeric" value={days} onValueChange={setDays} />
        </Field>
        <details className="advanced">
          <summary>Workers AI models</summary>
          <div className="advancedFields">
            {(
              [
                ['text', 'Writing and classifying'],
                ['code', 'App builder'],
                ['embedding', 'Knowledge search'],
              ] as const
            ).map(([key, label]) => (
              <Field key={key}>
                <FieldLabel>{label}</FieldLabel>
                <Input value={models[key]} onValueChange={(v) => setModels({ ...models, [key]: v })} spellCheck={false} />
                {models[key] !== c.defaults[key] && <FieldDescription>Default: {c.defaults[key]}</FieldDescription>}
              </Field>
            ))}
          </div>
        </details>
        <div>
          <Button type="submit" className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </section>
  )
}

/** The few things worth knowing about a template before opening it. */
function traits(t: TemplateSummary) {
  const out: string[] = []
  if (t.gate) out.push('Before the inbox')
  if (t.events.includes('schedule')) out.push('Scheduled')
  if (t.permissions.includes('ai')) out.push('Uses AI')
  if (t.permissions.includes('mail.send')) out.push('Can reply')
  return out
}

function AppsPage() {
  const overview = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const admin = session.admin
  const router = useRouter()
  const [paused, setPaused] = useState(overview.config.paused)
  useEffect(() => setPaused(overview.config.paused), [overview])
  const installed = new Set(overview.apps.map((a) => a.template).filter(Boolean))
  const gallery = overview.templates.filter((t) => !installed.has(t.id))
  const iconOf = (id: string | null) => overview.apps.find((a) => a.id === id)
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <h1>Apps</h1>
          {admin && (
            <Link to="/apps/build" search={{}} className="button primary appsBuild">
              <Sparkles size={16} /> <span>Build an app</span>
            </Link>
          )}
        </div>
      </header>
      <div className="settingsBody appsBody">
        <Missing bindings={overview.bindings} />
        {overview.outside && overview.bindings.loader && (
          <p className="hint">
            Apps that use AI send message text to <b>{overview.outside.host}</b> ({overview.outside.model}), the model service set for this server.
          </p>
        )}
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>Your apps</h2>
              <p className="hint">
                {appsCopy.runtime}
              </p>
            </div>
            {admin && overview.apps.length > 0 && (
              <Field className="settingRow pauseSwitch">
                <FieldLabel>{paused ? 'All paused' : 'Running'}</FieldLabel>
                <Switch
                  checked={!paused}
                  onCheckedChange={async (on) => {
                    setPaused(!on)
                    try {
                      await api('apps/config', { paused: !on })
                      toast(on ? 'Apps are running again' : 'All apps paused', { type: 'success' })
                      await router.invalidate()
                    } catch (e) {
                      setPaused(on)
                      toast((e as Error).message, { type: 'error' })
                    }
                  }}
                >
                  <SwitchThumb />
                </Switch>
              </Field>
            )}
          </div>
          {overview.apps.length ? (
            <ul className="appList" data-paused={paused || undefined}>
              {overview.apps.map((a) => (
                <li key={a.id}>
                  <Link to="/apps/$app" params={{ app: a.id }} className="appRow">
                    <AppIcon app={a} />
                    <span className="appRowMain">
                      <b>{a.name}</b>
                      <small>
                        {scopeText(a.addresses)} · {a.stats.events} {a.stats.events === 1 ? 'run' : 'runs'} this week
                        {a.lastRunAt ? ' · ' + ago(a.lastRunAt) : ''}
                      </small>
                    </span>
                    <span className="appRowStates">
                      {a.lastError && a.failures > 0 && (
                        <span className="status" data-state="action">
                          Failing
                        </span>
                      )}
                      <span
                        className="status"
                        data-state={paused || a.mode === 'off' || a.mode === 'dry-run' ? undefined : 'ready'}
                      >
                        {paused ? 'Paused' : modeText(a.mode, a).label}
                      </span>
                    </span>
                    <ChevronRight size={18} className="appRowChevron" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="appsEmpty">
              <span className="appsEmptyIcon">
                <Blocks size={24} />
              </span>
              <b>No apps yet</b>
              <p className="hint">
                {admin
                  ? 'Add one below, or describe what you want and the builder writes it.'
                  : 'An admin of this workspace adds apps.'}
              </p>
            </div>
          )}
        </section>

        {admin && overview.builds.length > 0 && (
          <section className="card">
            <div>
              <h2>In the builder</h2>
              <p className="hint">Conversations you can pick up where you left off.</p>
            </div>
            <ul className="appList">
              {overview.builds.map((b) => {
                const app = iconOf(b.appId)
                return (
                  <li key={b.id} className="appRowWithAction">
                    <Link to="/apps/build" search={{ id: b.id }} className="appRow">
                      {app ? (
                        <AppIcon app={app} />
                      ) : (
                        <span className="appIcon draft" aria-hidden="true">
                          <MessageSquareCode size={20} />
                        </span>
                      )}
                      <span className="appRowMain">
                        <b className="clamp2">{b.title}</b>
                        <small>
                          {app ? 'Editing ' + app.name : 'New app'} · {ago(b.updatedAt)}
                        </small>
                      </span>
                      <ChevronRight size={18} className="appRowChevron" aria-hidden="true" />
                    </Link>
                    <Button
                      className="ghost icon"
                      aria-label={'Discard ' + b.title}
                      onClick={async () => {
                        await api('builder/delete', { id: b.id })
                        await router.invalidate()
                      }}
                    >
                      <Trash2 size={16} />
                    </Button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {admin && (
        <section className="appsDiscover">
          <div>
            <h2>Add an app</h2>
            <p className="hint">Ready-made apps. Most start in Test only, so nothing changes until you’re happy.</p>
          </div>
          <ul className="gallery">
            {gallery.map((t) => (
              <li key={t.id}>
                <Link to="/apps/install/$template" params={{ template: t.id }} className="galleryItem">
                  <span className="galleryHead">
                    <AppIcon app={t} />
                    <b>{t.name}</b>
                  </span>
                  <span className="galleryText">{t.description}</span>
                  <span className="galleryFoot">
                    {traits(t).map((x) => (
                      <em key={x} className="galleryTag">
                        {x}
                      </em>
                    ))}
                    <span className="galleryAdd">
                      <Plus size={15} /> Add
                    </span>
                  </span>
                </Link>
              </li>
            ))}
            <li>
              <Link to="/apps/build" search={{}} className="galleryItem galleryBuild">
                <span className="galleryHead">
                  <span className="appIcon draft" aria-hidden="true">
                    <Sparkles size={20} />
                  </span>
                  <b>Build your own</b>
                </span>
                <span className="galleryText">
                  Describe what you want in plain words, like “star mail from my accountant”, and the builder writes and tests
                  the app for you.
                </span>
                <span className="galleryFoot">
                  <span className="galleryAdd">
                    Start building <ChevronRight size={15} />
                  </span>
                </span>
              </Link>
            </li>
          </ul>
        </section>
        )}

        {admin && <WorkspaceSettings overview={overview} />}
      </div>
    </div>
  )
}
