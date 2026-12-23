import { test, expect, type Page, type Response } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { libraryCardId, spreads, words, type CardId, type Spread } from '../src/content'

const { lineUrl } = JSON.parse(readFileSync('app.config.json', 'utf8')) as { lineUrl: string }

test.use({ viewport: { width: 390, height: 844 } })

const center = '[data-wheel-offset="0"][data-wheel-hit="true"]'
const action = (page: Page, key: string) => page.locator(`[data-action="${key}"]`)

// Stay within 30 readings/minute including two previews per draw and the three topic reports.
let nextDraw = 0
test.beforeEach(async ({ page }) => {
  if (Date.now() < nextDraw) await delay(nextDraw - Date.now())
  nextDraw = Date.now() + 5100
  const port = Number(process.env.MIRA_TEST_PORT || 5186)
  await page.goto(`http://127.0.0.1:${port}/tarot/mira/`)
  await expect(page.locator('#mn-spread-select option')).toHaveCount(16)
})

async function stubContinuation(page: Page, rejectFirst = false) {
  const previews = new Map<string, Response>()
  const requests: object[] = []
  page.on('response', response => {
    if (response.url().endsWith('/readings?library_only=true')) {
      previews.set(response.request().postDataJSON().language, response)
    }
  })
  await page.route('**/api/tarot/readings?full_report_test=true', async route => {
    const body = route.request().postDataJSON()
    const response = previews.get(body.language)!
    expect(body).toEqual(response.request().postDataJSON())
    const preview = response.headers()['content-type']?.startsWith('text/event-stream')
      ? { summary: await page.locator('.mn-insight').textContent(), card_previews: await page.locator('[data-card-part]').allTextContents() }
      : await response.json()
    expect(preview.summary).toBeTruthy()
    expect(preview.card_previews).toHaveLength(body.cards.length)
    requests.push(body)
    const zh = body.language === 'zh'
    const cards = body.cards.map((pick: { id: number; reversed: boolean }, index: number) => ({
      ...pick, keyword: zh ? '沟通' : 'การสื่อสาร',
      interpretation: preview.card_previews[index] + (zh ? '先把这件事谈清楚。' : ' ลองพูดคุยกันให้ชัดเจน'),
    }))
    if (rejectFirst && requests.length === 1) cards[0].reversed = !cards[0].reversed
    await route.fulfill({ json: { test_reading: {
      source: 'word', language: body.language, headline: preview.summary, cards,
      summary: zh ? '先把分歧说清楚。' : 'ลองคุยกันก่อน',
      synthesis: [zh ? '观察双方的投入是否持续。' : 'สังเกตความต่อเนื่องของทั้งสองฝ่าย'],
      next_step: zh ? '约一个合适的时间。' : 'นัดเวลาที่สะดวก',
    } } })
  })
  return requests
}

test.describe('mobile touch', () => {
  test.use({ hasTouch: true, viewport: { width: 393, height: 672 } })

  test('swiping from a card after the first pick moves both ways without selecting', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Dispatch native touch moves through CDP')
    const session = await page.context().newCDPSession(page)
    const card = page.locator(center)
    const picked = page.locator('[data-filled="true"]')
    await card.tap()
    await expect(picked).toHaveCount(1)
    const first = await card.getAttribute('data-slot')
    for (const direction of [-1, 1]) {
      const { x, y, width, height } = (await card.boundingBox())!
      for (let i = 0; i <= 6; i++) {
        await session.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart',
          touchPoints: [{ x: x + width / 2 + direction * i * 18, y: y + height / 2 + i }],
        })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(picked).toHaveCount(1)
      if (direction < 0) await expect(card).not.toHaveAttribute('data-slot', first!)
      else await expect(card).toHaveAttribute('data-slot', first!)
    }
    await card.tap()
    await expect(picked).toHaveCount(2)
    await card.tap()
    await expect(action(page, 'ask-stage')).toBeEnabled()
  })

  test('suggestions focus the question and the keyboard leaves the input and payment visible', async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.locator(center).tap()
    await action(page, 'ask-stage').tap()
    const suggestion = page.locator('.mn-question-choice:visible').first()
    const question = page.locator('#mn-initial-question')
    await suggestion.tap()
    await expect(question).toBeFocused()
    await expect(question).toHaveValue((await suggestion.textContent())!)
    await page.setViewportSize({ width: 393, height: 301 })
    await expect(question).toBeInViewport({ ratio: 1 })
    await expect(action(page, 'submit-question')).toBeInViewport({ ratio: 1 })
    await page.keyboard.insertText(' ขอรายละเอียด')
    await expect(question).toHaveValue(/ขอรายละเอียด$/)
    await page.setViewportSize({ width: 393, height: 672 })
    await action(page, 'submit-question').tap()
    const input = page.locator('#mn-own-question')
    await input.tap()
    await expect(input).toBeFocused()
    await page.setViewportSize({ width: 393, height: 285 })
    await expect(input).toBeInViewport({ ratio: 1 })
    await expect(input).toBeFocused()
    await expect(input).toBeEditable()
    await page.keyboard.insertText('ถามต่อ')
    await expect(input).toHaveValue('ถามต่อ')
    await expect(action(page, 'send')).toBeInViewport({ ratio: 1 })
    await expect(action(page, 'checkout')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('.mn-dock-actions button')).toHaveCount(1)
    await page.setViewportSize({ width: 393, height: 672 })
    await expect(input).toHaveValue('ถามต่อ')
  })
})

