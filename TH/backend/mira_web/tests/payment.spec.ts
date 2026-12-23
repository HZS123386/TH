import { test, expect, type Page } from '@playwright/test'
import { setTimeout as delay } from 'node:timers/promises'
import { words } from '../src/content'
import type { Status } from '../src/services/payment'

test.skip(!process.env.MIRA_WALLET_PORT, 'Requires the isolated Mira test wallet')
test.use({ viewport: { width: 390, height: 844 } })

const origin = 'http://127.0.0.1:' + Number(process.env.MIRA_WALLET_PORT)
const button = (page: Page, name: string) => page.locator('[data-action="' + name + '"]')

function observeActivity(page: Page) {
  const seen = new Map<string, {event: string; button?: string; report_id?: string}>()
  page.on('request', req => {
    if (!req.url().endsWith('/api/tarot/activity')) return
    for (const item of req.postDataJSON().observations) seen.set(item.id, item)
  })
  return {seen, count: (key: string) => [...seen.values()].filter(item => item.event === key).length}
}

async function openTestWallet(page: Page, action = 'checkout') {
  if (action !== 'pay') await expect(page.locator('#mn-checkout-sheet[open]')).toHaveCount(0)
  await button(page, action).click()
  await expect(page.getByRole('button', { name: '模拟支付成功' })).toBeVisible()
  expect(page.url()).toContain('/api/tarot/payment/test-wallet/')
  expect(page.context().pages()).toHaveLength(1)
}

async function returnToChat(page: Page, paid: boolean) {
  if (paid) await page.getByRole('button', { name: '模拟支付成功' }).click()
  else await page.getByRole('link', { name: '返回报告（未付款）' }).click()
  await page.waitForURL(url => url.pathname === '/tarot/mira/')
  expect(page.context().pages()).toHaveLength(1)
}

// The guard, checkout and wallet returns share the payment endpoint's 30 requests/minute.
let nextWallet = 0
test.beforeEach(async () => {
  if (Date.now() < nextWallet) await delay(nextWallet - Date.now())
  nextWallet = Date.now() + 7500
})

async function checkout(page: Page, language: 'zh' | 'th' = 'zh', free: string[] = [], question?: string, site = origin) {
  const options = await page.request.get(origin + '/api/tarot/payment')
  expect(options.status()).toBe(200)
  expect((await options.json()).test_mode).toBe(true)
  await page.goto(site + '/tarot/mira/')
  await page.locator('[data-locale="' + language + '"]').click()
  await page.locator('select').selectOption('timeline')
  for (let i = 0; i < 3; i++) await page.locator('[data-wheel-offset="0"]').click()
  await button(page, 'ask-stage').click()
  await page.locator('#mn-initial-question').fill(question ?? words[language].questionExamples[0])
  await page.locator('.mn-initial-form [type="submit"]').click()
  await expect(page.locator('[data-library-scene]')).toHaveAttribute('data-library-scene', question ? 'roxy_general' : 'love_next_3_months')
  for (const [index, text] of free.entries()) {
    await page.locator('#mn-own-question').fill(text)
    await page.locator('.mn-send').click()
    await expect(page.locator('.mn-reply')).toHaveCount(index + 1)
  }
  if (free.length === 2) {
    await expect(page.locator('.mn-compose')).toBeHidden()
    await expect(page.locator('.mn-closeout button')).toHaveCount(1)
    await expect(button(page, 'closeout-line')).toBeVisible()
    await expect(page.locator('.mn-closeout-guide')).toContainText(words[language].offerGuide(words[language].unlock))
    await expect(button(page, 'checkout')).toBeInViewport({ ratio: 1 })
  }
  await expect(button(page, 'checkout')).toBeEnabled()
  await expect(page.locator('#mn-checkout-sheet[open]')).toHaveCount(0)
}

// Exercise the production hostname against localhost only. Neither Meta nor the live wallet is contacted.
const miraSite = 'https://fatetarot.top'
const pixelId = '3066242873717743'
const clickEvent = 'AddToCart'

async function isolatedPixel(page: Page, sdk: boolean) {
  const scripts: string[] = []
  const pixels: URL[] = []
  const methods: string[] = []
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.href === 'https://connect.facebook.net/en_US/fbevents.js') {
      scripts.push(url.href)
      if (!sdk) return route.abort()
      return route.fulfill({ contentType: 'application/javascript', body:
        'window.fbq.callMethod = (...args) => window.fbq.queue.push(args)' })
    }
    if (url.origin === 'https://www.facebook.com' && url.pathname === '/tr') {
      pixels.push(url)
      return route.fulfill({ status: 204 })
    }
    if (url.origin !== miraSite) return route.abort()
    if (url.pathname === '/api/tarot/payment') {
      if (req.method() === 'GET' && sdk) return route.fulfill({ json: { enabled: false, reason: 'provider_unconfigured' } })
      if (req.method() === 'POST') {
        methods.push(req.postDataJSON().method)
        return route.fulfill({ json: { state: 'pending', wallet_state: 'check_only', amount: 3200 } })
      }
    }
    const response = await route.fetch({ url: origin + url.pathname + url.search, maxRedirects: 0,
      headers: { ...req.headers(), origin, referer: origin + '/tarot/mira/' } })
    return route.fulfill({ response })
  })
  return { scripts, pixels, methods }
}

test('Mira pixel counts only trusted bottom unlock taps once each', async ({page}) => {
  const {scripts, pixels} = await isolatedPixel(page, true)
  await checkout(page, 'zh', [], undefined, miraSite)
  const calls = () => page.evaluate(() => window.fbq?.queue)
  const initial = [['set', 'autoConfig', false, pixelId], ['init', pixelId], ['trackSingle', pixelId, 'PageView']]
  const click = ['trackSingle', pixelId, clickEvent]
  expect(scripts).toHaveLength(1)
  expect(await calls()).toEqual(initial)
  await button(page, 'cards').click()
  await expect(button(page, 'cards')).toHaveAttribute('data-opens-payment', 'true', {timeout:10000})
  await button(page, 'cards').click()
  await button(page, 'checkout-return').click()
  await button(page, 'checkout').evaluate(el => (el as HTMLButtonElement).click())
  await button(page, 'checkout-return').click()
  expect(await calls()).toEqual(initial)
  // Thai is handled by the merchant's automatic rule. The website sends only Chinese taps.
  for (const lang of ['zh', 'th', 'zh']) {
    await page.locator('[data-locale="' + lang + '"]').click()
    await button(page, 'checkout').click()
    await button(page, 'checkout-return').click()
    if (lang === 'th') expect(await calls()).toEqual([...initial, click])
  }
  expect(await calls()).toEqual([...initial, click, click])
  expect(pixels).toHaveLength(0)
  await page.reload()
  await expect(button(page, 'checkout')).toBeVisible()
  expect(await calls()).toEqual(initial)
  await page.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl', {value:true}))
  await page.reload()
  await button(page, 'checkout').click()
  await expect(button(page, 'checkout-return')).toBeVisible()
  expect(scripts).toHaveLength(2)
  expect(pixels).toHaveLength(0)
})

