import { createRoot, hydrateRoot } from 'react-dom/client';
import { prepareTarot, TarotApp } from './TarotApp';
import './styles.css';

function waitForStyles() {
  const sheet = document.querySelector<HTMLLinkElement>('#tarot-style');
  if (!sheet || sheet.dataset.loaded) return Promise.resolve();
  if (sheet.dataset.failed) return Promise.reject(new Error('stylesheet'));
  return new Promise<void>((resolve, reject) => {
    sheet.onload = () => resolve();
    sheet.onerror = () => reject(new Error('stylesheet'));
  });
}

Promise.all([prepareTarot(), waitForStyles()]).then(([resources]) => {
  document.querySelector<HTMLLinkElement>('#tarot-style')?.removeAttribute('media');
  const root = document.getElementById('root')!;
  const field = root.querySelector<HTMLTextAreaElement>('#question-text');
  if (field && (!location.hash || location.hash === '#home' || location.hash === '#app')) {
    hydrateRoot(root, <TarotApp initialHome={field} />);
  } else {
    root.oninput = root.onclick = root.onsubmit = null;
    createRoot(root).render(<TarotApp initialResources={resources} />);
  }
}).catch(() => {
  document.documentElement.dataset.startup = 'failed';
});
