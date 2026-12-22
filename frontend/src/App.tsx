import { PersonalFilesPage } from '@/features/personal-files'
import { useChatBrowser, useChatDataConnector, useChatLocalFiles } from '@/features/browser-extension/use-chat-browser'
import { AutomationPage } from '@/features/automation'
import { EvolutionPage } from '@/features/evolution'
import { ApprovalsPage } from '@/features/approvals'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { FileQuestion, RefreshCw, ShieldAlert } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { Messenger } from '@/features/messenger'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { routePermission } from '@/components/layout/data/sidebar-data'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LayoutProvider } from '@/context/layout-provider'
import { AppNameProvider } from '@/context/app-name'
import { AgentsPage } from '@/features/agents'
import { SkillsPage } from '@/features/skills'
import { ExpertTeamsPage } from '@/features/expert-teams'
import { hasPermission, type IdentitySession, SessionGate } from '@/features/identity'
import { Link, useRoute } from '@/lib/router'
import { AuditPage } from '@/pages/audit'
import { useCustomConnectorBridge } from '@/features/custom-connectors/use-bridge'
import { ConnectorsPage } from '@/pages/connectors'
import { KnowledgePage } from '@/pages/knowledge'
import { OperationsPage } from '@/pages/operations'
import { PlatformSettingsPage } from '@/pages/platform-settings'
import { RuntimesPage } from '@/pages/runtimes'
import { ResourceListPage } from '@/pages/resource-list'
import { RolePermissionsPage } from '@/pages/role-permissions'
import { UserDirectoryPage } from '@/pages/user-directory'
import { DepartmentManagement } from '@/features/identity/departments'
import { WorkflowPage } from '@/pages/workflow'
import { useModules, useOverview } from '@/state/queries'

const OverviewPage = lazy(() => import('@/pages/overview').then((module) => ({ default: module.OverviewPage })))
const ChatPage = lazy(() => import('@/pages/chat').then((module) => ({ default: module.ChatPage })))

export function App() {
  const sessionClient = useQueryClient()
  return (
    <AppNameProvider>
      <SessionGate>
        {(session) => {
          const scope = JSON.stringify([session.tenant_id, session.user_id])
          const accessScope = JSON.stringify([scope, session.role, session.permissions])
          return <ScopedWorkspace key={accessScope} scope={scope} session={session} sessionClient={sessionClient} />
        }}
      </SessionGate>
    </AppNameProvider>
  )
}

type WorkspaceProps = {
  scope: string
  session: IdentitySession
  sessionClient: QueryClient
}

function ScopedWorkspace(props: WorkspaceProps) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 } },
  }))

  // StrictMode replays cleanup; dispose the cache only if this workspace stays unmounted.
  const disposeTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    window.clearTimeout(disposeTimer.current)
    return () => { disposeTimer.current = window.setTimeout(() => client.clear(), 0) }
  }, [client])

  return (
    <QueryClientProvider client={client}>
      <Workspace {...props} />
    </QueryClientProvider>
  )
}

