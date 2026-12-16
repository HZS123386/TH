import { Copy } from 'lucide-react';
import { useState } from 'react';
import type { MetaBrowser } from './browser';
import { RitualDialog } from './RitualDialog';
import { RitualIcon } from './RitualIcon';

const instructions = [
  { icon: 'brush', title: '写下想问的事', description: '一签问一件事。写得越具体，建议越容易对应当下的情境。留空也可以抽签。' },
  { icon: 'shake', title: '轻轻摇一摇', description: '点一下签筒就能抽签。手机上也可以先开启摇一摇，允许动作感应后，再轻摇手机。' },
  { icon: 'scroll', title: '读一读签意', description: '点「查看解读」可在本地读典故和其他指引。出签时按签号与主题准备订单。点击支付后保存本次问题，确认到账后由 OpenAI 生成完整报告。请勿填写敏感信息。' },
] as const;

export function GuideDialog({ metaBrowser, onDismiss }: { metaBrowser: MetaBrowser | null; onDismiss: () => void }) {
  const [showLink, setShowLink] = useState(false);
  const [copied, setCopied] = useState(false);
  const pageLink = window.location.origin + window.location.pathname;

  async function copyLink() {
    setShowLink(true);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(pageLink);
        setCopied(true);
      }
    } catch {
      // The link field stays available for a manual copy.
    }
  }

  return (
    <RitualDialog titleId="guide-title" className="guide-dialog" onDismiss={onDismiss}>
      {(close) => (
        <>
          <h2 id="guide-title" className="reading-title font-serif">求签指南</h2>
          <ol className="guide-list grid gap-5">
            {instructions.map(({ icon, title, description }) => (
              <li key={title} className="flex items-start gap-4">
                <span className="guide-icon"><RitualIcon name={icon} size={21} /></span>
                <div><h3>{title}</h3><p>{description}</p></div>
              </li>
            ))}
          </ol>
          {metaBrowser && (
            <section className="browser-help" aria-labelledby="browser-help-heading">
              <h3 id="browser-help-heading">在外部浏览器中打开</h3>
              <p>点 {metaBrowser.name === 'instagram' ? 'Instagram' : 'Facebook'} 内页的「⋯」，选择在浏览器中打开。也可以复制下面的链接到 {metaBrowser.platform === 'ios' ? 'Safari' : 'Chrome'}。</p>
              <button data-track="copy_page" data-page="guide" className="copy-page-link inline-flex items-center gap-2" type="button" onClick={() => void copyLink()}>
                <Copy size={14} aria-hidden="true" /> 复制页面链接
              </button>
              {showLink && (
                <div>
                  <input className="browser-page-link" aria-label="页面链接，可长按复制" value={pageLink} readOnly onFocus={(event) => event.currentTarget.select()} />
                  <p role="status">{copied ? '链接已复制。' : '也可长按链接手动复制。'}</p>
                </div>
              )}
            </section>
          )}
          <button type="button" data-track="guide_done" data-page="guide" className="reading-button" onClick={() => close()}>回到签筒</button>
        </>
      )}
    </RitualDialog>
  );
}
