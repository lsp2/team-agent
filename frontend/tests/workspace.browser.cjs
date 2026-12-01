// 对新前端做真实浏览器回归。用法：node tests/workspace.browser.cjs <入口URL>
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const chromium = require('@sparticuz/chromium')
const puppeteer = require('puppeteer-core')

const ROUTES = [
  ['overview', '工作台概览'], ['agents', '智能体管理'], ['teams', '专家团'], ['chat', '对话'],
  ['skills', '技能库'], ['connectors', '连接器'], ['knowledge', '知识库'],
  ['collaboration', '任务看板'], ['automation', '自动化'], ['workflow', '工作流'],
  ['business', '业务中心'], ['tasks', '任务中心'], ['evolution', '进化中心'],
  ['platform', '平台配置'], ['tenants', '租户'], ['users', '用户权限'], ['roles', '角色权限'],
  ['external', '外部服务接入'], ['approvals', '审批治理'], ['audit', '安全审计'],
  ['traces', '链路监控'], ['accounts', '服务账号'], ['runtimes', '运行时实例'],
]

async function main() {
  const origin = new URL(process.argv[2]).origin
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-ui-'))
  const browser = await puppeteer.launch({ args: chromium.args, headless: true, executablePath: await chromium.executablePath() })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    const errors = [], foreign = [], api = []
    page.on('pageerror', e => { errors.push(e.message); console.error('Browser error:', e.message) })
    page.on('request', r => {
      const url = new URL(r.url())
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) foreign.push(url.origin)
      if (url.pathname.startsWith('/api/v1/')) api.push(url.pathname)
    })

    await page.setViewport({ width: 1366, height: 768 })
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('input[autocomplete=username]')
    const fixture = {
      tenant_id: process.env.WORKSPACE_UI_TENANT,
      username: process.env.WORKSPACE_UI_USERNAME,
      password: process.env.WORKSPACE_UI_PASSWORD,
    }
    assert.match(fixture.tenant_id ?? '', /^ui-check-[a-f0-9]+$/, 'Use a disposable ui-check tenant')
    assert.ok(fixture.username && fixture.password, 'Browser fixture credentials are required')
    assert.equal(await page.evaluate(async (credentials) => {
      const result = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      })
      return result.status
    }, fixture), 200)
    await page.reload({ waitUntil: 'domcontentloaded' })
    const title = text => page.waitForFunction(t => document.querySelector('h1')?.textContent === t, {}, text)
    const route = async (id, name) => {
      await page.evaluate(i => { location.hash = i }, id)
      try {
        await title(name)
      } catch (error) {
        const state = await page.evaluate(() => ({
          hash: location.hash,
          h1: document.querySelector('h1')?.textContent,
          loading: [...document.querySelectorAll('[aria-busy="true"], [data-loading="true"]')]
            .map(element => ({ tag: element.tagName, text: element.textContent.trim().slice(0, 80) })),
          dialogs: [...document.querySelectorAll('[role="dialog"]')].map(element => element.textContent.trim().slice(0, 100)),
          body: document.body.innerText.slice(0, 500),
        }))
        console.error('ROUTE_WAIT_DIAGNOSTIC', JSON.stringify({ requested: id, expected: name, ...state, api: api.slice(-12), jsErrors: errors }))
        throw error
      }
    }

    await title('工作台概览')
    assert.equal(await page.$$eval('[data-slot="sidebar-group"] a[href^="#"]', links => links.length), 23, '侧栏应有 23 个模块入口')
    assert.ok(await page.evaluate(() => {
      const sidebar = document.querySelector('[data-slot="sidebar"]') ?? document.querySelector('aside')
      const main = document.querySelector('main')
      if (!sidebar || !main) return false
      return sidebar.getBoundingClientRect().right <= main.getBoundingClientRect().left + 1
    }), '内容区应与侧栏不重叠')

    const initialModuleRequests = api.filter(p => p.endsWith('/modules')).length
    assert.ok(initialModuleRequests > 0)
    for (const [id, name] of ROUTES) await route(id, name)
    assert.equal(api.filter(p => p.endsWith('/modules')).length, initialModuleRequests, '路由之间应复用模块目录缓存')

    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control')
    await page.waitForSelector('[role="dialog"] input')
    await page.type('[role="dialog"] input', '知识库')
    await page.waitForSelector('[role="dialog"] a[href="#knowledge"]')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '搜索全部模块', 'Escape 后焦点应回到搜索触发按钮')

    await verifyDirectories(page, route)

    await route('workflow', '工作流')
    await page.evaluate(() => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '运行面板').click())
    await page.waitForFunction(() => document.querySelector('main').textContent.includes('输入参数'))

    await route('knowledge', '知识库')
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent.trim() === '文件预览')
      tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      tab.click()
    })
    const picker = await page.waitForSelector('input[type=file]')
    const txt = path.join(temp, 'test.txt')
    const marker = 'Preview verification 109'
    fs.writeFileSync(txt, marker)
    await picker.uploadFile(txt)
    await page.waitForFunction(text => {
      const visit = root => root.textContent.includes(text) || [...root.querySelectorAll('*')].some(el => el.shadowRoot && visit(el.shadowRoot))
      return visit(document.querySelector('main'))
    }, { timeout: 20000 }, marker)

    for (const width of [1024, 390]) {
      await page.setViewport({ width, height: 844 })
      for (const [id, name] of ROUTES) {
        await route(id, name)
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${id} 在 ${width} 下横向溢出`)
      }
    }

    await page.click('[data-sidebar="trigger"]')
    await page.waitForSelector('[role="dialog"] a[href="#roles"]')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))

    assert.match(await browser.version(), /109\./)
    assert.deepEqual(errors, [])
    assert.deepEqual(foreign, [])
  } finally {
    await browser.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

async function verifyDirectories(page, route) {
  const dialog = '[role="dialog"]'
  const confirmation = '[role="alertdialog"]'
  const fixtureId = 'browser-' + Date.now()
  const memberName = '浏览器验收 ' + fixtureId
  const agentName = '智能体验收 ' + fixtureId
  const templateName = '模板验收 ' + fixtureId

  async function click(label, within = 'body') {
    const handle = await page.waitForFunction((label, within) =>
      [...(document.querySelector(within)?.querySelectorAll('button') ?? [])].find(button => {
        const rect = button.getBoundingClientRect()
        return (button.getAttribute('aria-label') ?? button.textContent.trim()) === label &&
          !button.disabled && button.getClientRects().length > 0 && rect.width > 0 && rect.height > 0 &&
          getComputedStyle(button).visibility !== 'hidden'
      }), {}, label, within)
    await handle.asElement().evaluate(async element => {
      element.scrollIntoView({ block: 'center', inline: 'nearest' })
      const dialog = element.closest('[role="dialog"], [role="alertdialog"]')
      if (dialog) {
        await Promise.all(dialog.getAnimations({ subtree: true }).map(animation =>
          animation.finished.catch(() => undefined)))
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      if (dialog) {
        const rect = element.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        if (hit?.closest('[role="dialog"], [role="alertdialog"]') !== dialog)
          throw new Error('Click target is obscured inside dialog: ' + element.textContent.trim())
      }
    })
    await handle.asElement().click()
    await handle.dispose()
  }

  async function toast(message) {
    const result = await page.waitForFunction((message) => {
      const success = [...document.querySelectorAll('[data-sonner-toast][data-type="success"]')]
        .some(node => node.textContent.trim() === message)
      if (success) return { success: true }
      const errors = [...document.querySelectorAll('[role="dialog"] [role="alert"]')]
        .map(node => node.textContent.trim()).filter(Boolean)
      return errors.length ? { success: false, errors } : false
    }, {}, message).then(handle => handle.jsonValue())
    assert.equal(result.success, true, JSON.stringify(result))
    assert.equal(await page.evaluate((message) =>
      [...document.querySelectorAll('main [role="status"]')].some(node => node.textContent.trim() === message), message), false)
  }

  async function confirm(name) {
    await page.waitForFunction((selector, name) =>
      document.querySelector(selector)?.textContent.includes(name), {}, confirmation, name)
    await click('取消', confirmation)
    await page.waitForSelector(confirmation, { hidden: true })
  }

  await route('roles', '角色权限')
  await page.waitForFunction(() => document.querySelector('table[aria-label="角色目录"]')?.textContent.includes('所有者'))
  await click('查看权限 所有者')
  await page.waitForFunction(() => document.querySelector('[role=dialog]')?.textContent.includes('通配权限'))
  await page.keyboard.press('Escape')
  await page.waitForSelector(dialog, { hidden: true })
  assert.equal(await page.$('[aria-label="删除角色 所有者"]'), null)

  await click('新建角色')
  await page.type(dialog + ' input[name="slug"]', fixtureId)
  await click('保存', dialog)
  await toast('已新建角色')
  await click('编辑权限 ' + fixtureId)
  await page.waitForFunction(() => document.querySelector('[role=dialog]')?.textContent.includes('编辑权限'))
  await click('保存', dialog)
  await toast('已保存角色权限')

  await route('users', '用户权限')
  await page.waitForSelector('table[aria-label="用户目录"] th')
  assert.deepEqual(await page.evaluate(() => {
    const sidebar = document.querySelector('[data-slot="sidebar-inner"]') ?? document.querySelector('[data-sidebar="sidebar"]')
    const inset = document.querySelector('[data-slot="sidebar-inset"]')
    return [getComputedStyle(sidebar).backgroundColor, getComputedStyle(inset).backgroundColor]
  }), ['rgb(255, 255, 255)', 'rgb(255, 255, 255)'])
  await page.setViewport({ width: 1366, height: 465 })
  await click('新建用户')
  await page.waitForFunction(() => {
    const box = document.querySelector('[role=dialog]')?.getBoundingClientRect()
    if (!box) return false
    return [...document.querySelectorAll('table[aria-label="用户目录"] th')].some(cell => {
      const rect = cell.getBoundingClientRect()
      const left = Math.max(box.left, rect.left)
      const right = Math.min(box.right, rect.right)
      const top = Math.max(box.top, rect.top)
      const bottom = Math.min(box.bottom, rect.bottom)
      return left < right && top < bottom &&
        document.elementFromPoint((left + right) / 2, (top + bottom) / 2)?.closest('[role=dialog]')
    })
  })
  await page.type(dialog + ' input[name="username"]', fixtureId)
  await page.type(dialog + ' input[name="display_name"]', memberName)
  await page.type(dialog + ' input[name="password"]', 'temporary-browser-fixture-password')
  await page.select(dialog + ' select[name="role"]', fixtureId)
  await click('保存', dialog)
  await toast('已新建用户')
  await page.setViewport({ width: 1366, height: 768 })
  await click('编辑用户 ' + memberName)
  await page.$eval(dialog + ' input[name="display_name"]', (element) => element.select())
  await page.keyboard.type(memberName + ' edited')
  await click('保存', dialog)
  await toast('已保存用户')

  await route('roles', '角色权限')
  await page.waitForSelector('[aria-label="编辑权限 ' + fixtureId + '"]')
  assert.equal(await page.$('[aria-label="删除角色 ' + fixtureId + '"]'), null, 'Assigned roles must be protected')
  await route('users', '用户权限')
  const userDelete = '删除用户 ' + memberName + ' edited'
  await click(userDelete)
  await confirm(fixtureId)
  await click(userDelete)
  await click('确认删除', confirmation)
  await toast('已删除用户')
  assert.equal(await page.$('button[aria-label="' + userDelete + '"]'), null)

  await route('roles', '角色权限')
  await click('删除角色 ' + fixtureId)
  await confirm(fixtureId)
  await click('删除角色 ' + fixtureId)
  await click('确认删除', confirmation)
  await toast('已删除角色')
  assert.equal(await page.$('button[aria-label="删除角色 ' + fixtureId + '"]'), null)

  await route('agents', '智能体管理')
  await click('新建智能体')
  await page.type(dialog + ' input[maxlength="128"]', agentName)
  await click('保存', dialog)
  await toast('已新建智能体')
  await click('编辑 ' + agentName)
  await click('保存', dialog)
  await toast('已保存智能体')
  await click('删除 ' + agentName)
  await confirm(agentName)
  await click('删除 ' + agentName)
  await click('确认删除', confirmation)
  await toast('已删除智能体')

  const templateTab = await page.waitForFunction(() =>
    [...document.querySelectorAll('[role=tab]')].find(node => node.textContent.trim() === '模板'))
  await templateTab.asElement().click()
  await templateTab.dispose()
  await click('新建模板')
  await page.type(dialog + ' input[maxlength="128"]', templateName)
  await click('保存', dialog)
  await toast('已新建模板')
  await click('删除 ' + templateName)
  await confirm(templateName)
  await click('删除 ' + templateName)
  await click('确认删除', confirmation)
  await toast('已删除模板')

  await route('skills', '技能库')
  await page.waitForSelector('main table th')
  await page.waitForFunction(() => !document.querySelector('main .handsontable'))
}

main().catch(error => { console.error(error); process.exitCode = 1 })
