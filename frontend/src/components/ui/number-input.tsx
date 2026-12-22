import type { ComponentProps } from 'react'
import { NumberField } from '@base-ui/react/number-field'
import { Minus, Plus } from 'lucide-react'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'

export function NumberInput(props: ComponentProps<typeof NumberField.Root>) {
  return (
    <NumberField.Root {...props}>
      <NumberField.Group render={<InputGroup />}>
        <InputGroupAddon align='inline-start'>
          <NumberField.Decrement render={<InputGroupButton variant='ghost' size='icon-xs' />} aria-label='减少'>
            <Minus />
          </NumberField.Decrement>
        </InputGroupAddon>
        <NumberField.Input render={<InputGroupInput className='text-center tabular-nums' />} />
        <InputGroupAddon align='inline-end'>
          <NumberField.Increment render={<InputGroupButton variant='ghost' size='icon-xs' />} aria-label='增加'>
            <Plus />
          </NumberField.Increment>
        </InputGroupAddon>
      </NumberField.Group>
    </NumberField.Root>
  )
}
