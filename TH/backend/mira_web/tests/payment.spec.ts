import { test, expect, type Page } from '@playwright/test'
import { setTimeout as delay } from 'node:timers/promises'
import { words } from '../src/content'
import type { Status } from '../src/services/payment'

test.skip(!process.env.MIRA_WALLET_PORT, 'Requires the isolated Mira test wallet')
test.use({ viewport: { width: 390, height: 844 } })

const origin = 'http://127.0.0.1:' + Number(process.env.MIRA_WALLET_PORT)
const button = (page: Page, name: string) => page.locator('[data-action="' + name + '"]')

async function openTestWallet(page: Page) {
  const popup = page.context().waitForEvent('page')
  await button(page, 'pay').click()
  const wallet = await popup
  await expect(wallet.getByRole('button', { name: '模拟支付成功' })).toBeVisible()
  expect(await wallet.evaluate(() => window.opener === null)).toBe(true)
  expect(page.url()).toContain('/tarot/mira/')
  await expect(page.locator('#mn-checkout-sheet[open]')).toBeVisible()
  return wallet
}

async function returnToChat(page: Page, wallet: Page, paid: boolean) {
  if (paid) await wallet.getByRole('button', { name: '模拟支付成功' }).click()
  else await wallet.getByRole('link', { name: '返回报告（未付款）' }).click()
  await wallet.waitForURL(url => url.pathname === '/tarot/mira/')
  await wallet.close()
  await page.bringToFront()
  // Headless browsers can keep all tabs visible.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
}

// The guard, checkout and wallet returns share the payment endpoint's 30 requests/minute.
let nextWallet = 0
test.beforeEach(async () => {
  if (Date.now() < nextWallet) await delay(nextWallet - Date.now())
  nextWallet = Date.now() + 7500
})

async function checkout(page: Page, language: 'zh' | 'th' = 'zh', free: string[] = [], question?: string) {
  const options = await page.request.get(origin + '/api/tarot/payment')
  expect(options.status()).toBe(200)
  expect((await options.json()).test_mode).toBe(true)
  await page.goto(origin + '/tarot/mira/')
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
  if (free.length === 2) await expect(page.locator('.mn-compose')).toBeHidden()
  await button(page, 'checkout').click()
  await expect(button(page, 'pay')).toBeEnabled()
}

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
  await button(page, 'pay').click()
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
  const calls: {request_key:string; report_id:string; method:string}[] = []
  const resumes: {request_key:string; report_id:string}[] = []
  const testReports: string[] = []
  page.on('request', req => {
    if (req.url().includes('full_report_test')) testReports.push('test')
    if (req.url().endsWith('payment?entry=mira')) calls.push(req.postDataJSON())
    if (req.url().endsWith('payment/resume')) resumes.push(req.postDataJSON())
  })
  await checkout(page)
  await expect(button(page, 'pay')).toContainText('฿32')
  const original = await page.locator('.mn-insight').textContent()
  expect(calls).toHaveLength(0)
  const firstWallet = await openTestWallet(page)
  await returnToChat(page, firstWallet, false)
  await expect(button(page, 'pay')).toContainText(words.zh.resumePay)
  expect(page.url().includes('payment-return')).toBe(false)
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
  await button(page, 'check-payment').click()
  await expect(button(page, 'pay')).toBeEnabled()
  expect(calls).toHaveLength(1)
  expect(resumes).toHaveLength(0)
  const single = await page.getByLabel('LINE Pay').count() === 0
  const resumedWallet = await openTestWallet(page)
  const returned = await resumedWallet.getByRole('link').getAttribute('href')
  if (single) {
    expect(calls).toHaveLength(1)
    expect(resumes).toEqual([{report_id:calls[0].report_id, request_key:calls[0].request_key}])
  } else {
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
    expect(resumes).toHaveLength(0)
  }
  expect(calls[0].method).toBe('FM_ANTOM_TRUEMONEY')
  await returnToChat(page, resumedWallet, true)
  await expect(page.locator('[data-report-summary]')).toBeVisible()
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(3)
  await expect(page.locator('.mn-insight')).toHaveText(original!)
  const summary = await page.locator('[data-report-summary]').textContent()
  await page.reload()
  await expect(page.locator('[data-report-summary]')).toHaveText(summary!)
  await expect(page.locator('[data-report-do] li')).toHaveCount(3)
  await expect(page.locator('[data-report-avoid] li')).toHaveCount(3)
  for (const text of await page.locator('[data-remainder]').allTextContents()) {
    expect(text.split('\n\n')).toHaveLength(3)
  }
  await page.locator('[data-locale="th"]').click()
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  await button(page, 'checkout').click()
  await expect(page.locator('[data-locale="zh"]')).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('[data-report-summary]')).toHaveText(summary!)
  await expect(page.locator('[data-report-next-step]')).toBeVisible()
  expect(testReports).toHaveLength(0)
  const other = await browser.newPage()
  try {
    await other.goto(returned!)
    await expect(other.locator('[data-report-summary]')).toHaveText(summary!)
    await expect(other.locator('[data-report-avoid] li')).toHaveCount(3)
    expect(other.url().includes('payment-return')).toBe(false)
    await other.reload()
    await expect(other.locator('[data-report-summary]')).toHaveText(summary!)
  } finally { await other.close() }
})