test('drag, keyboard draw, language switch, follow-ups and LINE', async ({ page }) => {
  const requests = await stubContinuation(page)
  const card = page.locator(center)
  const rect = (await card.boundingBox())!
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 95, y, { steps: 5 })
  await page.mouse.up()
  await expect(card).not.toHaveAttribute('data-slot', '0')
  await expect(page.locator('[data-filled="true"]')).toHaveCount(0)
  await card.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(card).toBeFocused()
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
  await expect(action(page, 'ask-stage')).toBeFocused()
  await action(page, 'ask-stage').click()
  await page.locator('.mn-initial-form [type="submit"]').click()
  await expect(page.locator('#mn-question-error')).toBeVisible()
  const examples = new Set<string>()
  for (let i = 0; i < 3; i++) {
    if (i) await action(page, 'question-refresh').click()
    for (const text of await page.locator('.mn-question-choice:visible').allTextContents()) examples.add(text)
  }
  expect(examples.size).toEqual(9)
  const initial = page.locator('#mn-initial-question')
  await initial.fill('我们的感情会有什么变化？')
  await page.locator('[data-locale="th"]').click()
  await expect(initial).toHaveValue('我们的感情会有什么变化？')
  await page.locator('[data-locale="zh"]').click()
  await page.locator('.mn-initial-form [type="submit"]').click()
  for (const text of ['怎么说？', '如果他不回呢？']) {
    await page.locator('#mn-own-question').fill(text)
    await page.locator('.mn-send').click()
    await expect(page.locator('.mn-typing')).toHaveCount(0)
  }
  await expect(page.locator('.mn-closeout')).toBeVisible()
  await expect(page.locator('.mn-closeout button')).toHaveCount(1)
  await expect(page.locator('.mn-closeout-guide')).toHaveText(words.zh.offerGuide(words.zh.unlock))
  await expect(action(page, 'checkout')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.mn-compose')).toBeHidden()
  await action(page, 'closeout-line').press('Enter')
  await expect(page.locator('.mn-line-direct')).toHaveAttribute('href', lineUrl)
  await expect(page.getByRole('img', { name: words.zh.lineQrAlt })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(action(page, 'closeout-line')).toBeFocused()
  await action(page, 'checkout').click()
  await expect(page.locator('#mn-checkout-sheet[open]')).toBeVisible()
  expect(requests).toHaveLength(0)
  await action(page, 'generate-report').click()
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(3)
  await expect(page.locator('[data-report-summary]')).toHaveText('先把分歧说清楚。')
  await expect(page.locator('[data-report-next-step]')).toHaveText('约一个合适的时间。')
  await expect(page.locator('.mn-branch-body li')).toHaveText('观察双方的投入是否持续。')
  await page.locator('[data-locale="th"]').click()
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
  await expect(page.locator('.mn-branch')).toBeHidden()
  await page.locator('[data-locale="zh"]').click()
  await action(page, 'checkout').click()
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(3)
  expect(requests).toHaveLength(1)
  await expect(page.locator('.mn-closeout-guide')).toHaveCount(0)
  await expect(action(page, 'closeout-line')).toBeVisible()
})

test('Thai conversation and remaining free questions survive refresh without a second draw', async ({ page }) => {
  await expect(page.locator('html')).toHaveAttribute('lang', 'th')
  const calls: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/draw-drafts')) calls.push('draw')
    if (path.endsWith('/question-analysis')) calls.push('question')
    if (path.endsWith('/readings')) calls.push(request.postDataJSON().language)
    if (path.endsWith('/mira/chat')) calls.push('chat-' + request.postDataJSON().message.index)
  })
  await reveal(page, 'universal')
  await page.locator('#mn-initial-question').fill('เขายังรักฉันอยู่ไหม')
  await page.locator('.mn-initial-form [type="submit"]').click()
  const input = page.locator('#mn-own-question')
  await input.fill('ตอนนี้ควรทำอย่างไร')
  await page.locator('.mn-send').click()
  await expect(page.locator('.mn-reply')).toHaveCount(1)
  const replies = await page.locator('.mn-reply').allTextContents()
  const cards = await page.locator('[data-card-part]').allTextContents()
  await input.fill('ถ้าเขาไม่ตอบล่ะ')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('lang', 'th')
  await expect(input).toHaveValue('ถ้าเขาไม่ตอบล่ะ')
  await expect(page.locator('.mn-reply')).toHaveText(replies)
  await expect(page.locator('[data-card-part]')).toHaveText(cards)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.locator('.mn-send').click()
  await expect(page.locator('.mn-closeout')).toBeVisible()
  await page.reload()
  await expect(page.locator('.mn-reply')).toHaveCount(2)
  await expect(input).toBeHidden()
  await expect(page.locator('.mn-closeout')).toBeVisible()
  await expect(page.locator('.mn-closeout-guide')).toHaveText(words.th.offerGuide(words.th.unlock))
  await expect(page.locator('.mn-closeout button')).toHaveCount(1)
  await expect(action(page, 'closeout-line')).toBeVisible()
  await expect(action(page, 'checkout')).toContainText(words.th.unlock)
  expect(calls).toEqual(['draw', 'question', 'zh', 'th', 'chat-0', 'chat-1'])
})

