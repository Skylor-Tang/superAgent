import { createRoot } from 'react-dom/client'
import { StrictMode } from 'react'
import { App } from './app.tsx'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('The panel needs a #root element')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
