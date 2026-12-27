import React from 'react'
import { ReplaceRulesWorkspace } from './features/rules/ReplaceRulesWorkspace'

interface Props {
  isOpen: boolean
  onClose: () => void
  currentBookName?: string
  currentSourceUrl?: string
  onRulesChanged?: () => void
}

export const ReplaceRulesModal: React.FC<Props> = ({
  isOpen,
  onClose,
  currentBookName,
  currentSourceUrl,
  onRulesChanged,
}) => {
  return (
    <ReplaceRulesWorkspace
      variant="sheet"
      isOpen={isOpen}
      onClose={onClose}
      currentBookName={currentBookName}
      currentSourceUrl={currentSourceUrl}
      onRulesChanged={onRulesChanged}
    />
  )
}
