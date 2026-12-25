import { createFileRoute, Link, notFound, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { ArrowLeft, FlaskConical, Globe, KeyRound, LayoutPanelLeft, Mail, Settings2, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { api } from '../mail-api'
import { EVENT_TEXT, modesFor, startMode, type AppDetail, type AppsOverview, type Mode, type Permission, type ReplayItem } from '../apps-model'
import { AddressPicker, defaultsOf, ModePicker, PermissionPicker, ReplayResults, SettingsForm } from '../ui/apps'
import { toast } from '../ui/toast'
import { AppIcon } from '../ui/app-icon'
import { setOnHome, setPlace } from '../ui/app-places'
import { canPlace, placesOf, WherePicker, type Where } from '../ui/app-where'

export const Route = createFileRoute('/_app/apps/install/$template')({
  // Only admins change the workspace's setup; the server refuses others too.
  beforeLoad: ({ context }) => {
    if (!context.session.admin) throw redirect({ to: '/apps' })
  },
  loader: async ({ params }) => {
    const overview = await api<AppsOverview>('apps')
    const template = overview.templates.find((t) => t.id === params.template)
    if (!template) throw notFound()
    return { template, installed: overview.apps.some((a) => a.id === template.id) }
  },
  component: InstallPage,
})

function InstallPage() {
  const { template, installed } = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const navigate = Route.useNavigate()
  const [granted, setGranted] = useState<Permission[]>(template.permissions)
  const [addresses, setAddresses] = useState<string[]>(['*'])
  const [settings, setSettings] = useState<Record<string, unknown>>(defaultsOf(template.settings))
  const [mode, setMode] = useState<Mode>(() => startMode(template))
  // When it runs; where it shows has its own section.
  const runs = template.events
    .filter((e) => !['command', 'panel', 'home', 'widget', 'compose', 'mail.review'].includes(e))
    .map((e) => EVENT_TEXT[e])
    .join(' · ')
  const can = placesOf(template)
  // Home is yours to fill, so nothing starts there.
  const [where, setWhere] = useState<Where>({ ...can, home: [] })
  const [tried, setTried] = useState<ReplayItem[] | null>(null)
  const [trying, setTrying] = useState(false)
  const [busy, setBusy] = useState(false)
  const tryOut = async () => {
    setTrying(true)
    try {
      const r = await api<{ items: ReplayItem[] }>('app/replay', { template: template.id, granted, addresses, settings, limit: 10 })
      setTried(r.items)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setTrying(false)
    }
  }
  const install = async () => {
    setBusy(true)
    try {
      const app = await api<AppDetail>('app/install', { template: template.id, granted, addresses, settings, mode })
      // Installed either way; where it shows can be changed on its page.
      await Promise.all([
        where.sidebar && setPlace(app.id, 'sidebar', true),
        // The others show unless you say otherwise.
        ...(['side', 'inbox', 'compose'] as const).filter((p) => can[p] && !where[p]).map((p) => setPlace(app.id, p, false)),
        ...can.home.filter((w) => where.home.includes(w)).map((w) => setOnHome(app.id, w, true)),
      ]).catch(() => {})
      toast(`${app.name} installed`, { type: 'success' })
      await navigate({ to: '/apps/$app', params: { app: app.id } })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <Link to="/apps" className="button ghost icon" aria-label="Back">
            <ArrowLeft size={20} />
          </Link>
          <AppIcon app={template} />
          <div className="domainTitle">
            <h1>{template.name}</h1>
            <small>{runs || 'Works when you open a message or run it'}</small>
          </div>
        </div>
      </header>
      <form
        className="settingsBody"
        onSubmit={(e) => {
          e.preventDefault()
          void install()
        }}
      >
        <p className="lead">{template.description}</p>
        {installed && (
          <p className="notice warn">
            {template.name} is already installed. <Link to="/apps/$app" params={{ app: template.id }}>Open it</Link>.
          </p>
        )}
        {template.gate && (
          <p className="notice">
            <ShieldCheck size={15} /> Checks new mail before it reaches your inbox. If it’s slow or fails, mail is delivered anyway.
          </p>
        )}
        {template.events.includes('mail.received') && (
          <section className="card">
            <div>
              <h2>
                <FlaskConical size={18} /> See what it would do
              </h2>
              <p className="hint">Runs it on your latest 10 messages with the setup below. Nothing changes and nothing is sent.</p>
            </div>
            <div>
              <Button disabled={trying} onClick={() => void tryOut()}>
                {trying ? 'Trying…' : tried ? 'Try again' : 'Try it on my mail'}
              </Button>
            </div>
            {tried && <ReplayResults items={tried} plain />}
          </section>
        )}
        {canPlace(can) && (
          <section className="card">
            <h2>
              <LayoutPanelLeft size={18} /> Where to show it
            </h2>
            <WherePicker
              app={template}
              value={where}
              onPlace={(place, shown) => setWhere({ ...where, [place]: shown })}
              onHome={(widget, shown) => setWhere({ ...where, home: shown ? [...where.home, widget] : where.home.filter((w) => w !== widget) })}
            />
          </section>
        )}
        <section className="card">
          <h2>
            <KeyRound size={18} /> Permissions
          </h2>
          <p className="hint">Turn off anything you don’t want it to do. It can’t do anything you haven’t allowed.</p>
          <PermissionPicker requested={template.permissions} granted={granted} onChange={setGranted} />
          {template.network.length > 0 && (
            <p className="hint">
              <Globe size={14} /> It may contact {template.network.join(', ')}, and no other website.
            </p>
          )}
        </section>
        <section className="card">
          <h2>
            <Mail size={18} /> Addresses
          </h2>
          <p className="hint">The app only sees and changes mail for these.</p>
          <AddressPicker session={session} value={addresses} onChange={setAddresses} />
        </section>
        {template.settings.length > 0 && (
          <section className="card">
            <h2>
              <Settings2 size={18} /> Settings
            </h2>
            <SettingsForm fields={template.settings} values={settings} onChange={setSettings} session={session} />
          </section>
        )}
        <section className="card">
          <ModePicker label="Start in" value={mode} onChange={setMode} app={template} />
          {modesFor(template).includes('dry-run') && (
            <p className="hint">Test only is a safe start: see what it would do in its Activity tab, then turn it on.</p>
          )}
          <div>
            <Button
              type="submit"
              className="primary"
              disabled={busy || installed}
              data-agent-confirm={`Installs ${template.name} and lets it act on your mail`}
            >
              {busy ? 'Installing…' : `Install ${template.name}`}
            </Button>
          </div>
        </section>
      </form>
    </div>
  )
}
