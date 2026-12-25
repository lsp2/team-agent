import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MessageCircle } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useDraggablePosition, type FloatingPosition } from '@/hooks/use-draggable-position'
import { cn } from '@/lib/utils'

const BUTTON_SIZE = 48
const DEFAULT_GAP = 24

export type FloatingChatProps = {
  title?: string
  description?: string
  count?: number
  maxCount?: number
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  clickThrough?: boolean
  initialPosition?: FloatingPosition
  width?: number
  height?: number
  scrollable?: boolean
  contentClassName?: string
  bodyClassName?: string
  children: ReactNode
  footer?: ReactNode
}

/**
 * A draggable chat launcher and non-modal dialog. Content remains caller-owned.
 * The clickThrough option leaves the surrounding application interactive.
 */
export function FloatingChat({
  title = '聊天',
  description,
  count = 0,
  maxCount = 99,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  clickThrough = true,
  initialPosition,
  width = 480,
  height = 600,
  scrollable = true,
  contentClassName,
  bodyClassName,
  children,
  footer,
}: FloatingChatProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const [expanded, setExpanded] = useState(false)
  const open = controlledOpen ?? internalOpen
  const launcher = useDraggablePosition<HTMLDivElement>(() => initialPosition ?? ({
    x: window.innerWidth - BUTTON_SIZE - DEFAULT_GAP,
    y: window.innerHeight - BUTTON_SIZE - DEFAULT_GAP,
  }))
  const dialog = useDraggablePosition<HTMLDivElement>(() => ({
    x: (window.innerWidth - Math.min(width, window.innerWidth - 16)) / 2,
    y: (window.innerHeight - Math.min(height, window.innerHeight - 16)) / 2,
  }), open && !expanded)
  useEffect(() => {
    if (!open) setExpanded(false)
  }, [open])
  useLayoutEffect(() => {
    if (!open || !expanded) return
    const root = document.documentElement
    const body = document.body
    const rootOverflow = root.style.overflow
    const bodyOverflow = body.style.overflow
    root.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    return () => {
      root.style.overflow = rootOverflow
      body.style.overflow = bodyOverflow
    }
  }, [open, expanded])
  const unread = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  const countLimit = Number.isFinite(maxCount) ? Math.max(1, Math.floor(maxCount)) : 99

  function changeOpen(next: boolean) {
    if (controlledOpen === undefined) setInternalOpen(next)
    if (!next) setExpanded(false)
    onOpenChange?.(next)
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen} modal={!clickThrough}>
      {createPortal(
        <div ref={launcher.elementRef} className='fixed left-0 top-0 z-50'
          style={{ transform: 'translate3d(' + launcher.position.x + 'px,' + launcher.position.y + 'px,0)' }}>
          <DialogTrigger asChild>
            <Button type='button' size='icon' className='relative size-12 touch-none cursor-grab rounded-full shadow-lift active:cursor-grabbing'
              aria-label={unread ? title + '，' + unread + ' 条未读消息' : title} title={title}
              {...launcher.handleProps}>
              <MessageCircle className='size-6' />
              {unread > 0 && (
                <Badge variant='destructive' aria-hidden='true'
                  className='pointer-events-none absolute -right-1 -top-1 min-w-5 justify-center px-1.5'>
                  {unread > countLimit ? countLimit + '+' : unread}
                </Badge>
              )}
            </Button>
          </DialogTrigger>
        </div>,
        document.body,
      )}
      <DialogContent ref={dialog.elementRef} expandable expanded={expanded} onExpandedChange={setExpanded}
        onInteractOutside={event => { if (clickThrough) event.preventDefault() }}
        className={cn(
          'left-0 top-0 min-h-0 min-w-0 max-w-none translate-x-0 translate-y-0 overflow-hidden transition-none sm:max-w-none',
          footer ? 'grid-rows-[auto_minmax(0,1fr)_auto]' : 'grid-rows-[auto_minmax(0,1fr)]',
          contentClassName,
        )}
        style={expanded ? undefined : {
          width: 'min(' + Math.max(240, width) + 'px, calc(100vw - 16px))',
          height: 'min(' + Math.max(200, height) + 'px, calc(100vh - 16px))',
          transform: 'translate3d(' + dialog.position.x + 'px,' + dialog.position.y + 'px,0)',
        }}>
        <DialogHeader className={cn('min-w-0 -mx-6 -mt-6 -mb-2 px-6 pt-6 pb-2 pe-20', !expanded && 'touch-none cursor-grab select-none active:cursor-grabbing')}
          {...dialog.handleProps}>
          <DialogTitle className='break-words'>{title}</DialogTitle>
          {description
            ? <DialogDescription>{description}</DialogDescription>
            : <DialogDescription className='sr-only'>{title}</DialogDescription>}
        </DialogHeader>
        {scrollable
          ? <ScrollArea className={cn('min-h-0 min-w-0', bodyClassName)} viewportClassName='p-1'>{children}</ScrollArea>
          : <div className={cn('min-h-0 min-w-0 overflow-hidden', bodyClassName)}>{children}</div>}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
