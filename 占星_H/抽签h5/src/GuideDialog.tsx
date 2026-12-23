import { Copy } from 'lucide-react';
import { useState } from 'react';
import type { MetaBrowser } from './browser';
import { useLanguage } from './Language';
import { RitualDialog } from './RitualDialog';
import { RitualIcon } from './RitualIcon';

function instructions(text: ReturnType<typeof useLanguage>['text']) {
  return [
    { icon: 'brush', title: text('写下想问的事','เขียนเรื่องที่อยากถาม','Choose a question'),
      description: text('一签问一件事。写得越具体，建议越容易对应当下的情境。留空也可以抽签。','ถามทีละเรื่อง ยิ่งระบุรายละเอียด คำแนะนำก็ยิ่งตรงกับสิ่งที่คุณสงสัย จะเว้นว่างแล้วนึกในใจก็ได้','Ask one thing at a time. Add details for more specific guidance, or leave the box blank and keep the question in mind.') },
    { icon: 'shake', title: text('轻轻摇一摇','เขย่าเบา ๆ','Give the cup a gentle shake'),
      description: text('点一下签筒就能抽签。手机上也可以先开启摇一摇，允许动作感应后，再轻摇手机。','แตะกระบอกเพื่อเสี่ยงเซียมซี หรือเปิดการเขย่า อนุญาตให้เข้าถึงการเคลื่อนไหว แล้วเขย่าโทรศัพท์เบา ๆ','Tap the cup to draw. On your phone you can also enable shake, allow motion access, and shake gently.') },
    { icon: 'scroll', title: text('读一读签意','อ่านคำทำนาย','Read your fortune'),
      description: text('点「查看解读」可读典故和其他指引。出签时按签号与主题准备订单，点击支付后保存本次问题。确认到账后由 OpenAI 生成完整报告。请勿填写敏感信息。','แตะ “อ่านเพิ่มเติม” เพื่ออ่านเรื่องเล่าและคำแนะนำฟรี ระบบจะสร้างคำสั่งซื้อตามเลขใบและหัวข้อ เมื่อกดชำระเงิน ระบบจะบันทึกคำถามของคุณ หลังยืนยันยอดแล้ว OpenAI จะจัดทำคำทำนายฉบับเต็ม โปรดอย่ากรอกข้อมูลอ่อนไหว','Choose “Read more” for the story and free guidance. An order is prepared for your stick and topic. Your question is saved when you tap Pay. Once payment is confirmed, OpenAI prepares the full reading. Please leave out sensitive information.') },
  ] as const;
}

export function GuideDialog({ metaBrowser, onDismiss }: { metaBrowser: MetaBrowser | null; onDismiss: () => void }) {
  const { text, language } = useLanguage();
  const [showLink, setShowLink] = useState(false);
  const [copiedLink, setCopiedLink] = useState<string>();
  const pageLink = window.location.origin + window.location.pathname + '?lang=' + language;
  const app = metaBrowser?.name === 'instagram' ? 'Instagram' : 'Facebook';
  const browser = metaBrowser?.platform === 'ios' ? 'Safari' : 'Chrome';

  async function copyLink() {
    setShowLink(true);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(pageLink);
        setCopiedLink(pageLink);
      }
    } catch {
      // The link field stays available for a manual copy.
    }
  }

  return (
    <RitualDialog titleId="guide-title" className="guide-dialog" onDismiss={onDismiss}>
      {(close) => (
        <>
          <h2 id="guide-title" className="reading-title font-serif">{text('求签指南','วิธีเสี่ยงเซียมซี','How to draw')}</h2>
          <ol className="guide-list grid gap-5">
            {instructions(text).map(({ icon, title, description }) => (
              <li key={title} className="flex items-start gap-4">
                <span className="guide-icon"><RitualIcon name={icon} size={21} /></span>
                <div><h3>{title}</h3><p>{description}</p></div>
              </li>
            ))}
          </ol>
          {metaBrowser && (
            <section className="browser-help" aria-labelledby="browser-help-heading">
              <h3 id="browser-help-heading">{text('在外部浏览器中打开','เปิดในเบราว์เซอร์อื่น','Open in your browser')}</h3>
              <p>{text('点 ' + app + ' 内页的「⋯」，选择在浏览器中打开。也可以复制下面的链接到 ' + browser + '。', 'แตะ “⋯” ใน ' + app + ' แล้วเลือกเปิดในเบราว์เซอร์ หรือคัดลอกลิงก์ไปเปิดใน ' + browser, 'Tap “⋯” in ' + app + ' and select Open in browser, or copy the link into ' + browser + '.')}</p>
              <button data-track="copy_page" data-page="guide" className="copy-page-link inline-flex items-center gap-2" type="button" onClick={() => void copyLink()}>
                <Copy size={14} aria-hidden="true" /> {text('复制页面链接','คัดลอกลิงก์','Copy page link')}
              </button>
              {showLink && (
                <div>
                  <input className="browser-page-link" aria-label={text('页面链接，可长按复制','กดค้างเพื่อคัดลอกลิงก์','Press and hold to copy the link')} value={pageLink} readOnly onFocus={(event) => event.currentTarget.select()} />
                  <p role="status">{copiedLink === pageLink ? text('链接已复制。','คัดลอกลิงก์แล้ว','Link copied.') : text('也可长按链接手动复制。','กดลิงก์ค้างไว้เพื่อคัดลอก','Press and hold the link to copy it.')}</p>
                </div>
              )}
            </section>
          )}
          <button type="button" data-track="guide_done" data-page="guide" className="reading-button" onClick={() => close()}>{text('回到签筒','กลับไปเสี่ยงเซียมซี','Back to the cup')}</button>
        </>
      )}
    </RitualDialog>
  );
}