test('Mira pixel SDK unavailable during TrueMoney checkout never doubles a click or counts checking', async ({page}) => {
  const {scripts, pixels, methods} = await isolatedPixel(page, false)
  await checkout(page, 'th', [], undefined, miraSite)
  const unlock = button(page, 'checkout')
  await expect(unlock).toContainText('฿32')
  await unlock.click()
  await expect(button(page, 'checkout-return')).toBeVisible()
  expect(scripts).toHaveLength(1)
  expect(methods).toEqual(['FM_ANTOM_TRUEMONEY'])
  await button(page, 'checkout-return').click()
  await expect(unlock).toContainText(words.th.check)
  await unlock.click()
  await expect(button(page, 'checkout-return')).toBeVisible()
  expect(pixels).toHaveLength(0)
  expect(await page.evaluate(() => window.fbq?.queue.length)).toBe(3)
  await page.reload()
  await expect.poll(() => pixels.length).toBe(1)
  expect(pixels[0].searchParams.get('id')).toBe(pixelId)
  expect(pixels[0].searchParams.get('ev')).toBe('PageView')
  expect(pixels[0].searchParams.get('dl')).toBe(miraSite + '/tarot/mira/')
  expect(pixels[0].href).not.toContain('MIRA-')
  expect(methods).toEqual(['FM_ANTOM_TRUEMONEY'])
})

test('Mira can pay before the first preview frame and restore the verified report without a preview stream', async ({ page }) => {
  const question = '我和最好的朋友因为一场误会，已经两个月没说话了。下周在同学聚会上又要见面了，如果我先跟她打招呼，我们还能像以前那样亲近吗？'
  let submitted = 0
  let options = 0
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/payment?entry=mira')) submitted++
    if (request.method() === 'GET' && request.url().includes('/payment?entry=mira')) options++
  })
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/tarot/readings?library_only=true', async route => {
    await held
    await route.abort().catch(() => {})
  })
  try {
    await checkout(page, 'zh', [], question)
    await expect(page.locator('[data-card-part]:visible')).toHaveCount(0)
    const draft = page.locator('#mn-own-question')
    await draft.click()
    await expect(draft).toBeFocused()
    await page.keyboard.insertText('先写下我的追问')
    await expect(button(page, 'send')).toBeDisabled()
    await draft.press('Enter')
    await expect(draft).toHaveValue('先写下我的追问')
    await expect(page.locator('.mn-dock-actions button')).toHaveCount(1)
    expect(options).toBe(1)
    await openTestWallet(page)
    await returnToChat(page, true)
    await expect(page.locator('[data-report-summary]')).toBeVisible({timeout: 20000})
    await expect(page.locator('[data-remainder]:visible')).toHaveCount(3)
    await expect(page.locator('[data-report-do] li')).toHaveCount(3)
    expect(submitted).toBe(1)
    // The return is a new document with a fresh options request, but no second checkout.
    expect(options).toBe(2)
  } finally {
    release()
  }
})

test('a lost final frame recovers the saved preview once without blocking direct checkout', async ({ page }) => {
  const requests: string[] = []
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/tarot/readings?library_only=true', async route => {
    const request = route.request()
    requests.push(request.postData()!)
    if (requests.length === 1) {
      const response = await route.fetch()
      const frames = (await response.text()).split('\n\n').filter(Boolean)
      expect(JSON.parse(frames.pop()!.slice(5)).type).toBe('result')
      await route.fulfill({ contentType: 'text/event-stream', body: frames.join('\n\n') + '\n\n' })
      return
    }
    expect(request.headers().accept).not.toBe('text/event-stream')
    await wait
    await route.continue()
  })
  try {
    await checkout(page, 'zh', [], '上次聚会后我和朋友有点尴尬，这个周末我能主动找她聊一聊吗？')
    await expect.poll(() => requests.length).toBe(2)
    await expect(page.locator('[data-card-part]:visible')).toHaveCount(3)
    const opening = await page.locator('.mn-insight').textContent()
    await expect(button(page, 'retry-preview')).toHaveCount(0)
    await expect(button(page, 'checkout')).toBeEnabled()
    release()
    await expect(button(page, 'send')).toBeEnabled()
    await expect(page.locator('.mn-insight')).toHaveText(opening!)
    await expect(button(page, 'retry-preview')).toHaveCount(0)
    expect(requests).toEqual([requests[0], requests[0]])
    const offer = page.locator('.mn-purchase-bubble')
    await expect(offer).toBeVisible()
    await expect(offer.locator('.mn-purchase-copy')).toHaveText(words.zh.offerBody(3))
    await expect(offer.locator('.mn-purchase-guide')).toHaveText('点击下方「解锁完整解读」按钮进行支付。')
    await expect(offer.locator('button')).toHaveCount(0)
    await expect(button(page, 'checkout')).toContainText(words.zh.unlock)
    await expect(button(page, 'checkout')).toContainText('฿32')
    await openTestWallet(page, 'cards')
  } finally {
    release()
  }
})

