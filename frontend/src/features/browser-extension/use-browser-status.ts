import { useQuery, useQueryClient } from '@tanstack/react-query'
import { extensionRequest, type BrowserConnection } from './api'
import { probeConnection, useConnectionSignals } from './use-connection-signals'

const statusKey = ['connectors', 'browser-local-status'] as const

export function useBrowserStatus() {
  const client = useQueryClient()
  useConnectionSignals(statusKey, 'team-agent-extension', true, 'data-agent-browser-extension')
  return useQuery({
    queryKey: statusKey,
    queryFn: () => probeConnection(
      () => extensionRequest<BrowserConnection | { connected: false }>('status'),
      client.getQueryState<BrowserConnection | null>(statusKey),
    ),
    retry: false,
    refetchInterval: (query) => query.state.data ? 10_000 : false,
    staleTime: 10_000,
  })
}
