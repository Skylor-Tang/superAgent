/** A last-resort boundary: a render error must not leave a blank panel with no way back. */
import { Component, type ReactNode } from 'react'
import { useLocale } from './locale.tsx'
import { Btn } from './ui.tsx'

function Crash() {
  const { t } = useLocale()
  return (
    <div className="crash">
      <h1>{t('error.title')}</h1>
      <p>{t('error.body')}</p>
      <Btn variant="primary" onClick={() => window.location.reload()}>{t('error.reload')}</Btn>
    </div>
  )
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: true } {
    return { failed: true }
  }

  componentDidCatch(error: unknown): void {
    console.error('superagent panel error', error)
  }

  render(): ReactNode {
    return this.state.failed ? <Crash /> : this.props.children
  }
}