test('verified Mira cards survive reload, report retry and wallet return before the summary', async ({page, browser}) => {
  const question = '我和最好的朋友因为一场误会，已经两个月没说话了。下周在同学聚会上又要见面了，如果我先跟她打招呼，我们还能像以前那样亲近吗？'
  const response = page.waitForResponse(r => r.url().includes('/readings?library_only=true')
    && r.request().postDataJSON().language === 'zh')
  // Fix the preview text for the simulated incremental paid responses below.
  const headline = '先试着说一句简单的问候。'
  const card_previews = ['看看过去的误会。', '留意对方当下的回应。', '给彼此说话的空间。']
  await page.route('**/api/tarot/readings?library_only=true', route => {
    expect(route.request().headers().accept).toBe('text/event-stream')
    const report = { source:'word', language:'zh', summary:headline, card_previews, base_meanings:card_previews }
    return route.fulfill({ contentType:'text/event-stream', body:'data: ' + JSON.stringify({type:'result', report}) + '\n\n' })
  })
  const actions: string[] = []
  page.on('request', req => {
    if (req.url().endsWith('/api/tarot/activity')) {
      expect(req.postData()).not.toContain(question)
      actions.push(...req.postDataJSON().observations.map((item:{event:string}) => item.event))
    }
  })
  let status: Status = {state:'paid_generating'}
  let orders = 0
  await page.route('**/api/tarot/payment**', async route => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({json:{
      test_mode:true, enabled:true, ai_enabled:true, methods:['FM_ANTOM_TRUEMONEY'], amount:3200,
    }})
    if (req.url().endsWith('?entry=mira')) orders++
    if (req.url().includes('retry_report=true')) status.state = 'paid_generating'
    return route.fulfill({json:status})
  })
  await checkout(page, 'zh', [], question)
  const preview = await response
  await expect.poll(() => actions.includes('preview_visible')).toBe(true)
  const {cards, spread_id, draw_reference}: {cards:{id:number; reversed:boolean}[]; spread_id:string; draw_reference:{report_id:string}} = preview.request().postDataJSON()
  const parts = cards.map((pick, i) => ({
    ...pick, keyword:'关键词' + i, interpretation:'这段是第' + (i+1) + '张牌的付费续写。',
  }))
  const progress: NonNullable<Status['card_progress']> = {language:'zh', headline, card_previews, cards:[]}
  status.card_progress = progress
  await button(page, 'checkout').click()
  await expect(page.getByText(words.zh.writingCard(1,3))).toBeVisible()
  await expect(button(page,'cards')).toContainText(words.zh.cardProgress(0,3))
  await expect(page.locator('[data-card-part]:visible')).toHaveText(card_previews)
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
  await expect(button(page, 'pay')).toBeHidden()
  progress.cards = parts.slice(0,1)
  await expect(page.locator('[data-remainder]:visible')).toHaveText([parts[0].interpretation], {timeout:6000})
  await expect(page.locator('[data-remainder="0"]')).toBeInViewport()
  await expect(page.locator('.mn-card-detail h4')).toHaveText([parts[0].keyword])
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-remainder]:visible')).toHaveText([parts[0].interpretation])
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  progress.cards = [{...parts[0], reversed:!parts[0].reversed},parts[1]]
  await button(page, 'check-payment').click()
  await expect(page.getByText(words.zh.invalidReport)).toBeVisible()
  await expect(page.locator('[data-remainder]:visible')).toHaveText([parts[0].interpretation])
  progress.cards = parts.slice(0,1)
  status.state = 'paid_report_failed'
  await button(page, 'check-payment').click()
  await expect(button(page, 'retry-paid-report')).toBeVisible()
  progress.cards = parts.slice(0,2)
  await button(page, 'retry-paid-report').click()
  await expect(page.getByText(words.zh.writingCard(3,3))).toBeVisible()
  const other = await browser.newPage({viewport:{width:320,height:568}})
  try {
    await other.route('**/api/tarot/payment/status**', r => r.fulfill({json:{
      ...status,report:{language:'zh',question,cards,spread_id},
    }}))
    await other.goto(origin+'/tarot/mira/?payment_return=1&id='+draw_reference.report_id+'#payment-return='+'b'.repeat(64))
    await expect(other.locator('.mn-card-part')).toHaveText(card_previews.map((part:string,i:number) => part+(progress.cards[i]?.interpretation??'')))
    await expect(other.locator('[data-report-summary]')).toHaveCount(0)
    expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  } finally { await other.close() }
  progress.cards = parts
  await button(page, 'check-payment').click()
  await expect(page.getByText(words.zh.writingSummary)).toBeVisible()
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  const reading = {source:'word' as const,language:'zh' as const,headline,summary:'整体判断',synthesis:['综合解读'],next_step:'行动建议',
    cards:progress.cards.map((c,i)=>({...c,interpretation:card_previews[i]+c.interpretation})),
    guidance:{stages:['一','二','三'],week:['甲','乙','丙','丁'],farewell:'寄语'}}
  status = {state:'paid',reading:{...reading,cards:reading.cards.map((card,i)=>i ? card : {...card,keyword:'错误改写'})}}
  await button(page, 'check-payment').click()
  await expect(page.getByText(words.zh.invalidReport)).toBeVisible()
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  await expect(page.locator('.mn-card-detail h4').first()).toHaveText(parts[0].keyword)
  expect(actions).not.toContain('full_visible')
  status = {state:'paid',reading}
  await button(page, 'check-payment').click()
  await expect(page.locator('[data-report-summary]')).toHaveText(reading.summary)
  await expect(page.locator('[data-remainder]:visible')).toHaveText(parts.map(c=>c.interpretation))
  await expect(page.getByText(words.zh.writingSummary)).toHaveCount(0)
  expect(orders).toBe(1)
  await expect.poll(() => actions.includes('full_visible')).toBe(true)
  expect(actions.filter(name => name === 'payment_submit')).toHaveLength(1)
  expect(actions).not.toContain('wallet_return')
})

