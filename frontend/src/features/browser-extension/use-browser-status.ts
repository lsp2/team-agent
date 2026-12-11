import { useQuery } from '@tanstack/react-query'
import { extensionRequest, type BrowserConnection } from './api'
import { useConnectionSignals } from './use-connection-signals'

const statusKey = ['connectors', 'browser-local-status'] as const

export function useBrowserStatus() {
  useConnectionSignals(statusKey, 'team-agent-extension')
  return useQuery({
    queryKey: statusKey,
    queryFn: async () => {
      const response = await extensionRequest<BrowserConnection>('status').catch(() => null)
      return response && typeof response.version === 'string' ? response : null
    },
    refetchInterval: 5_000,
    staleTime: 1_500,
  })
}
