// Open on the customer's click, while the browser still permits a new tab.
export function openWalletTab(language: 'zh' | 'th') {
  let tab: Window | null
  try {
    tab = window.open('about:blank', '_blank')
  } catch { return null }
  if (!tab || tab === window || tab.closed) return null
  const child = tab
  try {
    child.opener = null
    const doc = child.document
    const th = language === 'th'
    doc.documentElement.lang = th ? 'th' : 'zh-CN'
    doc.title = th ? 'กำลังเปิดกระเป๋าเงิน…' : '正在打开钱包…'
    const viewport = doc.createElement('meta')
    viewport.name = 'viewport'
    viewport.content = 'width=device-width, initial-scale=1'
    const referrer = doc.createElement('meta')
    referrer.name = 'referrer'
    referrer.content = 'no-referrer'
    doc.head.append(viewport, referrer)
    doc.body.style.cssText = 'margin:0;background:#170f27;color:#eed2a0;display:grid;place-content:center;min-height:100vh;text-align:center;font:500 20px/1.6 system-ui,sans-serif'
    const status = doc.createElement('main')
    status.setAttribute('role', 'status')
    status.style.padding = '24px'
    status.textContent = doc.title
    const hint = doc.createElement('p')
    hint.style.cssText = 'margin:10px 0;color:#ded4ee;font-size:15px'
    hint.textContent = th ? 'หลังชำระเงิน ให้กลับไปดูผลในหน้าเดิม' : '付款后可回到原页面查看结果。'
    status.append(hint)
    doc.body.append(status)

    // Never redirect or close a tab the user has since navigated elsewhere.
    let handedOff = false
    function waiting() {
      try { return !handedOff && !child.closed && child.document === doc && child.location.href === 'about:blank' }
      catch { return false }
    }
    return {
      waiting,
      navigate(url: string) {
        if (!waiting()) return false
        child.location.replace(url)
        handedOff = true
        return true
      },
      cancel() { if (waiting()) child.close() },
    }
  } catch {
    child.close()
    return null
  }
}

export type WalletTab = ReturnType<typeof openWalletTab>
