import { Input } from '@ui-sdk/react/input'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Password } from './ui/password'
import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CircleCheck,
  KeyRound,
  ShieldCheck,
  Zap,
} from 'lucide-react'
import { Button } from '@ui-sdk/react/button'
import { api, ApiError } from './mail-api'
import { Brand, LogoMark } from './ui/brand'

/**
 * Signing in, first-time setup and password recovery. Each is its own page
 * (/login, /setup, /reset-password) on the same poster layout. Links are
 * plain anchors so these forms work before the app has loaded a session.
 */

function AuthLayout({ children }: { children: ReactNode }) {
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
        {children}
      </section>
    </main>
  )
}

/** Runs a form submit with a busy flag and an error message. */
function useSubmit() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit =
    (action: (fields: FormData) => Promise<void>) =>
    async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      if (busy) return
      setBusy(true)
      setError('')
      try {
        await action(new FormData(e.currentTarget))
      } catch (err) {
        setError((err as Error).message)
      } finally {
        setBusy(false)
      }
    }
  return { error, setError, busy, submit }
}

const FormError = ({ message }: { message: string }) =>
  message ? (
    <p role="alert" className="error">
      {message}
    </p>
  ) : null

export function Login({ after }: { after: () => Promise<void> }) {
  const { error, setError, busy, submit } = useSubmit()
  return (
    <AuthLayout>
      <h1>Welcome back</h1>
      <p className="hint">Sign in to open your inbox.</p>
      <form
        onSubmit={submit(async (fields) => {
          try {
            await api('auth/sign-in/email', {
              email: String(fields.get('email')),
              password: String(fields.get('password')),
            })
          } catch (err) {
            // A new installation has no account to sign in to yet.
            if (err instanceof ApiError && err.status === 401) {
              const status = await api<{ done: boolean }>(
                'auth/setup-status',
              ).catch(() => ({ done: true }))
              if (!status.done) {
                setError(
                  'This installation isn’t set up yet. Open /setup to create the owner account.',
                )
                return
              }
            }
            throw err
          }
          await after()
        })}
      >
        <Field name="email">
          <FieldLabel>Email address</FieldLabel>
          <Input type="email" autoComplete="username" required />
        </Field>
        <Field name="password">
          <div className="labelRow">
            <FieldLabel>Password</FieldLabel>
            <a className="labelLink" href="/reset-password">
              Forgot password?
            </a>
          </div>
          <Password autoComplete="current-password" required />
        </Field>
        <FormError message={error} />
        <Button className="primary large" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
          <ArrowRight size={17} />
        </Button>
      </form>
    </AuthLayout>
  )
}

/**
 * Creating the owner account, once. After that the page says so and links
 * to sign in; the server refuses a second owner either way.
 */
export function Setup({ after }: { after: () => Promise<void> }) {
  const { error, busy, submit } = useSubmit()
  const [done, setDone] = useState<boolean | null>(null)
  useEffect(() => {
    api<{ done: boolean }>('auth/setup-status').then(
      (s) => setDone(s.done),
      // Unknown: show the form; the server still refuses a second owner.
      () => setDone(false),
    )
  }, [])
  if (done === null)
    return (
      <AuthLayout>
        <p className="hint" role="status">
          Checking this installation…
        </p>
      </AuthLayout>
    )
  if (done)
    return (
      <AuthLayout>
        <span className="authIcon">
          <CircleCheck size={26} />
        </span>
        <h1>Already set up</h1>
        <p className="hint">
          This installation has its owner account. Setup can only run once.
        </p>
        <a className="button primary large" href="/login">
          Go to sign in <ArrowRight size={17} />
        </a>
        <p className="authFoot">
          Forgot the password? <a href="/reset-password">Reset it</a>
        </p>
      </AuthLayout>
    )
  return (
    <AuthLayout>
      <h1>Set up Powerbox</h1>
      <p className="hint">
        Create the owner account for this installation. This page closes once
        it’s done.
      </p>
      <form
        onSubmit={submit(async (fields) => {
          await api(
            'auth/sign-up/email',
            {
              name: 'Owner',
              email: String(fields.get('email')),
              password: String(fields.get('password')),
            },
            { 'x-powerbox-setup': String(fields.get('setup')) },
          )
          await after()
        })}
      >
        <Field name="email">
          <FieldLabel>Owner email</FieldLabel>
          <Input type="email" autoComplete="username" required />
          <FieldDescription>The OWNER_EMAIL you configured.</FieldDescription>
        </Field>
        <Field name="password">
          <FieldLabel>Password</FieldLabel>
          <Password autoComplete="new-password" minLength={12} required />
          <FieldDescription>At least 12 characters.</FieldDescription>
        </Field>
        <Field name="setup">
          <FieldLabel>Installation setup key</FieldLabel>
          <Password autoComplete="off" required revealLabel="Show setup key" />
          <FieldDescription>
            The SETUP_KEY secret from your installation.
          </FieldDescription>
        </Field>
        <FormError message={error} />
        <Button className="primary large" type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create owner account'}
          <ArrowRight size={17} />
        </Button>
      </form>
    </AuthLayout>
  )
}

/**
 * A forgotten password: the owner email plus the installation's setup key
 * set a new one, and every device is signed out.
 */
export function ResetPassword() {
  const { error, setError, busy, submit } = useSubmit()
  const [done, setDone] = useState(false)
  if (done)
    return (
      <AuthLayout>
        <span className="authIcon">
          <CircleCheck size={26} />
        </span>
        <h1>Password reset</h1>
        <p className="hint">
          Every device was signed out. Sign in with your new password.
        </p>
        <a className="button primary large" href="/login">
          Sign in <ArrowRight size={17} />
        </a>
      </AuthLayout>
    )
  return (
    <AuthLayout>
      <h1>Reset your password</h1>
      <p className="hint">
        Use your installation’s setup key to prove it’s you. Powerbox can’t
        email you a link, since it may be the mail you can’t get into.
      </p>
      <form
        onSubmit={submit(async (fields) => {
          const next = String(fields.get('password'))
          if (next.length < 12) return setError('Use at least 12 characters.')
          if (next !== fields.get('confirm'))
            return setError('The new passwords don’t match.')
          await api('auth/recover', {
            email: String(fields.get('email')),
            setupKey: String(fields.get('setup')),
            newPassword: next,
          })
          setDone(true)
        })}
      >
        <Field name="email">
          <FieldLabel>Owner email</FieldLabel>
          <Input type="email" autoComplete="username" required />
        </Field>
        <Field name="setup">
          <FieldLabel>Installation setup key</FieldLabel>
          <Password autoComplete="off" required revealLabel="Show setup key" />
          <FieldDescription>
            The SETUP_KEY secret. If you deleted it, set a new one with{' '}
            <code>wrangler secret put SETUP_KEY</code> and use that.
          </FieldDescription>
        </Field>
        <Field name="password">
          <FieldLabel>New password</FieldLabel>
          <Password autoComplete="new-password" minLength={12} required />
          <FieldDescription>At least 12 characters.</FieldDescription>
        </Field>
        <Field name="confirm">
          <FieldLabel>Confirm new password</FieldLabel>
          <Password autoComplete="new-password" required />
        </Field>
        <FormError message={error} />
        <Button className="primary large" type="submit" disabled={busy}>
          {busy ? 'Resetting…' : 'Reset password'}
          <ArrowRight size={17} />
        </Button>
      </form>
      <a className="authBack" href="/login">
        <ArrowLeft size={16} /> Back to sign in
      </a>
    </AuthLayout>
  )
}
