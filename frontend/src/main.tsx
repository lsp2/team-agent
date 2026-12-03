import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Toaster } from '@/components/ui/sonner'
import './styles/index.css'

const host = document.getElementById('root')
if (!host) throw new Error('缺少 #root 挂载节点')

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 },
  },
})

createRoot(host).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster theme='light' containerAriaLabel='操作消息' />
    </QueryClientProvider>
  </StrictMode>
)