test('unpaid return, same TrueMoney order, verified unlock and cross-browser receipt', async ({page, browser}) => {
  const {count} = observeActivity(page)
  const calls: {request_key:string; report_id:string; method:string}[] = []
  const options = page.waitForResponse(r => r.url().includes('/payment?entry=mira&report_id='))
  const resumes: {request_key:string; report_id:string}[] = []
  const testReports: string[] = []
  page.on('request', req => {
    if (req.url().includes('full_report_test')) testReports.push('test')
    if (req.url().endsWith('payment?entry=mira')) calls.push(req.postDataJSON())
    if (req.url().endsWith('payment/resume')) resumes.push(req.postDataJSON())
  })
  await checkout(page)
  await expect(button(page, 'checkout')).toContainText('฿32')
  const profile = await (await options).json()
  expect(profile.methods).toEqual(['FM_ANTOM_TRUEMONEY'])
  const original = await page.locator('.mn-insight').textContent()
  expect(calls).toHaveLength(0)
  await openTestWallet(page)
  await returnToChat(page, false)
  await expect(button(page, 'pay')).toContainText(words.zh.resumePay)
  expect(page.url().includes('payment-return')).toBe(false)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let checks = 0
  await page.route('**/api/tarot/payment/status?check=true', async route => {
    checks++
    await held
    await route.continue()
  }, {times: 1})
  try {
    await page.reload()
    await expect.poll(() => checks).toBe(1)
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    await expect(page.locator('.mn-insight')).toHaveText(original!)
    await expect(page.locator('.mn-dock-actions button')).toHaveCount(1)
    await expect(button(page, 'checkout')).toBeEnabled()
  } finally {
    release()
  }
  await expect(button(page, 'checkout')).toContainText(words.zh.unlock)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect.poll(() => count('payment_refresh_check_success')).toBe(1)
  expect(count('report_restored')).toBe(0)
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
  await button(page, 'checkout').click()
  await expect(button(page, 'pay')).toContainText(words.zh.resumePay)
  await button(page, 'check-payment').click()
  await expect(button(page, 'pay')).toBeEnabled()
  expect(calls).toHaveLength(1)
  expect(resumes).toHaveLength(0)
  await expect(page.locator('input[name=mn-payment-method]')).toHaveCount(0)
  await openTestWallet(page, 'pay')
  const returned = await page.getByRole('link').getAttribute('href')
  if (profile.wallet_resume_enabled) {
    expect(calls).toHaveLength(1)
    expect(resumes).toEqual([{report_id:calls[0].report_id, request_key:calls[0].request_key}])
  } else {
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
    expect(resumes).toHaveLength(0)
  }
  expect(calls[0].method).toBe('FM_ANTOM_TRUEMONEY')
  await returnToChat(page, true)
  await expect(page.locator('[data-report-summary]')).toBeVisible()
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(3)
  await expect(page.locator('.mn-insight')).toHaveText(original!)
  const summary = await page.locator('[data-report-summary]').textContent()
  await expect.poll(() => count('full_visible')).toBe(1)
  expect(count('report_restored')).toBe(0)
  expect(count('payment_refresh_check_success')).toBe(1)
  await page.reload()
  await expect(page.locator('[data-report-summary]')).toHaveText(summary!)
  await expect.poll(() => count('report_restored')).toBe(1)
  expect(count('payment_refresh_check_success')).toBe(2)
  expect(count('full_visible')).toBe(2)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(page.locator('[data-report-do] li')).toHaveCount(3)
  await expect(page.locator('[data-report-avoid] li')).toHaveCount(3)
  // V13 presents the public opening and the two paid paragraphs in separate elements.
  const openings = await page.locator('[data-card-part]').allTextContents()
  const tails = await page.locator('[data-remainder]').allTextContents()
  expect(openings).toHaveLength(3)
  expect(tails).toHaveLength(3)
  for (const [index, text] of tails.entries()) {
    expect(openings[index].trim()).not.toBe('')
    expect(text.trim().split('\n\n').filter(part => part.trim())).toHaveLength(2)
  }
  await page.locator('[data-locale="th"]').click()
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  await button(page, 'checkout').click()
  await expect(page.locator('[data-locale="zh"]')).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('[data-report-summary]')).toHaveText(summary!)
  await expect(page.locator('[data-report-next-step]')).toBeVisible()
  expect(testReports).toHaveLength(0)
  const other = await browser.newPage()
  const otherEvents = observeActivity(other)
  try {
    await other.goto(returned!)
    await expect(other.locator('[data-report-summary]')).toHaveText(summary!)
    await expect.poll(() => otherEvents.count('full_visible')).toBe(1)
    expect(otherEvents.count('report_restored')).toBe(0)
    await expect(other.locator('[data-report-avoid] li')).toHaveCount(3)
    expect(other.url().includes('payment-return')).toBe(false)
    await other.reload()
    await expect(other.locator('[data-report-summary]')).toHaveText(summary!)
    await expect.poll(() => otherEvents.count('report_restored')).toBe(1)
    expect(otherEvents.count('payment_refresh_check_success')).toBe(1)
    expect(count('report_restored')).toBe(1)
  } finally { await other.close() }
})

test('direct checkout during a free answer restores the same answer on wallet return', async ({page}) => {
  await checkout(page)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let saved = ''
  await page.route('**/api/tarot/mira/chat', async route => {
    const response = await route.fetch()
    saved = (await response.json()).turns[0].answer
    await held
    await route.abort().catch(() => {})
  }, {times: 1})
  try {
    await page.locator('#mn-own-question').fill('想约她出来，怎么开口？')
    await button(page, 'send').click()
    await expect.poll(() => saved).not.toBe('')
    await expect(button(page, 'send')).toBeDisabled()
    await openTestWallet(page)
  } finally {
    release()
  }
  await returnToChat(page, false)
  await expect(button(page, 'pay')).toHaveText(/继续付款/)
  await button(page, 'checkout-return').click()
  await expect(page.locator('.mn-reply')).toHaveText(saved)
  await expect(page.locator('#mn-own-question')).toBeEditable()
})

test('silent refresh keeps the order available after a failed check without starting another payment', async ({page}) => {
  const {count} = observeActivity(page)
  let starts = 0
  page.on('request', request => {
    if (request.url().endsWith('payment?entry=mira') && request.method() === 'POST') starts++
  })
  await checkout(page)
  await openTestWallet(page)
  await returnToChat(page, false)
  await expect(button(page, 'pay')).toContainText(words.zh.resumePay)
  await page.route('**/api/tarot/payment/status?check=true', route => route.abort(), {times: 1})
  await page.reload()
  await expect(page.locator('.mn-input-dock [role=status]')).toHaveText(words.zh.checkFailed)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(button(page, 'checkout')).toContainText(words.zh.check)
  await button(page, 'checkout').click()
  await button(page, 'check-payment').click()
  await expect(button(page, 'pay')).toContainText(words.zh.resumePay)
  await expect.poll(() => count('payment_check')).toBe(1)
  expect(count('payment_auto_check_error')).toBe(1)
  expect(count('payment_refresh_check_success')).toBe(0)
  expect(count('report_restored')).toBe(0)
  expect(starts).toBe(1)
})

test('free AI retries a lost answer without consuming another turn or blocking checkout', async ({page}) => {
  const {count} = observeActivity(page)
  await checkout(page)
  const input = page.locator('#mn-own-question')
  const question = '如果我约她周末见面呢？'
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const attempts: number[] = []
  let saved = ''
  await page.route('**/api/tarot/mira/chat', async route => {
    const {message} = route.request().postDataJSON()
    attempts.push(message.index)
    if (attempts.length !== 1) return route.continue()
    const response = await route.fetch()
    saved = (await response.json()).turns[0].answer
    await held
    await route.abort()
  })
  try {
    await input.fill(question)
    await button(page, 'send').click()
    await expect.poll(() => saved).not.toBe('')
    await expect(button(page, 'checkout')).toBeEnabled()
  } finally {
    release()
  }
  await expect(page.getByText(words.zh.chatFailed)).toBeVisible()
  await expect(input).toHaveValue(question)
  await button(page, 'send').click()
  await expect(page.locator('.mn-reply')).toHaveText(saved)
  await page.reload()
  await expect(page.locator('.mn-reply')).toHaveText(saved)
  await input.fill('她不方便呢？')
  await button(page, 'send').click()
  await expect(page.locator('.mn-reply')).toHaveCount(2)
  expect(attempts).toEqual([0, 0, 1])
  await expect.poll(() => count('free_chat_error')).toBe(1)
  expect(count('paid_chat_error')).toBe(0)
  expect(count('chat_error')).toBe(0)
})

