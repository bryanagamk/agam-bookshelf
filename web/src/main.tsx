import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { hasBootFailed, whenStyled } from './app/boot'
import './index.css'

// `DEV` bernilai false di build produksi, sehingga MSW dan data mock tidak pernah ikut ter-bundle.
if (import.meta.env.DEV && import.meta.env.VITE_USE_MOCK === '1') {
  const { startMocks } = await import('./app/dev/start-mocks')
  await startMocks()
}

whenStyled(() => {
  if (hasBootFailed()) return
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
