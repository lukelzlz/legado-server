import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  Button,
  Dialog,
  Drawer,
  ConfirmProvider,
  PopoverMenu,
  PopoverMenuItem,
  PopoverMenuDivider,
  PopoverMenuSection,
  BookCard,
  PageHeader,
  EmptyState,
  SegmentedControl,
  supportsPopoverApi,
  promoteToTopLayer,
  hideFromTopLayer,
  notifyTopLayerPromote,
  subscribeTopLayerPromote,
} from '../src/ui'
import { Logo } from '../src/Logo'
import {
  Icon,
  IconClose,
  IconChevronLeft,
  IconChevronRight,
  IconChevronDown,
  IconGrid,
  IconList,
  IconMoreHorizontal,
  IconSliders,
  IconDatabase,
  IconFolder,
  IconUpload,
  IconDownload,
  IconTrash,
  IconEdit,
  IconPlus,
  IconCheck,
  IconAlertTriangle,
  IconInfo,
  IconSidebar,
  IconSun,
  IconMoon,
  IconPalette,
  IconMonitor,
  IconRefresh,
  IconExternalLink,
  IconCompass,
} from '../src/icons'
import { ToastContainer } from '../src/Toast'
import { PwaManager } from '../src/PwaManager'

test('ui/Button renders variants, sizes, iconOnly, loading spinner, and default type="button"', () => {
  const baseHtml = renderToStaticMarkup(
    React.createElement(Button, { variant: 'primary', size: 'lg' }, '保存'),
  )
  assert.ok(baseHtml.includes('type="button"'))
  assert.ok(baseHtml.includes('ui-btn ui-btn--primary ui-btn--lg'))
  assert.ok(baseHtml.includes('保存'))

  const loadingHtml = renderToStaticMarkup(
    React.createElement(Button, { variant: 'danger', size: 'sm', loading: true }, '删除中'),
  )
  assert.ok(loadingHtml.includes('ui-btn--danger'))
  assert.ok(loadingHtml.includes('ui-btn--sm'))
  assert.ok(loadingHtml.includes('is-loading'))
  assert.ok(loadingHtml.includes('aria-busy="true"'))
  assert.ok(loadingHtml.includes('disabled=""'))
  assert.ok(loadingHtml.includes('btn-spinner'))

  const iconHtml = renderToStaticMarkup(
    React.createElement(Button, { variant: 'ghost', iconOnly: true, 'aria-label': '关闭' }, React.createElement(IconClose)),
  )
  assert.ok(iconHtml.includes('ui-btn--ghost'))
  assert.ok(iconHtml.includes('ui-btn--icon'))
  assert.ok(iconHtml.includes('type="button"'))

  const submitHtml = renderToStaticMarkup(
    React.createElement(Button, { type: 'submit', variant: 'primary' }, '提交'),
  )
  assert.ok(submitHtml.includes('type="submit"'))
})

test('ui/Dialog renders native <dialog> SSR fallback, sizes, theme, blurless, and slots', () => {
  const openHtml = renderToStaticMarkup(
    React.createElement(Dialog, {
      open: true,
      onClose: () => {},
      size: 'lg',
      theme: 'dark',
      blurless: true,
      title: '书源登录',
      description: '请完成验证',
      footer: React.createElement(Button, { variant: 'primary' }, '完成'),
      children: React.createElement('p', null, '弹窗主体'),
    }),
  )
  assert.match(openHtml, /^<dialog\b/)
  assert.ok(openHtml.includes('open=""'))
  assert.ok(openHtml.includes('ui-dialog ui-dialog--lg theme-dark is-blurless'))
  assert.ok(openHtml.includes('aria-modal="true"'))
  assert.ok(openHtml.includes('aria-labelledby='))
  assert.ok(openHtml.includes('aria-describedby='))
  assert.ok(openHtml.includes('书源登录'))
  assert.ok(openHtml.includes('请完成验证'))
  assert.ok(openHtml.includes('弹窗主体'))
  assert.ok(openHtml.includes('ui-dialog__footer'))
  assert.ok(openHtml.includes('ui-dialog__close'))
  assert.ok(openHtml.includes('type="button"'))

  const closedHtml = renderToStaticMarkup(
    React.createElement(Dialog, {
      open: false,
      onClose: () => {},
      title: '隐藏弹窗',
      children: React.createElement('p', null, '不应渲染'),
    }),
  )
  assert.ok(!closedHtml.includes('open=""'))
  assert.ok(!closedHtml.includes('不应渲染'))
})

