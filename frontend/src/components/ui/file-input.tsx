import type { ComponentProps } from 'react'
import { InputGroup, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { cn } from '@/lib/utils'

type FileInputProps = Omit<ComponentProps<'input'>, 'type' | 'multiple' | 'value' | 'defaultValue'> & {
  file?: File
}

export function FileInput({ file, className, disabled, ...props }: FileInputProps) {
  return (
    <InputGroup className={cn('gap-3 px-3', disabled && 'cursor-not-allowed opacity-50', className)}>
      <InputGroupInput
        {...props}
        type='file'
        disabled={disabled}
        title={file?.name ?? '选择文件'}
        className='absolute inset-0 h-full w-full cursor-pointer opacity-0 file:cursor-pointer disabled:opacity-0'
      />
      <InputGroupText aria-hidden='true' className='shrink-0 font-medium text-foreground'>选择文件</InputGroupText>
      <span aria-hidden='true' className={cn('min-w-0 truncate text-sm', !file && 'text-muted-foreground')}>
        {file?.name ?? '未选择文件'}
      </span>
    </InputGroup>
  )
}
