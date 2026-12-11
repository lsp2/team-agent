import { useEffect } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'

export function useConnectionSignals(queryKey: QueryKey, source: string, enabled = true) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    function refresh() {
      void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
    }
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== source ||
          !['connection-change', 'connected'].includes(event.data?.type)) return
      const connection = event.data.connection
      if (typeof connection?.version === 'string') {
        void client.cancelQueries({ queryKey, exact: true }).then(() => client.setQueryData(queryKey, connection))
        return
      }
      void client.cancelQueries({ queryKey, exact: true }).then(refresh)
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('message', receive)
      window.removeEventListener('focus', refresh)
    }
  }, [client, enabled, queryKey, source])
}