test('ui/Drawer renders sides, is-open state, and inert when closed', () => {
  const openHtml = renderToStaticMarkup(
    React.createElement(Drawer, {
      open: true,
      onClose: () => {},
      side: 'right',
      theme: 'paper',
      title: '阅读设置',
      footer: React.createElement('span', null, '底部栏'),
      children: React.createElement('div', null, '设置项'),
    }),
  )
  assert.ok(openHtml.includes('ui-drawer-backdrop is-open theme-paper'))
  assert.ok(openHtml.includes('ui-drawer ui-drawer--right is-open theme-paper'))
  assert.ok(openHtml.includes('aria-modal="true"'))
  assert.ok(openHtml.includes('阅读设置'))
  assert.ok(openHtml.includes('底部栏'))
  assert.ok(!openHtml.includes('inert=""'))

  const closedHtml = renderToStaticMarkup(
    React.createElement(Drawer, {
      open: false,
      onClose: () => {},
      side: 'bottom',
      title: '更多',
    }),
  )
  assert.ok(closedHtml.includes('ui-drawer--bottom'))
  assert.ok(!closedHtml.includes('is-open'))
  assert.ok(closedHtml.includes('aria-hidden="true"'))
  assert.ok(closedHtml.includes('inert=""'))
})

test('ui/ConfirmProvider renders cleanly in SSR without open dialog', () => {
  const html = renderToStaticMarkup(
    React.createElement(ConfirmProvider, { theme: 'light', children: React.createElement('div', null, '应用内容') }),
  )
  assert.equal(html, '<div>应用内容</div>')
})

test('ui/PopoverMenu renders sections, items, divider, and Top Layer popover attr', () => {
  const closedHtml = renderToStaticMarkup(
    React.createElement(PopoverMenu, {
      open: false,
      onClose: () => {},
      children: React.createElement(PopoverMenuItem, null, '项目'),
    }),
  )
  assert.equal(closedHtml, '')

  const openHtml = renderToStaticMarkup(
    React.createElement(
      PopoverMenu,
      { open: true, onClose: () => {}, useTopLayer: true, theme: 'ink', ariaLabel: '操作菜单' },
      React.createElement(
        PopoverMenuSection,
        { label: '操作' },
        React.createElement(PopoverMenuItem, { icon: React.createElement(IconEdit) }, '编辑'),
        React.createElement(PopoverMenuDivider),
        React.createElement(PopoverMenuItem, { danger: true, icon: React.createElement(IconTrash) }, '删除'),
      ),
    ),
  )
  assert.ok(openHtml.includes('ui-popover-menu theme-ink'))
  assert.ok(openHtml.includes('popover="manual"'))
  assert.ok(openHtml.includes('role="menu"'))
  assert.ok(openHtml.includes('role="separator"'))
  assert.ok(openHtml.includes('is-danger'))
  assert.equal((openHtml.match(/type="button"/g) || []).length, 2)
})

test('ui/BookCard renders grid/list variants, progress clamping, and interactive role', () => {
  const gridHtml = renderToStaticMarkup(
    React.createElement(BookCard, {
      layout: 'grid',
      title: '红楼梦',
      cover: React.createElement('img', { src: '/cover.png', alt: '' }),
      badge: React.createElement('span', null, '小说'),
      subtitle: '曹雪芹',
      meta: React.createElement('span', null, '第 10 回'),
      progress: 150,
      selected: true,
      onClick: () => {},
    }),
  )
  assert.ok(gridHtml.includes('ui-book-card-container'))
  assert.ok(gridHtml.includes('ui-book-card ui-book-card--grid is-interactive is-selected'))
  assert.ok(gridHtml.includes('role="button"'))
  assert.ok(gridHtml.includes('tabindex="0"'))
  assert.ok(gridHtml.includes('aria-pressed="true"'))
  assert.ok(gridHtml.includes('aria-valuenow="100"'))
  assert.ok(gridHtml.includes('style="width:100%"'))
  assert.ok(gridHtml.includes('ui-book-card__title'))
  assert.ok(gridHtml.includes('红楼梦'))

  const listHtml = renderToStaticMarkup(
    React.createElement(BookCard, {
      layout: 'list',
      title: '三体',
      progress: -20,
    }),
  )
  assert.ok(listHtml.includes('ui-book-card--list'))
  assert.ok(listHtml.includes('aria-valuenow="0"'))
  assert.ok(listHtml.includes('style="width:0%"'))
})

