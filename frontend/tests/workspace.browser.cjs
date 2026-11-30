// Runs against an existing frontend. Pass the origin as argv[2].
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const chromium = require('@sparticuz/chromium')
const puppeteer = require('puppeteer-core')

async function main() {
  const origin = new URL(process.argv[2]).origin
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-ui-'))
  if (process.env.UI_FONT) await chromium.font(process.env.UI_FONT)
  const browser = await puppeteer.launch({ args: chromium.args, headless:true, executablePath:await chromium.executablePath() })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(12000)
    const errors = [], foreign = [], requests = []
    page.on('pageerror', e => { errors.push(e.message); console.error('Browser error:',e.message) })
    page.on('request', r => {
      const u = new URL(r.url())
      if (['http:','https:'].includes(u.protocol) && u.origin !== origin) foreign.push(u.origin)
      if (u.pathname.startsWith('/api/v1/')) requests.push(u.pathname)
    })
    await page.setViewport({width:1366,height:768})
    await page.goto(origin,{waitUntil:'networkidle0'})
    const title = text => page.waitForFunction(t=>document.querySelector('h1')?.textContent===t,{},text)
    async function route(id,name) {
      await page.evaluate(id=>{location.hash=id},id)
      await title(name)
    }
    async function clickText(selector,label) {
      await page.waitForFunction((s,l)=>[...document.querySelectorAll(s)].some(e=>e.textContent.trim()===l),{},selector,label)
      await page.evaluate((s,l)=>[...document.querySelectorAll(s)].find(e=>e.textContent.trim()===l).click(),selector,label)
    }
    await title('工作台概览')
    assert.equal(await page.$$eval('nav[aria-label="工作区"] a',a=>a.length),5)
    assert.equal(await page.$('aside'),null)
    const shot = async name => {
      if (!process.env.UI_SCREENSHOT_DIR) return
      fs.mkdirSync(process.env.UI_SCREENSHOT_DIR,{recursive:true})
      await page.screenshot({path:path.join(process.env.UI_SCREENSHOT_DIR,name+'.png')})
    }
    await shot('overview')
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control')
    await page.waitForSelector('dialog[open] input')
    const catalog = await page.$$eval('dialog a',a=>a.map(e=>({id:e.hash.slice(1),name:e.querySelector('span').textContent})))
    assert.equal(catalog.length,23)
    await page.type('#global-search','知识库')
    assert.ok(await page.$('dialog a[href="#knowledge"]'))
    await page.keyboard.press('Escape')
    for (const m of catalog) await route(m.id,m.name)
    assert.equal(requests.filter(p=>p.endsWith('/modules')).length,1)
    console.log('Check data grid')
    await route('roles','角色权限')
    await page.waitForFunction(()=>document.querySelector('.handsontable')?.textContent.includes('所有者'))
    await clickText('button','授权配置')
    await page.waitForFunction(()=>document.querySelector('main').textContent.includes('角色授权数据尚未接入'))
    console.log('Check workflow inspector')
    await route('workflow','工作流'); await clickText('button','运行面板'); await clickText('button','输出')
    await page.waitForFunction(()=>document.querySelector('main').textContent.includes('输出 JSON'))
    await shot('workflow')
    await route('chat','对话'); await clickText('button','调用预览')
    await clickText('button','浏览器调用')
    await page.waitForFunction(()=>document.querySelector('main').textContent.includes('暂无浏览器调用记录'))
    console.log('Check offline file preview')
    await route('knowledge','知识库'); await clickText('button','文件预览')
    const fileInput = await page.waitForSelector('input[type=file]')
    const txt = path.join(temp,'test.txt')
    const marker = 'Preview verification 109'
    fs.writeFileSync(txt,marker)
    await fileInput.uploadFile(txt)
    await page.waitForFunction(text=>{
      function contains(root) {
        if(root.textContent.includes(text)) return true
        return [...root.querySelectorAll('*')].some(el=>el.shadowRoot && contains(el.shadowRoot))
      }
      return contains(document.querySelector('main'))
    },{timeout:15000},marker)
    const png = path.join(temp,'test.png')
    fs.writeFileSync(png,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII=','base64'))
    await fileInput.uploadFile(png)
    await page.waitForFunction(()=>{
      function hasImage(root) {
        return [...root.querySelectorAll('img')].some(i=>i.complete&&i.naturalWidth===1)
          || [...root.querySelectorAll('*')].some(e=>e.shadowRoot&&hasImage(e.shadowRoot))
      }
      return hasImage(document.querySelector('main'))
    },{timeout:15000})
    await route('overview','工作台概览')
    console.log('Check alova retry')
    let failNext = true
    await page.setRequestInterception(true)
    page.on('request', req=>{
      if(failNext && new URL(req.url()).pathname==='/api/v1/modules') {
        failNext=false; return req.respond({status:503,body:'test'})
      }
      return req.continue()
    })
    await clickText('button','刷新')
    await page.waitForSelector('[role=alert]')
    await clickText('button','重新连接'); await title('工作台概览')
    console.log('Check responsive routes')
    for (const width of [1024,390]) {
      await page.setViewport({width,height:844})
      for (const m of catalog) {
        await route(m.id,m.name)
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),m.id+' overflows at '+width)
      }
    }
    await page.select('#current-module','roles'); await title('角色权限')
    await page.reload({waitUntil:'networkidle0'}); await title('角色权限')
    assert.deepEqual(errors,[]); assert.deepEqual(foreign,[])
    console.log(await browser.version(), '23 routes, 5 spaces, responsive layouts, search, shared state, retry, grid and local file previews verified')
  } finally { await browser.close(); fs.rmSync(temp,{recursive:true,force:true}) }
}
main().catch(e=>{console.error(e);process.exitCode=1})
