import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { startActivity } from './services/activity'
import { startMiraPixel } from './services/metaPixel'
import { walletReturnId } from './services/payment'
import './styles/mira.css'

startActivity(walletReturnId)
startMiraPixel()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
