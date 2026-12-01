import { createContext, useContext, type ReactNode } from 'react'

type LayoutState = {
  collapsible: 'offcanvas' | 'icon' | 'none'
  variant: 'sidebar' | 'floating' | 'inset'
}

const LayoutContext = createContext<LayoutState>({ collapsible: 'icon', variant: 'sidebar' })

export function LayoutProvider({ children }: { children: ReactNode }) {
  return (
    <LayoutContext.Provider value={{ collapsible: 'icon', variant: 'sidebar' }}>
      {children}
    </LayoutContext.Provider>
  )
}

export function useLayout() {
  return useContext(LayoutContext)
}
