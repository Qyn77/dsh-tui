/**
 * Inline (main-buffer) rendering: which entries are still mutable, and how
 * many of the transcript's entries are settled enough to print once.
 *
 * Inline mode prints the transcript into the terminal's own buffer, so a
 * printed row can never be rewritten — the terminal's scrollback is the
 * history. That makes settled output append-only: an entry is printed only
 * once nothing can change it any more. The reducer still replaces entries in
 * place (a tool gains its result, an assistant turn finalizes, a task summary
 * settles), so this module decides where "finished" begins: the prefix of
 * entries before the first still-mutable one.
 */
import type { UiEntry } from '../core/types.ts'

/** True while the reducer may still rewrite this entry in place. */
export function isMutableEntry(entry: UiEntry, last: boolean): boolean {
  switch (entry.kind) {
    case 'assistant':
      return !entry.finalized
    case 'tool':
      return entry.status === 'running'
    case 'hook':
      return entry.status === 'running'
    case 'workflow':
      return entry.status === 'running'
    case 'approval':
      return entry.status === 'running'
    case 'compaction':
      return entry.stage !== 'end'
    // Consecutive `todo/write` snapshots replace the list only while it is the
    // newest entry; anywhere earlier it is already history.
    case 'todo':
      return last
    default:
      return false
  }
}

/**
 * How many leading entries are settled and safe to print permanently.
 *
 * Everything before the first mutable entry. Printing stops at the first
 * in-flight entry because entries after it may still be reordered by that
 * entry's settlement (a tool's outcome lands inside it, not after it).
 */
export function settledCount(entries: readonly UiEntry[]): number {
  let count = 0
  for (const [index, entry] of entries.entries()) {
    if (isMutableEntry(entry, index === entries.length - 1)) break
    count = index + 1
  }
  return count
}
