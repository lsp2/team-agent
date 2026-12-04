import { useQuery } from '@tanstack/react-query'
import { extensionRequest, type BrowserConnection } from './api'

export function useBrowserStatus() {
  return useQuery({
    queryKey: ['connectors', 'browser-local-status'],
    queryFn: async () => {
      const response = await extensionRequest<BrowserConnection>('status').catch(() => null)
      return response && typeof response.version === 'string' && Array.isArray(response.tabs) ? response : null
    },
    refetchInterval: 5_000,
    staleTime: 1_500,
  })
}