test('two free replies then five paid AI pairs, including a lost response and a wallet return', async ({page, browser}) => {
  const {count} = observeActivity(page)
  const limit = 5
  const turns: {question: string; language: string; answer: string}[] = []
  const free = ['他不回呢？', '那我怎么说？']
  const sent: number[] = []
  const other = await browser.newPage({ viewport: { width: 320, height: 568 } })
  for (const tab of [page, other]) {
    await tab.route('**/api/tarot/mira/chat', async route => {
      if (route.request().postDataJSON().draw_reference) return route.continue()
      const { proof, message } = route.request().postDataJSON()
      expect(proof.report_id).toMatch(/^MIRA-/)
      if (tab === other) expect(proof.return_token).toHaveLength(64)
      if (message) {
        sent.push(message.index)
        if (message.index === 0) {
          expect(message.free_context.map((item: {question: string}) => item.question)).toEqual(free)
          if (sent.length === 1) return route.fulfill({ status: 503, json: { code: 'mira_chat_failed' } })
        }
        if (turns.length === message.index) {
          turns.push({question: message.question, language: message.language,
            answer: message.language === 'zh' ? '可以先聊聊近况。' : 'ลองคุยสั้น ๆ ดูนะ'})
        }
        if (sent.length === 2) return route.abort()
      }
      return route.fulfill({json: {limit, enabled: true, turns}})
    })
  }
  await page.route('**/api/tarot/payment?entry=mira&report_id=*', async route => {
    const response = await route.fetch()
    await route.fulfill({json: {...await response.json(), ai_enabled: true, chat_limit: limit}})
  })
  try {
    await checkout(page, 'zh', free)
    await expect(page.locator('.mn-closeout-guide')).toHaveText('点击下方「解锁完整解读」按钮进行支付。 另含 5 次米拉解答。')
    await openTestWallet(page)
    const target = await page.getByRole('link').getAttribute('href')
    await returnToChat(page, true)
    const input = page.locator('#mn-own-question')
    const remaining = page.locator('[data-chat-remaining]')
    await expect(remaining).toHaveText(words.zh.chatLeft(limit))
    await expect(input).toBeEditable()
    await expect(page.locator('.mn-closeout')).toBeHidden()
    await input.fill('如果我先约他呢？')
    for (let i = 0; i < 2; i++) {
      await page.locator('.mn-send').click()
      await expect(page.getByText(words.zh.chatFailed)).toBeVisible()
      await expect(input).toHaveValue('如果我先约他呢？')
      await expect(remaining).toHaveText(words.zh.chatLeft(limit))
    }
    // Reconnecting reads the saved answer before retrying the lost submission.
    await expect.poll(() => count('paid_chat_error')).toBe(2)
    expect(count('free_chat_error')).toBe(0)
    expect(count('chat_error')).toBe(0)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(remaining).toHaveText(words.zh.chatLeft(limit - 1))
    await input.press('Enter')
    await expect(input).toHaveValue('')
    await expect(remaining).toHaveText(words.zh.chatLeft(limit - 1))
    await expect(page.getByText('可以先聊聊近况。')).toHaveCount(1)
    await page.reload()
    await expect(remaining).toHaveText(words.zh.chatLeft(limit - 1))
    await page.locator('[data-locale="th"]').click()
    await expect(remaining).toHaveText(words.th.chatLeft(limit - 1))
    await expect(page.getByText('可以先聊聊近况。')).toHaveCount(1)
    await other.goto(target!)
    await other.locator('[data-locale="th"]').click()
    await expect(other.locator('[data-chat-remaining]')).toHaveText(words.th.chatLeft(limit - 1))
    for (let i = 1; i < limit; i++) {
      await other.locator('#mn-own-question').fill('แล้วต่อไปล่ะ ' + i)
      await other.locator('.mn-send').click()
      await expect(other.locator('[data-chat-remaining]')).toHaveAttribute('data-chat-remaining', String(limit - 1 - i))
    }
    await expect(other.locator('.mn-reply')).toHaveCount(limit)
    await expect(other.locator('#mn-own-question')).toBeHidden()
    await expect(other.getByText(words.th.chatDone)).toBeVisible()
    // The phone's animated star background intentionally extends beyond its clipped edges.
    const overflow = await other.locator('html, .mn-chat-shell, .mn-body, .mn-input-dock, .mn-chat').evaluateAll(nodes =>
      nodes.filter(el => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > innerWidth)
        .map(el => [el.className, el.scrollWidth, el.clientWidth, el.getBoundingClientRect().right]))
    expect(overflow).toEqual([])
    await page.reload()
    await expect(page.getByText(words.zh.chatDone)).toBeVisible()
    await expect(page.locator('.mn-reply')).toHaveCount(free.length + limit)
    await expect(page.locator('#mn-own-question')).toBeHidden()
    expect(sent).toEqual([0,0,0,1,2,3,4])
  } finally { await other.close() }
})

