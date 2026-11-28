import { Input } from '@ui-sdk/react/input'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { useState } from 'react'
import { ArrowRight, KeyRound, ShieldCheck, Zap } from 'lucide-react'
import { Button } from '@ui-sdk/react/button'
import { api } from './mail-api'
import { Brand, LogoMark } from './ui/brand'

export function Login({ after }: { after: () => Promise<void> }) {
  const [setup, setSetup] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  return (
    <main className="login">
      <section className="poster" aria-hidden="true">
        <Brand size={30} />
        <div className="posterArt">
          <LogoMark size={190} />
        </div>
        <div className="posterCopy">
          <h2>Email that lives on your own infrastructure.</h2>
          <ul>
            <li>
              <ShieldCheck size={18} /> Private by design
            </li>
            <li>
              <Zap size={18} /> Runs on Cloudflare
            </li>
            <li>
              <KeyRound size={18} /> Your domains, your keys
            </li>
          </ul>
        </div>
      </section>
      <section className="loginForm">
        <div className="loginBrand">
          <Brand size={30} />
        </div>
        <h1>{setup ? 'Set up Powerbox' : 'Welcome back'}</h1>
        <p className="hint">
          {setup
            ? 'Claim this workspace with your installation setup key.'
            : 'Sign in to open your inbox.'}
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy) return
            setBusy(true)
            setError('')
            const fields = new FormData(e.currentTarget),
              email = String(fields.get('email')),
              password = String(fields.get('password'))
            try {
              await api(
                setup ? 'auth/sign-up/email' : 'auth/sign-in/email',
                setup
                  ? { name: 'Owner', email, password }
                  : { email, password },
                setup
                  ? { 'x-powerbox-setup': String(fields.get('setup')) }
                  : {},
              )
              await after()
            } catch (e) {
              setError((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          <Field name="email">
            <FieldLabel>Email address</FieldLabel>
            <Input type="email" autoComplete="username" required />
          </Field>
          <Field name="password">
            <FieldLabel>Password</FieldLabel>
            <Input
              type="password"
              minLength={setup ? 12 : 1}
              autoComplete={setup ? 'new-password' : 'current-password'}
              required
            />
          </Field>
          {setup && (
            <Field name="setup">
              <FieldLabel>Installation setup key</FieldLabel>
              <Input type="password" autoComplete="off" required />
            </Field>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <Button className="primary large" type="submit" disabled={busy}>
            {busy ? 'Opening…' : setup ? 'Create owner account' : 'Sign in'}
            <ArrowRight size={17} />
          </Button>
        </form>
        <Button
          className="link"
          onClick={() => {
            setSetup(!setup)
            setError('')
          }}
        >
          {setup ? 'Back to sign in' : 'First install? Set up workspace'}
        </Button>
      </section>
    </main>
  )
}
