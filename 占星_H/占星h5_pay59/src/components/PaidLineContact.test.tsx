import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import lineQr from '../assets/line-contact.jpg';
import { deliveryCopy, LINE_CONTACT } from '../reportService';
import { PaidLineContact } from './ReportPayment';

it.each([
  ['zh-CN', '添加 LINE 好友', '聊聊你的疑问'],
  ['th', 'เพิ่มเพื่อนใน LINE', 'มาคุยกับเรา'],
] as const)('shows the LINE QR, question prompt, direct link and PDF code in %s', (language, button, prompt) => {
  const render = (help: boolean) => renderToStaticMarkup(
    <PaidLineContact language={language} reportId="ZXtest-id01" claim="ZX10345" help={help} />,
  );
  const footer = render(false);
  const support = render(true);
  expect(footer).not.toContain('<details');
  expect(footer).toContain(prompt);
  expect(footer).toContain(`src="${lineQr}"`);
  for (const card of [footer, support]) {
    const links = card.match(/<a [^>]*>/g) ?? [];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toContain(`href="${LINE_CONTACT}"`);
      expect(link).toContain('target="_self"');
    }
    expect(card).toMatch(/<a [^>]*><img [^>]*\/><\/a>/);
  }
  expect(footer).toContain(button);
  expect(footer).toContain('PDF');
  expect(footer).toContain('ZX10345');
  expect(footer).toContain(deliveryCopy[language].copy);

  expect(support).toContain('ZX10345');
  expect(support).toContain(button);
  expect(support).not.toContain(prompt);
  expect(support).not.toContain('PDF');
});