test('ui/PageHeader and ui/EmptyState render semantic structure', () => {
  const headerHtml = renderToStaticMarkup(
    React.createElement(PageHeader, {
      headingLevel: 2,
      leading: React.createElement(IconFolder),
      title: '书架',
      subtitle: '共 12 本书',
      actions: React.createElement(Button, { variant: 'primary' }, '导入'),
    }),
  )
  assert.ok(headerHtml.includes('ui-page-header'))
  assert.ok(headerHtml.includes('<h2 class="ui-page-header__title">书架</h2>'))
  assert.ok(headerHtml.includes('共 12 本书'))
  assert.ok(headerHtml.includes('ui-page-header__actions'))

  const emptyHtml = renderToStaticMarkup(
    React.createElement(EmptyState, {
      compact: true,
      role: 'alert',
      icon: React.createElement(IconAlertTriangle),
      title: '暂无书籍',
      description: '请先搜索或导入本地书',
      action: React.createElement(Button, null, '去搜索'),
    }),
  )
  assert.ok(emptyHtml.includes('ui-empty-state ui-empty-state--compact'))
  assert.ok(emptyHtml.includes('role="alert"'))
  assert.ok(emptyHtml.includes('暂无书籍'))
  assert.ok(emptyHtml.includes('请先搜索或导入本地书'))
})

test('ui/SegmentedControl supports tablist and radiogroup roles with roving tabindex', () => {
  const tabHtml = renderToStaticMarkup(
    React.createElement(SegmentedControl<'a' | 'b'>, {
      role: 'tablist',
      ariaLabel: '视图切换',
      value: 'b',
      onChange: () => {},
      options: [
        { value: 'a', label: '网格', icon: React.createElement(IconGrid) },
        { value: 'b', label: '列表', icon: React.createElement(IconList) },
      ],
    }),
  )
  assert.ok(tabHtml.includes('role="tablist"'))
  assert.ok(tabHtml.includes('aria-selected="true"'))
  assert.ok(tabHtml.includes('aria-selected="false"'))
  assert.ok(tabHtml.includes('tabindex="0"'))
  assert.ok(tabHtml.includes('tabindex="-1"'))
  assert.ok(tabHtml.includes('is-active'))

  const radioHtml = renderToStaticMarkup(
    React.createElement(SegmentedControl<'light' | 'dark'>, {
      role: 'radiogroup',
      value: 'light',
      onChange: () => {},
      options: [
        { value: 'light', label: '浅色' },
        { value: 'dark', label: '深色' },
      ],
    }),
  )
  assert.ok(radioHtml.includes('role="radiogroup"'))
  assert.ok(radioHtml.includes('aria-checked="true"'))
  assert.ok(radioHtml.includes('aria-checked="false"'))
})

test('ui/topLayer helpers are SSR-safe in Node', () => {
  assert.equal(supportsPopoverApi(), false)
  assert.equal(promoteToTopLayer(null), false)
  assert.doesNotThrow(() => hideFromTopLayer(null))
  assert.doesNotThrow(() => notifyTopLayerPromote())
  const unsub = subscribeTopLayerPromote(() => {})
  assert.doesNotThrow(() => unsub())
})

test('Logo generates unique gradient IDs across multiple instances while keeping legacy substrings', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Logo, { size: 24 }),
      React.createElement(Logo, { size: 32 }),
    ),
  )

  // Preserves HeaderMenu.test.ts substring assertions
  assert.ok(html.includes('logoTealGrad'))
  assert.ok(html.includes('logoGoldGrad'))
  assert.ok(html.includes('logoGoldDark'))

  // Ensures no duplicate SVG linearGradient IDs across instances
  const ids = Array.from(html.matchAll(/<linearGradient[^>]*id="([^"]+)"/g), m => m[1])
  assert.equal(ids.length, 6, 'Two Logo instances should emit 6 gradient defs')
  assert.equal(new Set(ids).size, 6, `Gradient IDs must be unique across instances: ${ids.join(', ')}`)
})

test('icons module renders all new semantic SVG icons', () => {
  const components = [
    IconClose,
    IconChevronLeft,
    IconChevronRight,
    IconChevronDown,
    IconGrid,
    IconList,
    IconMoreHorizontal,
    IconSliders,
    IconDatabase,
    IconFolder,
    IconUpload,
    IconDownload,
    IconTrash,
    IconEdit,
    IconPlus,
    IconCheck,
    IconAlertTriangle,
    IconInfo,
    IconSidebar,
    IconSun,
    IconMoon,
    IconPalette,
    IconMonitor,
    IconRefresh,
    IconExternalLink,
    IconCompass,
  ]
  for (const Comp of components) {
    const svg = renderToStaticMarkup(React.createElement(Comp))
    assert.match(svg, /^<svg\b/)
    assert.ok(svg.includes('aria-hidden="true"'))
  }
  const direct = renderToStaticMarkup(React.createElement(Icon, { name: 'database' }))
  assert.match(direct, /^<svg\b/)
})

test('ToastContainer and PwaManager render cleanly in SSR', () => {
  assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(ToastContainer)))
  assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(PwaManager)))
})
