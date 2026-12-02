import '@fontsource-variable/noto-sans-thai';
import '@fontsource-variable/space-grotesk';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startCampaign } from './campaign';
import './index.css';
import './journeys.css';

startCampaign();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