test('Thai mobile checkout uses only TrueMoney and verifies the saved report', async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  await checkout(page, 'th', ['เขายังอยากคุยกับฉันไหม', 'ฉันควรทำอย่างไรต่อ'])
  await expect(page.locator('.mn-closeout-guide')).toContainText('มิราตอบคำถามเพิ่มให้อีก 5 ครั้ง')
  const submitted = page.waitForRequest(req=>req.url().endsWith('payment?entry=mira'))
  await openTestWallet(page)
  expect((await submitted).postDataJSON().method).toBe('FM_ANTOM_TRUEMONEY')
  await returnToChat(page, false)
  await expect(button(page, 'pay')).toBeEnabled()
  await expect(page.locator('.mn-assurance')).toBeHidden()
  await expect(page.getByText('LINE Pay')).toHaveCount(0)
  expect(await page.locator('dialog[open]').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  await openTestWallet(page, 'pay')
  await returnToChat(page, true)
  await expect(page.locator('[data-report-summary]')).toBeVisible()
  await expect(page.locator('[data-locale="th"]')).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('[data-report-next-step]')).toBeVisible()
  await expect(page.locator('[data-report-do] li')).toHaveCount(3)
  await expect(page.locator('[data-report-avoid] li')).toHaveCount(3)
  expect(await page.locator('.mn-branch-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('ambiguous payment checks status, confirmed failure retries only the report', async ({page}) => {
  const calls: string[] = []
  await page.route('**/api/tarot/mira/chat', route =>
    route.fulfill({json: {limit: 5, turns: [], enabled: true}}))
  await page.route('**/api/tarot/payment**', route => {
    const req = route.request()
    if (req.method()==='GET') return route.fulfill({json:{enabled:true,amount:4900,methods:['FM_ANTOM_TRUEMONEY'],test_mode:true}})
    calls.push(req.url().split('/payment').pop()!)
    if (calls.length === 1) return route.abort()
    return route.fulfill({json: calls.length===2
      ? {state:'review',order_reference:'ORDER1'}
      : {state:'paid_report_failed',order_reference:'ORDER1',...(calls.length>3 && {report_resolution:'manual_review'})}})
  })
  await checkout(page)
  await expect(button(page,'checkout')).toContainText('฿49')
  await expect(page.getByLabel('LINE Pay')).toHaveCount(0)
  await button(page,'checkout').click()
  await expect(page.getByText(words.zh.review)).toBeVisible()
  await expect(button(page,'pay')).toHaveCount(0)
  await button(page,'check-payment').click()
  await button(page,'retry-paid-report').click()
  await expect(page.getByText(words.zh.invalidReport)).toBeVisible()
  await expect(button(page,'retry-paid-report')).toHaveCount(0)
  await expect(button(page,'pay')).toHaveCount(0)
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  await button(page, 'continue-chat').click()
  await expect(page.locator('[data-chat-remaining]')).toHaveText(words.zh.chatLeft(5))
  await expect(page.locator('#mn-own-question')).toBeEditable()
  expect(calls).toEqual(['?entry=mira','/status?check=true','/status?check=true','/status?retry_report=true'])
})

test('resuming a settled wallet checks first and cannot start another payment', async ({page}) => {
  const paths: string[] = []
  await page.route('**/api/tarot/payment**', route => {
    if (route.request().method() === 'GET') return route.continue()
    paths.push(route.request().url().split('/payment').pop()!)
    const value = paths.length === 1
      ? {state:'pending',wallet_method:'FM_ANTOM_TRUEMONEY',wallet_state:'resume'}
      : {state:'paid_generating'}
    return route.fulfill({json:{...value,order_reference:'ORDER2',amount:3200}})
  })
  await checkout(page)
  await button(page,'checkout').click()
  await expect(button(page,'pay')).toContainText(words.zh.resumePay)
  await button(page,'pay').click()
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  await expect(button(page,'pay')).toHaveCount(0)
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  expect(paths).toEqual(['?entry=mira','/status?check=true'])
})

test('Mira separates status failures and counts each support link activation once', async ({page, context}) => {
  const {seen, count} = observeActivity(page)
  await context.route('https://**/*', route => route.abort('blockedbyclient'))
  await checkout(page)
  await openTestWallet(page)
  await page.route('**/api/tarot/payment/status?check=true', route => route.abort('failed'), {times: 2})
  await returnToChat(page, false)
  await expect(button(page, 'line-support')).toBeVisible()
  await expect.poll(() => count('payment_auto_check_error')).toBe(1)
  expect(count('payment_check')).toBe(0)
  await button(page, 'check-payment').click()
  await expect.poll(() => count('payment_check_error')).toBe(1)
  const popup = page.waitForEvent('popup')
  await button(page, 'line-support').click()
  await (await popup).close()
  await expect.poll(() => count('line_link')).toBe(1)
  await button(page, 'check-payment').click()
  await expect(button(page, 'pay')).toBeEnabled()
  await expect.poll(() => count('payment_check')).toBe(2)
  const link = [...seen.values()].find(item => item.event === 'line_link')!
  expect(link.button).toBe('line-support')
  expect(link.report_id).toMatch(/^MIRA-/)
  expect(count('payment_check_error')).toBe(1)
  expect(count('payment_auto_check_error')).toBe(1)
  expect(count('payment_error')).toBe(0)
  expect(count('button_missing')).toBe(0)
})

test('return parameters without a valid receipt never unlock or offer another checkout', async ({page}) => {
  await page.goto(origin + '/tarot/mira/?payment_return=1&id=MIRA-UNKNOWN&lang=th#payment-return='+'0'.repeat(64))
  await expect(page.getByText(words.th.lostOrder)).toBeVisible()
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  await expect(button(page,'pay')).toHaveCount(0)
  expect(page.url().includes('payment-return')).toBe(false)
})

for (const lang of ['zh', 'th'] as const) {
  test('a stalled wallet needs a verified link before a native retry · ' + lang, async ({page}) => {
    const paths: string[] = []
    const wallets: string[] = []
    await page.context().route('**/api/tarot/payment**', async route => {
      const req = route.request()
      const path = req.url().split('/payment').pop()!
      if (path.startsWith('/test-wallet/')) {
        wallets.push(req.url())
        return wallets.length === 1 ? route.abort('aborted') : route.continue()
      }
      if (req.method() === 'POST' && path !== '/status') paths.push(path)
      if (lang === 'th' && path.includes('resume_wallet')) {
        const response = await route.fetch()
        return route.fulfill({json:{...await response.json(), wallet_link_hash:'0'.repeat(64)}})
      }
      return route.continue()
    })
    await checkout(page,lang)
    expect(paths).toEqual([])
    const pay = button(page,'pay')
    await button(page,'checkout').click()
    await expect(button(page,'checkout')).toBeDisabled()
    await expect.poll(() => wallets.length).toBe(1)
    await expect.poll(() => paths.includes('/status?check=true&resume_wallet=true'), {timeout:12500}).toBe(true)
    const notice = lang === 'zh' ? words.zh.walletStayed : words.th.launchFailed
    await expect(page.getByText(notice)).toBeVisible({timeout:14000})
    await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
    expect(paths).toEqual(['?entry=mira','/handoff','/status?check=true&resume_wallet=true'])
    if (lang === 'zh') {
      await expect(pay).toHaveAttribute('href',wallets[0])
      expect(await pay.getAttribute('target')).toBeNull()
      await openTestWallet(page, 'pay')
      expect(wallets).toEqual([wallets[0],wallets[0]])
      expect(paths).toEqual(['?entry=mira','/handoff','/status?check=true&resume_wallet=true','/handoff'])
    } else {
      await expect(page.locator('a[data-action="pay"]')).toHaveCount(0)
      await button(page,'check-payment').click()
      await expect(pay).toBeEnabled()
      expect(paths.at(-1)).toBe('/status?check=true')
      expect(wallets).toHaveLength(1)
    }
  })
}

test('a wallet returning no page is checked for settlement before offering any retry', async ({page}) => {
  const paths: string[] = []
  await page.route('**/api/tarot/mira/chat', route =>
    route.fulfill({json:{limit:5,turns:[],enabled:true}}))
  await page.context().route('**/api/tarot/payment**', async route => {
    const path = route.request().url().split('/payment').pop()!
    if (path.startsWith('/test-wallet/')) return route.fulfill({status:204})
    if (route.request().method() === 'GET') return route.continue()
    paths.push(path)
    if (path === '?entry=mira') return route.fulfill({json:{
      state:'pending',order_reference:'ORDER-3',amount:3200,wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',
      redirect_url:origin+'/api/tarot/payment/test-wallet/'+'d'.repeat(32),
    }})
    return route.fulfill({json:{state:'paid_generating',order_reference:'ORDER-3',amount:3200}})
  })
  await checkout(page)
  // Start observing the original document before the wallet's 204 leaves navigation uncommitted.
  await Promise.all([
    page.waitForFunction(expected =>
      document.querySelector<HTMLElement>('dialog[open] [role=status] p')?.innerText === expected
        && !document.querySelector('[data-action="pay"]'), words.zh.paidWaiting, {timeout: 15000}),
    button(page,'checkout').click({noWaitAfter: true}),
  ])
  expect(paths.filter(path => path !== '/status'))
    .toEqual(['?entry=mira','/handoff','/status?check=true&resume_wallet=true'])
})

test('single TrueMoney checks the original receipt without creating another order', async ({page}) => {
  const paths: string[] = []
  const pending = {state:'pending',order_reference:'ORDER-1',amount:3200,wallet_method:'FM_ANTOM_TRUEMONEY',wallet_state:'resume'}
  const redirect_url = origin + '/api/tarot/payment/test-wallet/' + 'a'.repeat(32)
  let key: {report_id:string; request_key:string}
  let attempts = 0
  await page.route('**/api/tarot/payment**', async route => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({json:{enabled:true,test_mode:true,amount:3200,
      methods:[pending.wallet_method],wallet_resume_enabled:true,prepare_enabled:false,wallet_prefetch_enabled:false}})
    const path = req.url().split('/payment').pop()!
    if (path !== '/status') paths.push(path)
    if (path === '?entry=mira') {
      const {report_id,request_key} = req.postDataJSON()
      key = {report_id,request_key}
      return route.fulfill({json:pending})
    }
    expect(req.postDataJSON()).toEqual(key)
    if (path !== '/resume') return route.fulfill({json:pending})
    attempts++
    const value = attempts === 1 ? {...pending,redirect_url,wallet_expires_in:1}
      : attempts === 2 ? {...pending,redirect_url,amount:3300,wallet_expires_in:300}
      : {...pending,state:'paid_generating'}
    return route.fulfill({json:value})
  })
  await checkout(page)
  expect(paths).toEqual([])
  const pay = button(page,'pay')
  await button(page,'checkout').click()
  await expect(pay).toContainText(words.zh.resumePay)
  await button(page,'check-payment').click()
  await expect(pay).toBeEnabled()
  await pay.click()
  await expect(page.getByText(words.zh.launchFailed)).toBeVisible()
  await pay.click()
  await expect(pay).toContainText('฿33')
  await pay.click()
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  await expect(pay).toHaveCount(0)
  expect(paths).toEqual(['?entry=mira','/status?check=true','/resume','/resume','/resume'])
})