test('the composer stays hidden when opening advice after the last follow-up', async ({ page }) => {
  await reveal(page, 'universal')
  await page.locator('#mn-initial-question').fill('我们的感情会有什么变化？')
  await page.locator('.mn-initial-form [type="submit"]').click()
  const composer = page.locator('.mn-compose')
  for (const [index, text] of ['怎么说？', '如果他不回呢？'].entries()) {
    await expect(composer).toBeVisible()
    await page.locator('#mn-own-question').fill(text)
    await page.locator('.mn-send').click()
    await expect(page.locator('.mn-reply')).toHaveCount(index + 1)
  }
  await expect(composer).toBeHidden()
  await expect(page.locator('.mn-card-row:visible')).toHaveCount(3)
  // A final visibility check alone would miss a flash while opening the sheet.
  const changes = await composer.evaluateHandle(node => {
    const records: MutationRecord[] = []
    const observer = new MutationObserver(batch => records.push(...batch))
    observer.observe(node, { attributes: true, attributeFilter: ['hidden'] })
    return () => {
      observer.disconnect()
      return records.length
    }
  })
  await action(page, 'cards').click()
  await expect(page.locator('#mn-checkout-sheet[open]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.mn-card-row:visible')).toHaveCount(3)
  await expect(page.locator('.mn-closeout')).toBeVisible()
  expect(await changes.evaluate(stop => stop())).toBe(0)
  await expect(composer).toBeHidden()
})

