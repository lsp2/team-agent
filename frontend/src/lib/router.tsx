import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react'

export function currentRoute(): string {
  return location.hash.slice(1) || 'overview'
}

export function useRoute(): string {
  const [route, setRoute] = useState(currentRoute)
  useEffect(() => {
    const onChange = () => setRoute(currentRoute())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}

export function navigate(id: string) {
  location.hash = id
}

type Location = { href: string; pathname: string }

export function useLocation<T = Location>(options?: { select?: (location: Location) => T }): T {
  const route = useRoute()
  const location = { href: '/' + route, pathname: '/' + route }
  return options?.select ? options.select(location) : (location as unknown as T)
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  to: string
  activeProps?: { className?: string }
}

export function Link({ to, activeProps, className, onClick, ...rest }: LinkProps) {
  const route = useRoute()
  const target = '/' + route
  const active = target === to || (to !== '/' && target.startsWith(to + '/'))
  const merged = [className, active ? activeProps?.className : undefined].filter(Boolean).join(' ')

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event)
  }

  return <a href={'#' + to.replace(/^\//, '')} className={merged || undefined} onClick={handleClick} {...rest} />
}
