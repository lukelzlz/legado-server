import type { BookDetails, Chapter, ReadingProgress } from '../../../api'

export type OpenBook = {
  details: BookDetails
  bookUrl: string
  chapters: Chapter[]
  progress?: ReadingProgress
  bookKind?: string
}

export type CurrentReadingPosition = {
  chapter: Chapter
  position: number
  chapterPos: number | null
}

export type ScrollStreamEntry = {
  index: number
  title: string
  paragraphs: string[] | null
  height: number
  needsDivider: boolean
  isCurrent: boolean
}
