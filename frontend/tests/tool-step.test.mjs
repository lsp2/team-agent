import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('tool failures show actionable input and error details in separate sections', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { ToolStep } = await server.ssrLoadModule('/src/features/chat/tool-step.tsx')
    const html = renderToStaticMarkup(createElement(ToolStep, { step: {
      id: 'step1', kind: 'tool', name: 'office_write_word', title: '生成 Word', status: 'failed',
      input: { name: 'test.docx' }, detail: '第 99 节不存在', output: { hint: '请调整节号' },
    } }))
    assert.match(html, /aria-expanded="true"/)
    assert.match(html, /data-slot="trace-line"/)
    assert.doesNotMatch(html, /data-slot="(badge|tool|card)"/)
    assert.match(html, /office_write_word/)
    assert.match(html, /参数[\s\S]*test.docx[\s\S]*错误[\s\S]*第 99 节不存在[\s\S]*请调整节号/)
    assert.equal(html.match(/data-slot="code-block-content"/g)?.length, 2)
    const render = step => renderToStaticMarkup(createElement(ToolStep, { step: {
      id: 's', kind: 'tool', name: 'run_skill_script', title: '运行技能脚本', status: 'failed',
      input: { path: 'scripts/demo.py', args: ['--check'] }, ...step,
    } }))
    const terminal = render({output: {exit_code: 1, stdout: "ready", stderr:
      'Traceback (most recent call last):\n  File "/work/package/scripts/demo.py", line 27, in main\nValueError: invalid'}})
    assert.match(terminal, /scripts\/demo.py.*--check/)
    assert.match(terminal, /ready/)
    assert.match(terminal, /退出码 1/)
    assert.match(terminal, /<ol[\s>]/)
    assert.match(terminal, /ValueError: invalid/)
    const tests = render({output: { exit_code: 1, stdout: 'test_a.py::test_ok PASSED\ntest_a.py::test_bad FAILED', stderr: 'AssertionError: mismatch' }})
    assert.match(tests, /2 项测试.*1 项失败/)
    assert.match(tests, /test_ok/)
    assert.match(tests, /test_bad/)
    assert.match(tests, /mismatch/)
    assert.match(render({status:'completed', name:'office_write_word', title:'生成 Word',
      input:{name:'报告.docx'}, output:{name:'报告.docx',size:1024}}), /报告.docx/)
    const old = render({name:'local_file_manage', title:'本地文件', status:'completed', input:undefined, detail:'已写入'})
    assert.match(old, /已写入/)
    assert.doesNotMatch(old, /undefined|暂无结果/)
  } finally {
    await server.close()
  }
})
