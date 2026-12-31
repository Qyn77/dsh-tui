/**
 * Inline (main-buffer) transcript: settled entries printed once via Ink's
 * `<Static>`, the in-flight tail redrawn in a small live region.
 *
 * Nothing here is new rendering — every entry is drawn by the same `Entry`
 * component the alternate-screen path uses, at the same width arithmetic.
 * What differs is ownership: the printed entries never change again, so the
 * terminal's own scrollback, wheel and drag-selection own history.
 *
 * The live region is deliberately small and unclipped: a streaming answer or
 * a running tool, then whatever the caller passes as the footer (hint row,
 * approval card, prompt). Ink's `<Static>` writes its chunk above its own
 * frame, so the live region is always the bottom of the screen.
 *
 * Ink allows one `<Static>` per tree (the reconciler keeps a single
 * `rootNode.staticNode`), so the startup banner is printed as the first item
 * of the same ledger rather than through a second `<Static>`.
 * @module @qiao-qyn/dsh-tui/components/InlineTranscript
 */
import React, { type FC, type ReactNode } from 'react'
import { Static } from 'ink'
import type { UiEntry } from '../core/types.ts'
import { Entry } from './MessageList.tsx'
import { GUTTER_WIDTH, previewLimit } from '../render/message-layout.ts'

/** The startup banner, printed once as the ledger's first item. */
const BANNER = Symbol('banner')
type LedgerItem = UiEntry | typeof BANNER

export interface InlineTranscriptProps {
  /** Entries to print permanently, in order. Already-settled ones only. */
  committed: readonly UiEntry[]
  /** In-flight entries, redrawn every frame under the printed transcript. */
  live: readonly UiEntry[]
  /** Remount key; a reset (session switch or `/clear`) starts a fresh ledger. */
  epoch: number
  /** Terminal width, for the entry gutter arithmetic. */
  columns: number
  /** Raised preview cap (`/verbose`). */
  expanded: boolean
  /** The startup banner, printed once at the top of the session output. */
  banner: ReactNode
  /** The footer under the live entries: hint row, approval card, prompt. */
  children?: ReactNode
}

export const InlineTranscript: FC<InlineTranscriptProps> = ({
  committed, live, epoch, columns, expanded, banner, children,
}) => {
  const maxLines = previewLimit(expanded)
  const width = Math.max(1, columns - GUTTER_WIDTH)
  const items: LedgerItem[] = [BANNER, ...committed]
  return (
    <>
      {/* Keyed by epoch: Ink's `<Static>` keeps its own print cursor, so only a
          fresh mount can start printing from the first entry again. */}
      <Static key={epoch} items={items}>
        {(item, index) => item === BANNER
          ? <React.Fragment key={index}>{banner}</React.Fragment>
          : <Entry key={index} entry={item} maxLines={maxLines} width={width} />}
      </Static>
      {live.map((entry, index) => (
        <Entry key={`live-${index}`} entry={entry} maxLines={maxLines} width={width} />
      ))}
      {children}
    </>
  )
}
