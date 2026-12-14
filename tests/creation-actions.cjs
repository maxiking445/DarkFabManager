// Run with Vite running and Playwright installed locally with Chromium.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')

async function test() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const entries = Array.from({length: 50}, (_, id) => ({id, roles: [], key: String(id), name: 'Entry ' + id}))
    for (const [width, height] of [[1280,800], [320,568], [568,320]]) {
      const page = await browser.newPage({viewport: {width, height}})
      page.setDefaultTimeout(4000)
      await page.route("https://fonts.googleapis.com/**", route => route.abort())
      await page.route('**/api/**', route => route.fulfill({json: {
        projects: [], tickets: [], runs: [], settings: {}, roles: [], agents: entries, roleCatalog: entries
      }}))
      await page.goto(process.env.APP_URL || 'http://localhost:5173')
      await page.locator('.sidebar button').filter({hasText:'Settings'}).click()
      let position
      for (const name of ['Agent','Role']) {
        await page.getByRole('button', {name: name+'s', exact:true}).click()
        const action = page.getByRole('button', {name:'+ '+name, exact:true})
        await page.getByText('Scheduler', {exact:true}).focus()
        await page.keyboard.press('Tab')
        assert(await action.evaluate(el => el.matches(':focus-visible')))
        const box = await action.boundingBox()
        assert.equal(box.x+box.width, width-18)
        assert.equal(box.y+box.height, height-16)
        assert.deepEqual(box, position ?? box)
        position = box
        const top = await page.locator('main').evaluate(el => {
          if (el.scrollWidth > el.clientWidth) throw Error("Horizontal overflow")
          el.scrollTop = el.scrollHeight
          return el.scrollTop
        })
        assert(top > 0)
        assert.deepEqual(await action.boundingBox(), box)
        const last = await page.locator('.agent-tile, .role-tile').last().boundingBox()
        assert(last.y+last.height <= box.y)
        await action.click()
        const heading = page.getByRole('heading', {name:'New '+name.toLowerCase()})
        await heading.waitFor()
        await page.locator('.modal .icon').click()
        await action.press('Enter')
        await heading.waitFor()
        await page.locator('.modal .icon').click()
        console.log(width, name, box)
      }
      await page.close()
    }
  } finally { await browser.close() }
}
test()
