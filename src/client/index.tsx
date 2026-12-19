import * as React from 'react'
import { BoardTab } from './BoardTab'
import { OpenBoardButton } from './OpenBoardButton'
import { BoardGlyph } from './icons'
import { en, NS, zh } from './locale'
import './styles.css'

declare const __DSH_DRAWNIX_CSS__: string

export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

const TAB_ID = 'dsh-drawnix'
const TAB_KIND = 'drawnix'

function BoardTabTitle(props: { t?: (key: string) => string }) {
  return <>{props.t ? props.t('tabTitle') : 'Drawnix'}</>
}

function drawnixLanguage(active: string): string {
  const language = String(active || '').toLowerCase()
  if (language.startsWith('zh')) return 'zh'
  if (language.startsWith('ru')) return 'ru'
  if (language.startsWith('ar')) return 'ar'
  if (language.startsWith('vi')) return 'vi'
  return 'en'
}

export function apply(ctx: any): void {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.dshPlugin = 'dsh-drawnix'
    style.textContent = __DSH_DRAWNIX_CSS__
    document.head.appendChild(style)
    return () => style.remove()
  }, 'dsh-drawnix: styles')

  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-drawnix: dictionaries')
  const t = ctx.locale.bind(NS)
  const initialLanguage = drawnixLanguage(ctx.locale.getSnapshot().active)

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    priority: 'extension',
    title: () => t('tabTitle'),
    guide: [{
      id: 'open',
      order: 40,
      title: () => t('open'),
      description: () => t('guideDescription'),
      icon: BoardGlyph,
    }],
  }), 'dsh-drawnix: tab type')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    inject: () => ({ initialLanguage }),
  }, BoardTab)), 'dsh-drawnix: board tab')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: TAB_ID,
    locale: NS,
  }, BoardTabTitle)), 'dsh-drawnix: board tab title')

  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'dsh-drawnix-open',
    order: 5,
    locale: NS,
    label: () => t('open'),
    inject: () => ({ onOpen: () => ctx.sidebarRight.openTab(TAB_KIND) }),
  }, OpenBoardButton)), 'dsh-drawnix: header button')
}
