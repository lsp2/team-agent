import { useEffect } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'

// Keep the most recent confirmed connection during a short transport failure.
export async function probeConnection<T extends { version: string }>(
  request: () => Promise<T | { connected: false }>,
  previous: { data?: T | null; dataUpdatedAt: number } | undefined,
) {
  try {
    const response = await request()
    if (response && 'connected' in response && response.connected === false) return null
    if (response && 'version' in response && typeof response.version === 'string') return response
    throw new Error('扩展状态暂时不可用')
  } catch (error) {
    if (previous?.data && Date.now() - previous.dataUpdatedAt < 30_000) throw error
    return null
  }
}

export function useConnectionSignals(queryKey: QueryKey, source: string, enabled = true, attribute?: string) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    function refresh() {
      void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
    }
    let revision = 0
    function apply(connection: unknown) {
      const current = ++revision
      void client.cancelQueries({ queryKey, exact: true }).then(() => {
        if (current !== revision) return
        if (connection === null || (typeof connection === 'object' && connection !== null &&
            'version' in connection && typeof connection.version === 'string')) client.setQueryData(queryKey, connection)
        else refresh()
      })
    }
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== source ||
          !['connection-change', 'connected'].includes(event.data?.type)) return
      apply(event.data.connection)
    }
    function readStatus() {
      if (!attribute) return
      const raw = document.documentElement.getAttribute(attribute)
      if (!raw) return
      try {
        const value = JSON.parse(raw)
        if (value?.type === 'connection-change') apply(value.connection)
      } catch { /* The message handshake is still available. */ }
    }
    const observer = attribute && new MutationObserver(readStatus)
    if (observer) {
      observer.observe(document.documentElement, { attributes: true, attributeFilter: [attribute!] })
      readStatus()
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', refresh)
    return () => {
      revision++
      if (observer) observer.disconnect()
      window.removeEventListener('message', receive)
      window.removeEventListener('focus', refresh)
    }
  }, [client, enabled, queryKey, source, attribute])
}
