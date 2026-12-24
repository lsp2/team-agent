import {
  // Activity,
  BookOpen,
  Bot,
  // BriefcaseBusiness,
  Building2,
  Cable,
  ClipboardCheck,
  ChartNoAxesCombined,
  Folder,
  House,
  // KeyRound,
  ListTodo,
  // ListChecks,
  // Network,
  Hammer,
  ScrollText,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Timer,
  UserRound,
  UsersRound,
  // Workflow,
} from 'lucide-react'
import type { NavGroup } from '@/components/layout/types'

export const navGroups: NavGroup[] = [
  {
    title: '工作台',
    items: [
      { title: '首页', url: '/chat', icon: House },
      { title: '个人网盘', url: '/personal-files', icon: Folder },
      { title: '概览', url: '/overview', icon: ChartNoAxesCombined },
    ],
  },
  {
    title: '智能体',
    items: [
      { title: '智能体', url: '/agents', icon: Bot },
      { title: '专家团', url: '/teams', icon: UsersRound },
      { title: '进化中心', url: '/evolution', icon: Sparkles },
    ],
  },
  {
    title: '能力中心',
    items: [
      { title: '技能库', url: '/skills', icon: Hammer },
      { title: '连接器', url: '/connectors', icon: Cable },
      { title: '知识库', url: '/knowledge', icon: BookOpen },
    ],
  },
  {
    title: '任务运营',
    items: [
      { title: '协作任务', url: '/collaboration', icon: ListTodo },
      { title: '自动化', url: '/automation', icon: Timer },
      // { title: '工作流', url: '/workflow', icon: Workflow },
      // { title: '业务中心', url: '/business', icon: BriefcaseBusiness },
      // { title: '任务中心', url: '/tasks', icon: ListChecks },
    ],
  },
  {
    title: '平台治理',
    requiredPermission: 'platform.read',
    items: [
      { title: '平台配置', url: '/platform', icon: SlidersHorizontal },
      { title: '部门管理', url: '/departments', icon: Building2 },
      { title: '用户管理', url: '/users', icon: UserRound },
      { title: '角色权限', url: '/roles', icon: ShieldCheck },
      // { title: '外部服务接入', url: '/external', icon: Network },
      { title: '审批治理', url: '/approvals', icon: ClipboardCheck },
      { title: '安全审计', url: '/audit', icon: ScrollText },
      // { title: '链路监控', url: '/traces', icon: Activity },
      // { title: '服务账号', url: '/accounts', icon: KeyRound },
      { title: '运行时实例', url: '/runtimes', icon: Server },
    ],
  },
]

export function routePermission(route: string) {
  return navGroups.find((group) => group.items.some((item) => item.url === '/' + route))?.requiredPermission
}