function Workspace({ scope, session, sessionClient }: WorkspaceProps) {
  const locationRoute = useRoute()
  const [route, folderId] = locationRoute.startsWith('personal-files/') ? locationRoute.split('/', 2) : [locationRoute]
  const queryClient = useQueryClient()
  const modules = useModules()
  const overview = useOverview(scope, route === 'overview')
  const { clientId: browserClientId } = useChatBrowser(scope, hasPermission(session, 'agents.read'))
  const { clientId: localFileClientId, status: localFileStatus } = useChatLocalFiles(scope, hasPermission(session, 'agents.read'))
  const { clientId: customClientId, versions: customVersions } = useCustomConnectorBridge(scope, hasPermission(session, 'agents.read'))
  const { clientId: dataClientId } = useChatDataConnector(scope, hasPermission(session, 'agents.read'))

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [route])

  const list = modules.data ?? []
  const current = list.find((item) => item.id === route)
  const loading = modules.isPending
  const failure = modules.error
  const busy = modules.isFetching || overview.isFetching

  function refresh() {
    void queryClient.invalidateQueries()
  }

  function can(permission: string) {
    return hasPermission(session, permission)
  }

  function content() {
    const permission = routePermission(route)
    if (permission && !can(permission)) {
      return (
        <Empty className='min-h-[calc(100dvh-5rem)]'>
          <EmptyHeader>
            <EmptyMedia variant='icon'><ShieldAlert /></EmptyMedia>
            <EmptyTitle>403 · 无权访问</EmptyTitle>
            <EmptyDescription>当前角色没有访问此模块的权限。</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant='outline'><Link to='/chat'>返回首页</Link></Button>
          </EmptyContent>
        </Empty>
      )
    }

    if (loading) {
      return (
        <div className='flex flex-col gap-4' role='status' aria-label='正在加载工作台'>
          <Skeleton className='h-24 w-full' />
          <Skeleton className='h-64 w-full' />
        </div>
      )
    }

    if (failure) {
      return (
        <Alert variant='destructive'>
          <AlertTitle>无法加载工作台</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-3'>
            {failure.message}
            <Button variant='outline' size='sm' onClick={refresh}>
              重新连接
            </Button>
          </AlertDescription>
        </Alert>
      )
    }

    if (!current) {
      return (
        <Empty className='min-h-[calc(100dvh-5rem)]'>
          <EmptyHeader>
            <EmptyMedia variant='icon'><FileQuestion /></EmptyMedia>
            <EmptyTitle>404 · 模块不存在</EmptyTitle>
            <EmptyDescription>无法找到你访问的模块。</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant='outline'><Link to='/chat'>返回首页</Link></Button>
          </EmptyContent>
        </Empty>
      )
    }

    if (route === 'personal-files') return can('uploads.read')
      ? <PersonalFilesPage selectedFolder={folderId ?? null} writable={can('uploads.write')}
        canAddToKnowledge={can('knowledge.read') && can('knowledge.write')} />
      : <Alert><AlertDescription>当前角色无法读取个人网盘</AlertDescription></Alert>
    if (route === 'runtimes') return can('platform.read')
      ? <RuntimesPage key={scope} scope={scope} />
      : <Alert><AlertDescription>当前角色无法查看运行时实例</AlertDescription></Alert>
    if (route === 'overview') {
      if (overview.isPending) return <Skeleton className='h-56 w-full' aria-label='正在加载概览' />
      if (overview.isError && !overview.data) return <Alert variant='destructive'>
        <AlertTitle>无法加载概览</AlertTitle>
        <AlertDescription><Button size='sm' variant='outline' onClick={() => void overview.refetch()}>重新加载</Button></AlertDescription>
      </Alert>
      return (
        <Suspense fallback={<Skeleton className='h-56 w-full' aria-label='正在加载概览' />}>
          <OverviewPage scope={scope} data={overview.data} />
        </Suspense>
      )
    }
    if (route === 'approvals') return <ApprovalsPage scope={scope} canReview={can('approvals.review')} />
    if (route === 'teams') {
      return can('agents.read') ? <ExpertTeamsPage scope={scope} canWrite={can('agents.write')} />
        : <Alert><AlertDescription>当前角色无法查看专家团</AlertDescription></Alert>
    }
    if (route === 'agents') {
      return can('agents.read') ? <AgentsPage scope={scope} canWrite={can('agents.write')} canShare={can('agents.share')} canCreateTeam={can('agents.create_team')} />
        : <Alert><AlertDescription>当前角色无法查看智能体</AlertDescription></Alert>
    }
    if (route === 'skills') {
      return can('agents.read') ? <SkillsPage scope={scope} canWrite={can('agents.write')} canShare={can('skills.share')} canManage={can('skills.manage')} />
        : <Alert><AlertDescription>当前角色无法查看技能库</AlertDescription></Alert>
    }
    if (route === 'chat') return can('agents.read')
      ? <Suspense fallback={<Skeleton className='h-40 w-full' />}>
        <ChatPage key={scope} scope={scope} browserClientId={browserClientId} customClientId={customClientId} dataClientId={dataClientId} localFileClientId={localFileClientId} canUpload={can('uploads.write')} canReadFiles={can('uploads.read')}
          canFeedback={can('agents.write')} />
      </Suspense>
      : <Alert><AlertDescription>当前角色无法使用智能体对话</AlertDescription></Alert>
    if (route === 'workflow') return <WorkflowPage />
    if (route === 'automation') return can('agents.read')
      ? <AutomationPage canWrite={can('agents.write')} />
      : <Alert><AlertDescription>当前角色无法查看自动化任务</AlertDescription></Alert>
    if (route === 'evolution') return can('agents.read')
      ? <EvolutionPage key={scope} scope={scope} canWrite={can('agents.write')} canShare={can('agents.share')}
        canConfigure={can('platform.write')} canUpload={can('uploads.write') && can('uploads.read')}
        canReadFiles={can('uploads.read')} canReadKnowledge={can('knowledge.read')} />
      : <Alert><AlertDescription>当前角色无法查看进化中心</AlertDescription></Alert>
    if (route === 'collaboration') return can('agents.read')
      ? <OperationsPage scope={scope} canWrite={can('agents.write')} />
      : <Alert><AlertDescription>当前角色无法访问任务看板</AlertDescription></Alert>
    if (route === 'knowledge') {
      return <KnowledgePage scope={scope} canWrite={can('knowledge.write')} canShare={can('knowledge.share')}
        canUpload={can('uploads.write') && can('uploads.read')} />
    }
    if (route === 'connectors') return <ConnectorsPage localStatus={localFileStatus} customVersions={customVersions} />
    if (route === 'users') {
      return can('identity.manage') ? <UserDirectoryPage session={session} sessionClient={sessionClient} />
        : <Alert><AlertDescription>当前角色无法访问用户管理</AlertDescription></Alert>
    }
    if (route === 'departments') {
      return can('identity.manage') ? <DepartmentManagement sessionClient={sessionClient} canEdit={can('identity.update_user_status')} />
        : <Alert><AlertDescription>当前角色无法管理部门</AlertDescription></Alert>
    }
    if (route === 'roles') {
      return can('identity.manage') ? <RolePermissionsPage session={session} sessionClient={sessionClient} />
        : <Alert><AlertDescription>当前角色无法管理角色权限</AlertDescription></Alert>
    }
    if (route === 'audit') {
      return can('identity.audit') ? <AuditPage sessionClient={sessionClient} />
        : <Alert><AlertDescription>当前角色无法查看安全审计</AlertDescription></Alert>
    }
    if (route === 'platform')
      return <PlatformSettingsPage scope={scope}
        canRead={can('platform.read')} canWrite={can('platform.write')} />
    return <ResourceListPage key={current.id} item={current} />
  }

  return (
    <LayoutProvider>
      <TooltipProvider delayDuration={0}>
        <SidebarProvider>
          <AppSidebar session={session} sessionClient={sessionClient} />
          <SidebarInset>
            <Header fixed className={route === 'chat' ? 'md:hidden' : undefined}>
              <div className='min-w-0'>
                {route !== 'chat' && <h1 className='truncate text-base font-semibold'>{current?.title ?? '工作台'}</h1>}
                {route === 'personal-files' &&
                  <p className='truncate text-xs text-muted-foreground' title='存放用户上传或智能体工作时产生的文件'>
                    存放用户上传或智能体工作时产生的文件
                  </p>}
              </div>
              <div className='ms-auto flex shrink-0 items-center gap-2'>
                {route === 'overview' && (
                  <Button variant='outline' size='sm' disabled={busy} onClick={refresh}>
                    <RefreshCw className={busy ? 'animate-spin' : undefined} />
                    {busy ? '刷新中' : '刷新'}
                  </Button>
                )}
              </div>
            </Header>
            <Main>{content()}</Main>
          </SidebarInset>
          <Messenger scope={scope} userId={session.user_id} canReadAgents={can("agents.read")} canWriteAgents={can("agents.write")}
            canReadFiles={can("uploads.read")} canWriteFiles={can("uploads.write")} />
        </SidebarProvider>
      </TooltipProvider>
    </LayoutProvider>
  )
}
