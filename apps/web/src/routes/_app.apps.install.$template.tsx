import { createFileRoute, Link, notFound, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { ArrowLeft, Globe, KeyRound, Mail, Settings2, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { api } from '../mail-api'
import { EVENT_TEXT, modesFor, startMode, type AppDetail, type AppsOverview, type Mode, type Permission } from '../apps-model'
import { AddressPicker, defaultsOf, ModePicker, PermissionPicker, SettingsForm } from '../ui/apps'
import { toast } from '../ui/toast'
import { AppIcon } from '../ui/app-icon'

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
  const [busy, setBusy] = useState(false)
  const install = async () => {
    setBusy(true)
    try {
      const app = await api<AppDetail>('app/install', { template: template.id, granted, addresses, settings, mode })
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
            <small>{template.events.map((e) => EVENT_TEXT[e]).join(' · ')}</small>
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