test('small Thai screen, four streamed cards and unlocking from advice', async ({ page }) => {
  const requests = await stubContinuation(page)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('[data-locale="th"]').click()
  await page.locator('select').selectOption('reunion')
  for (let i = 0; i < 4; i++) await page.locator(center).click()
  await action(page, 'ask-stage').click()
  const ids = await page
    .locator('figure[data-card-id]')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-card-id')))
  expect(new Set(ids).size).toEqual(4)
  await page.locator('.mn-question-choice:visible').first().click()
  const submit = page.locator('.mn-initial-form [type="submit"]')
  await expect(submit).toBeInViewport({ ratio: 0.95 })
  await page.locator('#mn-initial-question').fill('ฉันกับเพื่อนเก่าผิดใจกันเรื่องงานประดิษฐ์ วันพรุ่งนี้ควรเริ่มอธิบายเรื่องนี้อย่างไรดี')
  await submit.click()
  await expect(action(page, 'line')).toHaveCount(0)
  await expect(page.locator('.mn-dock-actions button')).toHaveCount(1)
  await expect(action(page, 'checkout')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.mn-card-row:visible')).toHaveCount(4)
  await expect(page.locator('.mn-compose')).toBeVisible()
  const offer = page.locator('.mn-purchase-bubble')
  await expect(offer.locator('.mn-purchase-copy')).toHaveText(words.th.offerBody(4))
  await expect(offer.locator('.mn-purchase-guide')).toHaveText(words.th.offerGuide(words.th.unlock))
  await expect(offer.locator('button')).toHaveCount(0)
  await expect(action(page, 'checkout')).toContainText(words.th.unlock)
  await action(page, 'cards').click()
  await expect(page.locator('#mn-checkout-sheet[open]')).toBeVisible()
  await expect(page.locator('.mn-payment-methods')).toBeHidden()
  await action(page, 'generate-report').click()
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(4)
  await expect(page.locator('[data-report-summary]')).toHaveText('ลองคุยกันก่อน')
  expect(requests).toHaveLength(1)
  await expect(page.locator('.mn-card-readings')).toHaveCount(1)
  await expect(page.locator('.mn-card-mask:visible')).toHaveCount(0)
  await expect(offer.locator('.mn-purchase-guide')).toHaveCount(0)
  await expect(page.locator('.mn-purchase-copy')).toHaveText(words.th.purchaseDone)
  await expect(action(page, 'checkout')).toHaveAttribute('data-opens-payment', 'false')
  await expect(page.locator('#mn-own-question')).toBeEditable()
  await expect(page.locator('.mn-input-dock')).toBeInViewport()
  expect(
    await page.locator('.mn-card-row').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-name'))),
  ).toEqual(ids)
})

async function reveal(page: Page, spread: Spread) {
  await page.locator('select').selectOption(spread)
  for (let i = 0; i < spreads[spread].count; i++) await page.locator(center).click()
  await action(page, 'ask-stage').click()
  return page.locator('figure[data-card-id]').evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute('data-card-id') as CardId,
    reversed: node.getAttribute('data-reversed') === 'true',
  })))
}

const special: Partial<Record<Spread, [number, string]>> = {
  timeline: [0, 'love_next_3_months'],
  relationship: [1, 'long_term_fit'],
  mind: [2, 'busy_or_avoidance'],
}

