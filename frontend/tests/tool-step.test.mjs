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
    assert.match(html, /office_write_word/)
    assert.match(html, /参数[\s\S]*test.docx[\s\S]*错误[\s\S]*第 99 节不存在[\s\S]*请调整节号/)
    assert.equal(html.match(/data-slot="code-block-content"/g)?.length, 2)
  } finally {
    await server.close()
  }
})
