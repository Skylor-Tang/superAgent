import { createRoot } from 'react-dom/client'
import { StrictMode } from 'react'
import { App } from './app.tsx'
import { LocaleProvider } from './locale.tsx'
import { ErrorBoundary } from './error.tsx'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('The panel needs a #root element')

createRoot(root).render(
  <StrictMode>
    <LocaleProvider>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </LocaleProvider>
  </StrictMode>,
)