for (const spread of Object.keys(spreads) as Spread[]) {
  test(`preview matches the selected ${spread} spread in both languages`, async ({ page }) => {
    const [index, scene] = special[spread] ?? [0, 'roxy_general']
    if (special[spread]) await stubContinuation(page)
    const language = spread === 'mind' ? 'th' : 'zh'
    await page.locator(`[data-locale="${language}"]`).click()
    const options: string[] = []
    page.on('request', req => {
      if (req.method() === 'GET' && req.url().includes('/api/tarot/payment?entry=mira')) options.push(req.url())
    })
    const cards = await reveal(page, spread)
    const picks = cards.map(({id, reversed}) => ({id: libraryCardId[id], reversed}))
    const requests: string[] = []
    page.on('request', req => {
      if (req.method() === 'POST' && !req.url().endsWith('/api/tarot/activity')) requests.push(new URL(req.url()).pathname)
    })
    const preview = (lang: string) => page.waitForResponse(res =>
      res.url().endsWith('/readings?library_only=true') && res.request().postDataJSON().language === lang)
    const zh = preview('zh')
    let th = special[spread] ? preview('th') : undefined
    // A matched V13 preset has two saved previews. Use an uncovered question to exercise streaming.
    await page.locator('#mn-initial-question').fill(special[spread] ? words[language].questionExamples[index]
      : '未来三个月，我和朋友合作做手工模型时意见相左，该怎么重新分工？')
    await page.locator('.mn-initial-form [type="submit"]').click()
    await expect(page.locator('.mn-chat-shell')).toHaveAttribute('data-library-scene', scene)
    for (const lang of ['zh', 'th'] as const) {
      if (lang === 'th' && !special[spread]) {
        expect(requests.filter(path => path.endsWith('/readings'))).toHaveLength(1)
        th = preview('th')
        await page.locator('[data-locale="th"]').click()
      }
      const response = await (lang === 'zh' ? zh : th!)
      expect(response.status()).toBe(200)
      expect(response.request().postDataJSON().cards).toEqual(picks)
      if (special[spread]) {
        const data = await response.json()
        expect(data.source).toEqual('library')
        expect(data.language).toBe(lang)
        expect(data).not.toHaveProperty('synthesis')
        await page.locator(`[data-locale="${lang}"]`).click()
        await expect(page.locator('.mn-insight')).toHaveText(data.summary)
        if (data.language === 'zh') await action(page, 'cards').click()
        await expect(page.locator('[data-card-part]')).toHaveText(data.card_previews)
      } else {
        expect(response.headers()['content-type']).toContain('text/event-stream')
        expect(response.request().headers()['x-tarot-visitor']).toMatch(/^[a-f0-9]{32}$/)
        await expect(action(page, 'checkout')).toBeEnabled()
        await expect(page.locator('.mn-insight')).toContainText(lang === 'zh' ? '未来三个月' : 'ให้ดูว่าเพื่อน')
        await expect(page.locator('[data-card-part]:visible')).toHaveText(cards.map(() => lang === 'zh' ? /[一-龥]/ : /[ก-๛]/))
        await expect(page.locator('[data-report-summary]')).toHaveCount(0)
      }
      await expect(page.locator('.mn-card-row:visible')).toHaveCount(cards.length)
      expect(await page.locator('.mn-card-thumb').evaluateAll(nodes => nodes.map(node => ({
        id: node.getAttribute('data-card-id'), reversed: node.getAttribute('data-reversed') === 'true',
      })))).toEqual(cards)
    }
    expect(requests).toEqual(['question-analysis', 'readings', 'readings'].map(path => '/api/tarot/' + path))
    expect(options).toHaveLength(1)
    if (special[spread]) {
      await action(page, 'checkout').click()
      const completed = page.waitForResponse(res => res.url().endsWith('/readings?full_report_test=true'))
      await action(page, 'generate-report').click()
      const full = (await (await completed).json()).test_reading
      expect(full.source).toBe('word')
      expect(full.language).toBe('th')
      await expect(page.locator('[data-report-summary]')).toHaveText(full.summary)
      await expect(page.locator('[data-report-next-step]')).toHaveText(full.next_step)
      const parts = await page.locator('[data-card-part]').allTextContents()
      const tails = await page.locator('[data-remainder]').allTextContents()
      expect(parts.map((part, i) => part + tails[i])).toEqual(
        full.cards.map((card: { interpretation: string }) => card.interpretation))
      await page.locator('[data-locale="zh"]').click()
      await expect(page.locator('[data-report-summary]')).toHaveCount(0)
      expect(requests).toHaveLength(4)
    }
  })
}

