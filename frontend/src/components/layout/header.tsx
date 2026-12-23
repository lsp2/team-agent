import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { SidebarRail, useSidebar } from '@/components/ui/sidebar'

type HeaderProps = React.HTMLAttributes<HTMLElement> & {
  fixed?: boolean
  ref?: React.Ref<HTMLElement>
}

export function Header({ className, fixed, children, ...props }: HeaderProps) {
  const [offset, setOffset] = useState(0)
  const { isMobile, openMobile } = useSidebar()

  useEffect(() => {
    const onScroll = () => {
      setOffset(document.body.scrollTop || document.documentElement.scrollTop)
    }

    document.addEventListener('scroll', onScroll, { passive: true })

    return () => document.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <header
      className={cn(
        'z-50 h-16',
        fixed && 'header-fixed peer/header sticky top-0 w-[inherit]',
        offset > 10 && fixed ? 'bg-background shadow' : 'bg-transparent shadow-none',
        className
      )}
      {...props}
    >
      <div
        className={cn(
          'relative flex h-full items-center gap-3 p-4 sm:gap-4',
          offset > 10 &&
            fixed &&
            'after:absolute after:inset-0 after:-z-10 after:bg-background/20 after:backdrop-blur-lg'
        )}
      >
        {isMobile && (
          <SidebarRail
            className='start-0 flex translate-x-0 md:hidden after:bg-sidebar-border focus-visible:outline-ring'
            aria-label='切换侧栏'
            aria-expanded={openMobile}
            title='切换侧栏'
            tabIndex={0}
          />
        )}
        {children}
      </div>
    </header>
  )
}
