/**
 * The append-only transcript ledger for inline (main-buffer) rendering.
 *
 * Inline mode cannot rewrite what it already printed — the terminal's own
 * scrollback is the history. So entries move through exactly one door: the
 * mutable tail lives in the live region and is redrawn every frame, and an
 * entry is committed to the printed ledger only once the reducer can no longer
 * change it. Once committed it is handed to Ink's `<Static>`, which prints it
 * once and never again.
 *
 * A reset (`/clear`, or a session switch) bumps the epoch, which remounts the
 * `<Static>` — Ink's `<Static>` tracks its own print cursor internally, so a
 * fresh mount is the only way to start printing from the beginning again.
 * Collapsing an expanded task is *not* a reset: entries that were printed stay
 * printed, which is the append-only contract.
 */
import { useEffect, useRef, useState } from 'react'
import type { UiEntry } from '../core/types.ts'
import { settledCount } from '../terminal/inline.ts'

export interface InlineTranscriptState {
  /** Entries already handed to `<Static>` — never rewritten. */
  committed: readonly UiEntry[]
  /** Entries still changing; redrawn every frame in the live region. */
  live: readonly UiEntry[]
  /** Bumped on every reset; use as the `<Static>` key. */
  epoch: number
}

/**
 * Split the projected transcript into settled and live entries, committing
 * entries as soon as they stop changing.
 * @param entries - the current projected transcript, in order.
 * @param resetKey - identity of the current view (session id).
 * @param resetToken - bumped by the owner whenever the view is cleared.
 * @param barrier - index in `entries` at which the still-running task starts;
 *   entries from here on belong to the in-flight task and are redrawn live
 *   instead of being printed, so the finished projection can reshape them.
 */
export function useInlineTranscript(
  entries: readonly UiEntry[],
  resetKey: string,
  resetToken = 0,
  barrier = entries.length,
): InlineTranscriptState {
  const [epoch, setEpoch] = useState(0)
  const [committed, setCommitted] = useState<readonly UiEntry[]>([])
  const last = useRef({ key: resetKey, token: resetToken })

  // Render-phase reset, the pattern `useSessionEvents` already uses for the
  // same situation: the next render sees the cleared ledger.
  if (last.current.key !== resetKey || last.current.token !== resetToken) {
    last.current = { key: resetKey, token: resetToken }
    setEpoch(value => value + 1)
    setCommitted([])
  }

  const committedCount = Math.min(committed.length, entries.length)
  const limit = Math.max(0, Math.min(barrier, entries.length))
  const settled = Math.min(settledCount(entries), limit)
  useEffect(() => {
    if (settled > committedCount) {
      setCommitted((previous) => {
        const kept = previous.slice(0, committedCount)
        return [...kept, ...entries.slice(committedCount, settled)]
      })
    }
  }, [settled, committedCount, entries])

  const live = entries.slice(committedCount)
  return { committed, live, epoch }
}
