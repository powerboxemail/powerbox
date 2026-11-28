import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Blocks, ChevronRight, MessageSquareCode, Plus, ShieldAlert, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { EVENT_TEXT, MODE_TEXT, type AppsOverview } from '../apps-model'
import { scopeText } from '../ui/apps'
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
        Apps that use AI need the Workers AI binding (AI). Add it in <code>wrangler.jsonc</code> and deploy again.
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
      <h2>Workspace</h2>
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

function AppsPage() {
  const overview = Route.useLoaderData()
  const router = useRouter()
  const [paused, setPaused] = useState(overview.config.paused)
  useEffect(() => setPaused(overview.config.paused), [overview])
  const installed = new Set(overview.apps.map((a) => a.template).filter(Boolean))
  const gallery = overview.templates.filter((t) => !installed.has(t.id))
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <h1>Apps</h1>
        </div>
        <Link to="/apps/build" search={{}} className="button primary">
          <Sparkles size={16} /> Build an app
        </Link>
      </header>
      <div className="settingsBody">
        <Missing bindings={overview.bindings} />
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <Blocks size={18} /> Your apps
              </h2>
              <p className="hint">
                Apps run in their own sandboxed Workers on your Cloudflare account. They can only do what you allow, for the addresses you choose.
              </p>
            </div>
            <Field className="settingRow pauseSwitch">
              <FieldLabel>{paused ? 'All apps paused' : 'Apps running'}</FieldLabel>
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
          </div>
          {overview.apps.length ? (
            <ul className="domainList">
              {overview.apps.map((a) => (
                <li key={a.id}>
                  <Link to="/apps/$app" params={{ app: a.id }} className="domainRow">
                    <span className="domainIcon">{a.gate ? <ShieldAlert size={18} /> : <Blocks size={18} />}</span>
                    <span className="domainMain">
                      <b>{a.name}</b>
                      <small>
                        {scopeText(a.addresses)} · {a.stats.events} runs, {a.stats.applied} changes this week
                        {a.lastRunAt ? ' · last ran ' + ago(a.lastRunAt) : ''}
                      </small>
                    </span>
                    <span className="domainStates">
                      {a.lastError && a.failures > 0 && (
                        <span className="status" data-state="action">
                          Failing
                        </span>
                      )}
                      <span className="status" data-state={a.mode === 'off' ? undefined : 'ready'}>
                        {MODE_TEXT[a.mode].label}
                      </span>
                    </span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">No apps yet. Install one below, or describe the app you want and the builder writes it.</p>
          )}
        </section>

        {overview.builds.length > 0 && (
          <section className="card">
            <h2>
              <MessageSquareCode size={18} /> In the builder
            </h2>
            <ul className="domainList">
              {overview.builds.map((b) => (
                <li key={b.id} className="buildRow">
                  <Link to="/apps/build" search={{ id: b.id }} className="domainRow">
                    <span className="domainMain">
                      <b>{b.title}</b>
                      <small>{b.appId ? 'Editing ' + b.appId : 'New app'} · {ago(b.updatedAt)}</small>
                    </span>
                    <ChevronRight size={18} aria-hidden="true" />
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
              ))}
            </ul>
          </section>
        )}

        {gallery.length > 0 && (
          <section className="card">
            <h2>
              <Plus size={18} /> Add an app
            </h2>
            <ul className="gallery">
              {gallery.map((t) => (
                <li key={t.id}>
                  <Link to="/apps/install/$template" params={{ template: t.id }} className="galleryItem">
                    <b>{t.name}</b>
                    <span>{t.description}</span>
                    <small>{t.events.map((e) => EVENT_TEXT[e]).join(' · ')}</small>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <WorkspaceSettings overview={overview} />
      </div>
    </div>
  )
}
