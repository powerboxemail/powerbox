import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from '@ui-sdk/react/password-input'
import { Eye, EyeOff } from 'lucide-react'

/**
 * A password field with a show/hide button and a Caps Lock warning. Put it
 * inside a Field for its label and name.
 */
export function Password({
  autoComplete = 'current-password',
  required,
  minLength,
  autoFocus,
  revealLabel = 'Show password',
}: {
  autoComplete?: 'current-password' | 'new-password' | 'off'
  required?: boolean
  minLength?: number
  autoFocus?: boolean
  /** The eye button's name, e.g. "Show setup key". */
  revealLabel?: string
}) {
  return (
    <PasswordInput
      className="password"
      autoComplete={autoComplete}
      required={required}
    >
      <PasswordInputControl minLength={minLength} autoFocus={autoFocus} />
      {/* Shown by CSS while Caps Lock is on and the field has focus. */}
      <span className="capsLock" aria-hidden="true">
        Caps Lock
      </span>
      <PasswordInputToggle className="passwordToggle" aria-label={revealLabel}>
        {(state) =>
          state.visible ? (
            <EyeOff size={17} aria-hidden="true" />
          ) : (
            <Eye size={17} aria-hidden="true" />
          )
        }
      </PasswordInputToggle>
    </PasswordInput>
  )
}
