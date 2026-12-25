import type { RunStep } from './api'

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

export function display(value: unknown): string {
  if (typeof value === 'string') return value
  const obj = record(value)
  if (obj['已截断'] && typeof obj['预览'] === 'string') return obj['预览'] + '\n…（已截断）'
  return JSON.stringify(value, null, 2) ?? ''
}

const actions: Record<string, string> = {
  open: '打开网页', list: '列出标签页', read: '读取网页', click: '点击', drag: '拖动', type: '输入文本',
  select: '选取', copy: '复制', paste: '粘贴', scroll: '滚动', hover: '悬停', keypress: '按键',
  back: '后退', forward: '前进', reload: '刷新网页', wait_for: '等待页面',
}

export function operation(step: RunStep) {
  const input = record(step.input)
  const output = step.output ?? {}
  if (step.name === 'run_skill_script' && text(input.path)) {
    const args = Array.isArray(input.args) ? input.args : []
    return ['python', '-B', input.path, ...args].map(value =>
      typeof value === 'string' && /^[\w./-]+$/.test(value) ? value : JSON.stringify(value)
    ).join(' ')
  }
  if (step.name === 'browser_action') {
    const action = text(input.action)
    const target = input.target_index == null ? '' : ' #' + input.target_index
    const page = text(record(output.page).title) || (input.tab_id == null ? '' : '标签页 ' + input.tab_id)
    const outcome = output.outcome === 'no_visible_change' ? '页面无明显变化'
      : output.outcome === 'unverified' ? '尚未确认' : ''
    return [((Object.prototype.hasOwnProperty.call(actions, action) && actions[action]) || action || step.title) + target, page, outcome].filter(Boolean).join(' · ')
  }
  const object = [input.path, input.name, output.name, input.library, input.q, input.query, input.action]
    .map(text).find(Boolean)
  const summary = step.status === 'completed' && step.detail && step.detail.length <= 70 ? step.detail : ''
  return [...new Set([step.title, object, summary].filter(Boolean))].join(' · ')
}

export type TestCase = { name: string; status: 'passed' | 'failed' | 'skipped'; detail?: string }

// Only accept reported cases, never infer a test or a stack frame from the requested action.
export function testCases(output: Record<string, unknown>): TestCase[] {
  const found: TestCase[] = []
  const report = record(output.test_results ?? output.stdout)
  const cases = output.tests ?? report.tests ?? output.test_results
  if (Array.isArray(cases)) {
    for (const value of cases) {
      const item = record(value)
      const name = text(item.name) || text(item.nodeid) || text(item.title)
      const result = text(item.status ?? item.outcome).toLowerCase()
      if (!name || !/^(passed|failed|error|skipped)$/.test(result)) continue
      const detail = text(item.error) || text(item.message) || text(record(item.call).longrepr)
      found.push({ name, status: result === 'error' ? 'failed' : result as TestCase['status'], detail })
    }
    if (found.length) return found
  }
  for (const line of [text(output.stdout), text(output.stderr)].join('\n').split('\n')) {
    const match = line.trim().match(/^(.+?\.py::.+?)\s+(PASSED|FAILED|ERROR|SKIPPED)(?:\s|$)/)
      ?? line.trim().match(/^(test\S*.*?)\s+\.\.\. (ok|FAIL|ERROR|skipped)(?:\s|$)/)
    if (match) found.push({ name: match[1], status: /^(PASSED|ok)$/.test(match[2]) ? 'passed'
      : /^skipped$/i.test(match[2]) ? 'skipped' : 'failed' })
  }
  return found
}

export function stackFrames(value: string) {
  const lines = value.split('\n').map(line => line.trim()).filter(Boolean)
  const frames = lines.filter(line => /^File ".+", line \d+/.test(line) || /^at .+:\d+(?::\d+)?\)?$/.test(line))
  if (!frames.length) return
  const error = lines.find(line => /^[\w.]+(?:Error|Exception):/.test(line)) ?? lines.find(line => !frames.includes(line) && !line.startsWith('Traceback'))
  return { error, frames }
}
