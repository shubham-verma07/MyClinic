import { useId, type ComponentProps, type ReactNode } from 'react'
import { Controller, type FieldValues, type Path, type UseFormReturn } from 'react-hook-form'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

interface FieldProps<T extends FieldValues> {
  form: UseFormReturn<T>
  name: Path<T>
  label: string
  hint?: string
}

const messageOf = <T extends FieldValues>(form: UseFormReturn<T>, name: Path<T>) => form.getFieldState(name, form.formState).error?.message

export function TextField<T extends FieldValues>({
  form, name, label, hint, className, ...input
}: FieldProps<T> & Omit<ComponentProps<typeof Input>, 'form' | 'name'>) {
  const id = useId() // a page form and a dialog may both have an "email" field
  const error = messageOf(form, name)
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined
  return (
    <div className={cn('grid content-start gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} aria-invalid={Boolean(error)} aria-describedby={describedBy} {...input} {...form.register(name)} />
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError>
        : hint && <p id={`${id}-hint`} className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function CheckboxGroup<T extends FieldValues>({
  form, name, label, hint, options,
}: FieldProps<T> & { options: { value: string; label: string }[] }) {
  const id = useId()
  const error = messageOf(form, name)
  return (
    <fieldset className="grid gap-1.5" aria-describedby={error ? id : undefined}>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => {
          const selected = field.value as string[]
          return (
            <div className="flex flex-wrap gap-x-6">
              {options.map((o) => (
                <Label key={o.value} className="min-h-10 cursor-pointer font-normal">
                  <Checkbox
                    checked={selected.includes(o.value)}
                    onCheckedChange={(on) => field.onChange(on ? [...selected, o.value] : selected.filter((v) => v !== o.value))}
                  />
                  {o.label}
                </Label>
              ))}
            </div>
          )
        }}
      />
      {error && <FieldError id={id}>{error}</FieldError>}
    </fieldset>
  )
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return <p id={id} className="text-sm font-medium text-destructive">{children}</p>
}

export function FormError<T extends FieldValues>({ form }: { form: UseFormReturn<T> }) {
  const message = form.formState.errors.root?.message
  return message ? (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive">{message}</p>
  ) : null
}

export function SubmitButton<T extends FieldValues>({
  form, children, busy, ...props
}: { form: UseFormReturn<T>; busy: string } & Omit<ComponentProps<typeof Button>, 'form'>) {
  const { isSubmitting } = form.formState
  return <Button type="submit" disabled={isSubmitting} {...props}>{isSubmitting ? busy : children}</Button>
}

const TIME_ZONES = [...new Set(['Asia/Kolkata', ...Intl.supportedValuesOf('timeZone')])]

export function ContactFields<T extends FieldValues>({ form, disabled }: { form: UseFormReturn<T>; disabled?: boolean }) {
  const field = (name: string) => ({ form, name: name as Path<T>, disabled })
  return (
    <>
      <TextField {...field('phone')} label="Phone" type="tel" autoComplete="off" />
      <TextField {...field('email')} label="Public email" type="email" autoComplete="off" />
      <TextField {...field('addressLine')} label="Address" className="sm:col-span-2" autoComplete="off" />
      <TextField {...field('city')} label="City" autoComplete="off" />
      <TextField {...field('state')} label="State" autoComplete="off" />
      <TextField {...field('postalCode')} label="PIN code" inputMode="numeric" autoComplete="off" />
      <TextField {...field('timezone')} label="Time zone" list="time-zones" autoComplete="off" />
      <datalist id="time-zones">{TIME_ZONES.map((z) => <option key={z} value={z} />)}</datalist>
      <TextField {...field('website')} label="Website" type="url" placeholder="https://" className="sm:col-span-2" autoComplete="off" />
    </>
  )
}
