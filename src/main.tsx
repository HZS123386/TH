import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startActivity } from './activity';
import { detectMetaBrowser } from './browser';
import './styles.css';

const metaBrowser = detectMetaBrowser(navigator.userAgent, navigator.maxTouchPoints);
if (metaBrowser) {
  document.documentElement.dataset.metaBrowser = metaBrowser.name;
  document.documentElement.dataset.metaPlatform = metaBrowser.platform;
}

const entry = new URL(location.href);
if (entry.searchParams.has('checkout')) {
  entry.searchParams.delete('checkout');
  history.replaceState(null, '', entry);
}
startActivity();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App metaBrowser={metaBrowser} />
  </StrictMode>,
);
