import { FileViewer } from '@file-viewer/react'
import { imageRenderer } from '@file-viewer/renderer-image'
import { textRenderer } from '@file-viewer/renderer-text'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

type ViewerOptions = NonNullable<React.ComponentProps<typeof FileViewer>['options']>

// renderer 插件的实例类型与 options.renderers 声明不一致，按官方示例显式收敛。
const renderers = [textRenderer, imageRenderer] as unknown as ViewerOptions['renderers']

const options: ViewerOptions = {
  builtinRenderers: 'none',
  renderers,
  theme: 'light',
  locale: 'zh-CN',
  text: { markdownHighlight: false },
}

export function FilePreview({ initialFile, readOnly = false }: { initialFile?: File; readOnly?: boolean } = {}) {
  const [file, setFile] = useState<File | null>(initialFile ?? null)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => { setFile(initialFile ?? null); setError('') }, [initialFile])

  function pick(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0]
    if (!selected) return
    event.target.value = ''
    setError('')
    setFile(null)
    if (!/\.(txt|json|png|jpe?g|gif|webp)$/i.test(selected.name)) {
      setError('请选择 TXT、JSON 或常用图片文件')
      return
    }
    setFile(selected)
  }

  return (
    <section aria-label='文件预览' className={readOnly ? 'min-w-0' : 'min-w-0 p-4'}>
      {!readOnly && <div className='flex flex-wrap items-center justify-between gap-2'>
        <span className='break-all text-xs text-muted-foreground'>
          {file?.name || '在浏览器本地预览文本或图片'}
        </span>
        <input
          ref={picker}
          type='file'
          className='hidden'
          aria-label='选择预览文件'
          accept='.txt,.json,.png,.jpg,.jpeg,.gif,.webp'
          onChange={pick}
        />
        <Button size='sm' variant='outline' onClick={() => picker.current?.click()}>
          选择文件
        </Button>
      </div>}
      {error && (
        <p role='alert' className='mt-3 text-sm text-destructive'>
          {error}
        </p>
      )}
      {file && (
        <div className='mt-3 h-80 min-w-0 overflow-hidden rounded-lg border bg-card'>
          <FileViewer key={file.name + file.lastModified} file={file} filename={file.name} options={options} />
        </div>
      )}
    </section>
  )
}
