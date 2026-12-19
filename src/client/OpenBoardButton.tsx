import * as React from 'react'
import { BoardGlyph } from './icons'

declare const __DSH_DRAWNIX_VERSION__: string

type Translate = (key: string, params?: Record<string, unknown>) => string

export function OpenBoardButton(props: {
  onOpen?: () => void
  t?: Translate
  sessionId?: string
}) {
  const t = props.t ?? ((key: string) => key)
  return (
    <button
      type="button"
      className="dsh-drawnix-open-button"
      onClick={() => props.onOpen && props.onOpen()}
      title={`${t('title')} · v${__DSH_DRAWNIX_VERSION__}`}
      aria-label={t('open')}
    >
      <BoardGlyph size={15} />
      <span>{t('open')}</span>
    </button>
  )
}
