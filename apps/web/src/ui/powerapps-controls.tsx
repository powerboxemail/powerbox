import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import type { AppsOverview } from '../apps-model'

export function PowerappsSwitch({
  enabled,
  busy,
  onChange,
}: {
  enabled: boolean
  busy: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <Field className="programSwitch">
      <FieldLabel>Powerapps</FieldLabel>
      <Switch
        checked={enabled}
        disabled={busy}
        data-agent-confirm="Changes Powerapps for the entire workspace"
        onCheckedChange={onChange}
      >
        <SwitchThumb />
      </Switch>
      <FieldDescription>
        Turning this off stops apps, the builder and app tools in MCP. Installed apps and their data stay here.
      </FieldDescription>
    </Field>
  )
}

export function ProviderPicker({
  providers,
  value,
  busy,
  onChange,
}: {
  providers: AppsOverview['providers']
  value: string
  busy: boolean
  onChange: (id: string) => void
}) {
  const selected = providers.find((p) => p.id === value)
  return (
    <Field className="providerOptions">
      <FieldLabel>AI for apps and the builder</FieldLabel>
      <RadioGroup
        value={value}
        onValueChange={(v) => {
          if (v) onChange(v)
        }}
        disabled={busy}
        data-agent-confirm="Changes where app data is processed"
      >
        {providers.map((p) => (
          <label className="choice" key={p.id}>
            <Radio className="providerRadio" value={p.id} disabled={!p.available}>
              <RadioIndicator />
            </Radio>
            {p.name}
            {!p.available && <small className="hint">Not configured</small>}
          </label>
        ))}
      </RadioGroup>
      <FieldDescription>
        {selected?.host && selected.available ? (
          <>
            App prompts and email content go to <b>{selected.host}</b> using {selected.model}. The builder uses{' '}
            {selected.code}.
          </>
        ) : (
          'Cloudflare processes prompts when Workers AI is selected.'
        )}{' '}
        Document conversion and knowledge embeddings use Workers AI when available.
      </FieldDescription>
    </Field>
  )
}
