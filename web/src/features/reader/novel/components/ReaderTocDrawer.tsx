import React from 'react'
import { useTranslation } from 'react-i18next'
import type { Chapter } from '../../../../api'
import { Icon } from '../../../../icons'
import { ReaderDrawer } from '../../shared/ReaderDrawer'
import { ReaderIconButton } from '../../shared/ReaderHeader'
import { TocCacheFooter } from '../../shared/TocCacheFooter'
import { VirtualChapterList } from '../../shared/VirtualChapterList'

export interface ReaderTocDrawerProps {
  open: boolean
  sidebarPinned: boolean
  chapters: Chapter[]
  filteredChapters: Chapter[]
  chapterIndex: number
  chapterQuery: string
  cachedChapterUrls: Set<string>
  localBook: boolean
  serverCaching: boolean
  serverPercent: number
  serverDone: number
  serverPlanned: number
  localSyncing: boolean
  localSyncCurrent: number
  localSyncTotal: number
  requestingRange: string | null
  inShelf: boolean
  onClose: () => void
  onTogglePin: () => void
  onChapterQueryChange: (value: string) => void
  onSelectChapter: (index: number) => void
  onCancelServerCache: () => void
  onCancelLocalSync: () => void
  onCacheNext50: () => void
  onCacheNext100: () => void
  onCacheAll: () => void
  onCacheCustomRange: (start: number, end: number) => void
  onSyncToLocal: () => void
  onOpenManageCache: () => void
  onSwitchSource: () => void
  onToggleShelf: () => void
}

export function ReaderTocDrawer({
  open,
  sidebarPinned,
  chapters,
  filteredChapters,
  chapterIndex,
  chapterQuery,
  cachedChapterUrls,
  localBook,
  serverCaching,
  serverPercent,
  serverDone,
  serverPlanned,
  localSyncing,
  localSyncCurrent,
  localSyncTotal,
  requestingRange,
  inShelf,
  onClose,
  onTogglePin,
  onChapterQueryChange,
  onSelectChapter,
  onCancelServerCache,
  onCancelLocalSync,
  onCacheNext50,
  onCacheNext100,
  onCacheAll,
  onCacheCustomRange,
  onSyncToLocal,
  onOpenManageCache,
  onSwitchSource,
  onToggleShelf,
}: ReaderTocDrawerProps) {
  const { t } = useTranslation()

  return (
    <ReaderDrawer
      side="left"
      open={open}
      pinned={sidebarPinned}
      onClose={onClose}
      ariaLabel={t('reader.tocDrawer', '目录抽屉')}
      icon="list"
      title={t('reader.toc', '目录')}
      subtitle={t('reader.totalChapters', { count: chapters.length, defaultValue: `共 ${chapters.length} 章` })}
      closeLabel={t('reader.closeToc', '关闭目录')}
      headerActions={
        <ReaderIconButton
          className={`desktop-pin-btn ${sidebarPinned ? 'pinned' : ''}`}
          label={sidebarPinned ? t('reader.unpinSidebar', '取消固定目录') : t('reader.pinSidebar', '固定目录到侧边栏')}
          icon={sidebarPinned ? 'pinOff' : 'pin'}
          onClick={onTogglePin}
        />
      }
    >
      <div className="chapter-search">
        <Icon name="search" />
        <input
          value={chapterQuery}
          onChange={event => onChapterQueryChange(event.target.value)}
          placeholder={t('reader.searchChapter', '搜索章节')}
        />
      </div>
      <VirtualChapterList
        chapters={filteredChapters}
        activeChapterIndex={chapterIndex}
        cachedUrlsSet={cachedChapterUrls}
        onSelect={onSelectChapter}
        itemHeight={chapters.some(item => Boolean(item.tag)) ? 58 : 40}
        overscan={8}
        autoScrollKey={open || sidebarPinned ? 1 : 0}
      />
      <TocCacheFooter
        cacheTarget="device"
        isLocal={localBook}
        totalChapters={chapters.length}
        serverCaching={serverCaching}
        serverPercent={serverPercent}
        serverDone={serverDone}
        serverPlanned={serverPlanned}
        onCancelServerCache={onCancelServerCache}
        localSyncing={localSyncing}
        localSyncCurrent={localSyncCurrent}
        localSyncTotal={localSyncTotal}
        onCancelLocalSync={onCancelLocalSync}
        onCacheNext50={onCacheNext50}
        onCacheNext100={onCacheNext100}
        onCacheAll={onCacheAll}
        onCacheCustomRange={onCacheCustomRange}
        requestingRange={requestingRange}
        onPrimaryCacheAction={onSyncToLocal}
        onOpenManageCache={onOpenManageCache}
        inShelf={inShelf}
        onSwitchSource={onSwitchSource}
        onToggleShelf={onToggleShelf}
      />
    </ReaderDrawer>
  )
}
