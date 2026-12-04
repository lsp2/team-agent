import { ExternalLink, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { extensionRequest, type BrowserPage } from '@/features/browser-extension/api'
import { createRequestId } from '@/features/uploads/upload-api'

type Status = 'starting' | 'live' | 'snapshot' | 'paused'
type Action = 'click' | 'drag' | 'select' | 'copy' | 'paste'
type Marker = { action: Action; x?: number; y?: number; endX?: number; endY?: number }
type PreviewResult = {
  state?: Status
  origin?: string
  frame?: { key: string; image: string }
  marker?: Marker
  error?: string
}

const actionLabels: Record<Action, string> = {
  click: '点击', drag: '拖拽', select: '选取文本', copy: '复制', paste: '粘贴',
}

const liveLabel: Record<Status, string> = {
  starting: '连接画面中', live: '实时画面', snapshot: '定时截图', paused: '画面已暂停',
}

function CoordinateOverlay({ marker }: { marker: Marker }) {
  const { x, y, endX, endY } = marker
  if ([x, y, endX, endY].some((value) => typeof value !== 'number' || value < 0 || value > 1 || !Number.isFinite(value))) return null
  if (x === undefined || y === undefined || endX === undefined || endY === undefined) return null
  return (
    <>
      {marker.action !== 'click' && (
        <svg aria-hidden='true' className='pointer-events-none absolute inset-0 size-full text-primary' viewBox='0 0 100 100'
          preserveAspectRatio='none'>
          {marker.action === 'drag' ? (
            <line x1={100 * x} y1={100 * y} x2={100 * endX} y2={100 * endY} stroke='currentColor'
              strokeWidth='2' vectorEffect='non-scaling-stroke' />
          ) : (
            <rect x={100 * x} y={100 * y} width={100 * Math.max(0, endX - x)} height={100 * Math.max(0, endY - y)}
              fill='currentColor' fillOpacity='0.24' stroke='currentColor' vectorEffect='non-scaling-stroke' />
          )}
        </svg>
      )}
      {marker.action !== 'select' && (
        <span aria-hidden='true' className='pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary/70 ring-2 ring-primary'
          style={{ left: (100 * endX) + '%', top: (100 * endY) + '%' }} />
      )}
    </>
  )
}

export function BrowserLivePreview({ page, enabled, connected, reading, onRefresh }: {
  page: BrowserPage
  enabled: boolean
  connected: boolean
  reading: boolean
  onRefresh: () => void
}) {
  const [visible, setVisible] = useState(() => !document.hidden)
  const [preview, setPreview] = useState<{ state: Status; image?: string; origin?: string; marker?: Marker; error?: string }>({ state: 'starting' })

  useEffect(() => {
    const visibility = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', visibility)
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [])

  useEffect(() => {
    if (!connected || !enabled || !visible) return
    const viewer = createRequestId()
    let stopped = false
    let timer = 0
    let after: string | undefined
    const startedAt = Date.now()
    const address = { tab_id: page.id, viewer }
    async function poll() {
      let delay = 200
      try {
        const next = await extensionRequest<PreviewResult>('preview-watch', { ...address, after })
        if (stopped) return
        const frame = next.frame
        const validFrame = frame && typeof frame.image === 'string' && frame.image.length <= 1_500_023 &&
          /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(frame.image)
        if (validFrame) after = frame.key
        if (!next.state || next.state === 'paused') delay = 1500
        const state = next.state === 'starting' && Date.now() - startedAt < 2500 ? 'starting'
          : (next.state === 'live' || next.state === 'snapshot') && after ? next.state : 'paused'
        setPreview((previous) => ({
          state,
          error: next.error,
          origin: next.origin ?? previous.origin,
          image: validFrame ? frame.image : next.origin && next.origin !== previous.origin ? undefined : previous.image,
          marker: next.state === 'live' && next.marker && Object.prototype.hasOwnProperty.call(actionLabels, next.marker.action) ? next.marker : undefined,
        }))
      } catch {
        delay = 1500
        if (!stopped) setPreview((previous) => ({ ...previous, state: 'paused', marker: undefined }))
      } finally {
        if (!stopped) timer = window.setTimeout(() => void poll(), delay)
      }
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      void extensionRequest('preview-stop', address).catch(() => undefined)
    }
  }, [connected, enabled, page.id, visible])

  async function openOriginal() {
    try {
      const response = await extensionRequest<{ error?: string }>('preview-focus', { tab_id: page.id, viewer: 'focus' })
      if (response.error) throw new Error(response.error)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法打开原网页')
    }
  }

  const state = connected && enabled && visible ? preview.state : 'paused'
  const marker = state === 'live' ? preview.marker : undefined
  const origin = preview.origin ?? page.origin
  const image = preview.image ?? (origin === page.origin ? page.image : undefined)
  return (
    <div className='grid gap-3'>
      <div className='flex min-w-0 flex-wrap items-center gap-2'>
        <span className='min-w-0 flex-1 truncate text-xs text-muted-foreground' title={origin}>{origin}</span>
        <Badge variant={state === 'live' ? 'default' : 'secondary'} role='status'>{enabled ? liveLabel[state] : '截图预览'}</Badge>
        <Button type='button' size='icon-sm' variant='outline' disabled={!connected || reading}
          aria-label='刷新预览' title='刷新预览' onClick={onRefresh}><RefreshCw /></Button>
        {enabled && <Button type='button' size='icon-sm' variant='outline' disabled={!connected}
          title='打开原网页' aria-label='打开原网页' onClick={() => void openOriginal()}><ExternalLink /></Button>}
      </div>
      {image && (
        <div className='relative overflow-hidden rounded-md border'>
          <img className='block w-full' src={image} alt={page.title || '浏览器页面预览'} />
          {marker && <CoordinateOverlay marker={marker} />}
          {marker && <Badge className='pointer-events-none absolute left-2 top-2'>Agent · {actionLabels[marker.action]}</Badge>}
        </div>
      )}
      {!image && (
        <div className='space-y-2'>
          {state !== 'starting' && <p role='status' className='text-sm text-muted-foreground'>
            {preview.error || 'Chrome 尚未返回网页画面。可以刷新预览，或打开原网页查看。'}
          </p>}
          {page.text && <p className='whitespace-pre-wrap break-words text-sm'>{page.text}</p>}
        </div>
      )}
    </div>
  )
}