for (const lang of ['zh', 'th'] as const) {
  test('Mira wallet choice waits for confirmation in ' + lang, async ({page}, testInfo) => {
    await page.setViewportSize({width: lang === 'zh' ? 320 : 390, height: 640})
    const profile = await (await page.request.get(origin + '/api/tarot/payment?entry=mira')).json()
    expect(profile.test_mode).toBe(true)
    const wallets = ['FM_ANTOM_TRUEMONEY', 'FM_ANTOM_LINEPAY']
    const submitted: string[] = []
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    if (lang === 'zh') release()
    await page.route('**/api/tarot/payment?entry=mira&report_id=*', async route => {
      const options = await (await route.fetch()).json()
      await held
      if (profile.mira_line_pay_enabled) return route.fulfill({json: options})
      // Exercise the picker even when the fixture server runs in default single-wallet mode.
      return route.fulfill({json: {...options, methods: wallets, mira_line_pay_enabled: true}})
    })
    if (!profile.mira_line_pay_enabled) {
      await page.route('**/api/tarot/payment?entry=mira', route =>
        route.fulfill({json: {state: 'pending', amount: profile.amount, wallet_state: 'check_only'}}))
    }
    page.on('request', req => {
      if (req.method() !== 'POST') return
      if (req.url().endsWith('/payment?entry=mira')) submitted.push(req.postDataJSON().method)
      if (req.url().includes('/payment/prepare') || req.url().includes('/payment/resume')) submitted.push('unexpected')
    })
    await checkout(page, lang)
    if (lang === 'zh') await expect(button(page, 'checkout')).toHaveAttribute('aria-haspopup', 'dialog')
    await button(page, 'checkout').click()
    if (lang === 'th') {
      await expect(button(page, 'checkout')).toContainText(words.th.loadPayment)
      release()
    }
    const group = page.getByRole('group', {name: words[lang].paymentMethods})
    await expect(group).toBeVisible()
    const first = group.getByRole('radio', {name: 'TrueMoney'})
    const second = group.getByRole('radio', {name: 'LINE Pay'})
    await expect(first).toBeChecked()
    await first.press('ArrowDown')
    await expect(second).toBeChecked()
    if (lang === 'zh') await group.getByText('TrueMoney').click()
    await expect(lang === 'zh' ? first : second).toBeChecked()
    for (const label of await group.locator('label').all()) {
      const bounds = await label.boundingBox()
      expect(bounds!.height).toBeGreaterThanOrEqual(44)
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    }
    await expect(button(page, 'pay')).toBeInViewport({ratio: 1})
    await testInfo.attach('wallet-choice', {body: await page.screenshot(), contentType: 'image/png'})
    expect(submitted).toEqual([])
    await button(page, 'pay').click()
    await expect.poll(() => submitted).toEqual([wallets[lang === 'zh' ? 0 : 1]])
    if (profile.mira_line_pay_enabled) {
      await expect(page.getByRole('button', { name: '模拟支付成功' })).toBeVisible()
      await returnToChat(page, true)
      await expect(page.locator('[data-report-summary]')).toBeVisible()
      expect(submitted).toHaveLength(1)
    }
  })
}