test('a temporary outage allows retry, then exhaustion stops only the affected report language', async ({ page }) => {
  await page.locator('[data-locale="zh"]').click()
  const attempts: object[] = []
  await page.route('**/api/tarot/readings?full_report_test=true', route => {
    attempts.push(route.request().postDataJSON())
    return attempts.length === 1
      ? route.fulfill({ status: 503, json: { code: 'upstream_unavailable' } })
      : route.fulfill({ status: 409, json: { code: 'tarot_report_retry_exhausted' } })
  })
  await reveal(page, 'universal')
  await page.locator('#mn-initial-question').fill('工作有什么变化？')
  await page.locator('.mn-initial-form [type="submit"]').click()
  await action(page, 'checkout').click()
  await action(page, 'generate-report').click()
  await expect(action(page, 'generate-report')).toHaveText(words.zh.retry)
  await action(page, 'generate-report').click()
  await expect(page.getByRole('alert')).toHaveText(words.zh.reportExhausted)
  await expect(action(page, 'generate-report')).toBeHidden()
  await page.getByRole('button', { name: words.zh.stay, exact: true }).click()
  await expect(page.locator('.mn-insight')).toBeVisible()
  await expect(page.locator('.mn-branch')).toBeHidden()
  await page.locator('[data-locale="th"]').click()
  await action(page, 'checkout').click()
  await expect(action(page, 'generate-report')).toBeEnabled()
  await page.keyboard.press('Escape')
  await page.locator('[data-locale="zh"]').click()
  await action(page, 'checkout').click()
  await expect(page.getByRole('alert')).toHaveText(words.zh.reportExhausted)
  await expect(action(page, 'generate-report')).toBeHidden()
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toEqual(attempts[0])
})

test('a mismatched report stays locked and retry uses the same draw', async ({ page }) => {
  await page.locator('[data-locale="zh"]').click()
  const requests = await stubContinuation(page, true)
  await reveal(page, 'universal')
  await page.locator('#mn-initial-question').fill('工作有什么变化？')
  await page.locator('.mn-initial-form [type="submit"]').click()
  await action(page, 'checkout').click()
  await action(page, 'generate-report').click()
  await expect(page.getByRole('alert')).toHaveText(words.zh.reportFailed)
  await expect(page.locator('[data-remainder]:visible')).toHaveCount(0)
  await expect(page.locator('.mn-branch')).toBeHidden()
  await action(page, 'generate-report').click()
  await expect(page.locator('[data-report-next-step]')).toBeVisible()
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual(requests[0])
})

test('missing click handlers raise diagnostics without inventing user conversions', async ({page}) => {
  const observed: {event: string; button?: string}[] = []
  page.on('request', req => {
    if (req.url().endsWith('/api/tarot/activity')) observed.push(...req.postDataJSON().observations)
  })
  await page.evaluate(() => {
    for (const action of ['line-support', 'pay', 'check-payment', 'retry-preview']) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.action = action
      button.textContent = action
      document.body.append(button)
    }
  })
  await action(page, 'language').first().click()
  for (const name of ['line-support', 'pay', 'check-payment', 'retry-preview']) await action(page, name).click()
  await expect.poll(() => observed.filter(o => o.event === 'button_missing').map(o => o.button))
    .toEqual(['line-support', 'pay', 'check-payment', 'retry-preview'])
  expect(observed.every(o => ['page_open','button_missing'].includes(o.event))).toBeTruthy()
})

test('Mira replays throttled IDs after reload and isolates rejected events', async ({ page }) => {
  type Record = {id:string; event:string}
  const attempts: Record[][] = []
  let rejected = ''
  let recovered = false
  await page.route('**/api/tarot/activity', async route => {
    const batch: Record[] = route.request().postDataJSON().observations
    attempts.push(batch)
    if (!recovered) return route.fulfill({status:429,headers:{'Retry-After':'30'}})
    if (batch.some(item => item.id === rejected)) return route.fulfill({status:422})
    return route.continue()
  })
  await reveal(page,'timeline')
  const pending = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('mira:activity:v1:'))
    .map(key => JSON.parse(localStorage.getItem(key)!).observation))
  await expect.poll(async () => (await pending()).map(item => item.event)).toContain('draw_complete')
  await expect.poll(() => attempts.length).toBeGreaterThan(0)
  const before: Record[] = await pending()
  rejected = before.find(item => item.event === 'first_pick')!.id
  recovered = true
  await page.reload()
  await expect.poll(async () => (await pending()).length).toBe(0)
  const complete = before.find(item => item.event === 'draw_complete')!
  expect(attempts.some(batch => batch.length === 1 && batch[0].id === rejected)).toBe(true)
  expect(attempts.flat().some(item => item.event === 'delivery_rejected')).toBe(true)
  expect(attempts.some(batch => !batch.some(item => item.id === rejected) && batch.some(item => item.id === complete.id))).toBe(true)
})