test('two free replies then five paid AI pairs, including a lost response and a wallet return', async ({page, browser}) => {
  const limit = 5
  const turns: {question: string; language: string; answer: string}[] = []
  const free = ['他不回呢？', '那我怎么说？']
  const sent: number[] = []
  const other = await browser.newPage({ viewport: { width: 320, height: 568 } })
  for (const tab of [page, other]) {
    await tab.route('**/api/tarot/mira/chat', async route => {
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
    await expect(page.getByText(words.zh.chatBenefit(limit))).toBeVisible()
    const wallet = await openTestWallet(page)
    const target = await wallet.getByRole('link').getAttribute('href')
    await returnToChat(page, wallet, true)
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

test('Thai mobile checkout sends LINE Pay and verifies the saved report', async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  await checkout(page, 'th')
  await page.getByLabel('LINE Pay').check()
  expect(await page.locator('dialog[open]').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  const submitted = page.waitForRequest(req=>req.url().endsWith('payment?entry=mira'))
  const wallet = await openTestWallet(page)
  expect((await submitted).postDataJSON().method).toBe('FM_ANTOM_LINEPAY')
  await returnToChat(page, wallet, true)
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
  await expect(button(page,'pay')).toContainText('฿49')
  await expect(page.getByLabel('LINE Pay')).toHaveCount(0)
  await button(page,'pay').click()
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
  await button(page,'pay').click()
  await expect(button(page,'pay')).toContainText(words.zh.resumePay)
  await button(page,'pay').click()
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  await expect(button(page,'pay')).toHaveCount(0)
  await expect(page.locator('[data-report-summary]')).toHaveCount(0)
  expect(paths).toEqual(['?entry=mira','/status?check=true'])
})

test('Mira separates status failures and counts each support link activation once', async ({page, context}) => {
  const seen = new Map<string, {event: string; button?: string; report_id?: string}>()
  const count = (key: string) => [...seen.values()].filter(item => item.event === key).length
  page.on('request', req => {
    if (!req.url().endsWith('/api/tarot/activity')) return
    for (const item of req.postDataJSON().observations) seen.set(item.id, item)
  })
  await context.route('https://**/*', route => route.abort('blockedbyclient'))
  await checkout(page)
  const wallet = await openTestWallet(page)
  await page.route('**/api/tarot/payment/status?check=true', route => route.abort('failed'), {times: 2})
  await returnToChat(page, wallet, false)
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
    if (lang === 'th') await page.getByLabel('LINE Pay').check()
    const pay = button(page,'pay')
    await pay.click()
    await expect(pay).toBeDisabled()
    await expect.poll(() => wallets.length).toBe(1)
    await expect.poll(() => paths.includes('/status?check=true&resume_wallet=true'), {timeout:12500}).toBe(true)
    const notice = lang === 'zh' ? words.zh.walletStayed : words.th.launchFailed
    await expect(page.getByText(notice)).toBeVisible({timeout:14000})
    await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
    expect(paths).toEqual(['?entry=mira','/status?check=true&resume_wallet=true'])
    if (lang === 'zh') {
      await expect(pay).toHaveAttribute('href',wallets[0])
      await expect(pay).toHaveAttribute('target','_blank')
      await openTestWallet(page)
      expect(wallets).toEqual([wallets[0],wallets[0]])
      expect(paths).toHaveLength(2)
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
    if (path.startsWith('/test-wallet/')) return route.fulfill({status:204,body:''})
    if (route.request().method() === 'GET') return route.continue()
    paths.push(path)
    if (path === '?entry=mira') return route.fulfill({json:{
      state:'pending',order_reference:'ORDER-3',amount:3200,wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',
      redirect_url:origin+'/api/tarot/payment/test-wallet/'+'d'.repeat(32),
    }})
    return route.fulfill({json:{state:'paid_generating',order_reference:'ORDER-3',amount:3200}})
  })
  await checkout(page)
  await button(page,'pay').click()
  await expect.poll(() => paths, {timeout:11000}).toEqual(['?entry=mira','/status?check=true&resume_wallet=true'])
  // A 204 leaves the original document in place. Do not wait for a new document to commit.
  await expect.poll(() => page.evaluate(() => ({
    status: document.querySelector<HTMLElement>('dialog[open] [role=status] p')?.innerText,
    pay: document.querySelectorAll('[data-action="pay"]').length,
  }))).toEqual({status:words.zh.paidWaiting,pay:0})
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
      methods:[pending.wallet_method],wallet_resume_enabled:true,prepare_enabled:true,wallet_prefetch_enabled:true}})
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
  await pay.click()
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

test('Mira opens the wallet tab before the response and checks once when the chat returns', async ({page, context}) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const paths: string[] = []
  const url = origin + '/api/tarot/payment/test-wallet/' + 'a'.repeat(32)
  await context.route(url, route => route.fulfill({contentType:'text/html',body:'<h1>Test wallet</h1>'}))
  await page.route('**/api/tarot/payment**', async route => {
    if (route.request().method() === 'GET') return route.continue()
    const path = route.request().url().split('/payment').pop()!
    paths.push(path)
    const order = {order_reference:'ORDER-5', amount:3200}
    if (path !== '?entry=mira') return route.fulfill({json:{...order,state:'paid_generating'}})
    await gate
    return route.fulfill({json:{...order,state:'pending',wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',redirect_url:url}})
  })
  await checkout(page)
  const popup = context.waitForEvent('page')
  await button(page,'pay').click()
  const wallet = await popup
  await expect(wallet.getByRole('status')).toContainText('正在打开钱包')
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{configurable:true,value:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  release()
  await expect(wallet.getByRole('heading')).toHaveText('Test wallet')
  expect(paths).toEqual(['?entry=mira'])
  await wallet.close()
  await page.evaluate(() => {
    Reflect.deleteProperty(document,'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  expect(paths).toEqual(['?entry=mira','/status?check=true'])
})

test('a double tap starts once, closing cancels late navigation and restoring checks once', async ({page}) => {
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
  await button(page,'pay').dblclick({delay:30})
  await expect.poll(() => paths.length).toBe(1)
  await expect.poll(() => page.context().pages().length).toBe(2)
  const waiting = page.context().pages().find(tab => tab !== page)!
  await expect(waiting.getByRole('status')).toContainText('正在打开钱包')
  expect(await waiting.evaluate(() => window.opener === null)).toBe(true)
  await expect(button(page,'pay')).toBeDisabled()
  await button(page,'checkout-return').click()
  await expect.poll(() => waiting.isClosed()).toBe(true)
  finish()
  await button(page,'checkout').click()
  await expect(button(page,'pay')).toContainText(words.zh.resumePay)
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByText(words.zh.paidWaiting)).toBeVisible()
  expect(paths).toEqual(['?entry=mira','/status?check=true'])
})