test('a tap before options arrive opens only TrueMoney even with legacy LINE Pay listed first', async ({page}) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const submitted: string[] = []
  await page.route('**/api/tarot/payment?entry=mira&report_id=*', async route => {
    const response = await route.fetch()
    const options = await response.json()
    await held
    await route.fulfill({json:{...options, methods:['FM_ANTOM_LINEPAY','FM_ANTOM_TRUEMONEY']}})
  })
  page.on('request', req => {
    if (req.url().endsWith('/payment?entry=mira')) submitted.push(req.postDataJSON().method)
  })
  await checkout(page, 'th')
  await button(page, 'checkout').click()
  await expect(button(page, 'checkout')).toContainText(words.th.loadPayment)
  await expect(button(page, 'checkout')).toBeDisabled()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(submitted).toEqual([])
  release()
  await expect(page.getByRole('button', {name:'模拟支付成功'})).toBeVisible()
  expect(submitted).toEqual(['FM_ANTOM_TRUEMONEY'])
})

test('a legacy pending LINE Pay receipt remains checkable without another payment', async ({page}) => {
  let submitted = 0
  await page.route('**/api/tarot/payment**', route => {
    if (route.request().method() === 'GET') return route.continue()
    if (route.request().url().endsWith('?entry=mira')) submitted++
    return route.fulfill({json: {state:'pending',order_reference:'OLD',amount:3200,
      wallet_method:'FM_ANTOM_LINEPAY',wallet_state:'resume'}})
  })
  await checkout(page)
  await button(page, 'checkout').click()
  await expect(button(page, 'check-payment')).toBeEnabled()
  await button(page, 'check-payment').click()
  await expect(page.getByText(words.zh.review)).toBeVisible()
  await expect(button(page, 'pay')).toHaveCount(0)
  await expect(button(page, 'line-support')).toBeVisible()
  expect(submitted).toBe(1)
})

test('LINE Pay alone cannot start an order and reloading TrueMoney requires another tap', async ({page}) => {
  let starts = 0
  let restored = false
  await page.route('**/api/tarot/payment?entry=mira&report_id=*', route =>
    restored ? route.continue() : route.fulfill({json:{enabled:true, test_mode:true, amount:3200, methods:['FM_ANTOM_LINEPAY']}}))
  page.on('request', request => {
    if (request.url().endsWith('payment?entry=mira')) starts++
  })
  await checkout(page)
  await button(page,'checkout').click()
  await expect(button(page,'reload-payment')).toBeVisible()
  await expect(button(page,'pay')).toHaveCount(0)
  restored = true
  await button(page,'reload-payment').click()
  await expect(button(page,'pay')).toBeEnabled()
  expect(starts).toBe(0)
  await openTestWallet(page, 'pay')
  expect(starts).toBe(1)
})

test('leaving before wallet options arrive cancels the tap until the user returns and taps again', async ({page}) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let starts = 0
  await page.route('**/api/tarot/payment?entry=mira&report_id=*', async route => {
    await held
    await route.continue()
  })
  page.on('request', request => {
    if (request.url().endsWith('payment?entry=mira')) starts++
  })
  await checkout(page)
  const unlock = button(page,'checkout')
  await unlock.click()
  await expect(unlock).toContainText(words.zh.loadPayment)
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})))
  release()
  await expect(unlock).toContainText('฿32')
  await expect(unlock).toBeEnabled()
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})))
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(starts).toBe(0)
  await openTestWallet(page)
  expect(starts).toBe(1)
})

test('Mira waits in chat, navigates in place and checks once on Back', async ({page, context}) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const paths: string[] = []
  const url = origin + '/api/tarot/payment/test-wallet/' + 'a'.repeat(32)
  await page.route('**/api/tarot/payment**', async route => {
    if (route.request().url() === url) return route.fulfill({contentType:'text/html',body:'<h1>Test wallet</h1>'})
    if (route.request().method() === 'GET') return route.continue()
    const path = route.request().url().split('/payment').pop()!
    paths.push(path)
    const order = {order_reference:'ORDER-5', amount:3200}
    if (path !== '?entry=mira') return route.fulfill({json:{...order,state:'paid_generating'}})
    await gate
    return route.fulfill({json:{...order,state:'pending',wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',redirect_url:url}})
  })
  await checkout(page)
  let popups = 0
  context.on('page', () => popups++)
  await button(page,'checkout').click()
  await expect(button(page,'checkout')).toBeDisabled()
  await expect(button(page,'checkout')).toContainText(words.zh.launch)
  await expect(page.locator('#mn-checkout-sheet[open]')).toHaveCount(0)
  expect(page.url()).toContain('/tarot/mira/')
  expect(context.pages()).toHaveLength(1)
  release()
  await page.waitForURL(url)
  await expect(page.getByRole('heading', {name:'Test wallet'})).toBeVisible()
  expect(popups).toBe(0)
  expect(paths).toEqual(['?entry=mira','/handoff'])
  await page.goBack()
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  expect(paths).toEqual(['?entry=mira','/handoff','/status?check=true'])
})

test('a double tap starts once, leaving cancels late navigation and restoring checks once', async ({page}) => {
  let finish!: () => void
  const wait = new Promise<void>(resolve => { finish = resolve })
  const paths: string[] = []
  await page.route('**/api/tarot/payment**', async route => {
    if (route.request().method() === 'GET') return route.continue()
    const path = route.request().url().split('/payment').pop()!
    paths.push(path)
    if (path !== '?entry=mira') return route.fulfill({json:{state:'paid_generating',order_reference:'ORDER-2'}})
    await wait
    return route.fulfill({json:{state:'pending',order_reference:'ORDER-2',amount:3200,wallet_state:'resume',
      wallet_method:'FM_ANTOM_TRUEMONEY',redirect_url:origin+'/api/tarot/payment/test-wallet/'+'b'.repeat(32)}})
  })
  await checkout(page)
  await button(page,'checkout').dblclick({delay:30})
  await expect.poll(() => paths.length).toBe(1)
  expect(page.context().pages()).toHaveLength(1)
  await expect(button(page,'checkout')).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})))
  finish()
  await expect(button(page,'pay')).toContainText(words.zh.resumePay)
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  expect(paths).toEqual(['?entry=mira','/status?check=true'])
})
