import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { loginFields, type ApiLogin } from './catalog'

export function readLoginInputs(data: FormData, api: ApiLogin, prefix: string) {
  return Object.fromEntries(loginFields(api).map(({ name }) => [name, String(data.get(prefix + name) ?? '')]))
}

export function LoginInputs({ api, prefix, disabled }: { api: ApiLogin; prefix: string; disabled: boolean }) {
  return loginFields(api).map(({ name, label, secret, required }) => (
    <Field key={name}>
      <FieldLabel htmlFor={prefix + name}>{label}</FieldLabel>
      <Input id={prefix + name} name={prefix + name} type={secret ? 'password' : 'text'}
        autoComplete='off' required={required} maxLength={1024} disabled={disabled} />
    </Field>
  ))
}
