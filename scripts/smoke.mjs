import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

// Run against the local fixture app started by pnpm dev. Chrome can be supplied by CI.
const origin = process.env.SMOKE_URL ?? 'http://127.0.0.1:5173'
const options = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }
const browser = await chromium.launch(options)
try {
  for (const [name, viewport] of Object.entries({
    desktop: { width: 1440, height: 1000 },
    mobile: { width: 390, height: 844 },
  })) {
    const page = await browser.newPage({ viewport })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const overview = await (await page.request.get(origin + '/v1/overview')).json()
    assert.equal(
      overview.snapshot.source,
      'fixture',
      'Run this check against the synthetic three-venue dashboard',
    )
    await page.goto(origin)
    await page.getByText('25.0% long', { exact: true }).waitFor()
    await page.locator('.wallet-link').first().waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    if (process.env.SCREENSHOT_DIR) {
      await mkdir(process.env.SCREENSHOT_DIR, { recursive: true })
      await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `qa-${name}.png`) })
    }
    await page.getByRole('link', { name: 'View all wallets' }).click()
    await page.getByRole('combobox', { name: 'Sort wallets' }).selectOption('largest')
    await page.waitForURL(/sort=largest/)
    await page.locator('.wallet-link').first().click()
    await page.getByRole('heading', { name: 'Open positions', exact: true }).waitFor()
    assert.equal(new URL(page.url()).searchParams.get('snapshot'), overview.snapshot.id)
    assert.equal(await page.getByRole('columnheader', { name: 'Venue / native account' }).count(), 1)
    assert.deepEqual(errors, [])
    console.log(`${name} overview, ranking and native-position drilldown passed`)
    await page.close()
  }
} finally {
  await browser.close()
}
