import { useEffect } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'

export function useConnectionSignals(queryKey: QueryKey, source: string, enabled = true) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    function refresh() {
      void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
    }
    let revision = 0
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== source ||
          !['connection-change', 'connected'].includes(event.data?.type)) return
      const current = ++revision
      const connection = event.data.connection
      void client.cancelQueries({ queryKey, exact: true }).then(() => {
        if (current !== revision) return
        if (connection === null || typeof connection?.version === 'string') client.setQueryData(queryKey, connection)
        else refresh()
      })
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', refresh)
    return () => {
      revision++
      window.removeEventListener('message', receive)
      window.removeEventListener('focus', refresh)
    }
  }, [client, enabled, queryKey, source])
}
