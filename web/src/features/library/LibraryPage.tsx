import React, { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { api, type SourceGroupSummary, type SourceSummary } from '../../api'
import type { OpenBook } from '../../ReaderScreen'
import { defaultSearchFilters, filterSearchGroups, isExactMatch, isPopularMatch, type SearchFilters, type SearchGroup, type SortMode } from '../../searchFilters'
import { groupSearchResults, searchStore, useSearchStore } from '../../searchStore'
import { SearchBox } from '../../SearchBox'
import { removeGroupSourceOverrides, SearchScopeBar } from '../../SearchScopeBar'
import { SearchScopePickerModal } from '../../SearchScopePickerModal'
import { BookCover } from '../../BookCover'
import { sanitizeImageUrl } from '../../sourceImport'
import { Icon } from '../../icons'
import { EmptyState } from '../../ui/EmptyState'
import { HighlightText } from './HighlightText'
import { BookDetailModal } from './BookDetailModal'

export function LibraryPage({ sources, onOpen }: { sources: SourceSummary[]; onOpen: (book: OpenBook, index: number) => void }) {
  const search = useSearchStore()
  const [sourceGroups, setSourceGroups] = useState<SourceGroupSummary[]>([])
  const [showScopePicker, setShowScopePicker] = useState(false)
  /**
   * 书源分组列表从服务端单独取。
   *
   * 不从 `sources` 里现算：`sources` 会被书源页的筛选框改写（书源页 `load()` 用的是带 `q` 的结果），
   * 直接推导会得到一份「随书源页搜索词变化」的分组列表。这里要的是权威聚合结果。
   */
  useEffect(() => {
    void api.sourceGroups().then(setSourceGroups).catch(() => undefined)
  }, [sources])
  /**
   * 搜索范围 = 「全部书源」+ 每个书源分组 + 未分组，作为搜索栏**下面**的一排选项卡
   * （结构与「全部书源」默认项由 [SearchScopeBar] 负责，分组的新建/改名/删除在「书源」页面做）。
   */
  const resumeIndex = search.openBook?.progress ? Math.min(Math.max(search.openBook.progress.chapterIndex, 0), Math.max(0, search.openBook.chapters.length - 1)) : 0
  const groups = useMemo(() => groupSearchResults(search.results), [search.results])
  const visibleGroups = useMemo(() => filterSearchGroups(groups, search.filters, search.keyword), [groups, search.filters, search.keyword])
  const hasFilters = search.filters.query || search.filters.minimumSources > 1 || search.filters.withIntro || search.filters.withCover || search.filters.sortMode !== 'smart'
  const completed = search.progress?.completedSources ?? 0
  const total = search.progress?.totalSources ?? 0
  const failures = search.progress?.failedSources ?? 0
  const empty = search.progress?.emptySources ?? 0

  return (
    <main className="library-page">
      <section className="library-hero">
        <span className="section-kicker">在线书库</span>
        <h1>找一本书，安静地读下去。</h1>
        <p>从已配置的书源搜索并继续上次阅读。</p>
        <SearchBox
          keyword={search.keyword}
          loading={search.loading}
          onChange={search.setKeyword}
          onSubmit={() => search.startSearch()}
          onStop={search.stopSearch}
        />
        {/* 搜索范围：快速分组选项卡 + 多分组/多书源选择器 */}
        <SearchScopeBar
          groups={sourceGroups}
          selectedGroups={search.selectedGroups}
          selectedSourceIds={search.selectedSourceIds}
          onSelectAll={() => {
            search.setSearchScope([], [])
          }}
          onToggleGroup={group => {
            const selected = search.selectedGroups.includes(group)
            const next = selected
              ? search.selectedGroups.filter(item => item !== group)
              : [...search.selectedGroups, group]
            search.setSelectedGroups(next)
            if (!selected && search.selectedSourceIds.length > 0) {
              // 重新选中整组时收回组内独立勾选；之后取消整组才能一并取消这些书源。
              void api.sourcePicker('', [group]).then(result => {
                const sourceIds = removeGroupSourceOverrides(
                  searchStore.getSnapshot().selectedSourceIds,
                  result.items.map(item => item.id),
                )
                searchStore.setSelectedSourceIds(sourceIds)
              }).catch(() => undefined)
            }
          }}
          onOpenPicker={() => setShowScopePicker(true)}
        />
        {showScopePicker && (
          <SearchScopePickerModal
            selectedGroups={search.selectedGroups}
            selectedSourceIds={search.selectedSourceIds}
            onApply={(groups, sourceIds) => search.setSearchScope(groups, sourceIds)}
            onClose={() => setShowScopePicker(false)}
          />
        )}
        {(search.loading || search.stopped) && (
          <p className="library-search-status">
            {search.stopped
              ? `已停止，已获得 ${groups.length} 本书。`
              : `已获得 ${groups.length} 本书，已检查 ${completed} / ${total} 个书源` +
                (failures || empty ? `，失败 ${failures} 个、无结果 ${empty} 个` : '') + '。'}
          </p>
        )}
      </section>
      {search.message && <p className="form-error library-message">{search.message}</p>}
      {groups.length > 0 && (
        <>
          <section className="library-result-filters" aria-label="筛选搜索结果">
            <label>
              <Icon name="search" />
              <input
                value={search.filters.query}
                onChange={event => search.setFilters(current => ({ ...current, query: event.target.value }))}
                placeholder="筛选书名或作者"
              />
            </label>
            <label>
              排序
              <select
                value={search.filters.sortMode}
                onChange={event => search.setFilters(current => ({ ...current, sortMode: event.target.value as SortMode }))}
              >
                <option value="smart">智能推荐</option>
                <option value="sources">书源最多</option>
                <option value="exact">精准优先</option>
                <option value="name">书名 A-Z</option>
              </select>
            </label>
            <label>
              书源
              <select
                value={search.filters.minimumSources}
                onChange={event => search.setFilters(current => ({ ...current, minimumSources: Number(event.target.value) as SearchFilters['minimumSources'] }))}
              >
                <option value={1}>全部</option>
                <option value={2}>2 个及以上</option>
                <option value={3}>3 个及以上</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={search.filters.withIntro}
                onChange={event => search.setFilters(current => ({ ...current, withIntro: event.target.checked }))}
              />
              有简介
            </label>
            <label>
              <input
                type="checkbox"
                checked={search.filters.withCover}
                onChange={event => search.setFilters(current => ({ ...current, withCover: event.target.checked }))}
              />
              有封面
            </label>
          </section>
          <section className="library-results">
            <header>
              <h2>搜索结果</h2>
              <small>{`${visibleGroups.length} 本书`}{hasFilters && ` / ${groups.length}`}</small>
            </header>
            <div className="library-results-grid">
              {visibleGroups.map(group => {
                const isExact = isExactMatch(group, search.keyword)
                const isPopular = isPopularMatch(group)
                return (
                  <button
                    type="button"
                    key={group.key}
                    className={`search-result-item ${isExact ? 'exact-match' : ''}`}
                    onClick={() => void search.openGroup(group)}
                    disabled={search.detailLoading}
                  >
                    <span className="result-mark"><Icon name="book" /></span>
                    <span className="result-main-info">
                      <div className="result-title-row">
                        <strong><HighlightText text={group.name} keyword={search.keyword} /></strong>
                        {isExact && <span className="result-badge result-badge-exact">精准匹配</span>}
                        {isPopular && <span className="result-badge result-badge-popular">{`${group.sources.length} 源`}</span>}
                      </div>
                      <small>
                        <HighlightText text={group.author || '未知作者'} keyword={search.keyword} />
                        {!isPopular && ` · ${`${group.sources.length} 个书源`}`}
                      </small>
                    </span>
                    <Icon name="arrowRight" />
                  </button>
                )
              })}
            </div>
            {visibleGroups.length === 0 && <EmptyState compact icon={<Icon name="search" />} title="没有符合当前筛选条件的书籍。" className="library-filter-empty" />}
          </section>
        </>
      )}
      {search.openBook && (
        <BookDetailModal
          book={search.openBook}
          choices={search.choices}
          sources={sources}
          loading={search.detailLoading}
          error={search.detailError}
          resumeIndex={resumeIndex}
          onOpen={index => onOpen(search.openBook!, index)}
          onChooseSource={choice => { if (!search.detailLoading) void search.chooseSource(choice) }}
          onClose={() => search.setOpenBook(null)}
        />
      )}
    </main>
  )
}

