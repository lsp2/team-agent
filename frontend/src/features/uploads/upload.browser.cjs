// Run against a dev build with the workspace's Puppeteer and Chromium tools.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const chromium = require('@sparticuz/chromium')
const puppeteer = require('puppeteer-core')

const partSize = 5 * 1024 ** 2
const uploadId = '4bebfebd-4705-4e65-9cd8-ca384f3919d2'
const payload = Buffer.alloc(partSize + 4, 37)
const accepted = []
const requests = []
let failSecond = true

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-upload-ui-'))
  const file = path.join(temp, 'resume.bin')
  fs.writeFileSync(file, payload)
  const browser = await puppeteer.launch({
    args: chromium.args, headless: true, executablePath: await chromium.executablePath(),
  })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20000)
    await page.setRequestInterception(true)
    function view(completed = false) {
      return {
        id: uploadId, name: 'resume.bin', size: payload.length, content_type: 'application/octet-stream',
        part_size: partSize, part_count: 2, parts: completed ? [] : accepted,
        status: completed ? 'completed' : 'active', expires_at: '2099-01-01T00:00:00Z',
        bucket: completed ? 'fixture' : null, object_key: completed ? 'fixture/file' : null,
        etag: completed ? 'fixture' : null,
      }
    }

    page.on('request', async (request) => {
      const pathname = new URL(request.url()).pathname
      const respond = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) })
      if (pathname === '/api/v1/auth/me') return respond({
        tenant_id: 'fixture', user_id: 'author', display_name: 'Fixture', role: 'developer',
        permissions: ['uploads.read', 'uploads.write', 'knowledge.read', 'knowledge.write'],
      })
      if (pathname === '/api/v1/modules') return respond([
        { id: 'knowledge', title: '知识库', stage: 'Beta', entries: [], group: 'capabilities' },
      ])
      if (pathname === '/api/v1/integrations/status') return respond({ model_configured: false, knowledge_configured: false })
      if (pathname === '/api/v1/connectors/local') return respond({ enabled: false, providers: [], capabilities: [] })
      if (pathname === '/api/v1/uploads') return respond(view(), 201)
      if (pathname === '/api/v1/uploads/' + uploadId) return respond(view())
      const part = pathname.match(/\/parts\/(\d+)$/)
      if (part) {
        const number = Number(part[1])
        requests.push(number)
        if (number === 2 && failSecond) return respond({ detail: 'fixture interrupted' }, 502)
        const data = payload.subarray((number - 1) * partSize, number * partSize)
        const digest = crypto.createHash('sha256').update(data).digest('hex')
        assert.equal(request.headers()['x-part-sha256'], digest)
        const stored = { number, size: data.length, sha256: digest }
        accepted.push(stored)
        return respond(stored)
      }
      if (pathname.endsWith('/complete')) {
        assert.deepEqual(accepted.map((part) => part.number), [1, 2])
        return respond(view(true))
      }
      return request.continue()
    })

    const click = async (label) => {
      await page.waitForFunction(text => [...document.querySelectorAll('button')].some(
        button => button.textContent.trim() === text && !button.disabled,
      ), {}, label)
      await page.evaluate(text => [...document.querySelectorAll('button')].find(
        button => button.textContent.trim() === text && !button.disabled,
      ).click(), label)
    }

    await page.goto(new URL('/#knowledge', process.argv[2]).href)
    assert.equal(await page.evaluate(() => isSecureContext), false)
    const uploadInput = 'input[type=file]'
    await (await page.waitForSelector(uploadInput)).uploadFile(file)
    await click('开始上传')
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('fixture interrupted'))
    assert.deepEqual(requests, [1, 2])

    failSecond = false
    await page.reload()
    await (await page.waitForSelector(uploadInput)).uploadFile(file)
    await click('继续上传')
    await page.waitForFunction(() => [...document.querySelectorAll('[data-sonner-toast][data-type="success"]')].some(
      status => status.textContent.includes('已上传 resume.bin'),
    ))
    assert.deepEqual(requests, [1, 2, 2], 'browser must only re-send the failed part after reload')
    console.log('Upload resumed in Chromium over HTTP after reload; accepted part was not re-sent.')
  } finally {
    await browser.close()
    fs.unlinkSync(file)
    fs.rmdirSync(temp)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
