/**
 * Inline (main-buffer) transcript: settled entries printed once via Ink's
 * `<Static>`, the in-flight tail and expanded task panels redrawn in a small
 * live region.
 *
 * Nothing here is new rendering — every entry is drawn by the same `Entry`
 * component the alternate-screen path uses, at the same width arithmetic.
 * What differs is ownership: the printed entries never change again, so the
 * terminal's own scrollback, wheel and drag-selection own history.
 *
 * The live region must stay shorter than the terminal: when Ink's dynamic
 * frame reaches `stdout.rows`, `ink.js` switches to its `clearTerminal` path,
 * which writes `2J 3J H` — `3J` erases the scrollback that *is* the inline
 * history — and reprints everything. So the live stack is budgeted against
 * the terminal height (see `tailToBudget`/`headToBudget`) and the footer is
 * measured like the alternate screen measures its viewport.
 *
 * Ink allows one `<Static>` per tree (the reconciler keeps a single
 * `rootNode.staticNode`), so the startup banner is printed as the first item
 * of the same ledger rather than through a second `<Static>`.
 * @module @qiao-qyn/dsh-tui/components/InlineTranscript
 */
import React, { type FC, type ReactNode, useEffect, useRef, useState } from 'react'
import { Box, Static, measureElement, useStdout, type DOMElement } from 'ink'
import type { UiEntry } from '../core/types.ts'
import { Entry } from './MessageList.tsx'
import { GUTTER_WIDTH, previewLimit } from '../render/message-layout.ts'
import { estimateEntryRows } from '../render/scroll.ts'

/** The startup banner, printed once as the ledger's first item. */
const BANNER = Symbol('banner')
type LedgerItem = UiEntry | typeof BANNER

/**
 * Keep the longest suffix of `entries` whose estimated rows fit `budget`.
 * Used for the in-flight tail (the newest rows are the ones worth seeing).
 */
export function tailToBudget(entries: readonly UiEntry[], columns: number, expanded: boolean, budget: number): UiEntry[] {
  const kept: UiEntry[] = []
  let used = 0
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry === undefined) continue
    const cost = estimateEntryRows(entry, columns, expanded)
    if (used + cost > budget && kept.length > 0) break
    kept.unshift(entry)
    used += cost
  }
  return kept
}

/**
 * Keep the longest prefix of `entries` whose estimated rows fit `budget`.
 * Used for an expanded task panel (the summary and first details come first).
 */
export function headToBudget(entries: readonly UiEntry[], columns: number, expanded: boolean, budget: number): UiEntry[] {
  const kept: UiEntry[] = []
  let used = 0
  for (const entry of entries) {
    const cost = estimateEntryRows(entry, columns, expanded)
    if (used + cost > budget && kept.length > 0) break
    kept.push(entry)
    used += cost
  }
  return kept
}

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
  /**
   * Expanded task panels (from `/activity N`), drawn in the live region so a
   * second `/activity N` or `/activity none` can take them away again — the
   * printed ledger is append-only and cannot be retracted.
   */
  panels?: readonly UiEntry[]
  /** The footer under the live entries: hint row, approval card, prompt. */
  children?: ReactNode
}

export const InlineTranscript: FC<InlineTranscriptProps> = ({
  committed, live, epoch, columns, expanded, banner, panels = [], children,
}) => {
  const { stdout } = useStdout()
  const terminalRows = stdout?.rows ?? 24
  const maxLines = previewLimit(expanded)
  const width = Math.max(1, columns - GUTTER_WIDTH)
  const items: LedgerItem[] = [BANNER, ...committed]

  // Measure the footer (hint row, approval card, prompt, palettes) so the live
  // region gets exactly the rows the terminal has left. Without a cap the
  // dynamic frame can reach `stdout.rows`, where Ink switches to
  // `clearTerminal` (`2J 3J H`) — `3J` wipes the scrollback that *is* the
  // inline history — and reprints everything. The clip box below is the hard
  // guarantee; the measurement keeps the frame compact (sized to content, not
  // filling the terminal with blank rows).
  const footerRef = useRef<DOMElement | null>(null)
  const [footerRows, setFooterRows] = useState(0)
  useEffect(() => {
    const node = footerRef.current
    if (node === null) return
    const measured = measureElement(node).height
    if (measured !== footerRows) setFooterRows(measured)
  })
  // One row short of the terminal: the line below the live frame is Ink's
  // eraser workspace, the same reserve the alternate-screen frame keeps.
  const frameCap = Math.max(1, terminalRows - 1)
  const footerNeed = footerRows > 0 ? footerRows : 4
  const liveBudget = Math.max(1, frameCap - footerNeed)
  // Panels are the user's explicit request, so they get the budget first; the
  // in-flight tail fills what is left, keeping its newest rows.
  const shownPanels = headToBudget(panels, columns, expanded, liveBudget)
  const panelCost = shownPanels.reduce((sum, entry) => sum + estimateEntryRows(entry, columns, expanded), 0)
  const shownLive = tailToBudget(live, columns, expanded, Math.max(1, liveBudget - panelCost))
  const liveCost = shownLive.reduce((sum, entry) => sum + estimateEntryRows(entry, columns, expanded), 0)
  // Sized to its content, capped one row short of the terminal: growing to
  // `rows` would take Ink's `clearTerminal` path and wipe the scrollback.
  const frameHeight = Math.min(frameCap, Math.max(1, liveCost + panelCost + footerNeed))

  return (
    <>
      {/* Keyed by epoch: Ink's `<Static>` keeps its own print cursor, so only a
          fresh mount can start printing from the first entry again. */}
      <Static key={epoch} items={items}>
        {(item, index) => item === BANNER
          ? <React.Fragment key={index}>{banner}</React.Fragment>
          : <Entry key={index} entry={item} maxLines={maxLines} width={width} />}
      </Static>
      <Box flexDirection="column" height={frameHeight} overflow="hidden" flexShrink={0}>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
          {shownPanels.map((entry, index) => (
            <Entry key={`panel-${index}`} entry={entry} maxLines={maxLines} width={width} />
          ))}
          {/* `column-reverse` with a shrinkable inner column pins the newest
              live row to the bottom edge and clips the top, so a long streaming
              answer shows its tail (the part being written) exactly like the
              alternate-screen viewport. Ink 5.2.1 needs the content in its own
              column inside the reversed box; a direct child list works too but
              measuring the shapes is cheaper with the wrapper. */}
          <Box flexDirection="column-reverse" flexBasis={0} flexGrow={1} flexShrink={1} overflow="hidden">
            <Box flexDirection="column" flexShrink={0}>
              {shownLive.map((entry, index) => (
                <Entry key={`live-${index}`} entry={entry} maxLines={maxLines} width={width} />
              ))}
            </Box>
          </Box>
        </Box>
        <Box ref={footerRef} flexDirection="column" flexShrink={0}>
          {children}
        </Box>
      </Box>
    </>
  )
}
