import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, useEffect, type ReactNode } from 'react'

const defaultName = '智能体工作台'
const AppNameContext = createContext(defaultName)

async function fetchAppName(): Promise<string> {
  const response = await fetch('/api/v1/app-info', { cache: 'no-store' })
  if (!response.ok) throw new Error('无法读取应用名称')
  const info: { name?: string } = await response.json()
  return typeof info.name === 'string' && info.name.trim() ? info.name : defaultName
}

export function AppNameProvider({ children }: { children: ReactNode }) {
  const { data: name = defaultName } = useQuery({
    queryKey: ['identity', 'app-info'],
    queryFn: fetchAppName,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  })

  useEffect(() => {
    document.title = name
  }, [name])

  return <AppNameContext.Provider value={name}>{children}</AppNameContext.Provider>
}

export function useAppName() {
  return useContext(AppNameContext)
}
