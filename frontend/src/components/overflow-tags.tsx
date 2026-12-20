import { useLayoutEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { visibleTagCount } from './tag-overflow-layout'

const tagStyle = 'rounded-md px-1.5 font-normal text-muted-foreground'
const counterStyle = 'rounded-md px-1.5 text-muted-foreground'

export function OverflowTags({ tags }: { tags: readonly string[] }) {
  const container = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLDivElement>(null)
  const counter = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(tags.length)

  useLayoutEffect(() => {
    const target = container.current
    const measurement = probe.current
    const counterText = counter.current
    if (!target || !measurement || !counterText) return

    function measure() {
      if (!target || !measurement || !counterText) return
      const available = target.getBoundingClientRect().width
      if (!available) return
      const gap = parseFloat(getComputedStyle(target).columnGap) || 0
      const widths = Array.from(measurement.children).slice(0, tags.length)
        .map((tag) => tag.getBoundingClientRect().width)
      const count = visibleTagCount(widths, available, gap, (hidden) => {
        counterText.textContent = '+' + hidden
        return counterText.parentElement!.getBoundingClientRect().width
      })
      setVisible(count)
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(target)
    observer.observe(measurement)
    return () => observer.disconnect()
  }, [tags])

  const hidden = Math.max(0, tags.length - visible)
  return (
    <div className='relative w-full min-w-0 max-w-full overflow-hidden [contain:inline-size]'>
      <div ref={container} className='flex w-full min-w-0 max-w-full items-center gap-1.5 overflow-hidden'>
        {tags.slice(0, visible).map((tag, index) => (
          <Badge key={index + ':' + tag} variant='secondary' className={cn(tagStyle, 'min-w-0 max-w-full')}>
            <span className='min-w-0 truncate'>{tag}</span>
          </Badge>
        ))}
        {hidden > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant='outline' tabIndex={0} aria-label={'另有 ' + hidden + ' 个标签'}
                className={cn(counterStyle, 'min-w-0 max-w-full')}><span className='truncate'>+{hidden}</span></Badge>
            </TooltipTrigger>
            <TooltipContent className='max-w-sm break-words'>{tags.join(', ')}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <div aria-hidden='true' className='pointer-events-none invisible absolute inset-0 overflow-hidden'>
        <div ref={probe} className='flex w-max gap-1.5'>
          {tags.map((tag, index) => <Badge key={index + ':' + tag} variant='secondary' className={tagStyle}>{tag}</Badge>)}
          <Badge variant='outline' className={counterStyle}><span ref={counter}>+0</span></Badge>
        </div>
      </div>
    </div>
  )
}
