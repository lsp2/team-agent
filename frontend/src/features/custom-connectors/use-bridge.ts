import { useEffect, useRef, useState } from 'react'
import { createRequestId } from '@/features/uploads/upload-api'
import { customConnectorApi, type ConnectorJob, type ConnectorResult } from './api'

const protocol = 'team-agent-connector/1'
export type InstalledConnector = { slug: string; version: string; build_id: string }

const slugPattern = /^[a-z][a-z0-9_]{0,23}$/
const versionPattern = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/

function post(message: Record<string, unknown>) {
  window.postMessage({ protocol, ...message }, window.location.origin)
}

function validMessage(event: MessageEvent) {
  return event.source === window && event.origin === window.location.origin && event.data?.protocol === protocol
}

function invoke(job: ConnectorJob, signal: AbortSignal): Promise<ConnectorResult> {
  return new Promise((resolve) => {
    function finish(result: ConnectorResult) {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
      signal.removeEventListener('abort', abort)
      resolve(result)
    }
    function abort() {
      finish({ error: '工作台连接已关闭' })
    }
    function receive(event: MessageEvent) {
      if (!validMessage(event)) return
      const { type, id, slug, result } = event.data
      if (type !== 'result' || id !== job.id || slug !== job.slug) return
      if (typeof result?.error === 'string') finish({ error: result.error.slice(0, 500) })
      else if (typeof result?.text === 'string') finish({ text: result.text.slice(0, 8000) })
      else finish({ error: '扩展返回了无效结果' })
    }
    const timeout = window.setTimeout(() => finish({ error: '扩展执行超时' }), 30_000)
    window.addEventListener('message', receive)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else post({ ...job, type: 'invoke' })
  })
}

export function useCustomConnectorBridge(scope: string, active: boolean) {
  const [clientId] = useState(() => {
    const key = 'custom-connector-workspace:' + scope
    try {
      const stored = sessionStorage.getItem(key)
      if (stored && /^[a-f0-9-]{36}$/.test(stored)) return stored
      const id = createRequestId()
      sessionStorage.setItem(key, id)
      return id
    } catch {
      return createRequestId()
    }
  })
  const seen = useRef(new Map<string, InstalledConnector & { until: number }>())
  const [versions, setVersions] = useState<Record<string, InstalledConnector>>({})

  useEffect(() => {
    if (!active) return
    const observations = seen.current
    function update() {
      const next = Object.fromEntries(observations)
      setVersions((previous) => Object.keys(previous).length === Object.keys(next).length &&
        Object.entries(next).every(([slug, item]) => previous[slug]?.version === item.version &&
          previous[slug]?.build_id === item.build_id) ? previous : next)
    }
    function receive(event: MessageEvent) {
      if (!validMessage(event)) return
      const { type, slug, version, build_id, enabled } = event.data
      if (type !== 'status' || typeof slug !== 'string' || !slugPattern.test(slug) ||
        typeof version !== 'string' || !versionPattern.test(version) || typeof build_id !== 'string' ||
        !/^[a-f0-9]{32}$/.test(build_id) || typeof enabled !== 'boolean') return
      const key = slug + ':' + build_id
      if (enabled && (observations.has(key) || observations.size < 128)) {
        observations.set(key, { slug, version, build_id, until: Date.now() + 16_000 })
      } else if (!enabled) observations.delete(key)
      update()
    }
    function probe() {
      for (const [slug, value] of observations) {
        if (value.until <= Date.now()) observations.delete(slug)
      }
      update()
      post({ type: 'probe' })
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', probe)
    probe()
    const timer = window.setInterval(probe, 5000)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', probe)
      window.removeEventListener('message', receive)
      observations.clear()
    }
  }, [active])

  const connected = active && Object.keys(versions).length > 0
  useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    let retry: number | undefined
    async function poll() {
      if (controller.signal.aborted) return
      try {
        const job = await customConnectorApi.claim(clientId, scope, controller.signal)
        if (job && !controller.signal.aborted) {
          const installation = seen.current.get(job.slug + ':' + job.build_id)
          const result = installation?.version === job.version && installation.build_id === job.build_id
            ? await invoke(job, controller.signal)
            : { error: '请安装并启用此连接器的最新版本' }
          if (!controller.signal.aborted) await customConnectorApi.finish(job.id, clientId, result, controller.signal)
        }
        void poll()
      } catch {
        if (!controller.signal.aborted) retry = window.setTimeout(() => void poll(), 2500)
      }
    }
    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(retry)
    }
  }, [clientId, connected, scope])

  return { clientId: connected ? clientId : undefined, versions: active ? versions : {} }
}