test('Mira sends the selected cards immediately on the last pick before the question', async ({ page }) => {
  const posts: string[] = []
  page.on('request', req => {
    if (req.method() === 'POST' && !req.url().endsWith('/api/tarot/activity')) posts.push(new URL(req.url()).pathname)
  })
  await page.locator('select').selectOption('timeline')
  for (let i = 0; i < 2; i++) await page.locator(center).click()
  expect(posts).toEqual([])
  const saved = page.waitForResponse(res => res.url().endsWith('/api/tarot/draw-drafts'))
  await page.locator(center).click()
  const response = await saved
  expect(response.status()).toBe(204)
  const { picked_cards, spread_id, ...reference } = response.request().postDataJSON()
  expect(spread_id).toBe('timeline')
  expect(Object.keys(reference).sort()).toEqual(['report_id', 'request_key', 'revision'])
  expect(posts).toEqual(['/api/tarot/draw-drafts'])
  await action(page, 'ask-stage').click()
  await page.locator('[data-locale="th"]').click()
  const shown = await page.locator('figure[data-card-id]').evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute('data-card-id') as CardId, reversed: node.getAttribute('data-reversed') === 'true',
  })))
  expect(picked_cards).toEqual(shown.map(({ id, reversed }) => ({ id: libraryCardId[id], reversed })))
  await page.locator('#mn-initial-question').fill(words.th.questionExamples[0])
  const plan = page.waitForRequest(req => req.url().includes('/api/tarot/question-analysis?'))
  await page.locator('.mn-initial-form [type="submit"]').click()
  const req = await plan
  expect(req.postDataJSON()).toMatchObject({ language: 'th', draw_reference: reference })
  expect(req.headers()['x-mira-draw']).toBe('saved')
  await expect(page.locator('.mn-chat-shell')).toHaveAttribute('data-library-scene', 'love_next_3_months')
  expect(posts.filter(url => url.endsWith('draw-drafts'))).toHaveLength(1)
})

test('a failed save keeps the same question, draw reference and cards for retry', async ({ page }) => {
  await page.locator('[data-locale="zh"]').click()
  const saves: object[] = []
  await page.route('**/api/tarot/draw-drafts', async route => {
    saves.push(route.request().postDataJSON())
    if (saves.length <= 2) {
      const saved = await route.fetch()
      expect(saved.status()).toBe(204)
      await route.fulfill({ status: 503, json: { code: 'unavailable' } })
    } else await route.continue()
  })
  const cards = await reveal(page, 'timeline')
  const question = words.zh.questionExamples[0]
  await page.locator('#mn-initial-question').fill(question)
  await page.locator('.mn-initial-form [type="submit"]').click()
  await expect(page.locator('#mn-question-error')).toHaveText(words.zh.failed)
  await expect(page.locator('#mn-initial-question')).toHaveValue(question)
  await expect(page.locator('.mn-chat-shell')).toHaveCount(0)
  await page.locator('[data-locale="th"]').click()
  await page.getByRole('button', { name: words.th.retry }).click()
  await expect(page.locator('.mn-chat-shell')).toHaveAttribute('data-library-scene', 'love_next_3_months')
  expect(saves).toHaveLength(3)
  expect(saves[2]).toEqual(saves[0])
  expect(saves[1]).toEqual(saves[0])
  expect(saves[0]).toMatchObject({ picked_cards: cards.map(({id, reversed}) => ({id: libraryCardId[id], reversed})) })
})

