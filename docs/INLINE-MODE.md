# Inline (main-buffer) rendering mode

Status: implemented, opt-in (2026-12-31) · default remains the alternate-screen
renderer

The user asked for the "inline" route after the alternate-screen wheel problem
([lessons/alternate-scroll-portability.md](lessons/alternate-scroll-portability.md)):
render the transcript into the terminal's **normal buffer** so wheel, text
selection and scrollback are native on every emulator and need neither `?1007`
nor mouse reporting. The first part of this file answers "how big is it" (the
original assessment); the second records what was actually built.

## How to turn it on

- `DSH_TUI_MODE=inline dsh --profile tui` (or `--inline` passed through the
  launcher), or set `"mode": "inline"` in `~/.dsh/tui.json`.
- `/terminal` reports `"renderMode": "inline"` and `requestedMode` stays
  `"inactive"` (no mouse reporting, no `?1007`, no alternate screen).
- Back to the full frame with `DSH_TUI_MODE=screen`, `--screen`, or
  `"mode": "screen"`.

## What was built

- `src/terminal/render-mode.ts` — mode vocabulary and resolution (env → flag →
  saved preference → `screen`).
- `src/terminal/inline.ts` — which entries are still mutable; the settled
  prefix is `settledCount(entries)`.
- `src/hooks/useInlineTranscript.ts` — ledger: committed entries (printed once)
  plus the live tail; a reset (`/clear`, session switch) bumps the epoch and
  remounts `<Static>`.
- `src/components/InlineTranscript.tsx` — one `<Static>` for the banner and
  settled entries (Ink allows one `staticNode` per tree), the live tail and the
  footer (hint row or browser, approval card, prompt) under it.
- `renderer.tsx` — an inline branch when `renderMode === 'inline'`;
  `index.ts` passes the mode and tells `createTerminalService({ inline })` to
  skip `?1049h`/`?1007h`; `modes.ts` owns that skip.
- Both renderers share the same projection: `activityView` collapses a finished
  task to its summary plus the final result, and `/activity N` expands that
  task's detail. Inline mode cannot rewrite rows it already printed, so a
  running task stays in the live region until it settles (its process is then
  replaced by the collapsed projection in the printed ledger) and an expanded
  task's panel is drawn in the live region above the footer — a second
  `/activity N` (or `/activity none`) hides it again. `/inspect` and `/jump`
  print instead of jumping in inline mode.
- The live stack is height-budgeted against the terminal and clipped: if a
  dynamic frame reached `stdout.rows`, Ink writes `clearTerminal` (`2J 3J H`),
  and `3J` wipes the scrollback that is the inline history.
- Tests: `tests/inline-render.spec.ts`, `tests/terminal-modes.spec.ts`, and the
  PTY replay run with `DSH_TUI_INLINE=1` (asserts no alternate screen, no 1007,
  `renderMode: inline`).

## Known limits (first cut)

- `/verbose` and `/clear` are alternate-screen affordances. In inline mode
  `/clear` starts a fresh ledger (the terminal scrollback above is untouched —
  nothing can erase what was printed) and `/verbose` does not affect already
  printed rows.
- Resize does not repaint printed history; the terminal reflows its own buffer.
- `/search` still opens the full-screen browser overlay; on close the inline
  transcript returns.
- The content is not clipped: the live region is the natural bottom of the
  terminal. Very short windows rely on the terminal's own scrolling.

The rest of this file is the original assessment, kept for the reasoning.

## What stays exactly as it is

- The conversation model: `core/state.ts` reducer, events, i18n, markdown,
  highlight, commands, MCP, shell, attachments — nothing in the session or
  command layer knows about screens.
