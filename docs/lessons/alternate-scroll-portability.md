# Alternate-scroll portability and the Terminal.app switch

Status: Open · environment limitation recorded 2026-12-31

## Symptom

Wheel/trackpad scrolling moved the **whole interface** (top status frame, message
list and prompt together) instead of scrolling only the conversation, and
text selection still worked. Reported on macOS Terminal.app after `mouse auto`
was changed to stop requesting mouse reporting. The conversation was tall enough
that the alternate screen should have scrolled internally.

## Root cause

The TUI draws in the terminal's **alternate screen** (`?1049h`) and relies on
xterm's **alternate scroll mode** (`?1007h`) to receive the wheel. Under
alternate scroll the terminal converts each wheel notch into `↑`/`↓` cursor
keys, which `useMessageListScroll` scrolls one row at a time. Mouse reporting
stays off, so native drag-selection keeps working.

`?1007h` is a **request**, not a guarantee:

- iTerm2, kitty, WezTerm, Ghostty, Alacritty and most xterm-compatible
  emulators implement it and report wheel notches as cursor keys.
- **Apple Terminal.app does not honor DECSET 1007** the way xterm does. It has
  its own per-profile switch, **Profiles → Keyboard → "Scroll alternate
  screen"**. When that switch is *not* checked (the state on this machine's
  `Clear Dark` profile), Terminal.app leaves the wheel bound to its own
  window scrollback, so the **window** scrolls: the fixed header, message list
  and prompt move together as one surface. The app still receives no wheel
  events, so there is nothing for the TUI to scroll internally.
- With the switch checked, Terminal.app sends cursor keys in the alternate
  screen (`fn` or `Shift` reverses it temporarily), matching the other
  emulators.

This is a per-terminal setting, not a TUI bug. It is the same class of
difference the earlier mouse-capture change addressed, seen from the other
side: mouse reporting worked everywhere but stole selection; alternate scroll
keeps selection but depends on a terminal setting that is off by default on
Terminal.app.

## What must stay true

1. `?1007h` remains the default scrolling request. It never captures the
   pointer, so selection and copy keep working on every terminal that honors
   it.
2. The docs and startup guidance must not claim that "the wheel scrolls the
   transcript" universally. Say "in terminals that implement alternate scroll
   mode" and name the Terminal.app switch and the `fn`/`Shift` override.
3. When the terminal does send SGR wheel reports (e.g. after `/mouse on`), the
   SGR parser still scrolls the transcript instead of typing the report.
4. The full fix is the **inline (main-buffer) rendering mode** tracked in
   `docs/SPEC.md` Part 2. There the transcript is ordinary terminal output;
   wheel, selection and scrollback are all native and need no `?1007`.

## Native setup checklist

- **Terminal.app**: Settings → Profiles → the active profile → Keyboard →
  check **Scroll alternate screen**. Reopen the window. While unchecked, `fn` +
  wheel or `Shift` + wheel scrolls the transcript for the current gesture.
- **iTerm2**: Preferences → Advanced → *Scroll wheel sends arrow keys when in
  alternate screen mode* → Yes (default is usually Yes).
- **VS Code / Windows Terminal / kitty / WezTerm / Ghostty / Alacritty**: no
  action; `?1007` is honored by default.
- **tmux/screen**: the multiplexer owns the alternate screen and the wheel;
  configure its own mouse/scroll handling.

Verify with a long reply: the StatusBar and Prompt must stay put and the
message list alone must move; observe `/terminal` → `requestedMode` is
`alternate` and `observed.pointer` is `false` (selection path active).
