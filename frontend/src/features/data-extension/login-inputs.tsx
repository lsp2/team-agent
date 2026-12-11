import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { isOneTimeLoginField, loginFields, type ApiLogin } from './catalog'

export function readLoginInputs(data: FormData, api: ApiLogin, prefix: string, onlyOneTime = false) {
  return Object.fromEntries(loginFields(api).filter((field) => !onlyOneTime || isOneTimeLoginField(field)).map(({ name }) => [name, String(data.get(prefix + name) ?? '')]))
}

export function LoginInputs({ api, prefix, disabled, onlyOneTime = false }: { api: ApiLogin; prefix: string; disabled: boolean; onlyOneTime?: boolean }) {
  return loginFields(api).filter((field) => !onlyOneTime || isOneTimeLoginField(field)).map(({ name, label, secret, required }) => (
    <Field key={name}>
      <FieldLabel htmlFor={prefix + name}>{label}</FieldLabel>
      <Input id={prefix + name} name={prefix + name} type={secret ? 'password' : 'text'}
        autoComplete='off' required={required} maxLength={1024} disabled={disabled} />
    </Field>
  ))
}
