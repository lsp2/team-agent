import { createAlova } from 'alova'
import adapterFetch from 'alova/fetch'
import VueHook from 'alova/vue'
import { useRequest } from 'alova/client'
import { computed, inject, provide, ref, type InjectionKey } from 'vue'
import type { ConnectorStatus, IntegrationStatus, WorkspaceModule } from '@/api'

const api = createAlova({
  baseURL: '/api/v1',
  statesHook: VueHook,
  requestAdapter: adapterFetch(),
  cacheFor: { GET: 0 },
  responded: async response => {
    if (!response.ok) throw new Error('服务返回 ' + response.status)
    return response.json()
  },
})

function createWorkspaceState() {
  const catalog = useRequest(api.Get<WorkspaceModule[]>('/modules'), { immediate: false, initialData: [] })
  const integrations = useRequest(api.Get<IntegrationStatus>('/integrations/status'), { immediate: false })
  const connectors = useRequest(api.Get<ConnectorStatus>('/connectors/local'), { immediate: false })
  const updated = ref('')
  const loading = computed(() => catalog.loading.value || integrations.loading.value || connectors.loading.value)
  const error = computed(() => (catalog.error.value || integrations.error.value || connectors.error.value)?.message || '')
  async function refresh() {
    const results = await Promise.allSettled([catalog.send(), integrations.send(), connectors.send()])
    if (results.every(result => result.status === 'fulfilled')) {
      updated.value = new Date().toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit', hour12:false })
    }
  }
  return { modules: catalog.data, services: integrations.data, plugin: connectors.data, loading, error, updated, refresh }
}
const key: InjectionKey<ReturnType<typeof createWorkspaceState>> = Symbol('workspace')
export function provideWorkspaceState() {
  const state = createWorkspaceState()
  provide(key, state)
  return state
}
export function useWorkspaceState() {
  const state = inject(key)
  if (!state) throw new Error('工作区状态未初始化')
  return state
}