test('Mira streams accepted cards independently, resumes and switches language on demand', async ({ page }) => {
  await page.locator('[data-locale="zh"]').click()
  const events: {event:string; reason?:string}[] = []
  page.on('request', request => {
    if (request.url().endsWith('/api/tarot/activity')) events.push(...request.postDataJSON().observations)
  })
  const cards = await reveal(page, 'universal')
  const question = '家里的小猫走失了，应该去哪里找？'
  const seen: string[] = []
  await page.route('**/api/tarot/question-analysis?*', route => {
    expect(route.request().headers()['x-mira-preview']).toBe('stream')
    const positions = route.request().postDataJSON().spread_options.universal.map((name: object) => ({ name }))
    return route.fulfill({ json: { spread_id: 'universal', plan: {
      source: 'library', core_question: question, library: { scene: 'roxy_general', topic: 'general' },
      ai_preview: true, report_style: 'mira_three_paragraphs', positions,
    } } })
  })
  await page.route('**/api/tarot/draw-drafts', route => route.fulfill({ status: 204 }))
  await page.route('**/api/tarot/readings?library_only=true', route => {
    expect(route.request().headers().accept).toBe('text/event-stream')
    const { language } = route.request().postDataJSON()
    seen.push(language)
    const summary = language === 'zh' ? '先从家门口附近找起。' : 'ลองเริ่มค้นหาใกล้บ้าน'
    const parts = language === 'zh' ? ['看看楼梯。', '检查车底。', '听听附近的声音。']
      : ['ลองดูตรงบันได', 'ลองดูใต้รถ', 'ลองฟังเสียงใกล้บ้าน']
    const events = [
      { type: 'card', index: 0, text: parts[0] },
      { type: 'card', index: 2, text: parts[2] },
      ...(seen.length === 1 ? [{ type: 'error', code: 'upstream_unavailable' }] : [
        { type: 'headline', text: summary }, { type: 'card', index: 1, text: parts[1] },
        { type: 'result', report: { source: 'word', language, summary, card_previews: parts, base_meanings: parts } },
      ]),
    ]
    return route.fulfill({ contentType: 'text/event-stream', body: events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') })
  })
  await page.locator('#mn-initial-question').fill(question)
  await page.locator('.mn-initial-form [type="submit"]').click()
  await expect(page.locator('[data-card-part="0"]')).toHaveText('看看楼梯。')
  await expect(page.locator('[data-card-part="1"]')).toBeHidden()
  await expect(page.locator('[data-card-part="2"]')).toBeVisible()
  await expect(action(page, 'checkout')).toBeDisabled()
  await page.getByRole('button', { name: words.zh.resumePreview }).click()
  await expect(page.locator('.mn-insight')).toHaveText('先从家门口附近找起。')
  await expect(page.locator('[data-card-part="1"]')).toHaveText('检查车底。')
  await expect(action(page, 'checkout')).toBeEnabled()
  await page.locator('[data-locale="th"]').click()
  await expect(page.locator('[data-card-part="2"]')).toHaveText('ลองฟังเสียงใกล้บ้าน')
  for (const [i, pick] of cards.entries()) {
    await expect(page.locator('h3[data-card-title="' + i + '"]'))
      .toHaveText(words.th[pick.id] + ' · ' + words.th.orientation[Number(pick.reversed)])
  }
  await page.locator('[data-locale="zh"]').click()
  await expect(page.locator('[data-card-part="0"]')).toHaveText('看看楼梯。')
  expect(seen).toEqual(['zh', 'zh', 'th'])
  await expect.poll(() => events.filter(o => o.event === 'preview_visible').length).toBe(1)
  expect(events.filter(o => o.event === 'preview_error').map(o => o.reason)).toEqual(['upstream'])
  expect(events.filter(o => o.event === 'preview_retry')).toHaveLength(1)
  expect(events.filter(o => o.event === 'question_submitted')).toHaveLength(1)
  expect(events.some(o => o.event === 'button_missing')).toBe(false)
})

test('a rate limit keeps the original question and shows localized feedback', async ({ page }) => {
  await page.locator('[data-locale="zh"]').click()
  await reveal(page, 'universal')
  await page.route('**/api/tarot/question-analysis?library_only=true&entry=mira', route =>
    route.fulfill({ status: 429, json: { code: 'too_many_requests' } }))
  await page.locator('#mn-initial-question').fill(words.zh.questionExamples[0])
  await page.locator('.mn-initial-form [type="submit"]').click()
  await expect(page.locator('#mn-question-error')).toHaveText(words.zh.busy)
  await page.locator('[data-locale="th"]').click()
  await expect(page.locator('#mn-question-error')).toHaveText(words.th.busy)
  await expect(page.locator('#mn-initial-question')).toHaveValue(words.zh.questionExamples[0])
  await expect(page.locator('.mn-chat-shell')).toHaveCount(0)
})
