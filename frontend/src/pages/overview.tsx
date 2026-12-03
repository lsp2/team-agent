import { ArrowRight, Boxes, ChartColumn, ClipboardCheck, History, MessageSquare } from 'lucide-react'
import { Link } from '@/lib/router'
import { ModuleIcon } from '@/components/module-icon'
import { Panel } from '@/components/panel'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import type { IntegrationStatus } from '@/state/queries'

const metrics = [
  { name: '会话总数', icon: MessageSquare },
  { name: '活跃智能体', icon: ChartColumn },
  { name: '智能体总数', icon: Boxes },
  { name: '配置待审批', icon: ClipboardCheck },
]

const flow = [
  { id: 'workflow', title: '工作流', detail: '定义节点与输入参数' },
  { id: 'business', title: '业务中心', detail: '绑定工作流与交付目标' },
  { id: 'tasks', title: '任务中心', detail: '查看任务实例与执行结果' },
]

const shortcuts = [
  { id: 'agents', title: '智能体管理' },
  { id: 'knowledge', title: '知识库' },
  { id: 'collaboration', title: '任务看板' },
]

export function OverviewPage({ services }: { services: IntegrationStatus }) {
  const serviceRows = [
    { id: 'platform', name: '模型服务', value: services.model_configured ? '已配置地址' : '未配置' },
    {
      id: 'knowledge',
      name: '知识库检索',
      value: services.knowledge_configured ? 'BM25 可用' : '暂不可用',
    },
    { id: 'connectors', name: '本地化插件', value: '查看接口' },
  ]

  return (
    <div className='flex flex-col gap-5'>
      <div className='grid gap-5 xl:grid-cols-[minmax(0,2.1fr)_minmax(270px,1fr)]'>
        <Card className='gap-0 overflow-hidden py-0'>
          <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-2'>
            <h2 className='text-base font-semibold'>运行概况</h2>
            <span id='metric-state' className='text-xs text-muted-foreground'>
              统计服务尚未接入
            </span>
          </CardHeader>
          <CardContent className='px-2 pb-4 pt-3'>
            <section
              aria-label='运行指标'
              aria-describedby='metric-state'
              className='grid grid-cols-2 sm:grid-cols-4'
            >
              {metrics.map((metric, index) => (
                <div
                  key={metric.name}
                  className={`px-3 py-1 sm:px-4 ${index ? 'sm:border-l' : ''}`}
                >
                  <div className='flex items-center gap-2 text-xs text-muted-foreground'>
                    <metric.icon className='size-4' />
                    {metric.name}
                  </div>
                  <strong className='mt-2 block text-[30px] font-medium leading-9'>—</strong>
                </div>
              ))}
            </section>
          </CardContent>
        </Card>

        <Card className='flex flex-col justify-between gap-0 bg-accent/55 py-0'>
          <div className='flex items-center gap-3 p-5'>
            <span className='grid size-10 place-items-center rounded-xl border border-primary/15 bg-card text-primary'>
              <MessageSquare className='size-5' />
            </span>
            <h2 className='text-base font-semibold'>对话工作区</h2>
          </div>
          <div className='flex items-center justify-between gap-3 px-5 pb-5'>
            <p className='text-sm text-muted-foreground'>会话与调用预览</p>
            <Button asChild size='sm'>
              <Link to='/chat'>
                进入对话
                <ArrowRight />
              </Link>
            </Button>
          </div>
        </Card>
      </div>

      <div className='grid gap-5 xl:grid-cols-[minmax(0,2.1fr)_minmax(270px,1fr)]'>
        <div className='flex min-w-0 flex-col gap-5'>
          <Panel title='业务执行路径'>
            <div className='grid gap-2 md:grid-cols-3'>
              {flow.map((step) => (
                <Link
                  key={step.id}
                  to={'/' + step.id}
                  className='group relative rounded-lg border bg-card p-4 hover:border-primary/40 hover:bg-accent/30'
                >
                  <div className='mb-4 flex items-center justify-between'>
                    <ModuleIcon id={step.id} className='size-5 text-primary' />
                    <ArrowRight className='size-4 text-muted-foreground group-hover:text-primary' />
                  </div>
                  <h3 className='font-semibold'>{step.title}</h3>
                  <p className='mt-1 text-xs leading-5 text-muted-foreground'>{step.detail}</p>
                </Link>
              ))}
            </div>
          </Panel>

          <Panel
            title='最近运行记录'
            action={
              <Button asChild variant='link' size='sm' className='h-auto p-0'>
                <Link to='/runtimes'>
                  运行时实例
                  <ArrowRight />
                </Link>
              </Button>
            }
          >
            <div className='flex items-center justify-center gap-2 rounded-lg bg-muted py-7 text-muted-foreground'>
              <History className='size-5' />
              运行记录尚未接入
            </div>
          </Panel>
        </div>

        <div className='flex min-w-0 flex-col gap-5'>
          <Panel title='服务接入'>
            <dl className='divide-y'>
              {serviceRows.map((row) => (
                <div key={row.id} className='flex min-h-11 items-center justify-between gap-3 py-2'>
                  <dt>{row.name}</dt>
                  <dd>
                    <Link
                      to={'/' + row.id}
                      aria-label={`${row.name}，${row.value}`}
                      className='flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary'
                    >
                      {row.value}
                      <ArrowRight className='size-3.5' />
                    </Link>
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>

          <Panel title='常用模块'>
            <div className='flex flex-wrap gap-2'>
              {shortcuts.map((item) => (
                <Button key={item.id} asChild variant='outline' size='sm'>
                  <Link to={'/' + item.id}>
                    <ModuleIcon id={item.id} className='size-4' />
                    {item.title}
                  </Link>
                </Button>
              ))}
            </div>
          </Panel>
        </div>
      </div>

      <div className='grid gap-5 md:grid-cols-2'>
        <Panel title='资源分布'>
          <p className='flex items-center gap-3 text-muted-foreground'>
            <Boxes className='size-5' />
            资源统计尚未接入
          </p>
        </Panel>
        <Panel title='模型用量'>
          <p className='flex items-center gap-3 text-muted-foreground'>
            <ChartColumn className='size-5' />
            用量统计尚未接入
          </p>
        </Panel>
      </div>

      <div className='flex items-center gap-3 text-xs text-muted-foreground'>
        <Badge variant='outline'>首期框架</Badge>
        模块目录由后端统一发布，业务页面在接入真实服务前显示空状态。
      </div>
    </div>
  )
}