- Every entry renderer (`MessageList.tsx`'s `Row`/`Entry` and friends) is a plain
  component tree; it becomes the body of a `<Static>` item instead of a clipped
  viewport child.
- The prompt editor and its overlays, the approval card, the status glyphs.
- The 1668 existing tests are mostly model-level; the failure surface is
  concentrated in the `*-frame.spec.ts` viewport tests.

## What has to be rebuilt

### 1. Output model (replaces the alternate-screen frame)

`renderer.tsx` currently returns one bounded `height={frameHeight}` box. Inline
mode instead:

- keeps a **committed entry count** in state;
- renders `<Static items={state.entries.slice(0, committed)}>` with one item per
  entry (reusing the existing `Entry` component);
- renders a small **live region** below it: the in-flight entry (streaming
  assistant text / running tool), the one-row hint, the approval card, and the
  prompt;
- a `useEffect` after each render commits an entry once it is *settled*
  (assistant `finalized`, tool no longer `pending`, note/command finished).
  A streaming assistant is the only thing inside the live region and is redrawn
  with `log-update`; on settlement it is appended to `<Static>`.

`index.ts` stops entering the alternate screen (no `?1049h`, no `?1007h`,
no autowrap override needed since Ink's main-buffer writer is line-based).
On exit the normal screen already holds the transcript, so the shell prompt
simply continues below it.

Ink's `<Static>` semantics are the load-bearing primitive here: items are
printed once, in order, and never repainted. That is exactly "ordinary terminal
output".

### 2. Who owns "the latest state of a settled row"

Today the reducer *replaces* an entry in place (a task summary settles at
`turn/end`, an assistant entry flips `finalized`). With `<Static>`, an entry
already printed cannot be rewritten. Two facts the model has that make this
tractable:

- the terminal stream is append-only; what already happened should not be
  rewritten. A "Task 1 · … · /activity 1" summary line printed on completion, and
  later `/activity 1` printing a fresh expanded block below it, is how inline
  CLIs behave;
- the live region holds the *mutable* entries. Once an entry settles it is a
  fact. Its documentation is appended at the spot history was written, which
  already includes `/activity`, `/inspect`, `/search` results.

So the contract change is: **settled output is append-only; only the live region
mutates.** `/activity N` toggles that task's detail panel in the live region,
above the footer, so it can be hidden again; the printed summary line and the
transcript below it are never rewritten. `/verbose` similarly changes future
output only.

### 3. Scroll, offset, viewport

- `useMessageListScroll`'s offset/pinTop/jump-to/index math has no job in inline
  mode: the terminal's own scrollback owns position. It is only needed by the
  alternate-screen mode.
- `/search`, `/jump N`, `/inspect`, the F3/F4 browser and "jump to entry" want a
  row address in the *terminal buffer*, which an application cannot read.
  Options: (a) re-print the target entry below the live region (a lookup
  block) instead of scrolling to it; (b) keep the full-screen overlay for the
  browser (it already is a full-screen `<TranscriptBrowser>`), and make
  `/inspect` print. Neither needs cursor addressing.
- `overscroll` / anchor tests (`scroll-anchor`, `message-scroll`) are
  alternate-screen-only.

### 4. Layout

- The top StatusBar cannot be a fixed header in inline mode (the terminal
  scrolls it away). It becomes a one-line row printed above each new task or on
  demand, or is dropped in inline mode; the prompt box's one-row footer already
  carries the hints today.
- `Banner`: printed once at start (which is what the non-TTY `<Static>` path
  does today) and scrolls away with history. That behaviour exists and is
  tested.
- Resize: no repaint owner needed (no alt screen); a width change reflows
  printed text in the terminal itself. `terminal/resize.ts` is bypassed.
- The one-row safety margins, `liveFrameHeight`, `bannerRowBudget`,
  `frameHeight` clipping and autowrap disable are alternate-screen concerns and
  stay there.

### 5. Mode switch

An inline mode is not always right: a window shorter than ~10 rows, a terminal
without scrollback, or a user who wants the fixed-header look. Keep the current
renderer as the default and offer `--inline` / `/mode inline|screen` (persisted
in `~/.dsh/tui.json` alongside `mouse`), or make inline the default and the
alternate screen the opt-in. Either way the session model is unchanged.

## Rough size

| Area | Files | Character of change |
| --- | --- | --- |
| Output model | `src/renderer.tsx`, new `src/terminal/inline.tsx` | rewrite of the return + commit effect; ~250–350 new lines |
| Modes | `src/terminal/adapters/modes.ts`, `src/index.ts` | skip `?1049h`/`?1007h` when inline; small |
| State ownership | `src/render/activity.ts`, `/activity` path in `commands.ts` | append-only delivery for toggles; medium, test-touchy |
| Navigation | `/inspect`, `/search`, `/jump`, browser | print-below instead of scroll-to; medium |
| Layout | `StatusBar`/`Banner`/`Prompt` placement | medium, visual choices |
| Tests | `*-frame.spec.ts` (~15 files), new inline specs | the largest single piece; existing frame tests assume a fixed viewport |
| Docs | SPEC §1.1, README, USAGE | contract update |

Net: **not a rewrite of the app, but a new renderer path** — roughly a third of
the current rendering surface (say 600–900 lines of new/changed product code
plus a comparable test effort), and it changes several user-visible contracts
(append-only output, no fixed header, toggles print instead of rewrite). That
is why it was proposed as a separate milestone rather than folded into the
mouse change.

## Recommended sequence

1. Spike: inline output model + prompt + plain streaming (no commands), behind
   `--inline`; verify wheel/selection/scrollback on Terminal.app and VS Code.
2. Move/append semantics for activity, verbose, inspect, search.
3. Layout: banner/status/prompt placement, short-window fallback.
4. Update SPEC §1.1 and the frame tests; make inline the default if native
   acceptance passes, or keep it opt-in.

Unresolved before coding starts: whether the user types the prompt at the
bottom of the *screen* (cursor sits after the live region, so the prompt is
naturally the last thing printed — ok) and whether an in-place update of the
live assistant text is acceptable while it streams (yes: that is exactly what
Claude Code's classic renderer does).
