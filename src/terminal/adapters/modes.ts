import { mouseModeSequence, MOUSE_MODE_EXIT, type MousePreference, type MouseMode } from '../mouse.ts'
import type { TerminalEnvironment } from './profiles.ts'

export const VT = {
  enter: '\u001b[?1049h\u001b[2J\u001b[H', leave: '\u001b[?1049l',
  clear: '\u001b[2J\u001b[H', wrapOff: '\u001b[?7l', wrapOn: '\u001b[?7h',
  pasteOn: '\u001b[?2004h', pasteOff: '\u001b[?2004l', cursorOn: '\u001b[?25h', cursorOff: '\u001b[?25l',
} as const

export function interactionMode(_environment: TerminalEnvironment, preference: MousePreference): MouseMode {
  // `auto` never enables mouse reporting: reporting captures the pointer and
  // takes native drag-selection away on every terminal that honours it. The
  // default therefore stays on alternate scrolling (the terminal turns wheel
  // notches into arrow keys and keeps its own click-to-select); `/mouse on` (or
  // F2) opts into reporting for click disclosure and wheel reports.
  return preference === 'on' ? 'mouse' : 'alternate'
}

/**
 * Single lifecycle owner. Cleanup is idempotent, including a failed enter write.
 *
 * Inline mode (`inline: true`) stays in the terminal's main buffer: no
 * alternate screen and no DECSET 1007 request, so the terminal's own wheel,
 * selection and scrollback apply to the transcript. Bracketed paste and
 * autowrap stay owned here in both modes — they are input/output hygiene, not
 * screen ownership.
 */
export function createTerminalModes(write: (text: string) => unknown, environment: TerminalEnvironment,
  preference: MousePreference = 'auto', inline = false) {
  let active = false
  let disposed = false
  let current = preference
  const leave = () => {
    if (!active) return
    active = false
    write(VT.wrapOn + VT.pasteOff + MOUSE_MODE_EXIT + VT.cursorOn + (inline ? '' : VT.leave))
  }
  return {
    get active() { return active },
    get mode() { return interactionMode(environment, current) },
    enter() {
      if (active || disposed) return
      active = true
      if (inline) {
        write(VT.wrapOff + VT.pasteOn + VT.cursorOff)
        return
      }
      write(VT.enter + mouseModeSequence(interactionMode(environment, current)) + VT.wrapOff + VT.pasteOn + VT.cursorOff)
    },
    setPreference(next: MousePreference) {
      if (disposed) return
      current = next
      if (active && !inline) write(mouseModeSequence(interactionMode(environment, next)))
    },
    suspend: leave,
    dispose() { if (disposed) return; disposed = true; leave() },
  }
}
