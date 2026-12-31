# dsh-tui Specification

> Authoritative design contract for `@qiao-qyn/dsh-tui`. Three parts:
>
> 1. **Style** — what "Claude Code CLI style" means here, in concrete terms
> 2. **Roadmap** — what we shipped, what we will ship
> 3. **Conventions** — rules contributors must follow
>
> Living document. Edit it in the same PR that changes the code.

---

## Part 1 · Style

The terminal is the canvas. The goal is the closest possible analog to Claude Code's REPL — single screen, dense with text, keyboard-first — while remaining a pure Cordis bundle with no Host, HTTP, or browser layer.

### 1.1 Layout — three zones, top to bottom

```
┌─ StatusBar ─────────────────────────────────────────────────┐
├─ MessageList ────────────────────────────────────────────────┤
├─ Prompt ─────────────────────────────────────────────────────┤
```

Each zone has a fixed role and stays in that role forever:

- **Banner / StatusBar** — the top zone. The session opens with the **Banner**: a two-column brand splash. The left column is the pixel-art whale, framed by a blank row above and below, with the slogan `探索未至之境！` centered under it. The right column is the block-letter `DEEPSEEK` / `HARNESS` wordmark. The four meta facts are **split across both columns**, not stacked in one: the left carries *where am I* (`<session id> · v<version>`, `<cwd> (<branch>*)`) and the right carries *what and how* (`provider/model`, the tip line). The split exists because both columns are the same height above the meta block — the slogan leaves the left column with empty rows while the right column would otherwise carry four lines alone. In a real TTY the banner is part of the alternate-screen frame and is redrawn with the settled resize; non-TTY tests use Ink's `<Static>` for deterministic output. The compact **StatusBar** takes over as the live header as soon as there is a message to head, in two rows: the top row is identity — whale glyph, `dsh`, and the model in `green` — and the bottom row is run state — session id, the status indicator, the token counts as `↑ <in> · ↓ <out>` (arrows rather than translated labels: one column each, and no language to maintain), and, when the permission service is mounted, the effective permission preset word verbatim — gray normally, bold red for `danger-full-access` (§1.18). The chip is absent, not blanked, in an assembly without the permission service. `/clear` empties the view and prints a fresh banner.

  **Three width tiers**, chosen by `bannerTier(columns)`:

  | Tier | Columns | What renders |
  |---|---|---|
  | `full` | ≥ `BANNER_MIN_WIDTH` (76) | Whale + wordmark side by side, meta split across both |
  | `wordmark` | ≥ `BANNER_WORDMARK_WIDTH` (45) | Wordmark + slogan, meta stacked beneath |
  | `plain` | anything narrower | `▄█▀▀█▄ DEEPSEEK HARNESS` on one line, meta stacked |

  Three tiers rather than two because the drop from the full spread to a single text line is a 31-column cliff, and in that band the wordmark still fits perfectly well on its own — it is the half that carries the product's name, so the whale is the half that goes. Every tier keeps all four facts; only decoration is spent.

  **Height is the second axis, and it has a floor the width axis does not.** `bannerTier(columns, availableRows)` also compares the chosen tier against `BANNER_ROWS` — `full` 19, `wordmark` 21, `plain` 10 — and degrades when it will not fit. Two consequences that read as mistakes and are not:

  - **The height fallback goes straight to `plain`, never one tier at a time.** `wordmark` is *taller* than `full`: dropping the whale moves the meta facts out of the second column and stacks them. Narrower does not mean shorter.
  - **There is a fourth tier, `none`, which draws nothing.** A terminal can always give the banner one column of something, but it can genuinely have zero rows to spare — the prompt and an open palette have first claim. Drawing a short banner anyway would not clip it; a subtree taller than the frame overlaps what is beneath it, and what is beneath the banner is the prompt.

  The App computes `bannerRowBudget` from the bounded frame height and the prompt's reported overlay rows. Every real-TTY frame, including an empty session, is bounded to `rows - 1` and clips overflow. This bound applies to **every intermediate render**. Opening a picker draws its rows before the passive `onOverlayRowsChange` effect updates the banner budget. Without the bound, that one oversized frame crosses Ink's `outputHeight >= rows` threshold and leaves stale banner rows above later frames. Non-TTY `<Static>` output retains intrinsic height. Regression tests inspect every emitted frame while repeatedly opening and closing the palette at 60, 90 and 120 columns with 24, 30, 33 and 40 rows.

  **Console diagnostics share Ink's frame ownership.** Provider discovery can finish after the first paint and write through `console.error` or `console.warn`. The runner enables Ink's console interception so a diagnostic clears the previous live frame, writes the message, and redraws the cached frame with consistent cursor bookkeeping. Disabling interception leaves a stale top border even when every frame fits the viewport. `tests/runner-console.spec.ts` boots the actual runner and injects a delayed model-listing diagnostic. Verify terminal screen contents as well as frame heights when investigating residual rows.

  Seven rules make the banner tidy, and each was learned by getting it wrong:

  1. **The whale is a bitmap, not a string of block characters.** A terminal cell is roughly twice as tall as it is wide, so art drawn one-cell-per-pixel comes out vertically stretched and unreadable. `WHALE_BITMAP` is a 28×16 pixel grid and `encodeBitmap` packs each *pair* of pixel rows into one text row (`█` both set, `▀` top only, `▄` bottom only, space neither) so the pixels end up square. A consequence worth remembering: a feature that must read as a clean hole — the whale's eyes — has to sit on a single pixel-row *pair*. Split across two pairs it encodes as `▀▀` above `▄▄` and reads as teeth.
  2. **Every meta line is one pre-composed string in one `<Text>`.** A row built from several `<Text>` children lets Ink wrap mid-word; that is what once rendered `/help` as `/hel` and `/status` as `/stat`. `metaText` returns the four facts unfitted and each column truncates with `fitTail`, which cuts from the *front* (`…top/dsh-tui`) because paths and session ids carry their identity in the tail.
  3. **Both columns pin an explicit `width` and stay shrinkable.** Pinning is what makes the art land at its designed size; a flex column with no width takes it from its widest child, and a squeeze then re-wrapped the meta text onto extra rows and slid every row below it (the observed failure was `tui-132fee32 ·` and `v0.1.0-rc.7` on two lines, the path line pushed out of the frame, the model name clipped mid-word). But pinning the width and *also* setting `flexShrink={0}` was the wrong cure: it converted a squeeze into an **overflow**, which is strictly worse (rule 7). Rule 4 already fixes the row count, so the columns are free to shrink and clip.
  4. **Every `<Text>` in the banner sets `wrap="truncate"`.** The tier arithmetic should mean nothing ever overflows, but a banner whose row count depends on that arithmetic being right is a banner that shatters when it isn't. Truncation makes the height fixed by construction: the worst case is a clipped tail at the right edge, never a reflow.
  5. **Centering CJK text requires `displayWidth`, not `.length`.** The slogan is Chinese, so every character occupies two terminal columns. `centerText` measures in display columns and floors an odd remainder, so the text leans left rather than off the edge; a string wider than the field is returned unpadded instead of pushed negative. It centers on the *sprite's* width, not the column's, so it sits under the whale's midline.
  6. **The version is injected at build time, not read at runtime.** `tsdown.config.ts` defines `__DSH_TUI_VERSION__` from `package.json#version`, and `src/terminal/environment.ts` guards the identifier with `typeof` so dev and vitest runs fall back to `dev` instead of a `ReferenceError`. The banner can therefore never print a version that disagrees with the package.
  7. **The banner and live frame must share one resize owner, and no rendered line may ever exceed the terminal width.** Ink erases the previous dynamic frame with `eraseLines(<logical line count>)`; a line wider than the terminal is wrapped by the terminal into two *physical* rows, so the count comes up short and the erase leaves the excess on screen. A terminal can also reflow rows already drawn while Ink still tracks logical rows. The real TTY therefore uses the alternate screen and handles resize outside React (`src/terminal/resize.ts`, installed by `index.ts`): remove Ink's eager listener, debounce the storm, call `instance.clear()`, clear the alternate screen, call `instance.rerender()` once, and then force the settled frame out through Ink's own `useStdout().write`. That last step is not belt-and-braces: Ink drops a render whose output string equals the frame it last wrote, and `instance.clear()` does not reset that cached string — so after we erase the screen ourselves, a resize that lands on an identical frame (a height-only drag, or a drag that ends where it began) would leave the terminal blank until the next keystroke. The Banner is dynamic in the real TTY so the selected width tier is redrawn as a unit; fake/non-TTY tests retain `<Static>` to pin output deterministically. `tests/banner-frame.spec.ts` and `tests/frame-erase.spec.ts` pin the width and reflow invariants. "Wider than the terminal" includes *exactly as wide as* the terminal, which is why the live frame reserves the last column. The width side has a second, layout-invisible author: East-Asian *ambiguous* characters (`·`, the braille spinner, `⏵`, `▌`) count as one column to the layout and as two in the terminals many CJK users run, so a full-bleed chrome row can exceed the terminal width while measuring as exactly at it — the wrapped row desynchronises `eraseLines` and leaves a stable top-of-frame residue. The runner therefore also disables autowrap (`?7l`, restored on every exit path): a too-wide row then clips into the last column instead of wrapping, and since a chrome row's final glyph is its right border, the row still reads intact. See [the ambiguous-width lesson](lessons/ambiguous-width-smear.md). See [the resize lesson](lessons/resize-reflow.md) for the failed approaches and diagnostic sequence.

     Testing this needs a **fake TTY stdin**, not just a fake stdout. On a pipe, Ink's `useInput` throws from a passive effect; that abort leaves React's pending state unapplied, including the update `<Static>` uses to mark its items as written — so the banner looks re-emitted on every resize and the component gets blamed for a harness artifact.

     `<Static>` has one cost worth knowing before reaching for it elsewhere: it renders its items, then advances an index in a `useLayoutEffect`, and that re-entrant `setState` flushes React's pending *passive* effects early — where an error thrown is swallowed instead of reaching Ink's error boundary. Ink's own non-TTY failure travels that exact path, which is why the TTY check is now an explicit precondition in `index.ts` (Part 2) rather than something Ink is trusted to report.

  The empty session deliberately has **no** empty-state copy in the MessageList. The banner sits directly above it and its tip line already says how to start; a second hint saying the same thing read as clutter.
- **MessageList** — the session log viewport. Its height is **measured, not
  calculated**: the box flexes into whatever the StatusBar and the prompt leave
  it, `measureElement` reports the result back to `useMessageListScroll`, and
  that measurement is what bounds the scroll offset. The offset counts **rows
  above the newest row**, never entries — the old entry-count window clipped
  its own bottom edge and made the newest messages unreachable (see
  [the scroll lesson](lessons/message-list-scroll.md)). Clipping is
  tail-anchored structurally: `flexDirection="column-reverse"` with
  `overflow: "hidden"` and a negative `marginBottom` on the inner column, so
  new content follows the live tail with no measurement at all until the user
  scrolls into history. When output grows while viewing history, measured mounted
  entry heights compensate for growth and exclude changes to the mounted window.
  Row estimates reuse immutable entries and are refreshed on width or preview changes.

  | Key | Action |
  | --- | --- |
  | `↑` / `↓` | One row |
  | `PageUp` / `PageDown` | One viewport, less two rows of overlap |
  | `Ctrl-B` / `Ctrl-F` | The same, without reaching for `Fn` |
  | `Ctrl-U` / `Ctrl-D` | Half a viewport (`Ctrl-U` only while the prompt is empty — §1.6) |
  | `Home` / `End` | Oldest row / back to the live tail |
  | Wheel | Delivered as `↑` / `↓` — see below |

  **The wheel must not cost click-to-select.** `index.ts` asks for xterm's
  alternate scroll mode (`?1007h`) alongside the alternate screen, and turns it
  off in the same `finally`. Full mouse tracking (`?1000h` + `?1006h`) was
  tried first and reverted: once the application receives clicks and drags, the
  terminal's own selection stops working, and copying a transcript needs
  `Option` (iTerm2) or `Fn` (Terminal.app). Selecting output to paste elsewhere
  is most of what a chat log is for. Under alternate scroll the terminal
  answers a notch with cursor keys, which cost almost nothing: the prompt only
  claims `↑`/`↓` while its slash palette is open or its buffer occupies more
  than one row (see §1.5), and the paging keys are never negotiable, so the
  whole log stays reachable no matter what the prompt is doing.
  A terminal that ignores `?1007` keeps its own wheel behaviour and the
  keyboard still reaches every row. **Apple Terminal.app is one of those**:
  it has its own per-profile “Scroll alternate screen” switch and, when that
  switch is off (the default on some profiles), the wheel moves the whole
  window — fixed header, transcript and prompt together — rather than the
  transcript alone. That is a terminal setting, not an app fault; `fn`/`Shift`
  reverses it per gesture and checking the switch makes it permanent. See
  [the alternate-scroll lesson](lessons/alternate-scroll-portability.md).
  `useMessageListScroll` also still understands SGR reports, so a terminal
  configured to send them scrolls too.

  This dependence on `?1007` is why an **inline (main-buffer) rendering mode**
  exists (opt-in, `DSH_TUI_MODE=inline` / `"mode": "inline"`, see
  [INLINE-MODE.md](INLINE-MODE.md)): without the alternate screen the transcript
  is ordinary terminal output and wheel, selection and scrollback are all
  native, needing neither `?1007` nor mouse reporting. The default renderer
  stays the full-frame alternate screen; Part 2 tracks promoting it.

  When prompt history lands (v0.2) it takes `↑`/`↓` back on a single row too,
  and the wheel will need a different answer than cursor keys.

  One row directly under the list is reserved unconditionally for the
  "scrolled into history" hint. Reserving it while at the tail looks like
  waste and is not: a row that appears only once you scroll changes the
  viewport height at that moment, so `PageDown` would size its step against a
  different height than the `PageUp` it is meant to undo.
- **Prompt** — the input box, always at the bottom. It is one row while the
  buffer fits on one, grows with the buffer up to
  `MAX_PROMPT_ROWS` (10), and past that scrolls inside itself with the caret
  always in view. The cap is what keeps a long paste from pushing the
  conversation off the screen.

  The buffer is folded to rows by `prompt-layout.ts`, not by `<Text>`'s own
  wrapping: Ink would wrap it for free, but then nothing would know how many
  rows the result occupies or which row the caret is on, and both are needed
  to cap the height and to scroll. The fold width is *measured*
  (`measureElement` on the text column), the same pattern the MessageList
  uses. A one-column scrollbar is reserved unconditionally on the right,
  blanks included — a bar that appeared only on overflow would narrow the
  text at that moment and re-fold every row under the caret. Same reasoning
  as the list's reserved hint row.

  `↑`/`↓` inside a multi-row buffer aim at a remembered **display column**
  rather than carrying the character offset over. Without the memory, walking
  down through a short row clamps the caret to that row's end and the next move
  starts from there, so a caret slides to the left margin over a few rows and
  the way back up never returns to where it began. `moveVertically` takes the
  column as an argument and hands it back unchanged, which is what makes the
  walk reversible; the Prompt tags it with the cursor it was taken from, so any
  other handler invalidates it by simply moving the caret. Columns, not
  characters, because that is what the user sees a caret line up with — one row
  of CJK is half as many characters as a row of ASCII at the same width.

**The live frame reserves the terminal's last column.** `App`'s root box carries `marginRight={1}`, and that single column is the other half of rule 7 — the half that applies to everything Ink *does* redraw. Ink stretches the root to the full terminal width, so a framed child emits lines *exactly* as wide as the terminal, and a line that fills the last column leaves the terminal with a wrap decision that terminals do not answer the same way: park the cursor in the last column and let the following newline move down one row (the VT100 reading), or wrap at once so that newline lands a row further down. Under the second reading a 3-row prompt box occupies six physical rows while Ink erases `eraseLines(<logical line count>)` = four, so **every redraw leaks two rows** — which is what a window drag looked like in practice: a ladder of half-drawn prompt boxes, each one column narrower than the last, exactly like the banner ladder that came before it. One reserved column is unwrappable under either reading and also absorbs a one-column lag between `SIGWINCH` and the write, which is what a fast drag does to `stdout.columns`.

**A subtree may not outgrow the frame.** The live frame is a box of fixed height, and Yoga overlaps rather than scrolls whatever does not fit: the surplus rows are drawn over the rows already laid out, so the frame comes back with two things printed on one line and Ink's `eraseLines` count no longer describing what is on screen. Every zone therefore sizes itself against the viewport — the message list scrolls (§1.1), the prompt caps at `MAX_PROMPT_ROWS`, the floating palette windows to `paletteWindowRows(stdout.rows)` (§1.5.1), and the banner degrades its tier — to nothing, if it has to — against `bannerRowBudget` (§1.1). A new zone whose height is driven by data owes the same.

Sizing against the viewport is not enough on its own: two zones that each fit can still overflow *together*. The banner and the palette sit at opposite ends of a frame neither can measure, so they negotiate through the App the same way the shared keys do (§1.6) — the prompt reports the floating list's height upward, the App subtracts it from the banner's budget. Any future pair with the same shape owes the same negotiation rather than a second independent cap.

**A settled resize repaints the screen.** Terminals may reflow rows already drawn while Ink still tracks logical rows, so cursor-relative erasure cannot be made reliable during a resize storm. The real TTY uses the alternate screen and one owner for resize (`src/terminal/resize.ts`): after 120ms of quiet it calls `instance.clear()`, clears the alternate screen, calls `instance.rerender()` exactly once — a rerender rather than a relayout, because `frameHeight` is computed from `stdout.rows` during render — and then repaints through Ink's `useStdout().write`, which re-emits the frame whether or not Ink considers it changed. `tests/resize-repaint.spec.ts` pins the blank-screen cases. The primary screen and shell scrollback are restored on exit. See [the resize lesson](lessons/resize-reflow.md).

`tests/frame-erase.spec.ts` pins both halves by replaying a real six-step drag through a small terminal emulator, under both wrap readings **and** with reflow on and off. All four must end with exactly one prompt on screen, and the surviving row must be a whole one. Without the reserved column the immediate-wrap readings leak; without the repaint the reflowing readings end with six prompt rows, which is the reported bug reproduced. Counting the placeholder rather than the `╭` border is deliberate: under reflow a debris row and the frame drawn beneath it can arrive as one copied line, so borders undercount. The file also measures the StatusBar — the live frame's other framed child, and the one doing its own width arithmetic — from 120 columns down to 20.

No modal overlays. No sidebars. No tabs in v0.x. The whole screen is the chat. The terminal's resize event is the only thing that changes the layout.

### 1.2 Box-drawing vocabulary

| Element | Border | Why |
|---|---|---|
| Banner | `round` `#4D6BFE` | Startup splash; brand blue frames the art. |
| StatusBar | `round` `#4D6BFE` | Persistent chrome in the same brand blue as the banner above it. |
| Prompt | `round` (`╭─╮│╰─╯`) | Affordance for an empty input. Cyan when it takes input, gray when it does not (a `!` command, a pending approval). A running turn leaves it cyan — the line steers, §1.6. |
| Tool call | none | A marked line, not a block; see the gutter below. |
| Code Mode sub-call | none | A `↳` row *inside* the `run_code` entry that dispatched it — §1.16. |
| Workflow run | `⏺` | One entry per fan-out, with a `↳` row per child agent and a `⎿` close — §1.17. |
| Approval audit | `⤷` | One row per question asked and answered, plus one per policy *switch* — not for the policy a session opens under, which is a construction seed rather than a change. §1.18. |
| User message | `round` `blue` | The transcript's only marker of authorship. Same box as the prompt, deliberately: what the user typed and where they type it are one surface. |
| Assistant message | none | Floats freely. |
| Note / compaction / plan | none | Single lines, prefixed with `⤷`. |
| Task list | none | A `⤷` header and one row per task. Not framed and not pinned — §1.11. |
| Attachment chip | none | A `⧉` row inside the user's own frame, above the text — §1.13. |

Frames are reserved for **persistent chrome** — the status bar and the prompt — plus exactly one thing in the conversation: the user's own messages.

That exception is a reversal, and it is worth saying why it does not reopen the tool-call card. A framed entry costs two rows and four columns, and the question is always what that buys per entry *and how many entries pay it*. Tool calls are most of a transcript — five or ten a turn — so their frame was paid over and over for something the `⏺ Name(subject) ✓` line already said, and rc.7 dropped it. A user message is one entry per turn, and before the frame it was the only kind with **no** marker of authorship at all: an assistant turn announces itself with a magenta `Assistant (turn · step)` header, a tool call names the tool, a note carries `⤷` — a user line had two cells of `>` and nothing else. The frame is the answer to "which of these did I say", and there is one of it per turn to pay for.

Only the user's side is framed. An assistant turn renders as markdown and a fenced code block already draws its own `round` box, so a frame around the turn would be a box inside a box — four columns narrower for the code that needs the width most.

**The conversation is a glyph gutter.** Every entry renders as a fixed two-cell marker column beside a body column, the frame around a user message included — the box sits in the body column and the `>` stays in the gutter, so the conversation's left edge is one column for every entry kind: `⏺` for an assistant turn or a tool call, `>` for a user line, `⎿` for a tool's outcome hanging under its call, `⤷` for a lifecycle note. The two-column form is what gives wrapped text a hanging indent — a long turn continues under the body, never back under the marker — and it keeps the conversation's left edge on one column regardless of what an entry is. Entries are separated by a single blank row, applied as a top margin so a tool's outcome stays welded to the call above it. One outcome never reaches the gutter at all: a tool result that is a single line, fully shown, and short enough to share the call's row is drawn dim right after the status glyph (`⏺ bash(pnpm test) ✓ 34 passed`), the predicate living in `inlineResultText` where `scroll.ts` and the renderer read the same one.

A tool call is **one line**, `Read(src/render/scroll.ts) ✓`, with a preview of its result hanging beneath. It was a `round`-bordered card through rc.7: four rows of frame before any content, and two columns of extra indent for everything inside it. A transcript is mostly tool calls, so their per-entry overhead is what decides how much conversation fits on screen — the card cost more than it explained. Which argument becomes the subject in `Name(subject)` is chosen by convention (`file_path`, `command`, `pattern`, …) rather than by tool name, because this package does not own the tool registry and cannot enumerate it.

**Output is previewed, at most `PREVIEW_MAX_LINES` (8) rows.** The result of a tool call and the captured output of a `!` escape are drawn the same way: blank lines dropped, the first 8 remaining lines shown at their own indentation, and a `… +N lines` marker when anything was withheld. One line collapsed to one line was too little to read — a diff or a file listing said nothing — and a shell command that printed a large file used to be painted in full, which pushed the prompt and everything above it off the top. Both failures are the same missing cap.

Every row of a preview is drawn `wrap="truncate"`, and that is not a cosmetic choice: it makes the preview's height equal to its line count, independent of the terminal's width and of the interface language. That is what lets `estimateEntryRows` charge `lines + (hidden ? 1 : 0)` exactly rather than estimating, and what lets the withheld count be translated (§3.10).

**Inline preview expansion uses a global budget.** `/verbose` and `Ctrl-O` (§1.5.6, §1.6) flip one flag that raises the budget from `PREVIEW_MAX_LINES` (8) to `EXPANDED_MAX_LINES` (200) for the whole transcript at once. Per-task activity disclosure is separate from this inline preview budget. Use `/inspect N` for full inspection of one entry and `/copy N` to copy it. The inline budget remains independent of numbered entry inspection.

The raised budget is a bigger cap, not the absence of one. `windowStart` keeps a minimum number of entries mounted whatever they cost in rows, so an uncapped preview means tens of thousands of Ink `Text` nodes laid out every frame. The flag also lives in `useMessageListScroll` rather than beside the other App state, because it is that hook's `reportGeometry` re-clamp that makes a height change safe mid-scroll — the flag and its consequence share an owner.

One known cost: toggling while scrolled into history moves the text under you. The offset counts rows from the bottom, and expanding adds rows below your position as well as above it. Holding position would need the per-entry anchor this design is avoiding.

The glyphs, the gutter width, the columns the user message's frame takes (`USER_FRAME_COLUMNS`), the one-line summaries, and the preview arithmetic live in [`src/render/message-layout.ts`](./../src/render/message-layout.ts) as pure functions, and `src/render/scroll.ts` reads them to estimate how many rows an entry costs. That sharing is load-bearing: the estimate decides how much history stays mounted, and an estimate that *over*-counts stops the mount short of the offset the user is scrolling to, which puts the oldest entries out of reach. The frame is the current example of why the constants are shared rather than written twice — it costs two rows *and* narrows the text that wraps inside it, and an estimate that charged the rows but not the columns would under-count every message long enough to wrap.

**The prompt cursor.** Ink hides the terminal cursor while in raw mode, so the Prompt renders its own. A stable `▌` (LEFT HALF BLOCK, `cyan` bold) sits at the end of the input whenever the prompt is active. During a running turn the cursor disappears, so a locked prompt never visually invites input. The placeholder switches to `… working` in the same step.

### 1.3 Color palette

The palette is theme-aware, and almost entirely by *not* being theme-aware. Nearly every color below is a **named ANSI color** — `gray`, `cyan`, `yellow`, `magenta` — and a named color is resolved by the terminal from the palette its user configured against their own background. Those adapt already, and better than this app could: remapping them would override the choice the user made. So the theme (§1.9) touches only the colors that name an absolute value and therefore cannot adapt on their own: the syntax-highlighting theme, and the *lighter* brand blue. `NO_COLOR` disables color entirely.

| Role | Color | Where |
|---|---|---|
| DeepSeek brand blue | `#4D6BFE` | Banner whale + `DEEPSEEK` wordmark; Banner/StatusBar border; tip keys; StatusBar `dsh`. One value, not a pair: it measures 4.83:1 on black and 4.35:1 on white, so it is legible on either. |
| DeepSeek blue, light | `#9BADFF` dark / `#3B4FA8` light | `HARNESS` wordmark; the whale's belly row; the banner's tip line. The one *pair* in this table. `#9BADFF` measures 2.14:1 on white — it fails there, which is the bug the theme exists to fix; the light variant is the same hue walked down until it clears 4.5:1. |
| App brand | `cyan` bold | `>` in the prompt; slash palette border and command names. |
| Model name | `green` | `provider/model` in the StatusBar. |
| Model name — banner | default fg, bold | `provider/model` on the banner. Deliberately uncolored: this is the line the banner most needs legible, and every *named* color is a palette entry the terminal resolves against its own background. `white` is the one that fails worst — on a light-background terminal it lands near the background and the line all but vanishes. The default foreground is the only color guaranteed to contrast, because contrast is the job the terminal picked it for. Same reasoning as **Command output** below. |
| User marker + frame | `blue` | `>` in the gutter of a user line, and the `round` box beside it. |
| User text | default foreground, bold | The body inside the user frame; bold is the second authorship cue after the blue frame. |
| Assistant marker + label | `magenta` bold | `⏺` in the gutter; `assistant` in the metadata header. |
| Task summary | `cyan` bold | `◆` in the gutter and the collapsed/expanded activity summary. `yellow` marks interrupted/cancelled work and `red` marks failure. |
| Tool name | bold | The `Name(subject)` line. |
| Tool marker + status — ok | `green` | `⏺` on the call line; `✓`. |
| Tool marker + status — running | `yellow` | `⏺` on the call line; `…`. |
| Tool marker + status — error | `red` | `⏺` on the call line; `✗`; the `⎿ Name: code` row. |
| Tool marker + status — cancelled | `gray` | `⏺` on the call line; `⊘`. The turn ended while the call was in flight — not a failure, so never red. |
| Tool result | `gray` dim | The `⎿` row under a call — or the same dim, inline after the status glyph, when the whole result is one line that fits beside the summary (`inlineResultText`). |
| Run state — idle | `gray` | StatusBar status glyph. |
| Run state — running | `yellow` | StatusBar status glyph. |
| Permission preset | `gray` | The preset word on the StatusBar row; verbatim deployment data, never translated (§1.18). |
| Permission preset — danger | `red` bold | The same chip when the word is `danger-full-access`. The one policy stance a user must be able to see at a glance — open sandbox and no prompts — so the word itself is the warning, in the color that already means "refused/errored". |
| Streaming | `yellow` | `· streaming` suffix on the assistant block. |
| Compaction | `cyan` dim | `⤷ compacting…` lines. |
| Command echo | `cyan` | `⤷ /help` — the command line the user ran, echoed in the log. Same `cyan` as the palette's command names. |
| Command output | default fg | The command's own text under the echo. Never dimmed: it is content the user explicitly asked for, and `gray dim` makes the `/help` table hard to read on a light terminal. |
| Command failed | `red` | Both rows of an unknown command. |
| Plan mode on | `yellow` | `⤷ plan mode on`. Emitted by `@deepseek-ai/dsh-plan-mode`; `src/core/types.ts` declares the payload locally so the TUI builds and draws it without depending on that plugin. |
| Plan mode off | `gray` | `⤷ plan mode off`. |
| Task list header | `cyan` dim | `⤷ todos · 1/3 done`. Same `cyan` as a compaction note: both are the runtime telling the user where it is, not content. |
| Attachment chip | `cyan` dim | `⧉ shot.png · 1440×900 · 284 KB`. Cyan and dim like the other runtime-state rows: the chip reports what the message carries, and must not compete with the words the user wrote beside it. |
| Task — completed | `green` dim | `☑ read the spec`. Dim because a finished task is context, not news. |
| Task — in progress | `yellow` | `▸ write the reducer`. The **only** undimmed row in the list, and the only one whose glyph points at something. |
| Task — pending | `gray` dim | `☐ update the docs`. |
| Meta / separators | `gray` | `·`, the StatusBar's `↑`/`↓` token arrows, turn/step counters. |
| Notes | `gray` dim | Free-floating side remarks. |
| Note — turn failed | `red` | `⤷ [turn N errored: CODE]`. Full brightness: left dim it read as an incidental remark. |
| Note — turn stopped | `yellow` | `⤷ [turn N interrupted]`, `⤷ [turn N aborted]`. |
| Version / repo meta | `gray` | `v<version>`, `<cwd> (<branch>*)` on the banner. |

Colors are semantic, not aesthetic. Don't introduce new colors without a reason in this spec.

### 1.4 Status glyphs

| State | Glyph + label | Color |
|---|---|---|
| Idle | `⏵ idle` | `gray` |
| Running | `⠋ working · 3s` (spinner + elapsed seconds) | `yellow` |
| Awaiting approval | `? approve` | `yellow` |
| Cancelled | `⊘ cancelled` | `gray` |

The running indicator is driven by [`useRunningClock`](./../src/hooks/useRunningClock.ts): a single 80ms interval ticks the spinner through the Braille frames `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` and updates the elapsed-seconds counter only when the integer second changes (so a long turn does not re-render at 12 fps for a value that has not moved). Both the StatusBar status slot and the Prompt's `… working` placeholder read from the same frame index, so the glyph stays in lock-step on screen. Idle turns pay no timer cost — the interval is created on the `idle → running` transition and torn down on the reverse.

Glyphs are Unicode. Don't draw them with ASCII (`>` `|`) — the round/single box characters are part of the visual identity.

### 1.5 Slash commands

The only commands in the REPL are slash commands. No flags, no sub-commands, no prefixed shortcuts.

| Command | Effect |
|---|---|
| `Enter` | Send the current input as a user message. |
| `/help` | Print the list of available slash commands. |
| `/clear` | Clear the visible chat. The session log is unchanged. Prints nothing — see below. |
| `/status` | Print the current model and session id, plus the effective permission preset when the permission service is mounted (§1.18). |
| `/plugins` | List the plugins this host loaded, and how each one is doing. `/plugins enable\|disable <name>` switches one. |
| `/usage` | Break this session's token spend out turn by turn. |
| `/theme` | Choose the background the colors assume: `/theme auto\|dark\|light`. Bare `/theme` reports the current setting and, under `auto`, what the terminal answered. |
| `/copy` | Send the newest reply to the system clipboard over OSC 52. `/copy code` sends the newest fenced block instead. |
| `/verbose` | Raise the preview budget from 8 lines to 200 for every entry at once. Bare toggles; `on`/`off` set it. |
| `/sessions` | List the stored sessions, newest first, with the id to resume one by. |
| `/skill` | Pick a user-invocable skill from its own list: `/skill ` opens the picker (§1.5.9), `/skill <name> [args]` runs one. Bare `/skill` prints usage. |
| `/resume` | Switch to a stored session: `/resume <id>`, or `/resume last` for the newest. |
| `/history` | Show or hide the stored history a resumed session came with: `/history show` or `hide`. |
| `/keybinds` | Choose the prompt's keymap: `/keybinds default` or `vim`. Bare `/keybinds` reports which is in force and switches nothing — §1.19. |
| `/mcp` | List the connected MCP servers and the tools each one registered, read fresh from `ctx.tools`. `/mcp add <config>` writes a pasted server config into the user's patch layer and waits for it to connect; `/mcp remove <server>` takes it back out (§1.12). |
| `/provider` | List the mounted LLM provider routes, read fresh from `ctx.llm`, and tick the one the session is on. Read-only: configuring a route means editing the llm plugin's config, and a credential never passes through a chat line (§1.20). |
| `/exit`, `/quit` | Leave the REPL. |
| `Ctrl-C` (turn running) | Cancel the in-flight turn. |
| `Ctrl-C` (buffer non-empty) | Clear the buffer. |
| `Ctrl-C` (idle, empty buffer) | Ask; a second `Ctrl-C` is the same as `/exit`. |
| `Esc` (turn running) | Cancel the in-flight turn, without the exit branch. |

Slash commands are case-sensitive (`/exit`, not `/Exit`). A line is a slash command iff it starts with `/` and matches a known name; anything else is sent to the model as a user message.

**Command output is an entry in the conversation, never a write to `stdout`/`stderr`.** The REPL runs inside the alternate screen buffer, where Ink owns every row of the live frame: a direct write lands on rows Ink is driving and is either erased by the next frame or wedged into one. `/help` and `/status` printed to `process.stderr` for exactly this reason and produced nothing a user could read. Output therefore becomes a `command` entry (echoed command line + its text), appended locally by the App — commands never reach the model, so there is no session event behind them and the pure reducer cannot mint one.

A command that has no output prints nothing at all. `/clear` is the case that matters: an entry saying "View cleared." would leave the log one entry long, which contradicts what the user just watched happen *and* suppresses the banner, since the banner renders only on an empty log.

Shipped beyond the v0.1 five: `/language`, `/model <name>`, `/context`, `/plugins`, `/usage`, `/theme`, `/copy`, `/verbose`, `/sessions`, `/skill`, `/resume`, `/mcp`. A name this table does not own falls through to `ctx.commands`, the registry where plugins mount their own — `dsh-base` puts `/compact`, `/feedback`, `/goal` and `/permission <preset>` there, so those work without this package naming them (the preset's picker lives in §1.5.10 and its effects on the chrome in §1.18). `/resume` used to be listed here as future work and now ships (§1.5.8). A name neither this table nor that registry holds is tried once more as a user-invocable skill (§1.14) before it is called unknown — three layers, in that order. Skills are the one layer that does **not** appear in the `/` palette: they get the dedicated `/skill ` picker of §1.5.9, and direct `/<name>` typing still reaches them. `/cost` used to be on this list and has been removed: no peer reports a price, so see §3.3.2 rather than reinstating it.

#### 1.5.1 Slash palette

When the buffer starts with `/` and contains no space yet, a `round` cyan-bordered palette floats above the prompt showing the commands whose names start with the buffer (case-insensitive). The list is the built-in table and the plugin registry only; user-invocable skills are deliberately not rows here (§1.5.9). The first row is selected by default.

| Key | Effect |
|---|---|
| `↑` / `↓` | Move the selection (clamped to the filtered list). |
| `Tab` | Replace the buffer with the highlighted name + trailing space. |
| `Enter` | If the buffer is an exact command name, dispatch it. Otherwise, complete the highlighted name into the buffer (same as `Tab`). `/skill` is the one unconditional exception: Enter on it completes to `/skill ` and opens the skill picker rather than dispatching the bare command. `/permission` (§1.5.10) and `/model` (§1.5.11) get the same treatment only while their pickers have rows — otherwise the bare line belongs to the plugin's own answer and to `/model`'s usage text respectively. |
| `Esc` | Clear the buffer. |
| Any other key | Standard buffer editing. |

The palette disappears as soon as the buffer contains a space (the user is typing arguments, not a command) or as soon as the buffer stops matching any registered command. The selected row is rendered with an inverted `cyan` background so it is unmistakable which command `Tab` / `Enter` will act on. The bottom of the palette shows the key hint `↑↓ navigate · Tab complete · Enter run · Esc dismiss` so the user does not have to memorize the bindings.

Both the palette and `/help` read from a single `COMMANDS` registry in `src/commands/commands.ts`; adding a new command is a one-line change there plus one case in `dispatch`.

**The list is windowed, and the window is sized from the terminal's height.** At most `paletteWindowRows(stdout.rows)` rows are drawn — eight on any terminal with room for eight, fewer on a short one, never zero. The window follows the selection: it sits at the top until `↓` walks past its bottom edge, then moves a row at a time. Whatever is off-screen is counted next to the key hint (`· +7 more`), so the list never silently omits a command. The `@` picker (§1.5.2) draws through the same component and gets the same treatment.

This is a rendering constraint, not a taste one. The App's root box has a **fixed** `stdout.rows - 1` height (§1.1, so Ink stays on log-update's incremental path), and Yoga does not scroll a subtree that overflows a fixed height — it lays the surplus rows on top of the rows already there. With fifteen built-in commands and a 24-row terminal, an uncapped palette needed twenty rows and got twenty-one for the *whole frame*: two commands printed onto one line, the StatusBar's identity row buried under its token row, the prompt box's top border overwritten by its own content. On screen that reads as duplicated, half-drawn debris that survives every subsequent frame — Ink erases `eraseLines(<logical line count>)`, and the count it holds is not the number of physical rows an overlapping layout put there — and disappears the moment a resize forces a full repaint. The palette is the one subtree whose height is driven by *data* rather than by the viewport, so it is the one that has to yield. See `paletteWindowRows` in `src/prompt/prompt-layout.ts` and the frame tests in `tests/prompt-frame.spec.ts`.

**Every row is padded to the same name column, and the description is the half that truncates.** The name column is `max(name length) + 2` across the *visible* slice, so scrolling cannot leave descriptions indented for a name that has gone off-screen. Two details are load-bearing rather than tidy:

- **Unselected rows carry a leading space to match the selected row's background block.** The highlight is an inverted `cyan` block that pads itself by one column on each side; without the matching space the `·` column would step sideways as the selection moved.
- **The name never shrinks; the description truncates with an ellipsis.** They are two flex children of one row, and Yoga's answer to a row that does not fit is to take columns off both — which is how `/copy` came out as `/cop` on a 90-column terminal while its description ran to the edge. `flexShrink={0}` on the name and `wrap="truncate-end"` on the description make the loss land where it costs the least. Truncating rather than wrapping is also what keeps the windowing above honest: a row that wrapped would make the palette taller than `paletteWindowRows` promised, which is exactly the overflow the window exists to prevent.

#### 1.5.2 `@` file picker

An `@` that opens a word turns the token under the caret into a mention, and the same floating box lists the files under the working directory that fuzzy-match what follows it. `Tab` or `Enter` inserts the highlighted path in place of the token, with a trailing space; `↑`/`↓` move the selection; `Esc` closes the list and *keeps the buffer*, because the buffer is a sentence being written rather than a command mistyped.

Three decisions are worth stating, because each has a tempting alternative.

**A mention is completion, not attachment.** Inserting `@src/prompt/prompt-layout.ts` puts that text in the message and nothing else: no file contents are read, inlined, or attached. What to feed a model is prompt assembly, which belongs to the harness — a text box that silently expanded one token into eight thousand tokens of file would be making that decision on the harness's behalf, invisibly, and would blow a context window with no way for the user to see it coming. The model has file tools; the picker's job is to hand it a path that resolves on the first try.

**The `@` has to open a word.** `qiao@example.com`, `react@18`, `@types/node` in prose — a picker that fired on every `@` would appear, steal `↑`/`↓`, and change what `Enter` means, in the middle of an ordinary sentence. Requiring whitespace (or the start of the buffer) before the `@` costs nothing a real mention wants.

**The directory is walked once per mention session, not per keystroke.** The obvious shape — scan on each new query — makes a repo-sized walk race itself between `@s` and `@sr`, and the answers can arrive out of order. `useFileMentions` walks once, caches by working directory (so `!cd` invalidates it, per §1.9), and filters in memory afterwards, which also means every keystroke after the first is synchronous. The walk is breadth-first and capped at `MAX_SCANNED_FILES`, so what a cap throws away is the deepest files — the least likely to be meant. While the first walk is in flight the box says so rather than staying invisible, which would read as "the key did nothing".

Ranking (`scorePath`) is a case-insensitive subsequence match with two bonuses: a character matched immediately after the previous one, and a character matched inside the basename. The basename is also scanned as a candidate in its own right and the better of the two attempts wins — without that, a leftmost-first scan spends `scr` on three directory initials and ranks `s/c/r.ts` above `src/render/scroll.ts`.

The `/` palette wins when both could open: it is anchored to the first character of the buffer, which makes it the more deliberate of the two, and only one of them may own `↑`/`↓` at a time. Both draw through the same `SlashPalette` component — a file row simply has no description — because two bordered lists with the same selection idiom would drift apart on the first visual change made to either.

#### 1.5.3 `/plugins`

`/plugins` prints one row per entry the loader holds: a status glyph, the module specifier, and a translated word for its lifecycle phase. Broken entries sort first, healthy ones next, deliberately-disabled ones last — someone types `/plugins` far more often to ask "why isn't X working" than to ask "what is loaded", and the answer to the first question should not require reading to the bottom of a forty-row table.

**It reads the loader on every invocation and caches nothing.** Cordis already keeps `Entry.fiber` and `Fiber.state` current through its own `internal/plugin` and `internal/status` events, so any table this package kept would be a second copy that can only be more wrong than the first. A plugin that dies an hour into a session shows as failed the next time the command is typed, with no subscription to maintain.

Two hazards the implementation has to name:

**`FiberState` is a `const enum` with no runtime representation.** It cannot be imported and read, so `plugins.ts` mirrors the numbers by hand. If cordis reorders that enum, the mirror is wrong and *nothing fails to compile* — the labels simply lie. The table carries that warning at its definition. A state outside the mirror reports as "not started" rather than guessing.

**The loader is optional.** An embedded assembly can build the context by hand and never mount one; `/plugins` then says so, the same way `/context` degrades when no context window is known. A missing feature is not a crash.

##### Enabling and disabling

`/plugins enable <name>` and `/plugins disable <name>` call `loader.update()`, which both starts or stops the plugin *and* rewrites the loader config on disk. That is a different kind of act from printing a table, and the design is mostly about the cases where it must not happen.

Re-enabling writes `disabled: null`, which deletes the key, rather than `disabled: false`. A plugin switched off and back on leaves the config the shape it was found in.

The target may be an exact config id, an exact module specifier, or a unique case-insensitive substring of one — `/plugins disable tool-fs` should not require typing the scope. Several substring hits are reported as a list rather than resolved by picking the shortest: this writes a config file, and choosing between `dsh-tool-fs` and `dsh-tool-fs-extra` on the user's behalf is exactly the guess that should be a question.

Three rows refuse to be switched, each because writing the flag would destroy something or leave no way back:

- **This package.** Disabling the UI from inside the UI tears down the screen mid-command, and there is then nothing left to type the re-enable into. It is matched by module specifier, because reading `ctx[Entry.key]` would mean a *value* import of the loader and this package imports it as a type only, so that an assembly without a loader still runs.
- **A `!!js` expression.** The loader stores an expression as a node, not a boolean; overwriting it with `true` would silently throw away something the user wrote by hand.
- **A row that is off only because its group is off.** `Entry.disabled` folds in the ancestors, so a row can read as disabled while its own flag is unset. Setting that flag would change nothing visible. The message names the group as the thing to enable.

A plugin already in the requested state is reported and not written — the config file's mtime should mean something.

#### 1.5.4 `/usage`

`/usage` prints one row per turn — billed input, output, and a `(n)` marker when the turn took several assistant steps — under a heading and above a total.

**It is a separate command from `/context` on purpose.** `/context` answers "how full is the window": one number about now. `/usage` answers "where did the tokens go": a history. Merging them would put a table under a gauge and bury the gauge, which is the thing a user checks before deciding to `/compact`.

**Rows are grouped by turn, not listed per step.** One question that takes six tool round-trips is billed six times; the reader asked about the question. The step count survives on the row because it is usually *why* a row is large.

The columns sum to the same figures `/context` reports as cumulative spend, and `tests/usage.spec.ts` pins that agreement — they are two views of one fact, so a disagreement is a bug in one of them. What the table must not be read as is occupancy: each turn's input restates the whole prefix, which is the confusion `contextOccupancy` exists to prevent (§3.3.2).

Past `MAX_USAGE_ROWS` turns the oldest are folded into a single `+N earlier` row **carrying their summed tokens**, rather than dropped. This is the output-preview policy from §1.2 — cap the height, say what was left out — with the extra requirement that the visible rows still add up to the printed total. A table whose own arithmetic does not check out teaches the reader to distrust it.

Both number columns are right-aligned in display columns rather than characters, because the Chinese labels (`轮次`, `合计`) are two characters and four columns wide.

#### 1.5.5 `/copy`

`/copy` writes `ESC ] 52 ; c ; <base64> BEL` to the terminal, which is how a program inside a terminal reaches the *system* clipboard — including across SSH, which is the case that makes it worth having at all. `c` is the clipboard selection rather than `p`, the primary: the point is the paste the user is about to do in another application.

**Three explicit forms.** Bare `/copy` takes the newest assistant reply; `/copy code` takes the newest fenced block anywhere in the conversation. `/copy N` sends the full available text of numbered entry N, including recorded reasoning or tool output. Invalid arguments print usage rather than guessing. Search results expose the entry numbers.

What it copies is the reply's **markdown source**, not the terminal's rendering of it. Someone pasting into an editor or an issue wants what the model wrote. `/copy code` reuses `parseMarkdown` rather than re-matching fences, so the block it sends is byte-for-byte the one §1.9 drew.

**The write is never acknowledged, and every message says so.** OSC 52 has no reply. A terminal that does not implement it, or a tmux without `set-clipboard on`, discards the sequence in silence, and the app cannot tell that from success. So the confirmation states what was *sent* — the target and its byte count — and names the one thing the user can check if nothing pastes. Reporting "copied" would be a claim the app has no basis for.

**Under tmux the sequence is wrapped in DCS passthrough with every inner `ESC` doubled.** That doubling is the whole difference between working and doing nothing: tmux's passthrough ends at the first `ESC \`, so an undoubled escape terminates the DCS early. Detection is `TMUX`, not `TERM` — `TERM=screen-256color` is what tmux itself usually reports. GNU `screen` is deliberately **not** handled: its passthrough needs the payload split into 512-byte chunks, and a half-right implementation would fail on exactly the large copies the chunking exists for, while looking supported.

**The payload is capped at `OSC52_MAX_BYTES` (48 KiB, 64 KiB of base64) and the truncation is reported.** No specification states a limit and implementations differ; a sequence a terminal considers too long is dropped without a word. An uncapped `/copy` would therefore report success and copy nothing on exactly the large replies where it matters. This is the same cap-and-say-so policy as the output preview (§1.2), with the cut measured in UTF-8 bytes and pulled back to a whole code point.

**The bytes go through Ink's writer, not `process.stdout`.** An OSC 52 sequence is invisible and moves no cursor, so a raw write would usually be harmless — but a terminal that does not recognise it prints the tail as text, and Ink's writer re-emits the cached frame immediately afterwards, so that debris is erased on the spot. Same mechanism as Ctrl-L (§1.6).

**There is no `/paste`, and that is a constraint rather than a gap.** Reading the clipboard needs the query form and a read of the reply, which needs a `data` listener on stdin — mid-session, while Ink owns the read loop. `probeAppearance` (§1.10) gets away with that only because it runs before Ink mounts; there is no equivalent window once a session is up, and a reply arriving after mount is typed into the prompt as garbage. It is also the less valuable half: every terminal already pastes with its own binding, and bracketed paste reaches the prompt intact (§1.6 — though that last clause was written well before `?2004h` was actually set, and was false for every release until then).

#### 1.5.6 `/verbose`

`/verbose` raises the preview budget from 8 lines to 200 for **every** entry at once (§1.2). Bare toggles; `on` and `off` set it explicitly; anything else prints the usage line with both budgets in it and does not move the switch.

**Bare toggles rather than printing usage, unlike `/theme`.** There are only two states, so a round trip through a usage line to reach the other one is pure ceremony. `/theme` cannot do the same — it has three settings and one of them is a measurement — and the usage line is still reachable here, because it is what a bad argument prints. `on` while already on stays on: a habit that types it twice must not land in the opposite state.

**It is not saved.** `/theme` and `/language` persist because they are preferences about how the app should look; this is a temporary act of reading something, closer to scrolling than to configuring. Restoring it at launch would also mean the first frame of every session is the expensive one.

`Ctrl-O` is the same switch (§1.6), and the command reports the budget in lines rather than the word `on`, because the number is the part the user cannot guess.

#### 1.5.7 `/sessions`

`/sessions` lists the stored sessions newest first — abbreviated id, local timestamp, cwd, and the first thing the human said in each — with the current one marked, and a footer naming the environment variable that continues one at launch.

**It exists because resume did.** `DSH_TUI_RESUME` has worked since v0.3 (§3.3.1) and was unusable: the ids it wants are `tui-<uuid>`, generated at boot and printed nowhere. The feature was complete and undiscoverable, which is indistinguishable from missing. Building the listing was therefore not a new capability but the other half of one already shipped.

**Rows come from `list()`, summaries from `inspect()`.** `SessionPersistence.list()` is a metadata-only read and carries no message text, so a summary costs one `inspect()` per row. That is why the table caps at ten rows and prints `… +N earlier` for the rest: the cap bounds the cost of the command, and a listing longer than a screen would be scrolled past anyway. An `inspect()` that fails leaves that row's summary blank rather than failing the command — a session whose log is unreadable is exactly one the user may want to know exists.

**The summary skips injected context.** The first `user/message` event is often a harness-injected preamble, identical across every session; summarising by it would print ten identical rows. Only events whose source is the human count, and a session with none summarises as blank.

**Ids are abbreviated to twelve characters, and `planResume` accepts a prefix.** The two are one decision: a listing that abbreviates further than resume can resolve would print ids that do not work. See §3.3.1 for the prefix rules and for why an over-wide row is allowed to overflow rather than give up a column.

**The table remains read-only; the picker activates a selected session.** Typing `/resume <id>` still resumes directly. `/resume ` and `/sessions ` open the searchable keyboard picker described below.

#### 1.5.8 `/resume`

`/resume <id>` switches the live agent to a stored session; `/resume last` takes the newest. The id is the abbreviated one `/sessions` prints, and the command does no parsing of its own — the request goes to `planResume` verbatim, so a boot and a mid-session switch can never drift into accepting different things.

**A bare `/resume` prints usage rather than acting,** unlike bare `/verbose`. There are not two states to toggle between; the argument *is* the command, and it is not guessable, so the usage line points at `/sessions`.

**What comes back is the transcript, and no count of it.** The App could cheaply report how many session events were replayed, but that number is not the number of rows on screen, and a figure that disagrees with what the user is looking at is worse than no figure. The restored transcript is its own evidence.

**The transcript is seeded from the log, and the `session/end-seed` marker must not erase it.** A resumed session's constructor appends that marker *after* the stored history, so on this side of a seed replay it is the last event, and a reducer case that cleared the view on it wiped everything the replay had just built — the model still answered as if the history were there, while the screen showed only the `/resume` line and a 0/0 token count. The reducer now treats it as bookkeeping, and `isRenderable` filters it out.

**`/history` owns the screen, not the context.** `show` (the default) draws the stored history; `hide` starts the transcript at this process's live work. The model reads the whole log either way, so the preference cannot lose anything to the conversation — it decides only what occupies the terminal. It re-seeds immediately, keeps the rows the TUI itself appended (the `/resume` line among them), and persists to `~/.dsh/tui.json` so the next resume — including a `DSH_TUI_RESUME` boot, which shows a notice instead of a transcript — obeys it too.

**Every refusal leaves the user where they were.** A request that resolves to nothing does not start a fresh session the way a boot does; a target equal to the current session says so; a load failure says the session is intact. See §3.3.1 for the mechanics and for why the running-turn check is depth rather than the main guard.

#### 1.5.9 The `/skill` picker

Skills are the most numerous, most accidental layer of the `/` surface — a bundle drops a directory of them in — so they no longer share the `/` palette with the twenty built-ins and the plugin registry. They get a command of their own: typing `/skill ` (with the trailing space) opens a second floating list, drawn through the same `SlashPalette` component, which contains **only** user-invocable skills. The skill glyph `◆` therefore appears in exactly one frame: this one.

| Key | Effect |
|---|---|
| `↑` / `↓` | Move the selection (clamped to the filtered list). |
| `Tab` | Replace the buffer with `/<name> ` and close the picker — arguments can follow, so the skill is not necessarily run yet. |
| `Enter` | Submit the highlighted name immediately as `/<name>`: the skill runs with no arguments. |
| `Esc` | Dismiss the list once while keeping the buffer; a second meaningful change to the token forgets the dismissal. |
| Any other key | Standard buffer editing; the token filters the list. |

The token after `/skill ` filters by case-insensitive **prefix** on the bare name, in registry order. The picker anchors to position 0 and to one token exactly: `/skillx` does not open it, a second token (a second space) closes it, and a `/skill ` on a continuation line does not open it — commands begin on line 0. The hint row reads `↑↓ navigate · Tab insert /<name> · Enter run · Esc dismiss` and the same height windowing as the `/` palette applies (§1.5.1), since this is the other subtree whose height is driven by data.

**The floating lists are mutually exclusive, in one precedence order: the `/` palette, then the skill picker, then the `/permission ` picker (§1.5.10), then the `/model ` picker (§1.5.11), then the `/mcp add ` picker (§1.12.1), then the `@` file picker.** Only one may own `↑`/`↓`/`Tab`/`Esc` at a time, and Ink offers no way to stop a keystroke (§1.6), so the exclusivity is structural: while the buffer matches a higher anchor the lower mentions are not even derived. The command pickers outrank the `@` mention for the same reason the `/` palette does — they are anchored at the first character.

**Bare `/skill` prints usage; `/skill <name> [args]` rewrites and runs.** The dispatcher turns `/skill review the auth` into `/review the auth` and hands the rewritten line to the *same* runner the unknown-name fallback uses (§1.14), so the explicit form and direct typing share one inject/followup ordering and one set of failure notes. There is one unconditional Enter exception in the `/` palette (§1.5.1): with `/skill` highlighted it completes to `/skill ` and opens this picker instead of dispatching the bare command — the picker is what the key was reaching for. `/permission` gets the same treatment only while the permission catalog advertises presets (§1.5.10). Enter on a dismissed picker submits the literal buffer, so `/skill review` after `Esc` still runs `review`.

**There is no "scanning" placeholder.** Skill rows arrive as a prop from an asynchronous catalog read (§1.14); until the first complete listing lands the picker simply shows nothing, unlike the `@` picker whose one-time directory walk names itself while in flight. The catalog is already mounted before the prompt is interactive, so a placeholder would almost always paint an empty box and vanish a frame later.

#### 1.5.10 The `/permission` picker

Typing `/permission ` (with the trailing space) opens a picker over the preset words the permission catalog advertises, the same shape and windowing as the skill picker. The resemblance is mechanical only: a skill row *is* the command, while a preset row is an **argument** to the plugin-provided `/permission` command. The row name is the bare table key (`workspace-write`), shown verbatim like every preset word (§1.18); the description is the catalog’s display name, and the preset currently in force carries a leading `✓` so the list answers "what am I on" before it answers "what can I pick".

| Key | Effect |
|---|---|
| `↑` / `↓` | Move the selection. |
| token typing | Case-insensitive prefix filter on the bare value; a second space closes the picker. |
| `Tab` | Fill the buffer with `/permission <value> ` and close the list; the line is not sent. |
| `Enter` | Submit `/permission <value>` immediately — the plugin command switches the preset, the chip follows via its knob-event subscription. |
| `Esc` | Dismiss once for this token, keeping `/permission dan` on screen; Enter then submits the literal buffer. |

The picker has **no rows without the permission service**: it is the same dark-feature contract as the StatusBar chip. That also settles the one naming collision — `/permission` is a plugin command, not a built-in. While presets are advertised, bare `/permission` + `Enter` in the `/` palette completes to `/permission ` and opens this picker (the one conditional exception in §1.5.1); without them, the bare line is dispatched to the plugin untouched, so the command's own usage answer stays reachable in an assembly that provides the command but no projection. Direct typing is never intercepted at all: `/permission read-only` submitted by hand goes through the ordinary plugin-registry path exactly as it did before this picker existed.

**`Tab` / `Shift+Tab` on an empty prompt cycle the preset**, forward and back through the advertised table, wrapping at both ends. Eligibility is positional: the branch sits below every completion branch, so an open list outranks the cycle, and so does any text in the buffer — Tab keeps its editing meaning there. The cycle submits the same `/permission <value>` line the picker's Enter sends, rather than calling the plugin out-of-band: the switch therefore keeps its audit trail (command echo plus the plugin's answer), the running-turn busy-check applies, and the chip follows through its knob-event subscription. A `currentValue` outside the advertised options (`custom`) has no position to step from; forward enters the table at its first row and backward at its last. No advertised presets means the callback is not mounted and Tab does what it always did.

#### 1.5.11 The `/model` picker

Typing `/model ` (with the trailing space) opens a picker over the **current provider's** model catalogue, fetched through `llm.listModels(provider)` — the same shape and windowing as the other command pickers, and the first whose rows need provider I/O: they arrive asynchronously, the way the skill catalog's do, and a failed refresh keeps the previous rows rather than emptying the picker. The row name is the **bare model id** (`deepseek-v4`), because a bare id is what `/model` accepts against the current provider; the description is the provider's own display name, and the model the session is on carries a leading `✓`. Crossing providers stays a typed `/model <provider>/<id>` line, which the dispatch has always taken — one round-trip answers the common case (switching model within the provider the session is already talking to).

| Key | Effect |
|---|---|
| `↑` / `↓` | Move the selection. |
| token typing | Case-insensitive prefix filter on the bare id; a second space closes the picker. |
| `Tab` | Fill the buffer with `/model <id> ` and close the list; the line is not sent. |
| `Enter` | Submit `/model <id>` immediately — the ordinary dispatch switches both the live routing ref and the persisted selection, and the StatusBar follows because the selection is state (§3.3.1). |
| `Esc` | Dismiss once for this token, keeping `/model deep` on screen. |

No `llm` service, no selection or a catalogue that has not answered means no rows, which means no picker — the same dark-feature contract as the other two. While rows exist, bare `/model` + `Enter` in the `/` palette completes to `/model ` and opens the picker; without them it dispatches the bare command, whose usage answer (current model, `/context` pointer) stays reachable. The catalogue is re-read when the provider changes and on `llm/adapters-updated`; the ✓ marking is a memo over the catalogue, so a switch re-marks without re-fetching.

### 1.6 Keyboard bindings

Ink hands every keystroke to *every* mounted `useInput` handler and offers no
`stopPropagation`. So there is no such thing as a key being "handled" here —
only a convention about which layer is allowed to act on it, enforced by
guards on both sides. This table **is** that convention: an owner acts, and
every other layer must let the key pass untouched. Two layers acting on one
keystroke is a bug, and so is a key the prompt swallows into its text path on
its way to someone else.

| Key | Owner | Action |
|---|---|---|
| printable input | Prompt | Insert at the caret |
| `Enter` | Prompt | Send (or dispatch exact slash command, or complete highlight) |
| `Backspace` | Prompt | Delete the character before the caret |
| `←` / `→` | Prompt | Move the caret one character |
| `Ctrl-A` / `Ctrl-E` | Prompt | Caret to start / end of the buffer |
| `Alt-B` / `Alt-F` | Prompt | Caret back / forward one word |
| `Ctrl-W` | Prompt | Delete the word before the caret |
| `Ctrl-K` | Prompt | Delete from the caret to the end of the buffer |
| `Ctrl-P` / `Ctrl-N` | Prompt | Walk back / forward through submitted lines |
| `Ctrl-J` | Prompt | Insert a newline |
| `\` + `Enter` | Prompt | Insert a newline (the older escape; still works) |
| `Tab` | Slash palette | Complete the highlighted command |
| `Esc` | Slash palette | Dismiss palette and clear buffer |
| `↑` / `↓` | Slash palette | Move palette selection |
| `Tab` | `/skill` picker | Insert `/<name> `, keep editing |
| `Enter` | `/skill` picker | Run the highlighted skill |
| `Esc` | `/skill` picker | Dismiss the list once, keep the buffer |
| `↑` / `↓` | `/skill` picker | Move picker selection |
| `Tab` | `/permission` picker | Fill `/permission <value> `, keep editing |
| `Enter` | `/permission` picker | Submit `/permission <value>` to the plugin command |
| `Esc` | `/permission` picker | Dismiss the list once, keep the buffer |
| `↑` / `↓` | `/permission` picker | Move picker selection |
| `Tab` | `/model` picker | Fill `/model <provider>/<id> `, keep editing |
| `Enter` | `/model` picker | Submit `/model <provider>/<id>` through the ordinary dispatch |
| `Esc` | `/model` picker | Dismiss the list once, keep the buffer |
| `↑` / `↓` | `/model` picker | Move picker selection |
| `Tab` / `Shift+Tab` | Prompt (empty buffer, nothing floating, presets advertised) | Cycle the permission preset (§1.5.10) |
| `Tab` / `Enter` | `@` file picker | Insert the highlighted path |
| `Esc` | `@` file picker | Dismiss the list, keep the buffer |
| `↑` / `↓` | `@` file picker | Move picker selection |
| `↑` / `↓` | Prompt (multi-row buffer) | Move the caret one row |
| `↑` / `↓` | MessageList (otherwise) | Scroll one row |
| `PageUp` / `PageDown` | MessageList | Scroll a page |
| `Ctrl-B` / `Ctrl-F` | MessageList | Scroll a page (no `Fn` needed) |
| `Ctrl-U` | Prompt (buffer non-empty) | Delete from the caret to the start of the buffer |
| `Ctrl-U` | MessageList (otherwise) | Scroll half a page |
| `Ctrl-D` | MessageList | Scroll half a page |
| `Home` / `End` | MessageList | Jump to the oldest row / back to the tail |
| `Ctrl-O` | MessageList | Toggle the expanded preview budget (`/verbose`) |
| `Esc` | App (nothing else claims it) | Cancel the running turn or shell; never exits |
| `Ctrl-C` | Prompt (buffer non-empty) | Clear the buffer |
| `Ctrl-C` | App (otherwise) | Cancel turn if one is running; else arm, then confirm, exit |
| `Ctrl-L` | App | Clear the screen and redraw the frame |
| `Enter` (turn running) | Prompt → `agent.steer` | Reach the model at its next step boundary |
| `Enter` (idle) | Prompt → `agent.followup` | Open a turn of its own |
| pasted text | Prompt, **before every row above** | Insert verbatim; newlines normalised to `\n` |

The table above is the `default` keymap, and it is also **insert mode** under
`/keybinds vim` — the vim layer adds a mode on top of it rather than replacing
it. See §1.19.

**Paste is not a row in that table so much as a layer above it.** The app sets
bracketed-paste mode (`?2004h`) alongside the alternate screen, so the terminal
wraps pasted bytes in `ESC [200~` … `ESC [201~`. Between those markers every
byte is text *by definition*, and the prompt decodes them before it dispatches
on any key — because inside a paste Ink has already labelled some bytes
`return`, `tab` or `backspace`, and acting on those labels means acting on
keystrokes the user never made.

This is not a refinement. A terminal in raw mode sends a pasted newline as
`\r`, the same byte `Enter` sends, and stdin splits a large paste across
chunks: a chunk boundary landing on a newline arrived as a lone `\r`, which
Ink names `return`, and the prompt **submitted half the message**. Nothing
downstream can distinguish the two — the markers are the only thing that can,
which is the entire reason the mode exists. A terminal that ignores `?2004`
still gets its stray `\r`s collapsed to `\n` (without which they reach the
screen as carriage returns and the pasted lines overprint each other), but the
split-chunk submission is unfixable there: a lone `\r` with no marker around
it is genuinely indistinguishable from `Enter`, and pretending otherwise would
break the `Enter` key to protect a paste. See `src/prompt/paste.ts`.

Four rows are decided rather than inherited, and each costs something:

- **`Ctrl-U` kills the line when there is a line, and scrolls when there is
  not.** Neither meaning could be dropped. In readline it is kill-to-start and
  that muscle memory is real; but `PageUp`/`PageDown` need `Fn` on a laptop,
  `Ctrl-B/F/U/D` are what make a long log navigable one-handed, and losing
  half-page scroll is the larger regression. The two never actually collide:
  wanting to erase a half-written line and wanting to page through history are
  different moments, and *the buffer being non-empty is exactly the signal that
  says which moment this is*. So the prompt claims the key while it holds text
  and hands it straight back when emptied — the same `onArrowClaimChange`
  negotiation the arrows use (below), through `ctrlUScrolls`. `Ctrl-D` is not
  negotiable: it is not a readline line-editing key, so there is nothing to
  arbitrate.
- **`Home`/`End` move through history, not through the buffer.** The prompt
  has `Ctrl-A`/`Ctrl-E` for its two ends, so the caret loses nothing; the log
  has no other way to reach the top of a long conversation. `End` is also the
  only way back to the tail after scrolling, which makes it the more load
  bearing of the two meanings. They are read off raw stdin rather than through
  `useInput` because Ink 5 does not decode them.
- **History is on `Ctrl-P`/`Ctrl-N`, not on `↑`/`↓`.** Every shell puts it on
  the arrows and this does not, which is a real cost in muscle memory. It is
  unavoidable: `index.ts` asks the terminal for alternate scroll mode, so a
  *wheel notch* is delivered as a cursor key. Putting history on `↑` would
  mean scrolling the wheel replaces the user's half-written message with an old
  one. The arrows are already negotiated between the caret and the log (below);
  history cannot be a third claimant on them.

  History lives in memory for the session only and holds submitted lines,
  slash commands included — re-running `/status` is a normal thing to want.
  Empty lines and a repeat of the newest entry are not recorded, and edits to
  a recalled line are not remembered per entry: keep walking and they are
  gone, as in `bash`.

- **`Ctrl-O` is free only because Ink holds the terminal in raw mode.** In
  cooked mode it is `VDISCARD` and the tty eats it before any process sees it,
  which is why almost nothing binds it and why it is available here. It sits
  with the MessageList rather than the App because the flag it flips is that
  hook's (§1.2), and because the same hook's geometry re-clamp is what keeps
  the change safe mid-scroll.

**`Ctrl-C` is ordered by what the press would destroy, most recoverable first.**
A running shell command is aborted; failing that, a running turn is cancelled;
failing that, a non-empty buffer is cleared; and only with nothing left to
interrupt does it touch the session — and then it *asks*, arming an exit that a
second `Ctrl-C` confirms and any other key cancels. The middle branch is the
point: one `Ctrl-C` used to close a session over a half-written paragraph,
because the key meant "cancel" when something was running and "quit" the rest of
the time, and the user's own typing was not counted as something. The notice
reuses the hint row already reserved below the prompt, so arming the exit moves
no rows (§1.5.5); the confirm step is the one place in the app where a keystroke
is deliberately not idempotent, which is why it is announced rather than
silent.

**`Esc` cancels a turn but can never exit.** It is the key a user reaches for
when they want the model to *stop*, and until now it did nothing at the App
level, so the only way to stop a turn was the key that also quits. It shares
`handleCancel` with `Ctrl-C` and stops there — it has no exit branch and no
arming step, because a key that cannot close the session does not need a
confirmation. It stands down entirely while an approval is pending: the
approval card binds `Esc` to *deny*, and denials happen mid-turn, so an
unguarded `Esc` would deny the tool and kill the whole turn on one press.

**The prompt stays live while a turn runs, and `Enter` steers it.** The box
used to go inert for the whole turn — `active` was literally
`state.status === 'idle' && !shell.running` — so the only thing a user could do
while watching the model go the wrong way was kill the turn and start over.
`Agent` has had the right call the entire time: `followup()` queues a message
as the sole ordinary message of *its own* turn, which means a correction sent
mid-turn is read only after the model has finished doing the thing being
corrected, while `steer()` is consumed at the next **step** boundary of the
turn already running. The submit path picks between them on `state.status`;
nothing else about submission changes.

Three consequences, each of which had to be paid for:

- **`active` and "a turn is running" are now different flags.** `active` means
  the box takes keys, and only a `!` command or a pending approval closes it.
  `busy` means something is running that `Esc`/`Ctrl-C` would stop. The spinner
  caption is how the user tells the two apart on an empty buffer — `working`
  when the box is closed, `steering` when the turn is running but the line is
  live — because on a *non-empty* buffer the placeholder is gone and the border
  is the only cue left.
- **`Ctrl-C` and `Esc` had to be re-arbitrated**, because each now has a
  claimant on both sides of a keystroke that was previously unopposed. The
  prompt's `Ctrl-C` (clear the line) stands down while `busy`: the press means
  "stop the model", and eating the line as well answers one keystroke twice.
  The App's `Esc` (cancel the turn) stands down while the prompt's palette or
  file picker is open, reported through `onEscClaimChange` — the same
  negotiation shape as the arrows and `Ctrl-U`, and newly necessary only
  because a palette can be open during a turn at all now.
- **Session-changing slash commands are refused mid-turn** rather than queued.
  Local viewing/input controls remain available: `/activity`, `/mouse`, `/notify`,
  `/queue`, `/changes`, `/search`, `/jump`, `/inspect`, `/copy`, and `/export`.
  `/clear`, `/resume`, `/model` and unclassified plugin commands still require
  an idle agent. A `!` escape keeps its own shell lifecycle.


Nothing is echoed locally on submit. A steered line reaches the log the same
way a follow-up does, as the session's own `user/message` event, so it appears
when the agent has recorded it rather than when the key was pressed — and a
line the agent discards (cancellation can drop parked steering) never appears
on screen claiming to have been sent.

**`Ctrl-L` goes through Ink's writer, not through `stdout`.** The binding is one
line, and the obvious spelling of it is wrong: `stdout.write(CLEAR_SCREEN)`
erases the screen and leaves it erased, because Ink drops any frame identical to
the one it last wrote and a redraw request asks for exactly that frame — the
terminal stays blank until the next keystroke. `useStdout().write` clears
log-update's bookkeeping, emits the payload, and re-emits the cached frame
*unconditionally*, which is the same mechanism §`resize.ts` relies on for a
settled drag. `Ctrl-L` changes no state at all — not the buffer, not the scroll
offset — because what it repairs is the terminal's pixels rather than anything
the app believes. The `Static` banner scrolls away with the rest, which is the
bargain a resize already makes; `/clear` prints a new one.

There is also one binding that is *absent* rather than assigned. **Forward
delete (the `Delete` key) is not implemented**, because Ink 5 cannot express
it: `\x7f` — what the `Backspace` key sends — and `\x1b[3~` — what `Delete`
sends — both arrive as `key.delete` with empty input, so a handler cannot tell
which key the user pressed. Implementing it means reading the escape sequence
off raw stdin, the same hatch `Home`/`End` use. That is a real cost for a key
`Ctrl-K` and `Ctrl-W` already cover between them, so it stays unbuilt until
somebody asks. A word on it is here so the next reader does not re-derive the
`key.delete` collision from scratch.

The prompt enforces its side of this by handling exactly the `Ctrl-` and
`Alt-` keys listed above and returning for the rest — never falling through to
the text path, where Ink would deliver a `Ctrl-` keystroke as its bare letter
and type it. The `Alt-` branch has to sit *below* the `Esc` handling, because
Ink sets `key.meta` for a lone `Esc` too; above it, `Esc` would be eaten by
the word motions and never reach the palette.
`tests/prompt-frame.spec.ts` pins the guard and both orderings directly.

`↑`/`↓` appear four times on purpose: Ink dispatches every keystroke to
*every* `useInput` handler and offers no way to stop one propagating, so the
two keys can only have one meaning at a time and the choice has to be made by
whoever renders both. The Prompt reports through `onArrowClaimChange` whether
it needs them (palette open, or buffer taller than one row); `App` holds that
in state and passes `arrowsScroll` to `useMessageListScroll`. `Ctrl-U` is
arbitrated the same way, on a different signal (`ctrlUScrolls`, driven by
`onFilledChange`). Nothing else is negotiable — `PageUp`/`PageDown`,
`Ctrl-B`/`Ctrl-F` and `Ctrl-D` always scroll the log, so a half-written
multi-row message can never lock the log shut.
`tests/prompt-frame.spec.ts` pins both directions of both negotiations.

The same shape carries one thing that is not a key: `onOverlayRowsChange`
reports how many rows the floating list is taking, so the App can take them out
of the banner's height budget (§1.1). The reason is the same reason the arrows
need arbitrating — two components that cannot see each other both act on one
resource, and only whoever renders both can decide. Here the resource is rows
rather than a keystroke.

### 1.7 Text conventions

- User messages are marked with `>` in the gutter and framed in a `round` blue box, and carry no label inside it. The marker and the frame already say whose line it is, and a user message has no metadata to hang off a header row — so the text sits on the marker's own row rather than under a header.
- Assistant turns keep a header row, `assistant · turn N step N`, because they *do* have metadata; the counter is meta and goes in `gray`. The body starts on the next row.
- Tool calls carry their status as a trailing glyph on the call line: `✓`, `✗`, `…`, `⊘`.
- A tool still `running` when its turn ends never reported a result, so its status is derived from the `turn/end` reason: `completed` → `✓`, `error` → `✗`, anything else (`interrupted`, `aborted`) → `⊘ cancelled`. It must **never** be reported as `✓` unconditionally — that told the user a tool they had killed with Ctrl-C had completed.
- Errors prefixed with `Error:` and rendered in `red`.
- Notes / compactions / plan toggles use the `⤷` prefix and a single-line layout. A note carrying a turn failure or a turn cancellation is *toned* (`red` / `yellow`, full brightness) rather than dim, so the two outcomes the user most needs to notice do not look like a compaction notice.
- **Runtime context** (a `user/message` event whose `source.kind` is not `user`, per dsh-session's contract) renders as `⤷ runtime context · <plugin> (<form>)` with a short dimmed preview (≤ 80 chars) of the injected payload. It takes the note marker, **not** the user's `>` — the latter would falsely attribute the agent's system context to the human at the keyboard. The reducer routes on the typed `source` field, never on text sniffing.

### 1.8 Rendering rules

Prompt wrapping, cursor movement, Backspace and Vim character operations use Unicode grapheme boundaries. Emoji sequences and combining marks remain intact; buffer offsets stay UTF-16 for string slicing. Display columns use the same `string-width` 7.x rules as Ink, with a printable-ASCII fast path for large menus. Path/banner truncation, command-menu previews and tool summaries retain whole graphemes; truncation budgets count display columns.

Ink 5.2.1's output grid and horizontal clipping otherwise split these graphemes. `scripts/ink-unicode.mjs` applies a version- and source-checked transform during bundling and Vitest; npm users receive the corrected renderer without modifying shared `node_modules`. Ink is pinned to 5.2.1. Yoga and React's reconciler remain external dependencies, preserving WASM loading and the React 18 runtime. An Ink upgrade must explicitly review this transform and pass the Unicode frame tests.

- **Width-aware.** Layout re-measures on terminal `resize`. No hard-coded widths beyond 80 chars; long output truncates with `…` (see `truncate` in [`src/render/message-layout.ts`](./../src/render/message-layout.ts), which caps a call's subject and its result summary separately).
- **No flicker.** Already-emitted messages are static; only the streaming assistant block, the running tool, and the StatusBar re-render.
- **TTY required.** The runner refuses to start without a TTY and prints a one-line error to stderr. Plain pipes are not a use case. The check is the first thing `run()` in `index.ts` does — before the loader await, so it costs nothing and no Session is created. It is ours rather than Ink's on purpose: Ink reports the same condition by throwing from inside `useInput`'s *passive effect*, and `<Static>` (which the banner uses) makes React swallow errors thrown there, turning the failure into a silent hang. See Part 1 banner rule 7.
- **Graceful shutdown.** In raw mode, Ink receives Ctrl-C as a keypress rather than `SIGINT`. While a turn is running it cancels the turn. While idle with an empty buffer the *second* press (§1.6) unmounts Ink first (restoring the terminal), then triggers the same launcher `ctx.appExit` path as `/exit`. The runner never calls `process.exit` outside `commands.ts` and `index.ts`. See [Lessons → Ctrl-C shutdown](./lessons/ctrl-c-shutdown.md) for the investigation playbook behind this ordering.

### 1.9 Markdown rendering

Assistant turns render a curated subset of GitHub-flavored markdown, from the first streamed delta onward. The parser lives in [src/render/markdown.ts](../src/render/markdown.ts) (pure, no React, no Ink) and the Ink renderer in [src/components/Markdown.tsx](../src/components/Markdown.tsx). Only the assistant block is markdown-aware; user messages, tool calls, and notes remain plain text.

| Construct | Terminal style |
|---|---|
| `#`–`###` heading | `bold`, color step: `cyan` / `magenta` / `gray` |
| `####`–`######` heading | `bold gray` |
| ` ``` fenced ``` ` | `round` border, a one-row `⏵ <lang>` label (`gray` arrow, `cyan bold` tag — the fence's own tag, never translated), body syntax-highlighted (`gray dim` until the grammar loads) |
| `` `inline` `` | `cyan dim` |
| `**bold**` | `bold` |
| `*italic*` | `italic` |
| `[label](https://...)` | `underline blue`, label replaced with the URL (no hover on terminal) |
| `-` / `*` unordered list | `▸` bullet, indented one space |
| `1.` ordered list | `1.` `2.` `3.` numeric bullet |
| `> blockquote` | `▏` left bar, `gray dim` content |
| `---` thematic break | `────────────` line |

Raw HTML (`<script>`, etc.) is stripped before the AST is built — see §3.1. Unclosed fences and stray delimiters fall back to a plain `paragraph` so the chat surface never goes blank.

**Spacing and indent normalization.** Paragraphs render with one line of vertical breathing room above and below, so model-written song lyrics and dialog don't look smushed against surrounding blocks. That row is suppressed at the document's own outer edges — a markdown document does not pad its container, because Ink does not collapse margins and the conversation has already decided how much space sits between one entry and the next. The parser pre-strips every leading space and tab at the start of each newline-continued line — the strip runs at the parse boundary (pre-`marked.lexer`) so the model's habit of hand-indenting continuation lines by 10+ spaces does not promote blank-line-separated blocks to a `╭─╮` code frame under CommonMark's 4-space rule. **The pre-strip skips the contents of a fenced code block** (`stripIndentOutsideFences`). Through v0.3 it did not, and every code block in the TUI rendered flush left: in Python that is not a cosmetic loss, because the block the user copies out of the terminal does not run, and it made the v0.4 highlighting actively misleading — coloring structure that the indentation no longer shows is worse than showing neither. A closing fence must match its opener in character and length, and an unclosed fence protects to the end of the input, which is what keeps a streaming block from flattening and then unflattening when its closer lands. Indented (4-space) blocks are deliberately still flattened: a fence is an explicit claim that the contents are code, an indent is a guess, and the guess is wrong for exactly the hand-indented verse this strip exists for. The renderer then applies a uniform **2-space hanging indent** to every soft line break in a text node — a `\n` not followed by another `\n` — so lyrics and dialog continuations read as a hanging indent rather than flush-left (the pre-strip's output) or right-shifted (the model's own 10+-space input). Blank lines (`\n\n`) are preserved end-to-end. Spaces at the very start of the text, and spaces between inline elements (`**bold**` and the next word), are preserved. The indent constant lives in [`src/render/markdown.ts`](./../src/render/markdown.ts) as `HANGING_INDENT`; the transform is `applyHangingIndent`.

**Streaming rule.** The block is parsed and drawn as markdown on each text delta of `agent/assistant-stream`, not held as raw text until `assistant/message`.

Through v0.3 it was held: the assumption was that a half-open fence or an unclosed `*` would churn the layout. The assumption was testable and it is false, and `tests/markdown.spec.ts` now pins the three cases that matter. An unclosed ```` ``` ```` fence lexes to the *identical* AST as the closed one, so the code frame is drawn from the opener and nothing moves when the closer lands. An unterminated `**bo` stays literal text and becomes bold in place, at the same row count. A list grows an item at a time rather than re-forming. What holding the text actually guaranteed was the one reflow the rule was written to prevent — the whole answer re-laid-out at the moment the reader reached it. `tests/streaming-markdown.spec.ts` asserts the frame is unchanged across finalization, header row aside.

Two things do move mid-stream, and both are fine: a blank separator row appears each time a block closes, and a bare `#` draws an empty heading row until its text arrives. They appear at the tail of a `column-reverse` viewport whose newest row is pinned to the bottom edge, which is what the layout is built out of. This is not the timer-driven churn of [docs/lessons/prompt-scroll-snaps.md](./lessons/prompt-scroll-snaps.md): the re-render is caused by a delta arriving, and a delta already re-rendered the block before this change.

**Parse cost.** `Markdown` memoizes the AST on its source, and `MessageList`'s per-entry dispatch is `React.memo`'d on the entry object. Both matter here rather than in general: every mounted entry re-renders on every delta, so without them a finished turn from earlier in the session is re-lexed a few thousand times over the course of the next answer. A single parse is ~0.4ms for a 20KB document; a mounted window of them per delta is not affordable when the frame's job is to keep up with a token stream.

**Syntax highlighting.** Fenced blocks are tokenized by [Shiki](https://shiki.style) through [src/render/highlight.ts](../src/render/highlight.ts) (pure, plus the one async loader) and [src/hooks/useCodeHighlight.ts](../src/hooks/useCodeHighlight.ts). The renderer draws **one `<Text>` row per source line** rather than one `<Text>` holding the newlines, because a highlighted line is several differently-colored spans and they need something to nest in. The row count is identical either way, which is the load-bearing property: a block renders plain until its grammar arrives and colored after, and that switch must not move rows under the reader. `tests/highlight-frame.spec.ts` pins it by comparing two live apps — a `text` fence and a `ts` fence — rather than two frames of one app, which would make the assertion depend on Shiki's load timing.

*Plain fallback.* A block with no language, or one Shiki cannot resolve, renders exactly as it did in v0.3 — `gray dim`, no colors, no error. Languages that mean "not code" (`text`, `txt`, `plaintext`, `console`, `output`, `log`) are short-circuited before the loader: they would load successfully and cost a grammar load plus a tokenize pass to produce the rendering we already have. There is deliberately no alias table in this repo; Shiki already resolves the short forms models write, and a second table here would be a copy that goes stale against the one that decides.

*Async load-in.* Shiki is `import`ed on first use, not at boot: the import alone is ~33ms and `createHighlighter` another ~29ms, which is startup budget spent on a session that may never show a code block. The hook holds `undefined` until the grammar resolves — for "no language named", "no such grammar", and "still loading" alike, because the renderer cannot act on the distinction — and the block repaints colored when it lands. Grammars and the highlighter are cached module-wide, so this is once per language per process.

*Incremental cache.* Tokenizing is charged **per line, not per block**. One line is ~0.11ms; a 200-line block is ~14.8ms, and re-tokenizing that block on every delta of the turn writing it is ~30% of a core spent redoing settled work. `createLineCache` keeps each line's tokens and the grammar state that produced it, compares the incoming lines against the ones it holds, and re-tokenizes only from the first difference. This is sound rather than approximate: Shiki's `codeToTokens` returns a resumable `grammarState` and accepts one, and threading it line by line reproduces a whole-block highlight **byte for byte** — verified across a block comment and a multi-line template literal, the two constructs where a line's colors depend on lines above it. `tests/highlight.spec.ts` pins that equality directly, because it is the assumption the cache rests on and the failure mode if it broke would be quietly wrong colors rather than a crash. The reuse test is line equality from the top rather than a prefix hash, so an edit in the middle of a block is correct rather than stale.

*Two themes.* The Shiki theme is `github-dark` or `github-light`, chosen by the appearance the app resolved (§1.10). It is the reason the theme feature exists: a highlighting theme names truecolor hex values, so unlike the named ANSI colors in §1.3 it cannot adapt on its own, and `github-dark`'s comment gray on a white terminal is unreadable. The theme is part of the tokenizer cache's *identity* (`${theme}:${lang}`) rather than a render-time argument, because `createLineCache` caches tokens and tokens carry colors. The grammar state threaded through those caches is unaffected — it is grammar state, not theme state — so switching themes mid-session invalidates the colors without invalidating the resumability the cache rests on. A switch takes the same async path as a first load, and deliberately keeps drawing the old theme's colors until the new tokenizer arrives instead of dropping back to plain first: both readings cost the same number of rows, and only one of them flashes.

**Out of scope (today).** Tables, images, and strikethrough are tracked in v0.4.

### 1.10 Light and dark terminals

The app resolves one **appearance** — `dark` or `light` — at boot, and the whole of what it changes is the two things §1.3 identifies as unable to adapt on their own: the Shiki theme and the lighter brand tint. There is no palette swap. Everything else is a named ANSI color that the terminal already resolves against its own background.

**Resolution order.** An explicit `theme` setting (`dark` or `light`) wins outright. Under `auto` — the default — the terminal is asked, by writing the **OSC 11** query `ESC ] 11 ; ? BEL` and reading its reply; failing that, `COLORFGBG` is consulted; failing that, `dark`. The order is "what the user said, then what the terminal said, then a guess", and the fallbacks are silent: a terminal that ignores OSC 11 is the common case, not an error.

**The measurement, not an average.** A reply is parsed into three normalized channels (`rgb:RRRR/GGGG/BBBB` at any hex width, and the `#RRGGBB` form some terminals send instead), then reduced to WCAG relative luminance — `0.2126 R + 0.7152 G + 0.0722 B` over sRGB-linearized channels — and compared against `0.5`. Averaging the channels instead would be wrong in a way that shows up on real terminals: yellow and mid-gray share a channel average of 2/3, but their luminances are 0.93 and 0.40, so an average calls a yellow-tinted light background dark. `parseOsc11` and `appearanceFor` are pure and directly tested, which is most of this feature's surface.

**The query runs before Ink mounts, and that is not stylistic.** Reading the reply needs a `data` listener on stdin, which switches it to flowing mode and drains chunks out from under Ink's read loop — the same hazard §3.9 documents for scroll input. After mount, stdin belongs to Ink and a late reply would be *typed into the prompt* as garbage. So [src/index.ts](../src/index.ts) fires the query right after the TTY preconditions and awaits it just before `render()`, with the plugin-loader await, the resume plan, and agent creation in between: the terminal's round trip overlaps work that was happening anyway and costs the boot nothing measurable. Raw mode is required (an unset terminal line-buffers the reply until Enter) and is restored afterward, as is the paused state. The `PROBE_TIMEOUT_MS` (100ms) deadline is the whole safety story — a terminal that never answers costs at most that. And the probe only runs at all when the setting is `auto`: an explicit `dark` or `light` never asks, because a probe nobody reads is not merely wasted — its `data` listener, still attached if the boot outran the deadline, would compete with Ink's reader for the same bytes.

**The boot window holds the keyboard.** The probe restores stdin to the mode it found, which at boot is canonical with echo on — and everything between that and Ink's mount would otherwise run that way. Keystrokes typed at a screen that looks ready were echoed by the tty at the cursor, above the frame Ink has not drawn yet (input appearing "before the box"), and the ones typed while the probe's listener was attached were swallowed into its buffer (input that never arrives). So the runner takes stdin raw and paused for the whole boot window, right after starting the probe: raw silences the echo, and a paused stream keeps the bytes queued in the terminal until Ink mounts and reads them — the first keystrokes land in the prompt instead of on the shell or in a probe buffer. A stdin that refuses raw mode degrades to the old behaviour rather than failing the boot, and a `finally` releases the hold on every path, including the ones that never reach Ink.

**What the app holds is the appearance, not the palette.** `ThemeProvider`'s context value is `'dark' | 'light'`; `usePalette()` derives the palette from it. A context holding the palette object would hand every consumer a new identity on every root render, since `palette()` returns a fresh object. The default is `'dark'`, which is what lets a component rendered outside a provider keep drawing exactly what it drew before this existed.

**`/theme` is the escape hatch**, on the same terms as `/language`: it writes the setting, so the choice survives restart, and under `auto` it reports back what the terminal actually answered — because "auto" alone does not tell the user whether the answer they are about to see is the one they wanted, and the reason to type `/theme` is that it might not be.

Whether the light tint is *comfortable* on a real white terminal, and whether a given emulator answers OSC 11 at all, are real-TTY judgements in the sense of §7 — the automated tests pin the arithmetic, the fallbacks, and that both appearances paint byte-identical rows, but chalk reports color level 0 under vitest so no test here can assert a color escape.

### 1.11 The task list

`todo/write` is a first-class session event whose payload the protocol documents as "a short imperative line **shown in the UI**". It carries a **whole-list snapshot**, and the protocol declares latest-write-wins on replay, so the TUI keeps the list itself rather than a diff — there is no incremental state and nothing to merge.

**The list is current state wearing an event's clothes**, and that is the whole design problem. Two obvious placements are both wrong:

- *Append every write.* One near-identical copy of the list per checked box. The conversation the list describes is buried under the list.
- *Always replace the one entry.* The list is stranded wherever it first appeared, scrolling off the top while the work it describes is still running.

The rule is therefore: **replace in place while the list is still the newest entry, append a fresh one otherwise.** A burst of edits costs one row; a write that lands after the model has spoken starts a new row at the bottom, where the user is looking. The decision lives in `state.ts`, not in the component — placement is projection, not presentation.

**Why it is not a pinned panel above the prompt.** That was the alternative, and it is refused on the same grounds as the `▾ show more` affordance: the panel's height would be driven by a list whose length the model chooses, inside the one region of the frame with a fixed height budget. Overflow there does not clip — it renders as overlapping frames, which reads as a resize bug and is not one. Inside the scrollable log, an unusually long list costs scrollback and nothing else.

Every row is drawn `wrap="truncate-end"`, header included, so the entry's height is exactly `1 + tasks`. That is what lets `scroll.ts` measure it *exactly* rather than estimating: neither a long task description nor a long translation of the header can move the height that paging was computed from (§3.10).

The list is **not** truncated against `maxLines`, unlike a tool result or a shell capture. Those are output the user may want a sample of; the task list *is* the summary already, and a list whose tail is hidden cannot answer the only question it exists to answer.

### 1.12 MCP-bridged tools

`@deepseek-ai/dsh-mcp-client` registers every tool it bridges as `mcp__<serverName>__<rawName>`. It publishes no service and declares no session events, so that prefix is the only trace of MCP the TUI ever sees — a bridged call arrives on `tool/call` indistinguishable from a built-in except by the shape of its name.

The TUI therefore **parses the convention instead of querying anything**, and depends on the plugin not at all. That is what lets one build serve an assembly with no MCP and an assembly with six servers.

The split is conservative. Only the first `__` after the prefix is the server boundary — a raw name may contain `__` of its own, so `mcp__notion__page__create` is `notion` providing `page__create`. A name that starts with `mcp__` but does not complete the pattern is returned untouched: mislabelling a built-in as remote is the one error that matters, because the label's whole job is to say the arguments are leaving the machine.

| Surface | Form | Why |
| --- | --- | --- |
| Transcript | `⏺ github:create_issue(it broke)` | Two servers may each provide a `search`; the registered name is the only thing that tells them apart. `server:tool` says it in a third of the width of `mcp__server__tool`, with the part being scanned for at the end rather than behind two runs of underscores. |
| Approval card | the same label, then a `yellow` row `via the github MCP server` | Approving a bridged tool is not the same decision as approving a built-in one, and `server:tool` alone does not say so. Drawn directly under the tool name and above the arguments, so a call with many arguments cannot push it out of view — and on its own row, because sharing the heading row let Ink break the tool name mid-word on a narrow card. |

#### 1.12.1 Configuring a server from the TUI

Listing servers answers "what can the model call"; it does not answer "how do I get one". Until `/mcp add`, the answer was to quit, find the right patch file, and hand-write a plugin row — which is not a thing a user of a terminal UI discovers, and is why the bridge shipped dark in every profile.

**`/mcp add` with no payload opens a picker of preset servers.** Asking a user to find and paste a block answers "how do I get one" only for someone who already knows which server they want. For the common zero-decision cases, `mcp-catalog.ts` ships a small static list — memory, sequential thinking, docs lookup, a browser, the everything-demo — and typing `/mcp add` then Enter opens a command-anchored picker over it (§1.5), the fifth after `/skill `, `/permission ` and `/model `. Choosing a row submits `/mcp add <name>` through the *same* dispatch a paste takes, so the duplicate check, the connect-wait, and the report are identical; `findPreset` recognizes the bare name and builds the row without the snippet parser.

**A preset is only allowed where writing it unseen is safe.** The catalog carries no server that needs a credential or a path argument, and that limit is mechanical rather than cautious: the patch writer emits plain YAML scalars, and a quoted `'!!js …'` string round-trips as a literal, not as the expression tag the loader's `interpolate` evaluates. So a preset that needed a key would either write a broken row or write the key in plaintext — the exact thing `secretEnvKeys` warns about for pastes. Anything that needs a decision stays on the paste path. The catalog is static, so unlike the other three pickers it has no service whose absence darkens it; it always has rows, and a stale package name simply fails to start and shows as an absent row in `/mcp`, the honest degradation §1.12 already defines.

**`/mcp add <config>` takes the block the user already has in their clipboard.** Every MCP server documents itself with the same `mcpServers` JSON that Claude Desktop and Cursor read, so that is the input: paste it after the command and press Enter. The bare `{"name": {…}}` map someone copied out of the middle of one works too, and a Markdown code fence around either is stripped. `mcp-config.ts` translates it to a `@deepseek-ai/dsh-mcp-client` row — `command` means stdio, `url` means Streamable HTTP, inferred from the fields rather than from a `type` whose spelling varies between the clients that publish these snippets.

**There is no modal.** Bracketed paste is already decoded ahead of every key branch (§1.19), so a multi-line block lands in the prompt buffer with its newlines intact and submits once; `dispatch` takes the verb off the front and hands the rest over untokenised. A component that took over input for multi-line editing would be a first for this UI, and its height would be driven by the length of whatever was pasted — which in a fixed-height root means overlap, not scrolling (§3.9).

**The row is written to `$DSH_HOME/cordis.patch.yml`, not created through the loader.** `loader.create()` mounts a plugin immediately, but the loader's root tree is in-memory and its `write()` is a documented no-op, so a live-only insert would vanish on exit. The home patch layer is composed last over every profile *and* is registered with the launcher's HMR config watcher: writing it recomposes the tree in place, which mounts the new row without restarting the rows that did not change — including the TUI's own. That the TUI survives writing the file it is running out of is the load-bearing fact here, and it is a property of the transactional re-apply, not an accident.

This is also why the path resolution differs from `tui.json`'s: `/mcp add` honours `$DSH_HOME` because the patch layer is the harness' file, and a user who moved their harness home expects the command to follow it there.

**The file belongs to the user, so every write goes through a YAML document tree**, never `parse` + `stringify`. Their comments and their `!!js` expressions round-trip; a header comment written above the first row would otherwise be removed along with that row, so it is moved to the element taking its place, or to the document, before the removal. The round trip is faithful, not byte-exact — a flow list written `[ mcp ]` comes back `[mcp]`. A layer that does not parse, or that is not the top-level list a patch layer must be, stops the command: rewriting it would destroy whatever the user was in the middle of writing.

**Duplicates are judged by `serverName`, not by row id.** The bridge's namespace uniqueness is by name, so a row someone hand-wrote under `id: memory-engram` still owns `engram`, and adding a second row for it would start a plugin the bridge refuses. Reading the name out of the config is also what lets `/mcp remove` address a row this command did not write — the alternative is telling the user to go edit YAML, which is the thing the command exists to avoid.

**Reporting waits, with a deadline.** The write is the durable half and does not depend on the server ever answering; the useful half is the tool count, which arrives only after the watcher recomposes, the bridge dials, and the tools register. So the command subscribes to `tools/change` and waits up to `MCP_CONNECT_TIMEOUT_MS`, reading the registry once first because a fast local server can be up before the wait begins. A timeout is not a failure: the answer says the row was written and where, and `/mcp` tells the truth a moment later.

**Secrets are flagged, not refused.** The bridge resolves no credential references — its `env` is a plain string dict — so a key pasted in a snippet lands in the patch file as plaintext, and `~/.dsh/.credentials.yaml` cannot reach an MCP child process. That is a real choice a user may want to make, and not one they should make silently, so `/mcp add` names the variables it just wrote in the clear and points at `!!js process.env.NAME`. Wiring credential references into the bridge's `env` is the one part of this that needs a change on the harness side.

### 1.13 Attaching an image

Image-path parsing preserves Windows drive and UNC separators in bare, single-quoted and double-quoted paths. Unix backslash-escaped spaces and quotes remain accepted; ordinary backslashes before path characters are literal. Paths containing spaces need quoting on Windows.

An image reaches the model as an `image` content block on the user's message, carrying a durable `ImageAttachmentRef` the attachment store issued. Nothing about that path involves a terminal image protocol; Kitty, iTerm2 and sixel draw rasters in a cell grid, which is a different feature this package does not have.

**Naming one.** Paths are detected in the submitted line, at submit time. Dragging a file into a terminal already produces a quoted or backslash-escaped path at the caret, so the gesture users have is the one that works; a `/attach` command would make them type the path they just dragged. Overloading `@` mentions was rejected for a narrower reason: the completion list is a filesystem picker whose write-back is `path + ' '`, and both halves would need a mode.

Detection is deliberately generous and the check that follows is strict. A token counts as a candidate on its extension alone, and then has to resolve to a readable file — which is what lets `here's the failing screen: ./shot.png` attach while `the logo.png needs redoing` does not. A candidate that resolves to nothing is passed over **in silence**: a warning row there would sit under every sentence that happens to name a file. Requiring the path to be the whole line was also considered and rejected, because it breaks the most likely real usage.

**Refusing one.** Every refusal attaches less and sends the text anyway, with the unattached path left in the sentence. Losing a typed line to a bad attachment is the worst outcome available here, and it is the one this package makes impossible.

| Case | Behaviour |
| --- | --- |
| Path resolves to nothing | Silent. Not an attachment, and not a row. |
| File is there but unreadable | A `warn` note naming the file. |
| Over `imageLimits.maxImageBytes` | A `warn` note naming the limit; the others still go. |
| Over `maxImagesPerMessage` / `maxMessageImageBytes` | A `warn` note counting what was left out. Only files that turned out to be real are counted, so a sentence naming a dozen nonexistent images cannot report an overflow. |
| Store rejects the bytes | Its own message, unlocalized — a `.png` holding JPEG bytes lands here, and "decoded image/jpeg" is more use than a translation of it. |
| No attachment service mounted | A `warn` note. A misconfigured bundle, not a user error. |
| Route declares no `image` modality | A `warn` note naming the model. |

**Capability.** `LlmModelInfo.inputModalities` documents absent as *unknown* and an explicit omission as *negative capability*, and the TUI honours the distinction: an omission refuses, an absent list attaches. Refusing on unknown would break nearly every provider, since most disclose no modalities at all. A listing call that *fails* is also treated as unknown — a provider hiccup must not cost the user an image. The probe runs only when a candidate was found, so an ordinary message never triggers a provider round-trip.

**Drawing one.** One chip row per image, inside the user's frame and above the text:

```
> ╭──────────────────────────────────────╮
  │ ⧉ shot.png · 1440×900 · 284 KB       │
  │ what is wrong here                   │
  ╰──────────────────────────────────────╯
```

Above rather than below, because a long message would push the chip off the top of a scrolled view and the chip's whole job is to confirm the right file went with the words. Each is `truncate-end`, so a chip costs exactly one row whatever the filename — which is what lets `estimateEntryRows` count them instead of measuring. A message that is only images draws no text row at all.

The chip is read off `message.content`, not tracked beside it, so a resumed transcript draws its attachments with no extra state.

Byte sizes use decimal units (`284 KB`, not `278 KiB`): the number is there to be checked against a file manager, and every file manager the user could check it against says `KB` for 1000.

**Implemented.** Ctrl-V reads an image through a fixed native helper (macOS AppKit via JXA, Windows PowerShell/WinForms, Linux wl-paste or xclip), without querying stdin or invoking a shell. A terminal-forwarded Meta-V uses the same path, and a completed empty bracketed paste is treated as the image signal used by Terminal.app's Control-Command-V (plain Command-V remains owned by Terminal.app). PNG bytes are bounded to 16 MiB and privately cached in `DSH_HOME/tui-clipboard`, content-addressed and deduplicated, with a 64-file / 256 MiB cap. Imported images are independent draft attachments: the input body contains no cache path, while the tray shows a compact row and submission reattaches the real file. Import is one undoable edit; input is held during the bounded read so Enter cannot send a partial import. Session unmount discards late results. Cache files survive tray removal because drafts and undo can still reference them. Missing helpers and empty/error clipboard reads preserve input and report bilingual messages. Normal terminal text paste remains unchanged. The helper reads the clipboard of the host running dsh; it is not a local-client image transport across SSH.

Historical design note: `/copy`'s module explains why the terminal's clipboard cannot be *read* mid-session (OSC 52's reply needs a stdin listener while Ink owns the read loop); that argument does not cover a subprocess like `pngpaste`, but a per-platform external binary is its own decision rather than one that rides along.

### 1.14 Invoking a skill

`ctx.skills` (`@deepseek-ai/dsh-skill`) is a layered registry of skill providers; `dsh-base` mounts it along with the filesystem provider and the model-facing `skill` tool. The model half therefore already worked before this package did anything — the model calls `skill` and the TUI draws an ordinary tool call. What was missing was the **human** half, which the registry names but does not implement: every summary carries `invocation.userInvocable`, and nothing was reading it.

A user-invocable skill is reached in two ways: chosen from the dedicated `/skill ` picker (§1.5.9), or typed directly as `/<name> [args]`. Skills are deliberately not rows of the `/` palette — a bundle can ship dozens of them, and the palette exists to keep the fixed command surface legible. Inside the picker a skill is the one row that **starts a turn** — every `/` command changes view state or calls a plugin handler that returns text — so it is marked with `◆` ahead of its description, and the marker sits in the description rather than the name because the name is what Tab writes back into the buffer.

**Precedence is built-ins, then `ctx.commands`, then skills.** Built-ins already win against the registry, for the stated reason that advertising behaviour which cannot run is worse than omitting the row. Skills lose to both for an additional one: a skill is the only layer a user creates by dropping a file into a directory, so it is the layer that must not shadow anything by accident. When skills left the `/` palette that rule moved rather than disappearing: the picker's row builder is handed every name both higher layers claim and drops its collisions — a skill called `clear` is unlisted in `/skill ` for the same reason it would never have run from `/`.

**An invocation is two messages, and the split is not ours to choose.** `SkillInvocationSource` is a durable `MessageSourceMap` variant, documented as: the user's own words ride a plain user message, and the rendered skill body follows as injected `instructions`-form context carrying that source. So:

| Message | Channel | Content |
| --- | --- | --- |
| the skill body | `agent.inject()` | `renderSkillContent(skill)`, verbatim |
| the user's words | `agent.followup()` | the prose after the name, or the typed line when there is none |

The body goes first. That ordering is mechanical rather than stylistic: `inject` queues context *without waking the driver*, and a pre-step that has already claimed its batch will miss a late arrival — so the body has to be pending before anything starts the turn.

The body is `renderSkillContent`'s output and not our own wrapper, so the model sees one `<skill_content>` shape whether the skill arrived by tool call or by slash command. The user's words stay outside that wrapper, so a skill's prose and the user's cannot be read as each other.

**The transcript labels the row from metadata.** A skill injection projects to a `runtime-context` entry carrying `skill`, drawn as `⤷ skill review` with no preview — reading `source.name` is exactly what the source variant exists for, and previewing the payload would show the user `<skill_content>` markup they never wrote. A plugin injection still draws its producer and form as before.

**Unknown is one outcome with four causes**: no registry mounted, a name outside the kebab-case grammar, a name no provider offers, and a name whose skill is model-only. They collapse because they produce one user-visible fact — nothing by that name is yours to run — and separating them would tell a user that a skill exists but is not theirs, which leaks the catalog the provider chose not to expose. A skill that *is* listed but whose body will not load is distinct (`The review skill could not be loaded`), because the user did name something real and can go look at it.

**Matching a submitted line is exact**: no prefix, no case folding. The picker is where a partial name gets completed; once a line is submitted, running something the user did not name is worse than saying the name is unknown. The catalog is re-read on invocation rather than reusing the picker's copy — a skill is a file another process may have just rewritten, and `cd` moves which project roots are in view.

**An incomplete catalog is dropped, not applied.** `snapshot()` reports `complete: false` while a provider is still starting up; the picker keeps its last good rows rather than flickering entries out of existence, and `skills/change` brings it back for another look.

**Not done.** No transcript listing. `/skill ` opens an interactive picker; a command that printed the same rows into the conversation would be a second surface to keep in sync with the first, and rows printed once at invocation time cannot track a changing catalog.

### 1.15 Hook runs

`@deepseek-ai/dsh-hook-protocol` records two events per hook run — `hook/invoked` and `hook/result` — and the TUI draws them as one row. **It takes no dependency to do it.** `dsh-base` mounts no bridge and does not depend on one, so a hard peer would make every install warn about a package most assemblies will never have, for a feature that draws nothing until a user inserts `hooks-claude-code` or `hooks-codex`. `src/core/types.ts` declares the two payloads locally instead, the way it already does for `compaction/*` and `plan/mode` — neither of whose packages is a dependency either. That is the same one-build-serves-both property §1.12 buys for MCP by parsing tool names.

The declarations are copies and can drift, which is the honest cost. They are verbatim from `hook-protocol`'s own `types.d.ts` at `0.2.1-rc.5`, the tested line, so nothing here is a guess about a shape; and a drift surfaces as a field the renderer reads and no emitter sets, i.e. `undefined`, which every branch already handles.

**The pair is correlated by `handlerId`, not by recency.** Parallel tool calls settle by tool call ID; hook executions settle by handler ID. A result naming no open run is dropped rather than opening one, unlike `compaction/end`: a compaction is long enough that a resumed session can join it midway and its ending is worth showing alone, while a hook run is over in milliseconds and "a hook you never saw start has finished" describes nothing anyone can act on.

**A run still open at `turn/end` is `cancelled`, whatever the turn's reason.** An open *tool* inherits that reason — a completed turn leaves its tools `ok` (§1.4). A hook must not borrow the rule. The protocol documents the pair as turn-enclosed, so a missing result does not mean the work quietly finished; it means the pair broke. Inheriting `ok` would print `pass`, which is a verdict, for a run whose verdict was never recorded.

**Two weights, and the split is the whole feature.** The events are documented log-only: they carry no `surfaceOp`, so nothing about them asks to be drawn, and most of them are audit records of a hook that changed nothing.

| Decision | Drawn |
| --- | --- |
| `pass`, `allow`, `approve` | dim gray, the weight of a compaction notice |
| `deny`, `block`, `ask`, `stop` | `yellow` |
| anything else | `yellow` |

Yellow and **not red**, because red on this surface means a failure and a hook that blocked a tool call did not fail — it worked, and this row is the only place the user can learn why the call did not run. The last line of that table is the one that had to be decided rather than observed: the emitter types `decision` as a bare `string` because a bridge may extend the vocabulary, so an unrecognized value is a real decision this build has no word for, and defaulting it to quiet would hide exactly the case the row exists for.

**No test can see the split, so a human has to.** chalk's color level is 0 under vitest, so not one frame the suite renders carries an SGR byte and the two weights are byte-identical to it. `hookTone` is pinned as a pure function instead, and `pnpm tty-check` prints a quiet, a blocking and an unrecognized row in the codes Ink resolves those colors to — the tone of each comes from the shipped `hookTone`, so what the human is asked to judge is the real thing (§3.4).

The row reads `⤷ PreToolUse hook · deny · claude-code · 42ms`, with the point and the decision left untranslated for the reason a plugin's name is (§1.4): they are what the user's own hook configuration says, and translating them would leave them unable to match the row against the file they wrote. The dialect rides alongside the way a plugin's name rides beside `runtime context` — with two bridges mounted, two hooks at one point are otherwise indistinguishable. `stderrSummary` follows on its own rows when the hook printed anything; the emitter has already capped it at the bridge's `stderrSummaryMaxChars`, so this surface adds no second cap to keep in sync with `estimateEntryRows`.

**Not done.** No aggregate. A `PreToolUse` hook that matches everything draws one dim row per tool call, and collapsing a run of them is a real idea — but it needs a rule for which of the collapsed rows survives a `deny`, and inventing that before anyone has run the feature would be guessing.

### 1.16 Code Mode sub-calls

With `DSH_TOOLS_MODE=ptc`, the model stops calling tools one at a time and writes a program instead; `run_code` executes it in a worker and bridges each tool the program calls back through the session as a `tool/ptc-dispatch-start` / `tool/ptc-dispatch` pair. **Both are log-only** — `deriveMessages()` drops them, so a sub-call never re-enters model context — which makes the transcript the only place they can ever be seen. Until rc.7 the projection ignored them, and a program that read four files and edited one drew as one opaque row: `run_code(…) ✓`.

Unlike hooks and MCP, this is not a capability that arrives when a user inserts something. **The rc.5 base mounts `ptc-runtime`**, so every assembly the TUI ships in can emit these events, and the blind spot was the TUI's own.

The `@deepseek-ai/dsh-tools/types` declaration supplies both PTC payloads. The reducer uses their root tool call ID and sub-call ID to draw the result under the correct call.

**A sub-call is not a `UiEntry`. It hangs inside the parent tool entry, paired by `subCallId`.** Two things forced that, and both are structural rather than aesthetic:

- Every entry carries `marginTop={1}`, so ten dispatches as ten entries would spend ten blank rows saying nothing — in the one region whose height budget §1.1 fixes.
- A tool result settles its tool call by ID. PTC sub-calls stay nested under the root tool call and settle independently by sub-call ID.

**One row per sub-call, and a second only for a failure.** A settlement carries the same `content` + `isError` a native result does — `dsh-tools` says so explicitly, "so UIs render a sub-call through the exact code path that renders a native call" — so the 8-line preview of §1.2 was available here and is still wrong: a program that read six files would push its own parent, and the conversation around it, off the screen to repeat six times what `run_code` already said once. The row names the tool and its subject, which is the question a reader of a `run_code` entry has ("what did the program touch"). A one-line output that fits rides on the row through the same `inlineResultText` a native call uses. The exception is a failed sub-call, which gets one truncated `⎿` row of its first output line, because that is the row explaining why the program's own result looks wrong and the text is nowhere else on screen.

Both rows are drawn truncated, so `subCallRows` is exact rather than estimated and neither the terminal width nor the interface language can turn one row into two — the agreement rule 12 and §3.10 are about. The count lives in `message-layout.ts` and both `scroll.ts` and `MessageList.tsx` read it, rather than each deciding when the failure row exists.

**Pairing, and the two ends that do not pair.** The parent is found by `parentCallId`, not by recency: a program may dispatch into another `run_code`, so the newest running entry is not reliably the right one. A dispatch whose parent is not projected is **dropped** — a bare `Read(…)` row with no program above it reads as a call the model made directly, which is the one thing it is not. A *settlement* with no open row is **appended whole**, which is the opposite choice and rests on the same reasoning §1.15 uses to drop an orphan `hook/result`: the emitter appends a start only when the scheduler enters the tool body, so a projection that joined mid-program has a settlement carrying the tool's name, its arguments and its whole outcome — everything the row needs. An orphan hook result carries a verdict and nothing to attach it to.

**A sub-call still open at `turn/end` inherits the parent's fate**, where a hook run is unconditionally `cancelled`. The difference is what the emitter promises: the bridge drains in-flight dispatches before `run_code` returns, so a sub-call open at the boundary means the program was cut off mid-flight and the turn's own reason is the honest account of why.

### 1.17 Workflow runs

A workflow tool fans one turn out into several child agents. `@deepseek-ai/dsh-tool-workflow` records that fan-out into **its calling parent Session** as four events — `tool-workflow/run-start`, `agent-start`, `agent-end`, `run-end` — and they are the entire visible surface of it. The children's own work happens in child Sessions this transcript is not reading.

**Where the "sub-agent visualization" roadmap item actually lives, and why it was never found.** The item was written against `@deepseek-ai/dsh-subagent`, and that package emits exactly one session event: `subagent/descriptor`, appended by the establishing provider *inside the child's initial turn*. It is durable identity for enumeration and cold resume, and it is in the **child's** log. No amount of reading the parent session will find a delegation there — a parent that spawns a subagent sees the tool call it made and nothing else, which the transcript already draws. Looking for the feature under its name found the one package that could not provide it. The renderable stream was next door.

**A run is one entry with member rows nested inside it**, for §1.16's reasons — a fan-out of thirty as thirty entries spends thirty blank `marginTop` rows separating rows that are one thing. But a member cannot nest the way a sub-call does. The four events carry a `runId` and **no `callId`**, so there is no sound way to attach a run to the `Workflow` tool call that started it; pairing by recency would weld the run to whatever tool happened to be open. The run is therefore a top-level entry of its own, and `runId` is what identifies it.

**Pairing is by id at both levels, never by recency or position.** A bundle may run two workflows concurrently — that is what a `runId` is for — and a workflow can be called twice with the same declared `name`, so the name identifies nothing. Inside a run, `agent-end` finds its member by the emitter's `seq`, not by array index: a member whose `agent-start` was missed (a session resumed mid-run) would shift every later index by one and land the outcome on someone else's row. An event naming a run that was never opened is dropped rather than opening one, which is `hook/result`'s rule (§1.15) — only `run-start` carries the workflow's name, so there is nothing honest to draw a header with. Openness is part of the match, so a stray member cannot reopen a closed run.

**Row budget: one header, one row per member, one closing row once the run closes.** One row per member however much that agent did, for the reason a sub-call gets one row: thirty agents that each earned an output preview would bury the conversation that started them, and the child's transcript is a whole session that is not this session's to draw. Every row is drawn `truncate-end`, so `workflowRows` is exact and neither width nor interface language can turn one row into two.

**No new glyphs.** The header takes `⏺`, members take `↳`, the close takes `⎿` — the three the transcript already uses for "the assistant did a thing", "this belongs to the row above", and "here is how it came out". Minting a glyph for this would mean choosing a character whose width is ambiguous in half the world's terminals (the failure mode `docs/lessons/` records) to say what three proven characters already say.

**Outcomes are printed in the emitter's own word, and tone follows `hookTone`.** `WorkflowAgentOutcome` is `'completed' | 'failed' | 'cancelled'` today and the emitter may grow it, so the TUI widens it to `string`, displays it, and never switches on it. Only `completed` is quiet; **everything else, including a word this build has never heard of, is yellow** — for §1.15's reason, that an unrecognised value is a real outcome with no name here, and defaulting it to quiet hides the only case where the transcript is the sole record. Red is not used: a cancelled agent did not fail.

**A member with no outcome says which kind of no.** Still working, or left behind when its run closed, are different facts. The second one keeps its absent `outcome` rather than inheriting the run's `stopReason` — that field describes the *run*, and copying it down would have this build claim the emitter reported something it never sent. **A run still open at `turn/end` is `cancelled` with no stop word at all**, the hook rule again rather than the tool rule: `run-end` fires once the run's live resources quiesce, so its absence at the turn boundary means the record broke, not that the fan-out quietly succeeded.

The base mounts `@deepseek-ai/dsh-tool-workflow`; its public event declarations supply all four payloads, including the branded run ID. Runs become visible when a workflow tool emits those events.

### 1.18 The approval audit trail

`approval/asked`, `approval/decided` and `approval/policy` are **log-only**: `deriveMessages()` skips them, so the model never sees them, and the live card (§3.2.1) is gone the instant a key settles it. The transcript is therefore not one of several places a decision is recorded — it is the only one. A build that drew the card and not the rows would let a user answer a question, resume the session an hour later, and find no trace that they were ever asked.

**Two surfaces, one moment, and the duplication is the point.** `ApprovalPrompt` answers a Cordis waterfall that never touches the log; these rows are the log's own account. They are not alternatives to each other and neither can be dropped in favour of the other: the card cannot survive the turn, and the rows cannot be answered.

**Pairing is by `id`, never by recency.** The service issues one id per `request()` call and documents that several can be in flight, so closing "the newest open row" would file one tool's answer under another tool's name — `openHookRun`'s rule (§1.15) for the same reason it holds there. A `decided` with no open row is **dropped** rather than opening one: exactly one decision per ask is documented, so an unmatched one means the pair broke, and a row reading "a question you never saw was answered" names nothing a user can act on. Openness is part of the match, so a second decision cannot reopen a settled question.

**A question still open at `turn/end` is `cancelled`, with no outcome.** Not `outcome: 'cancelled'` — the service has a real `cancelled` decision, and fabricating one here would make a broken record indistinguishable from a question the service actually answered that way. The row says "no decision" instead, which is the true statement.

**Tone follows `hookTone`, for the fourth time.** `'allowed-once'` is the only grant the vocabulary defines and it is the only quiet outcome. `rejected`, `cancelled`, `unavailable` and **any word this build has never heard of** are notable/yellow. `unavailable` earns that weight on its own merits: it is the fail-closed default the service returns when no answerer was registered at all, which is a configuration fact the user needs, not a decision they made. Red is not used — a rejected call did not fail, it was refused, and that is the gate working.

**A policy row is never yellow, including for `never`.** A stricter policy is not a warning; it is the setting the user or a delegation chose. The row exists so that a resumed session can account for behaviour — a run of tool calls silently refused — that would otherwise look arbitrary. `source: 'delegation'` is marked, because "you set this" and "something set this for you" are different facts about the same policy.

**A policy row is a *switch*, and the log's first policy event is not one.** This shipped wrong and the failure was not in this section's own surface. `@deepseek-ai/dsh-permission-presets` seeds the knobs while constructing any session that carries none, so in every assembly that mounts it — which is every assembly this package ships in — the boot log already holds an `approval/policy` before the user has typed. Drawn as a row, that seed put entry number one on screen at boot, and the banner draws only while `state.entries` is empty (§1.1): the splash was gone from every launch, replaced by the StatusBar, over a row that said `approval policy · ask` and told the user nothing the preset chip was not already showing.

So `onApprovalPolicy` keeps the policy in `UiState.approvalPolicy` and appends a row only when the event moves it. The discriminator has to be position, because for a runtime switch the payload has none: `dsh-user-approval` declares `source?: 'delegation'` and nothing else, so a construction seed and a `/approval` switch are byte-identical. Delegation is the one case the payload does mark and it draws wherever it lands, changed value or not. The cost is that a resumed session's first *stored* policy event is silent too — the right way to be wrong, since that is the value the session opened under rather than a change of it, and every switch after it still draws.

The reason no test saw this is worth keeping: `seedSession` in `tests/fake-tty.ts` built sessions with an empty log, so the fixture disagreed with every real assembly about what a session looks like at boot. It now writes the three knob events first, which is what makes the banner assertions in `banner-frame.spec.ts` claims about a real launch.

**Row budget: one row, plus the asker's reason when it gave one.** The header is drawn `truncate-end` and only the reason is charged by wrapping, exactly as a hook's stderr is (§1.15), so `approvalRows` matches what `MessageList` draws at every width. A policy row is unconditionally one row.

#### `/approval`

`/approval` with no argument prints the session's override, or says the deployment default applies; `/approval ask` and `/approval never` switch it. The command validates the word before it reaches the service, so a typo'd `/approval nver` is refused rather than silently doing nothing that the user would read as a switch.

The policy list is written as `['ask', 'never'] as const satisfies readonly ApprovalPolicy[]` rather than by importing the runtime `APPROVAL_POLICIES`. That keeps the dependency type-only — the command still works in an assembly that never loaded the package, where it reports that there is no approval service — while making a third policy added upstream a **build error here** instead of a value the palette quietly cannot offer.

#### Permission presets

The approval policy is one knob; the sandbox mode (`read-only` / `workspace-write` / `danger-full-access`) is the other, and nobody should have to set them by hand in the one combination that is dangerous. `@deepseek-ai/dsh-permission-presets` bundles the two into named presets and ships the plugin command **`/permission <preset>`**, recording `permission/preset` alongside the `sandbox/mode` and `approval/policy` knob events. The dsh-base table is `read-only` (read-only + ask), `workspace-write` (workspace-write + ask, the default) and `danger-full-access` (danger-full-access + never — with the sandbox open the prompts have nothing left to gate, which is why "auto-approve" is not a third approval policy).

The TUI reads the current session selection from `permissionPresets.current(session)` and the available options from `permissionPresets.catalog()`. Session knob events refresh the selection; `permission-presets/catalog-changed` refreshes available options. Two surfaces show it:

- the **`/permission ` picker** (§1.5.10): typing the command name and a space floats the advertised presets, with the current one ticked, and `Enter` submits `/permission <value>` to the plugin command — choosing a mode without memorising its word;
- the **StatusBar chip** on the run-state row (§1.1), which re-reads on any of the three knob events for *this* session — its own `session/event` subscription, because the chip is chrome, not reducer state, and two of those events are not renderable log entries; and
- a **`permissions: <word>` line in `/status`**, absent in assemblies without the permission service, where the command stays two lines.

Preset words are deployment-configured table keys, so they are shown **verbatim, never translated**, exactly like plugin command names. `danger-full-access` is the one key that earns treatment: bold red on the chip. It is a chosen setting, not an error — but it is the one setting that removes both gates at once, and a glance at the chrome must be able to settle whether this shell has them. `DSH_PERMISSION_MODE=danger-full-access` in the environment boots straight into it, which is also why the warning cannot depend on having watched a `/permission` switch happen this session.

---

### 1.19 Vim keybinds

`/keybinds vim` puts a modal keymap over the prompt editor. The whole design is one sentence: **insert mode *is* §1.6's table, unchanged.** Turning the setting on subtracts nothing — the `/` palette, the `/skill` picker, the `@` picker, history recall, bracketed paste, `Ctrl-A/E/W/U/K`, mouse reports and the OSC tails all keep working, because every picker's key branches sit physically above the vim gate and `applyVim` declines every key while the mode is `insert` anyway, so the existing handlers run exactly as they did.

**The keymap is a pure function, in `src/prompt/vim.ts`.** `applyVim(state, key, text, cursor) → VimResult` has no I/O, no React and no knowledge of Ink, for the same reason `state.ts` doesn't: a keymap is a decision table, and a decision table you can call in a `describe` block is one you can actually pin down. `Prompt.tsx` is the only adapter, and it does three things with the result — set the mode, set the text, move the caret.

**The caret is a bar, not a block, and that changes the motions.** This prompt draws `▌` *between* two characters, so a caret at offset *n* sits before `text[n]`. `$`, `e` and the landing spot of a `dw` therefore all name the position *after* a character, and `Esc` does **not** step the caret left — that is a block-caret behaviour, and copying it here would move the caret away from the character the user was looking at.

**What is implemented, and what deliberately is not.** Motions: `h j k l 0 ^ $ w b e gg G`. Entering insert: `i a I A o O`. Edits: `x D C dd cc` and `d`/`c` with any motion, with `p`/`P` pasting the last deletion. Words are whitespace-delimited, not vim's `iskeyword`, so `~/.dsh/.env` is one word — in a prompt where most text is paths and flags, splitting on punctuation would make `w` useless. **No counts** (`3w`) and **no visual mode**. Undo/redo belongs to the shared editor history: normal-mode `u` or Ctrl-Z undoes, Ctrl-R/Ctrl-Y redoes, and readline deletions participate in that same history.

**An unknown key in normal mode is swallowed, never typed.** `dq` abandons the operator; `q` alone does nothing. The alternative — falling through to the text path — means a mistyped normal-mode key silently appends a letter to a prompt the user believes they are navigating, and they find out when they press Enter.

**Esc is contested seven ways, and turn-cancel has to stay reachable.** The order is: the `/` palette, the `/skill` picker, the `/permission` picker, the `/model` picker, the `/mcp add` picker, or the `@` picker wins it first (in the precedence of §1.5.9–§1.5.11 and §1.12.1, only one can be open); then insert mode with a non-empty buffer takes it and switches to normal; then normal mode **declines** it, so the App's turn-cancel (§1.6) still fires. A normal-mode Esc with a pending operator clears the operator and *then* declines the next one. That is the only ordering in which a user in vim mode can still stop a running turn.

**The mode indicator costs zero rows and zero columns.** The prompt marker changes from `> ` to `N `, and it and the caret turn yellow. Not a `NORMAL` badge under the box: the root is a fixed-height frame and Yoga *overlaps* an overflowing subtree instead of scrolling it (§1.8), so a row that appears when a mode changes is a row that lands on top of the transcript. A width change would be as bad in the other direction — it re-folds every wrapped row in the buffer, which is a caret jump on a keystroke that was supposed to be free.

**The preference persists, and defaults to off.** `keybinds` joins `language`, `theme` and `history` in `~/.dsh/tui.json` through the same total-read/merged-write path (§1.5). Bare `/keybinds` **reads without writing** — unlike `/history`, which toggles. Two states again, but these two change what every subsequent keystroke *means*, and a user who typed `/keybinds` to check which one is on must not be switched by the asking.

### 1.20 Provider routes

`/provider` answers "which model endpoints can this session actually reach", which is a different question from `/model`'s "which model am I on": the routes are the assembly's, not the conversation's. It reads `ctx.llm.listProviders()` fresh on every call — the adapter registry is the only authority, the same stance §1.12 takes for MCP — and ticks the route the session's selection names.

**The command is read-only, and that is a rule-4 decision, not a scope cut.** Configuring a provider means a base URL *and a credential*. The approval seam gates what the model does, not what the human configures, but a key typed into the prompt buffer would land in the session log, in scrollback, and possibly in a `/copy` — a credential must never pass through a chat line. So the write path stays in files the user owns: the llm adapter plugin's config (`baseURL`, `apiKeyEnv`) in a patch layer, and the key itself in `~/.dsh/.env`. `/provider`'s answer says exactly that, and `/model <provider>/<id>` — which the dispatch has always taken, and which the `/model ` picker now offers across every mounted route (§1.5.11) — is the switch.

**A route the assembly does not register is not listed.** Unlike the MCP surface, where a configured-but-unanswered server has a row in the patch file to point at, a provider with no adapter mounted has nothing to report; the empty answer names the package to mount rather than enumerating a directory of things that cannot be used. Whether a second adapter ever ships is the harness' decision — this package's half is that the moment one mounts, the picker and this command see it without a change here.

---


### Task disclosure and terminal input implementation

The reducer retains `TaskRun` start/end timestamps and entry bounds from
`turn/start` and `turn/end`. It never reads a clock. Clearing the local view
also clears its local bounds. `activityView` produces two-row activity entries
without mutating canonical events. Completed tasks collapse intermediate
activity, retaining user inputs, final answers, command output and unresolved
failures. `/activity <turn>|all|none` controls disclosure independently. Plain
replies show duration without an empty disclosure. Live elapsed time uses the
event start when available; historical duration comes from the recorded pair.
With mouse reporting enabled, a primary-button press on a visible task disclosure toggles that task. Modified pointer events and bracketed paste are ignored; native selection remains available through F2 or `/mouse off`.

`/mouse auto|on|off` persists the input policy. Auto always selects
alternate-scroll and never requests mouse reporting, whatever the terminal: the
wheel arrives as cursor keys and the terminal keeps its native click-to-select.
Mouse reporting is strictly opt-in through `/mouse on` (or F2); it captures
ordinary pointer selection, so disable it when native drag selection is wanted.
Both SGR and X10 wheel bursts are parsed, excluding horizontal wheel and
release reports. All owned modes are disabled on exit. Actual Terminal.app and
VS Code wheel acceptance remains a separate manual check.

### Transcript navigation, inspection and export

`/search <text>` searches complete entry text in the uncollapsed view, skipping
command-result echoes. Results expose stable one-based entry numbers.
`/jump N` navigates to the entry; `next`/`prev` cycle the last search results,
and `user`/`tool`/`error` seek a preceding matching entry. Jumping reveals task
activity and mounts history so measured row geometry can locate the target.
`/inspect N` opens one full entry in the scrollable surface; Esc returns to the
conversation. `/copy N` copies that entry with the existing OSC 52 size limit.

`/export <path> [--entry=N]` writes Markdown from the hydrated full projection,
even when resumed history is hidden. Export waits for history hydration, uses
the session working directory for relative paths, preserves literal tool-output
fences, creates files exclusively, and never overwrites an existing file.
Inspection, navigation, copying and export do not alter canonical session data.

### Searchable session picker

Typing `/resume ` or `/sessions ` opens the shared full-width picker. Filter by
id, first-prompt title, directory or displayed time, then press Enter to resume
the selected session. Rows use a compact id label while activation retains the
full id. Catalog reads begin only on demand, close every opened handle, and
keep unreadable sessions discoverable. Sort by the final event timestamp when
metadata provides an event count; otherwise show creation time with `*`.
Canonical session headers remain unchanged.

### Applied and proposed file diffs

Native tool results and nested PTC settlements retain their opaque presentation
metadata in the UI projection. `/diff [entry number]` inspects validated recorded
`FileDiff` hunks without reading or changing the working tree. The preview
retains contextual lines and distinguishes missing before-images from known
content. Approval cards ask the scoped tool's pure `presentCall` presenter for
a proposed diff when the request's arguments are available. Missing arguments
or presenters retain the existing argument/reason card. A before-image of null
is labelled unavailable, never asserted to mean a new file. Preview rows are
bounded to protect the input area; `/diff` and `/inspect` provide scrollable
inspection after execution.

### Draft image attachments

The prompt debounces metadata probes for image-path candidates. Existing files
show their names, sizes and a total before submission, without reading image
bytes or committing attachments. Ctrl-X removes the candidate under the caret,
or the last candidate when the caret is elsewhere, preserving surrounding text
and line breaks. Late probes cannot replace a newer buffer. The bounded tray
reports its row count with other overlays so the banner yields space. Actual
submission still revalidates through the attachment store and model capability
checks; a preview is not a guarantee that a format or size will be accepted.

### Failure recovery and conversation branches

`/retry` reports the last non-success outcome and successful tools already
recorded. `/retry continue` sends an explicit continuation request to the agent,
using existing conversation/results rather than programmatically replaying tool
calls. The continuation asks the model to verify current state before repeating
side effects. `/retry draft` restores request text. Submission failures retain
the original draft; a delayed restoration never replaces newly typed text.
The model remains responsible for any subsequently proposed tool calls, which
continue through normal permission and approval handling.

`/branch [turn]` creates a new agent/session with the runtime's `buildForkSeed`,
exact inherited-event count and parent lineage. A specified turn must have a
recorded ending. The source is flushed and read at a bounded cut, child creation
and durability complete before UI publication, and the prior handle is disposed
after publication. Switching and branching share a concurrency guard. If prior
cleanup fails after publication, report a warning while retaining the successful
new handle. Conversation branching does not restore historical filesystem or
external state. The original durable session remains resumable.

### Session organization overlays

`/sessions rename <id|current> <title>` stores a local display name; `--reset`
in place of the title restores the first-prompt fallback. Titles are single-line,
control-free and at most 120 display columns. `/sessions favorite <id|current>
on|off` pins a session before the normal time sort. `/sessions archive
<id|current> on|off` hides/shows it in the default picker and listing. `/sessions
all` includes archives; `/sessions archived` lists only archives. Archive is a
list filter, not deletion, cancellation or disposal. Explicit `/resume <id>` and
runtime `/resume last` retain their native semantics, including archived logs.
Management commands require an idle agent under the existing dispatch policy.

Metadata lives in atomic private per-session files under `DSH_HOME/tui-sessions`;
it does not rewrite canonical headers, runtime-generated titles, events, drafts
or pending input. IDs are exact or unambiguous prefixes of at least eight
characters. A corrupt label file leaves its session discoverable with an
unavailable marker, and edits refuse to overwrite that file. Known metadata is
validated, unknown same-version fields survive updates. Picker refreshes are
scoped to the current agent, language and metadata revision. Favorites and
renamed titles apply consistently in the table and picker. Management keywords
and `/resume last` are reserved from fuzzy picker activation.

### Shared prompt undo and redo

One pure editor-history reducer owns text, caret, past and future snapshots for
both keymaps. Ctrl-Z undoes, Ctrl-Y/Ctrl-R redo; Vim normal-mode `u` also undoes.
Typing, deletion, completion, image-path removal and recalled-input replacement
all participate. Caret motion alone creates no history entry and preserves redo;
a new text edit invalidates redo. A bracketed paste spanning multiple input
chunks is one undo transaction. The history is bounded to 100 operations and an
8 MiB UTF-16 snapshot-text budget. It is local to the current prompt mount,
not persisted with the draft. Submission clears history so Undo cannot resurrect
a sent request. Session chooser queries use a separate temporary editor state
and return to the original history on cancellation or failed resume.
Approval cards ignore Ctrl/Alt letter chords, so Ctrl-Y/Ctrl-N cannot answer an
approval question. Plain y/n and Esc retain their existing meanings.

### Per-session draft autosave

The runner supplies a private draft repository; tests inject their own storage.
Each session has an independent hashed file under `DSH_HOME/tui-drafts`, with
mode 0600 and atomic replacement. Drafts contain text (including attachment
paths) and a Unicode-safe cursor, never image bytes. Save after 200 ms of quiet,
flush on unmount/session change, and clear synchronously on submission. Forced
termination can lose the last debounce interval; restarting and resuming the
same session restores its draft. A newly created session starts with its own
buffer. Storage errors or drafts exceeding 2 MiB of text produce a bounded
warning without blocking editing; corrupt data is not erased merely by opening
it. Different prompts/processes for the same session use last-writer-wins.

Ctrl-G opens the session chooser while retaining the original draft as the
persistence snapshot. Esc/Ctrl-G restores it; selecting a session restores the
source draft before swapping and loads the target's draft on the new keyed
Prompt mount. Failed/busy resume leaves the original text intact. This chooser
is not a second general-purpose command editor. Ordinary typed `/resume` still
submits the text currently in the prompt. Failed-send recovery remains guarded
against overwriting newer input and is scoped to the originating session.

### Task modification overview

Completed activity summaries include recorded file and command counts, unsuccessful
command counts, and `/changes <turn>` when available. This suffix stays in the
existing truncated summary row; its row measurement remains two rows including
the margin. `/changes [turn]` opens a scrollable command report for the selected
or latest task, using hydrated history even when hidden. Native and nested PTC
file-diff metadata is grouped by path. A continuous sequence reports net changes
from the first before-image to the final after-image using exact LCS line counts.
Missing before-images, discontinuous edits or a bounded calculation exceeding
its work budget report unavailable counts. Summary rendering skips LCS work.
Command arguments and local shell escapes expose recorded outcomes and an
`/inspect N` reference. A tool's `ok` means the call settled successfully, not
that the invoked tests all passed. This surface never scans or mutates Git or
the worktree and cannot establish that no other files changed.

### Pending next-turn input

Plain Enter keeps immediate steering during a running turn. `/queue add <text>`
uses the same attachment validation as ordinary input, but calls the native
`agent.followup` to request a separate turn. At idle that turn may start
immediately; this is not a paused local scheduler. `/queue` lists native
next-turn and next-step messages separately. Next-step steering is read-only.
`/queue edit <id> <text>` preserves message identity, source and existing
nontext blocks; newly typed paths in an edit remain text. To replace attachments,
remove and re-add the task. `/queue remove <id>` and `/queue clear` remove only
unclaimed next-turn work. IDs must match exactly or by an unambiguous prefix of
at least eight characters. A claim racing an edit/removal produces a refusal,
never an edit to a different numbered row. Native durable inbox splices own
persistence and cancellation: ordinary turn cancellation can discard queued
work according to the runtime's policy. Switching sessions reads that session's
inbox and never transfers pending work. A delayed attachment read cannot deliver
input to an agent that was switched away. The existing one-row navigation hint
shows queue/steering counts at the tail without stealing transcript height.

### Task and approval notifications

`/notify off|bell|desktop` selects a persisted terminal notification policy;
`/notify test` sends a probe using the current mode. Default is off. Bell emits
BEL through Ink's writer. Desktop uses OSC 9 on explicitly supported terminal
identities (iTerm2, WezTerm, Warp), otherwise it falls back to BEL. Actual sound
or desktop delivery depends on terminal/system settings and has no receipt.
Only live `turn/end` and `approval/asked` events for the mounted session trigger
alerts; history hydration never emits them. Messages contain generic bilingual
chrome only, with no prompt, answer, paths or credentials. Non-success endings
retain the runtime outcome. Closing or switching sessions detaches the listener.
Notifications do not claim that the terminal is unfocused.

### Diagnostic output and readable chrome

After Ink mounts, console log/info/debug messages go to `tui.log` under the
active `DSH_HOME`. Routine provider model-listing completion also stays there.
Warnings/errors become structured transcript notes, with a log path when a long
message is abbreviated. Recognizable `sk-` keys are redacted before persistence.
If diagnostic storage fails, fall back to Ink's managed console writer. Cleanup
does not replace console methods that Ink has already restored.

The shared picker uses compact bilingual descriptions, a full-width selected
row, and one truncated footer row. Secondary prompt/picker text uses one dim
foreground treatment instead of stacking gray and dim. Welcome artwork and all
three responsive visible states are preserved.

### External-editor handoff

Ctrl-T is available while idle, outside temporary session navigation. It flushes the draft, holds prompt input, runs VISUAL / EDITOR (fallback vi, Windows notepad.exe), and applies successful UTF-8 output as one edit without submitting. Nonzero exit, launch/read failure, invalid text and oversized (>2 MiB) files preserve the original draft and cursor. Arguments are parsed without a shell; private temporary directories/files are removed in finally. GUI editors must wait for editing to end.

`terminal/handoff.ts` supplies public Ink input/output streams. During handoff it removes the real TTY input reader, allows Readable to update its listener state, forces a flowing-to-paused transition, and waits for process.stdin's pause hook to stop the underlying fd reader. Only then is canonical input enabled and the editor spawned with inherited stdio. A parent SIGINT listener keeps Ctrl-C directed at the editor from terminating the TUI. UI writes and resize forwarding are gated; the React tree remains mounted. Return restores terminal modes, raw input, resize forwarding and an unconditional repaint. No Ink internals, listener-count manipulation or component unmount is involved. This is a dedicated editor subprocess boundary, separate from the user's `!` shell commands and their noninteractive stdin.

### Read-only context viewer

Bare `/context` retains the occupancy gauge and advertises inspection. `/context view [N|tools]` reads the canonical `Session.deriveMessages()` and last `requestHeader()`; recorded compaction replacements and projections apply, while human transcript collapse/clear preferences do not affect it. The route and tools are labelled as the last recorded header, not a guarantee about the next request. Drafts and pending inbox rows are explicitly excluded.

`/context request [N|tools]` reads the last process-local snapshot observed at `llm/stream` for the active session's marked loop request, excluding auxiliary calls. The immutable assembled request is retained by reference; observation calls `next()` unchanged. Other sessions cannot replace the snapshot. This is the provider-neutral request before adapter-specific wire conversion and does not assert delivery. Restart/resume has no captured request until the next live call. The viewer never calls prompt assembly and never writes session/model state.

Numbered rows show role, declared source/form and block kinds, clipped using display columns; detail preserves the full available message text and whitelisted provenance, tool calls, attachment references and offload flags. Provider-private replay state is excluded. Tool schema inspection displays the captured/recorded declarations, not guessed registry contents. Full details use the existing scrollable inspection viewport, open at the top, and Esc returns to conversation. No attachment bytes are read and no context is removed or edited.

### Known-argument command menus

The Prompt accepts declarative command trees (`pickers/command-menu.ts`). Enter
on a settings command opens choices; branches navigate without dispatch, Enter
on a leaf dispatches the existing command, and Tab fills it without executing.
Esc clears a filter, returns to the parent, then dismisses. Empty pages cannot
execute. Complete manually typed commands remain supported. Language, theme,
keymap, mouse, notifications, approval, verbosity and history expose explicit
values with the current setting marked. The shared SlashPalette retains its
width/height budget and bilingual labels; see DESIGN.md for interaction states.

Command trees also cover `/activity`, `/copy`, `/inspect`, `/jump`, `/changes`,
`/diff`, `/retry`, `/branch`, `/sessions`, `/resume`, `/queue`, `/mcp`, `/plugins`,
`/provider`, `/context`, and `/export`. Dynamic choices come from the current
uncollapsed projection, complete history where required, runtime catalogs, and
stable session/queue IDs. Management includes archived and current sessions;
Ctrl-G retains its draft-preserving quick resume picker. Provider selection
leads to the provider's models and dispatches `/model provider/model`, never
asks for credentials. Locked plugins remain non-executable. Removal and plugin
switches use a target-specific confirmation page. Menu-generated actions still
run through dispatch, retaining runtime validation and unavailable-service errors.

Search terms, message text, session titles, custom MCP configuration and export
paths remain editable text. Export accepts `/export --entry=N <path>` in addition
to the existing trailing selector, so choosing a message leaves only the path to
enter. A complete known command typed into an open menu may dispatch on a filter
miss; unknown filters never execute. Esc dismisses the menu for manual syntax.

Palette height reserves 14 rows for fixed chrome (four status rows, three prompt
rows, five palette chrome rows, the scroll hint and final TTY row). Extra prompt
lines, attachment rows and clipboard-pending status further reduce its budget.
The first choice must remain visible and executable at 70×19 as well as 120×31.

## Part 2 · Roadmap

The current integration target is **v0.2.1-rc.5**. Historical milestones below retain the runtime versions used when they shipped. Current implementation and acceptance status follows those milestones.

### v0.1 — REPL core (shipped)

- Ink-based renderer mounted as a Cordis bundle on `dsh-base`
- Three-zone layout: StatusBar / MessageList / Prompt
- Session log replay + live subscription
- Slash commands: `/help`, `/clear`, `/status`, `/exit`, `/quit`
- Token counters in StatusBar
- 20 unit tests covering state and commands

Known gaps (deferred, not bugs):
- No tab completion or `@`-mention
- `/compact` is rendered but not user-invoked

### v0.2 — Continuity (shipped)

- **Multiline editor.** The box grows with the buffer to `MAX_PROMPT_ROWS` (10), then scrolls inside itself with a scrollbar. `Ctrl-J` inserts a newline; the `\` + Enter continuation stays for v0.1 backwards-compat.
- **Session resume.** `DSH_TUI_RESUME=last` continues the newest stored session, or an id continues that one. Discovery is `SessionPersistence` — see §3.3.1. The ids themselves only became visible in v0.4, with `/sessions` (§1.5.7), and switching without relaunching arrived with `/resume` in the same version (§1.5.8).
- **`/compact` wired.** Not by this package: it falls through to `ctx.commands`, where dsh-base mounts it.
- **Spinner during turns.** `useRunningClock` drives one interval per status transition; the StatusBar and the Prompt placeholder read the same frame index so the glyph is in lock-step.
- **Error rendering.** Network / model / tool errors get a uniform block in `red`.
- **Markdown rendering.** Assistant turns render a curated subset of GitHub-flavored markdown — see §1.9. v0.2 shipped the "render on finalize" path; v0.4 draws it live from the first delta.

Shipped here but not planned here: the bilingual catalog and `/language` (§3.10), and the `!` shell escape (Part 4).

### v0.3 — Discoverability (shipped)

- Shipped: guided hierarchical choices for known command arguments and runtime
  objects; free-text input remains editable (see Known-argument command menus).

Shipped:

- **Slash-command tab completion.** The `/` palette filters as you type and `Tab` completes the highlighted name, landing the cursor after a trailing space.
- **Tool approval flow.** `y`/`n`/`Esc` on a card beside the Prompt, not a modal, listing the arguments of the call being authorised. It was never blocked on the dependency this spec claimed — see §3.2.1. The card's other half, the audit rows that survive the turn, shipped with §1.18, along with `/approval` for reading and switching the session's policy.
- **`/model <name>`.** Switches the live agent and the saved default together.
- **`/context`.** Window, cumulative spend, and a live occupancy percentage read off the newest turn — see §3.3.2.
- **History.** `↑` / `↓` (and `Ctrl-P` / `Ctrl-N`) walk the user's prior inputs in this session.
- **Steering.** The prompt stays live while a turn runs and `Enter` routes to `agent.steer` — see §1.6.
- **Output previews.** Tool results and `!` shell output are capped at 8 lines with a translated `… +N lines` marker, replacing both the one-line summary and the uncapped shell paint — see §1.2.
- **`@`-mention file picker.** An `@` that opens a word lists matching files under the working directory; `Tab`/`Enter` inserts the path. Completion only — no file contents are attached. See §1.5.2.
- **`/plugins`.** Loader introspection — package name, lifecycle phase, broken entries first — plus `enable`/`disable`, which rewrite the loader config and refuse the three cases that would be unrecoverable. See §1.5.3.
- **`/usage`.** Per-turn token counts, grouped by turn rather than by step, with a fold row instead of a truncated table. See §1.5.4.

Still open: nothing — v0.3 is complete.

### v0.4 — Polish

- **Syntax highlighting.** *Shipped.* Assistant code blocks are tokenized by Shiki, loaded on first use and cached per line so a streaming block is not re-tokenized from the top on every delta — see §1.9. Two themes, chosen by the auto-theme item below.
- **Auto theme.** *Shipped.* The terminal is asked its background color over OSC 11 at boot and the app picks a light or dark appearance from the reply's luminance; `/theme auto|dark|light` overrides it and persists. What changes is narrow on purpose — the code-block theme and the lighter brand tint, the only two colors that name an absolute value. See §1.10.
- **Streaming markdown.** *Shipped.* The assistant text is re-parsed on each text delta of `agent/assistant-stream` and drawn as partial markdown, instead of waiting for `assistant/message` — see §1.9 for why the partial-parse churn the original plan feared does not happen.
- **Truncation.** *Shipped, as a global switch.* The 8-line cap itself shipped in v0.3; `/verbose` and `Ctrl-O` now raise it to 200 lines for the whole transcript at once (§1.2, §1.5.6). That milestone shipped the global budget. The later approved numbered `/inspect N` and per-task disclosure are separate surfaces; see the current implementation section.
- **Clipboard.** *Shipped as `/copy`.* The newest reply, or the newest fenced block, goes to the system clipboard over OSC 52 — across SSH included. `/paste` is **not** coming: reading the clipboard needs a stdin listener mid-session, which is Ink's, and every terminal already pastes on its own. See §1.5.5.
- **Task list.** *Shipped.* `todo/write` projects to a `todo` entry: a `⤷ todos · N/M done` header over one row per task, with only the in-progress row undimmed. Not on the original v0.4 list, and added because it was the single protocol event the projection ignored while the protocol's own comment said the payload is "shown in the UI". Consecutive writes collapse into one entry; see §1.11 for why it is neither appended per write nor pinned above the prompt.
- **Image input.** *Shipped.* Image paths in a submitted line are committed to `ctx.attachments` and travel as `image` content blocks, drawn as a `⧉` chip inside the user's frame — see §1.13. Not on the original v0.4 list. It was also, twice, mis-sized in this document's own planning notes as needing a terminal image protocol; it needed none, and no new version line either — `ctx.attachments`, `ImageBlock` and `agent.followup(UserMessage)` are all on `0.1.0-rc.7`. Clipboard paste did not ship at that milestone; direct clipboard image input has since shipped (see Draft image attachments and Terminal adapter boundary).
- **Session listing.** *Shipped as `/sessions`.* Not on the original v0.4 list, and added because v0.3's resume turned out to be unreachable: it wants ids that were printed nowhere. The listing shows them abbreviated and `planResume` accepts a prefix. See §1.5.7.
- **In-session resume.** *Shipped as `/resume`.* Also unplanned, and the direct consequence of the item above: once the ids were on screen, relaunching to use one was the only remaining obstacle. §3.3.1 had sized this as an agent-swap project; most of it was already built, and the missing piece was a re-seed of the projection. See §1.5.8.

### v1.0 — Production

- **Vim / Emacs keybind toggle.** *Shipped as `/keybinds vim` — see §1.19.* Emacs is not a second mode and never will be: §1.6's default keymap already *is* the readline/emacs one, so the toggle has two states rather than three. The vim half is a pure keymap in `src/prompt/vim.ts` layered over that table, with insert mode left byte-for-byte identical to it.
- **Plan mode.** *The TUI's half is shipped.* `plan/mode` projects to a `plan` entry and draws `⤷ plan mode on`/`off` in both languages (§1.4). The `/plan` command and the read-only run are `@deepseek-ai/dsh-plan-mode`'s, not this package's — it reaches the REPL through the `ctx.commands` fallback (§1.5), the same way `/compact` does. Nothing is left here but the diff preview, which needs a diff to exist first.
- **Sub-agent visualization.** *Shipped, as workflow runs — see §1.17.* A fan-out draws as one entry with a `↳` row per child agent. Getting here took three corrections and they are all kept, because each was a different way of being wrong about the same thing.

  The first two revisions called this blocked on a version line: `@deepseek-ai/dsh-subagent` and `@deepseek-ai/dsh-tool-workflow` supposedly existed only on `0.1.2-rc.x`, whose peers would drag a second `dsh-session` into the tree and split the module augmentation that types session events. False — both publish **`0.1.0-rc.7`**, the line used at that milestone, with `@deepseek-ai/dsh-session@^0.1.0-rc.7` peers throughout. The trap is worth naming: several packages at that milestone carried a `latest` dist-tag of `0.0.1-rc.1`, so `npm view <pkg>` alone reports a version far *below* the pinned line and reads like confirmation. `versions --json` is the command; `npm view` is not.

  The third revision, written an hour later while fixing the second, said the remaining work was a design problem — that a sub-agent's turn is "a whole session's worth of entries inside one tool call". Also false, and this one came from reading the roadmap's own wording instead of the `.d.ts`. `dsh-subagent` emits exactly one event, `subagent/descriptor`, into the **child's** log; the parent session never sees it, so there was never a nesting problem to solve there. `dsh-tool-workflow` is the package that writes into the calling parent, and its four events are a flat run/member record that needed no new idea at all — §1.16's answer applied unchanged.

  So: **five** times this list has written off a reachable capability, and the failure mode has now been each of "no published plugin" (MCP, twice), "no published plugin" again (hooks), "wrong version line" (this, twice), and "a design problem" (this). The check is `npm view <pkg> versions --json`, then reading the `.d.ts` in the tarball, then checking *which* package emits into the session you are actually reading.

- **Code Mode sub-calls.** *Shipped.* Not on any list in this document before it shipped, and the blind spot was this package's own: the base mounts `ptc-runtime`, so a `run_code` program's bridged tool calls were being logged in every assembly the TUI ships in and drawn in none of them. A sub-call is now one `↳` row inside its parent entry — see §1.16. It cost no new dependency: `dsh-tools` is already a peer and declares both payloads, so `src/core/types.ts` imports the augmentation instead of copying it.
- **MCP tool surface.** *The TUI's half is shipped.* This item previously said no MCP plugin was published on any version line. That was wrong: `@deepseek-ai/dsh-mcp-client` publishes `0.1.0-rc.7`, the line originally used for this milestone, and its peers do not pull a second `dsh-session` — so nothing here was ever blocked.

  What the plugin actually offers turned out to decide the design. It publishes **no service and no session events**; one instance connects to one server and registers that server's tools on `ctx.tools` as `mcp__<serverName>__<rawName>`. The naming convention is the entire interface for rendering. So the TUI parses the name (`parseToolName`, §3.4) and renders with **no dependency at all** — the same build renders correctly in an assembly that mounts no MCP and in one that mounts six servers. `/mcp` is the one place that reads the registry itself, and it reads it through a type-only `dsh-tools` dependency (`service()`, §3.3) — no runtime import, and the command degrades to a translated "no tool registry" line in an assembly without one.

  A bridged call reads `github:create_issue(it broke)` in the transcript, and the approval card adds a yellow row naming the server, because approving a bridged tool is a different decision from approving a built-in one: the arguments leave the machine. See §1.12.

  `/mcp` now ships (§1.5). What it reports is the *tool surface*, not the link: with no service and no events, "connected" can only be inferred from whether the tools are registered.

  *Configuring* a server used to be the remaining hole, and this list called it "a bundle and documentation problem". It was not: it was a missing command. `/mcp add` now takes the `mcpServers` block the user already has in their clipboard, writes it to the home patch layer, and the launcher's config watcher connects it without a restart — see §1.12.1. It cost no harness change and no new peer, only a `yaml` dependency to edit the user's file without eating their comments. What genuinely does need harness work is credentials: the bridge's `env` resolves no credential references, so a key in a pasted snippet is written in plaintext and flagged rather than stored.
- **Agent skills.** *Shipped.* `@deepseek-ai/dsh-skill` publishes `0.1.0-rc.7` and `dsh-base` mounts the registry, the filesystem provider and the `skill` tool, all enabled — so the model half was already working and the human half was simply unclaimed. A user-invocable skill is now a `/` row that injects `renderSkillContent()`'s block and starts a turn; see §1.14. Nothing about it needed a version bump.
- **Hooks visualization.** *Shipped.* This item spent its life saying the payloads were undefined because "no `dsh-hooks` package exists" — the third time this list wrote off a shipped capability that way, after MCP twice. `@deepseek-ai/dsh-hook-protocol` published `0.1.0-rc.7` at that milestone, and declares both payloads in full.

  A hook run is now one row, paired on `handlerId`, drawn dim when the hook changed nothing and `yellow` when it denied, asked or halted — see §1.15. It cost **no dependency**: `src/core/types.ts` declares the two payloads locally, as it already does for `compaction/*` and `plan/mode`, because `dsh-base` mounts no bridge and a hard peer would warn on every install for a feature that draws nothing until a user inserts one.

  What remains is an aggregate for the match-everything case, which is deliberately deferred rather than blocked (§1.15).

### Aspirational (no commitment)

- Mouse-driven transcript focus/editing and drag-to-select rows (task-summary clicking is implemented)
- Clipboard image paste: implemented through platform helpers; Terminal.app uses Control-V. Command-V without a forwarded event is intentionally unsupported under the no-system-permission decision.
- Multi-session tabs
- Remote session attach (SSH in, see the same TUI)

---

### UI refinement backlog · width alignment and scroll ownership

Recorded from user acceptance screenshots on 2026-11-04 at **120 columns × 31 rows**, then implemented in this branch. Automated geometry and real PTY checks have passed; native-terminal visual acceptance is still assigned to the user. See [the acceptance checklist](ACCEPTANCE.md).

- [x] **User-message frames should fill the available transcript width.** Short messages currently appear in a small content-sized box, leaving most of the row empty and making their right edge inconsistent with the input frame. Stretch the message frame across its available content column, preserving the existing `>` gutter, padding, and terminal safety margin. Verify short Chinese and English messages, multiline text, and image attachments. Keep row measurement and scrolling consistent with the rendered frame.
- [x] **The slash-command menu should fill the available prompt width.** The menu currently ends around the longest visible description, leaving a large unused area to its right. Align its outer left and right borders with the input frame and keep this width stable as filtering and selection change. Check selected-row highlighting, description truncation, the footer, and narrower terminals. Apply the same width policy to the shared picker family where it uses this menu component.
- [x] **Transcript scroll ownership and stable input.** Apple Terminal defaults to explicit SGR mouse reporting; other terminals retain alternate-scroll delivery. *(Superseded: `auto` now always uses alternate scrolling and reporting is opt-in via `/mouse on` or F2.)* Decode SGR and X10 vertical wheel bursts, ignore horizontal/release reports, and preserve manually scrolled positions as output grows. F2 switches to native selection, and all owned terminal modes reset on exit. Fixed header/input geometry, paging, selection changes and resize are covered by tests and PTY replay.

**Native acceptance remains open:** the user reported that VS Code scrolls correctly while Terminal.app moves the whole interface. The implementation addresses input routing, but a PTY cannot prove how Terminal.app delivers trackpad gestures or its profile's mouse-reporting setting. Compare both applications with the same profile, a long reply and tool output. Verify wheel/trackpad, PageUp/PageDown, return to tail, resize, streaming while browsing and F2 text selection. Do not label the original environment-specific report closed until that comparison passes.

**2026-12-31 update — wheel moves the whole window under `/mouse auto`:** with mouse reporting off (the default after the `auto` change), the transcript scrolls *internally* only where the terminal implements DECSET 1007. Apple Terminal.app instead scrolls its **window** unless the active profile has Keyboard → “Scroll alternate screen” checked, so the fixed header, transcript and prompt move together while selection still works. This is the environment limitation recorded in [lessons/alternate-scroll-portability.md](lessons/alternate-scroll-portability.md); native acceptance of the wheel on Terminal.app remains pending until that profile switch is verified. The durable fix is the inline rendering mode below.

**Width implementation:** transcript entry rows explicitly fill their viewport content width, and the shared picker plus its prompt wrapper fill the input column. Borders retain the reserved terminal margin. `tests/width-alignment.spec.ts` covers short messages and filtering at 60/90/120 columns. Native-terminal visual acceptance remains scheduled with the user.

Acceptance requires checking the actual accumulated terminal screen, including opening, filtering, navigating and closing the menu, plus resizing. Full width means the usable layout width after the terminal safety margin. No row may wrap beyond the terminal edge or leave stale borders.

### Approved product direction · usability and workflow extensions

The user endorsed the following directions on **2026-11-04**. Functional implementations are now in this branch and ready for user acceptance; limitations are explicit below. Optional artwork/border redesign remains deferred in accordance with the user’s function-first decision. This section is the live status; historical milestones record what shipped at the time.

#### Optional visual refinement after functional work

- [ ] **Polish the existing responsive welcome states.** The user explicitly approved keeping all three visible states on 2026-11-04: the full whale-and-wordmark banner, the wordmark-only banner for narrower windows, and the compact banner when height is limited. This supersedes the earlier suggestion to replace the default with a 3–5-line welcome area. Preserve the responsive states and brand artwork while considering improvements to spacing, alignment, color and typography. Keep input access and resize stability intact.
- [ ] **Further visual hierarchy and spacing polish.** Full-width alignment and bounded menus are implemented. A broader border/spacing redesign remains optional; preserve the three approved welcome states.
- [x] **Readable secondary text.** Prompt placeholders and shared picker descriptions/hints use a single dim foreground treatment instead of gray plus dim. Native light/dark readability remains a visual acceptance item.
- [x] **Concise command discovery.** Built-in bilingual picker descriptions are shortened; selection fills the row, descriptions/footer truncate within the frame, and plugin descriptions remain as supplied.
- [x] **Quiet diagnostics.** Post-mount routine console output is recorded in `DSH_HOME/tui.log`; actionable warnings/errors appear as bounded transcript notes through Ink. Startup output before mounting remains owned by the launcher/plugins.

#### Functional priorities

| Priority | Direction | Implemented surface and practical limit |
| --- | --- | --- |
| High | Task activity groups and elapsed time | Live activity; completed task disclosure via click or `/activity`; persisted event-derived duration. Missing historical timestamps stay unavailable. |
| High | Conversation search and navigation | `/search`, `/jump N`, `next`, `prev`, `user`, `tool`, `error`; searches uncollapsed entry text and reveals the selected activity. |
| High | Session management | `/sessions ` and `/resume ` searchable picker; first-prompt title, directory, activity time or marked creation fallback. Session headers are unchanged. |
| High | File-change previews | `/diff [N]` renders recorded `FileDiff` metadata. Approval diff requires exposed arguments and a tool presenter; absent metadata falls back truthfully. |
| High | Per-entry inspection and copying | `/inspect N`, Esc to return, `/copy N`; full available entry content, subject to existing clipboard transport limit. `/verbose` remains global. |
| Medium | Attachment preview before sending | Existing image-path files show names/count/sizes; Ctrl-X removes the caret image or last image. Submission revalidates. |
| Medium | Failure recovery | Draft restoration and `/retry` report; `/retry continue` requests a new continuation using recorded results. It does not directly replay tool calls or guarantee model decisions. |
| Medium | Conversation export | `/export <path> [--entry=N]` writes hydrated full content to a new Markdown file, including hidden history. Existing files are preserved. |
| Later | Conversation branches | Native `/branch [turn]` with fork seed, lineage and durable child before publication. Original history remains; filesystem/external effects are not rolled back. |

**Decision update for per-entry actions.** The approved scope supersedes the earlier rejection of selection. Selection is a one-based transcript entry address exposed by search/navigation; it does not add a second editing cursor or independent runtime. Task disclosure, entry inspection and the global preview budget are distinct controls.

#### Task activity groups and elapsed time · approved direction

The user requested a Codex-like activity summary on 2026-11-04. The implemented unit is a durable runtime turn, including its steering messages and model/tool steps. A queued follow-up that starts a new turn receives its own activity group. Internal model steps do not become separate tasks.

- **While running:** show progress messages, emitted reasoning text where available, tool activity and nested-agent progress. Display a live elapsed time. Pending approvals remain visible and actionable.
- **After completion:** keep the user's request and final answer visible. Collapse intermediate activity under a compact disclosure row, for example `执行了 55 秒 · 读取 3 个文件 · 运行 2 条命令`. Counts must come from actual recorded activity. A plain chat reply without intermediate activity needs no empty disclosure group.
- **On demand:** expand/collapse that task's activity without hiding its final answer. Click the disclosure when mouse reporting is enabled, or use `/activity N`; F2 restores native text selection. Disclosure state belongs to each task and must not change other tasks.
- **Timing:** use task start/end event timestamps to retain completed durations across session replay where the runtime supplies reliable data. The existing `useRunningClock` only measures the current mounted running interval and resets at idle; it cannot establish historical task duration. Proposed default is wall-clock elapsed time including tool execution and approval waits, with waiting state visibly identified. Missing historical timing should remain unavailable rather than be fabricated.
- **Non-success endings:** make failed, cancelled and interrupted outcomes explicit in the summary. Keep unresolved failures or approval requests visible. When there is no final answer, show the actual outcome rather than inventing a completed result.
- **Data and geometry:** collapsing changes presentation only. Preserve recorded activity for expansion, inspection and export. Update row measurement and scroll anchoring together so automatic collapse does not move the input or displace a user reading earlier history. Cover live completion, manual expansion, resumed sessions, nested activity and window resizing.

**Priority clarification from the user, 2026-11-04:** functional completeness and reliable interaction come first. Cosmetic polish is optional and may be deferred. The current appearance feels rigid to the user; Codex and other comfortable interfaces are references for refinement, while the three approved responsive welcome states remain part of this product.

The functional sequence above has been implemented and committed in phases. The native branch API was verified before integration. Remaining release work is native-terminal/user acceptance and any fixes it reveals; broader cosmetic refinement remains optional. [ACCEPTANCE.md](ACCEPTANCE.md) separates script evidence from those checks.

### Next usability round · agreed execution scope

The next round implements task/approval notifications, native next-turn queue
management and task-level modification overviews. Their behavior is specified
in Part 1 above. Script evidence and manual checks live in ACCEPTANCE.md.

The following statuses track suggestions beyond the previous three-item round:

- Implemented: per-session draft autosave and restart recovery on resuming the same session.
- Implemented: local session names, favorites and archive filters.
- Implemented: unified prompt undo/redo and Ctrl-T external-editor round trip.
- Implemented: direct clipboard image input, with platform-specific capability handling.
- Implemented: read-only context/message/attachment and tool-schema inspection, plus live request capture. Context removal/mutation is not part of this round.
- Implemented: explicit single-file checkpoints/restoration; see FILE-CHECKPOINTS.md for the capture/seal/confirm contract and external-writer limits.

### Follow-up direction · recorded 2026-11-06

The user authorized implementation of all follow-up directions. The status below
was refreshed after the follow-up branch; narrower implementation boundaries and
remaining runtime/native dependencies are explicit. Functional reliability
continues to take priority over cosmetic redesign.

| Priority | Item | Current gap and completion criteria | Status |
| --- | --- | --- | --- |
| High · first | Runtime build identity and installation source | Show the running build commit, profile and resolved plugin path in diagnostics. Distinguish an installed artifact from a source checkout, including builds sharing the same package version. Verify against the actual loaded module rather than the current working directory's Git branch. | Implemented · `/terminal` build fingerprint and provenance |
| High · second | Interactive search results | Keep the search query free text; offer selectable results with previews, direct navigation and highlighted matches. Preserve the reading position and reveal collapsed content when selecting a hit. `/search` and `/jump` already exist; this adds the result interaction. | Implemented · F3 and `/search`, highlighted previews, identity-safe navigation |
| High · third | Contextual message actions | Select a transcript message, then choose copy, full inspection, recorded changes or export from one nearby menu. Reuse existing handlers and stable selection rules; do not require choosing the action command first. | Implemented · F4, snapshot-bound actions |
| High · first (new) | Inline (main-buffer) rendering mode | Drop the alternate screen for a normal-buffer renderer so the transcript is ordinary terminal output: wheel, text selection and scrollback are native on every emulator, needing neither `?1007` nor mouse reporting. Settled entries print once via `<Static>`; the live region holds the in-flight entry, hint row, approval card and prompt; `/activity N` toggles a detail panel in the live region, `/inspect`/`/jump` print instead of rewriting; `/clear` starts a fresh ledger. Opt-in via `DSH_TUI_MODE=inline` / `mode` in `~/.dsh/tui.json`. Remaining: promote to default after native acceptance, decide `/verbose` and short-window fallback. See [INLINE-MODE.md](INLINE-MODE.md). | Implemented opt-in · 2026-12-31 |
| High · parallel acceptance | Native terminal acceptance | Exercise Terminal.app and VS Code first, then the remaining terminal/transport matrix in TERMINAL-ADAPTERS.md. Record app/environment versions and results for paste, mouse disclosure, text selection, resize, scrolling and shutdown. Profile unit tests and real PTY replay do not establish native GUI compatibility. | 12 profile PTY checks passed; native GUI checks pending ([matrix](TERMINAL-ACCEPTANCE.md)) |
| Medium | Attachment management | Select an individual attachment to remove, open a local preview where supported, and identify missing files before submission. Names/counts/sizes and Ctrl-X removal already exist; expose these operations through a focused attachment list. Keep remote-host capability limits explicit. | Implemented · F5, selected removal/undo, supported local preview |
| Medium | Selective file checkpoints and restoration | Design capture and restoration boundaries first. Preview the affected files, detect later user edits and refuse silent overwrites; separate conversation branching from restoring filesystem state. Never imply external side effects are reversible. | Implemented · explicit single-file capture/seal/preview/confirm; see FILE-CHECKPOINTS.md for concurrency limits |
| Medium | Long-session performance | Establish reproducible benchmarks with thousands of entries, large tool results and sustained streams. Measure input latency, scrolling, memory and menu opening, set an explicit budget, then fix measured regressions without truncating durable history. | Implemented · reproducible 10k-entry/frame benchmark and budgets (PERFORMANCE.md) |
| Later | Multiple session tabs | Explore fast switching among independently tracked sessions, including drafts, activity and notifications. Verify runtime lifecycle/concurrency support before promising parallel execution. Existing resume and branching are not tabs. | Sequential tabs implemented; parallel live execution deferred after lifecycle review |
| Later | Remote session attachment | Investigate reconnecting to an existing running session with ownership, reconnect and transport semantics. Running the current TUI inside SSH is not equivalent to remote attachment. Requires runtime contract verification. | Investigated, not implemented · requires separate Host/session API/client composition (SESSION-LIFECYCLE.md) |
| Optional | Visual hierarchy and spacing | Improve the distinction between final results, activity, failures and pending decisions. Preserve all three approved responsive welcome states and prioritize readability and stable geometry. | Implemented modest refinements · highlighted previews and final-result header; welcome states preserved |
| Maintenance | Documentation consistency | Keep historical milestone claims clearly dated and the current status unambiguous. This pass corrects the stale clipboard-paste aspiration and completed v0.3 heading; further contradictions found during implementation should be corrected with the associated change. | Updated with implementation boundaries and remaining acceptance work |

The first three items and scoped follow-ups are implemented. Native-terminal
acceptance remains outstanding. Checkpoint boundaries and the lifecycle/remote
review are documented separately; remote attachment and parallel live sessions
are not claimed as delivered. The fixed-choice menu round is already implemented;
search terms, message text, titles and paths intentionally remain free input.

## Part 3 · Conventions

Rules contributors must follow. Breaking any of them needs a PR that updates this file in the same diff.

### 3.1 File layering

```
src/
├── index.ts            # Cordis plugin entry — side effects
├── renderer.tsx        # Ink root — wires state + components
├── invariant.ts        # Type companion for dsh-invariants (no runtime)
├── core/               # Shared kernel
│   ├── types.ts        # Type-only — UiEntry, UiState, isRenderable
│   ├── state.ts        # Pure reducer — (UiState, SessionEvent) → UiState
│   ├── services.ts     # Typed optional-service reads off the Cordis context
│   ├── i18n.ts         # The bilingual string catalog
│   └── width.ts        # Display-column measurement (CJK-aware)
├── prompt/             # The input line
│   ├── prompt-editing.ts # Pure prompt buffer edits — beside Prompt.tsx
│   ├── prompt-layout.ts  # Pure prompt layout arithmetic
│   ├── paste.ts          # Bracketed-paste decoding
│   ├── vim.ts            # Pure vim keymap state machine
│   └── file-mentions.ts  # `@` mention parsing + path ranking, and the one walk
├── pickers/            # The command-anchored picker family
│   ├── skills.ts           # Pure skill-row layout, precedence, and name parsing
│   ├── skill-runner.ts     # Reads ctx.skills and builds an invocation's two messages
│   ├── model-picker.ts     # /model rows, mentions, and the submitted line
│   ├── permission-picker.ts # /permission rows, mentions, and the submitted line
│   └── mcp-picker.ts       # /mcp add rows, mentions, and the submitted line
├── mcp/                # MCP servers
│   ├── mcp.ts            # Registry reads, /mcp layout, the connect-wait
│   ├── mcp-config.ts     # Pasted snippet → loader row
│   ├── mcp-patch.ts      # The patch-layer reader/writer
│   └── mcp-catalog.ts    # The static /mcp add preset catalog
├── shell/              # `!` escapes
│   ├── shell.ts          # Pure `!` parsing, cd rules, clamping
│   └── shell-runner.ts   # The one spawner
├── attachments/        # Image attachments
│   ├── attachments.ts    # Pure image-path detection in a submitted line
│   └── attach-runner.ts  # The one place that reads image bytes and commits them
├── commands/           # Slash-command dispatch and its backends
│   ├── commands.ts       # Pure dispatch — string → CommandResult
│   ├── plugins.ts        # Pure classification + table for `/plugins`
│   ├── sessions.ts       # /sessions listing
│   ├── usage.ts          # /usage + /context reports
│   ├── permissions.ts    # The permission-projection read
│   ├── clipboard.ts      # Pure OSC 52 sequence + what `/copy` selects
│   └── resume.ts         # --resume planning
├── render/             # Transcript rendering
│   ├── markdown.ts       # Pure markdown → UI AST (no React, no Ink)
│   ├── highlight.ts      # Pure token shaping + line cache, and the one Shiki load
│   ├── message-layout.ts # Pure message-list layout arithmetic, incl. MCP name parsing
│   ├── scroll.ts         # Pure scroll arithmetic
│   ├── hook-runs.ts      # Pure hook-decision vocabulary — how loud a run is drawn
│   └── banner-art.ts     # Pure banner art + text — beside Banner.tsx
├── terminal/           # The machine this runs on
│   ├── theme.ts          # Pure appearance arithmetic, and the one terminal probe
│   ├── settings.ts       # Read/write ~/.dsh/tui.json
│   ├── environment.ts    # Process facts — version, cwd, git label
│   ├── resize.ts         # Real-TTY resize owner — debounce, clear, rerender, repaint
│   └── interrupt.ts      # Ctrl-C / abort plumbing
├── hooks/              # React-only — useInput, useEffect, useState
└── components/         # React components — pure functions of state
```

The bottom third of that list is one pattern repeated: **a component whose logic outgrew it gets a pure module beside it, not a bigger component.** `prompt-editing.ts`/`prompt-layout.ts` came out of `Prompt.tsx`, `message-layout.ts` out of `MessageList.tsx`, `banner-art.ts` out of `Banner.tsx`. Each is importable and testable without mounting anything, which is why the pure half is unit-tested directly and only the layout goes through the frame (§3.4).

**Import rules:**

- `state.ts` may import from `types.ts` only.
- `commands.ts` may import from `types.ts`, `services.ts`, and any type-only package export.
- `markdown.ts` may import from external parsers (`marked`) and `types.ts`. It must not import React, Ink, or any component.
- The pure layout/art/editing modules (`width.ts`, `scroll.ts`, `message-layout.ts`, `prompt-editing.ts`, `prompt-layout.ts`, `banner-art.ts`) may import each other, `types.ts`, and `environment.ts`. They must not import React, Ink, or any component — that is the whole point of extracting them.
- `file-mentions.ts` is pure except for `listFiles`, which reads the filesystem. It lives beside the pure modules because everything a test needs to pin — what counts as a mention, how paths rank, what the buffer looks like afterwards — is pure; the one I/O function is kept in the same file so the reader can see the whole feature rather than chase a second module for one `readdir`.
- `highlight.ts` follows `file-mentions.ts`: pure except for `loadTokenizer`, which dynamically imports Shiki and loads a grammar. Everything a test needs to pin — how a Shiki token becomes an Ink one, which languages are treated as plain, and exactly which lines the cache re-tokenizes — is pure, and the one async function is kept in the same file so the reader sees the whole feature. It may import from `shiki` (dynamically, inside `loadTokenizer`) and must not import React, Ink, or any component.
- `theme.ts` follows the same shape: pure except for `probeAppearance`, which writes to a stdout and listens on a stdin. It **imports nothing at all**, and that is deliberate rather than incidental — the brand tint *pair* lives here rather than in `banner-art.ts` because a `theme.ts` that reached back for it would close a cycle (`i18n.ts → theme.ts → banner-art.ts → i18n.ts`, since `banner-art.ts` reads the string catalog and `i18n.ts` needs `THEME_PREFS`). The rule that decides which module owns a color: `banner-art.ts` keeps the values that have *one* value, `theme.ts` owns the ones that are a pair, because owning a pair means choosing between them.
- `clipboard.ts` is pure outright — no I/O at all, because copying is one-way and there is no reply to read. It may import `markdown.ts` (so `/copy code` agrees with what was drawn), `types.ts`, and `clampOutput` from `shell.ts`. That last one is a cross-feature import on purpose: it is a byte-safe truncation with the split-code-point case already solved, and a second copy would duplicate that fix. It must not import React, Ink, or any component.
- `hooks/` may import from `state.ts` (as a function call), `markdown.ts` (as a function call), the pure modules, `types.ts`, and React.
- `components/` may import from `hooks/`, `markdown.ts` (for the `Markdown` component and AST types), the pure modules, `types.ts`, and React. They do **not** import `state.ts` directly — they receive derived props from the renderer.
- `renderer.tsx` is the only file that wires the reducer to the hooks.

**A `@deepseek-ai/*` package imported for a *value* must be a peer dependency, not just a dev one.** The bundler externalizes peers and bundles everything else, and a bundled copy of a host package is not the host's package. `@deepseek-ai/dsh-scope` is the case that proved it: its scope key is `Symbol('dsh.scope')`, module-local rather than `Symbol.for`, so a second copy inside `lib/index.js` gives `scopeOf()` a different symbol than the one the host used to scope the context — and it silently returns `undefined` for every scoped agent rather than failing. Type-only imports (`import type {}` in `services.ts`) do not have this problem and stay dev-only. `pnpm build` prints `Detected dependencies in bundle:` when this rule is broken; treat that line as an error, not a hint.
- `index.ts` is the only file that imports Cordis, runs side effects, calls `randomUUID`, and calls `render()`.

Violating these rules breaks testability. The renderer is the integration point; everything below it is a pure function of inputs.

### 3.2 Reducer purity

`state.ts` is a **pure function** `(UiState, SessionEvent) → UiState`. Constraints:

- No `Date.now()` — inject a `now()` parameter for tests if a timestamp is needed
- No `Math.random()` — generate IDs upstream and pass them in
- No `import 'fs'`, `import 'os'`, or network access
- No `console.log` — emit through the session event stream, not the reducer
- No mutation — always return a new `UiState`

The reducer is the unit-test surface for the model layer. Every new `SessionEvent` type needs a `state.spec.ts` case. See the existing test for the exhaustive `kind` switch in `MessageList.tsx` — the same exhaustiveness discipline applies to the reducer.

Base-provided compaction, plan mode, PTC, Todo, approval and workflow events use their owning rc.5 packages’ declarations. Optional hook bridges are checked against the rc.5 hook protocol.

Live assistant frames are scoped to one session and attempt. A retry starts an empty provisional row. A committed message seals the row, and an abandoned attempt clears it. On resume, the UI opens a read handle for the prefix present at subscription time; subsequent events stay ordered behind this prefix. Tool results settle by their message’s tool call ID, including when parallel calls finish out of order. Nested PTC results attach to the root call.

#### 3.2.1 What the reducer cannot project yet

**Approval prompts are answered by the live card, and recorded by the reducer — see §1.18.** This section carried two claims about that, in sequence, and both were wrong. The first was that `approval/asked`, `approval/decided` and `approval/policy` are "not members of the typed `SessionEventMap`": false — `@deepseek-ai/dsh-user-approval@0.1.0-rc.7` is a peer dependency and `lib/types/index.d.ts` augments the map with all three, fully typed. The second, written when the first was corrected, was that the reducer had no approval `UiEntry` because nobody had written one; that was true when written and is no longer. Both corrections are left in the text rather than quietly deleted, because the shape of the mistake — reading a *stated* gap as a *verified* one — is the same one §1.16, §1.17 and Part 2 each record, and the count is the point.

The consequence while it lasted was real: an approval you answered was invisible after `/resume`, because the live prompt is not `UiState` and the audit events that *are* in the log were dropped.

**The live prompt was never the blocked part, though.** The question a user has to answer never travels through the session log in the first place: `dsh-tools` calls `ctx.approval.request()`, and `ApprovalService` dispatches `approval/request` as a **waterfall** on the Cordis context. Reading the log is how you learn an approval *happened*; answering one is a live request/response with no reducer in it. Looking for the feature in the event union found the one place it provably was not.

So `hooks/useApprovalRequests.ts` registers this terminal as the answerer for its own agent and holds the listener's promise open until a keystroke settles it, and `components/ApprovalPrompt.tsx` draws the oldest pending question with `y`/`n`/`Esc`. It sits beside the Prompt rather than inside the log, so nothing about it is `UiState`. Three facts make that safe, and each is load-bearing:

- **The default is a silent denial, not a missing feature.** `ApprovalService` fails closed: with no registered answerer it returns `'unavailable'`, which `dsh-tools` maps to a denial. dsh-base's `read-only` and `workspace-write` presets both set `approval: ask`, so a TUI without this hook denied every tool call that needed a human, and showed no question while doing it.
- **The listener claims only its own agent's questions**, declining the rest with `next()`, so a bundle running several agents never has one terminal answering for another's.
- **Every path settles the promise.** The user answering, `req.signal` aborting (the asker withdrew), and the hook unmounting all resolve it — the last as `'unavailable'`, which is exactly what the service would have produced without the hook. A promise held forever would wedge the turn.

There is no "always allow": `'allowed-once'` is the only grant the vocabulary defines, so there is no third key to bind.

**The card shows the call's arguments, and the request does not carry them.** `ApprovalRequest` is a tool name, an optional reason, an optional `callId` and an abort signal — nothing that says what the call would *do*. A card built from the request alone asks "allow `Bash`?", which is not a question anyone can answer: every destructive command and every harmless one produce the same prompt, so the only rational answers are always-yes and always-no, and a permission gate that trains either is worse than no gate.

The arguments are found rather than received. `callId` is documented as the hook for exactly this — it "lets a UI attach the prompt to the tool call it already streamed" — and the App has already projected that call into `state.entries` with its `args` string attached, because the transcript needed it first. So the renderer passes an `argsFor(callId)` resolver down and the card resolves its own question, scanning `entries` from the newest end; the App does not decide *which* question is on screen (the oldest), so it must not be the one doing the lookup. A missing `callId` and a call absent from the log are not distinguished — both mean there is nothing to show, and the question stays answerable either way.

What the card lists is deliberately not what the transcript lists. `toolCallSummary` picks one identifying argument (`Bash(pnpm test)`), which is right for a row being skimmed and wrong for a row being authorised: whichever argument the summary dropped is exactly the one that could make the call something other than what it looks like. `approvalArgs` therefore lists every top-level key and shortens only the values, at 160 columns rather than the transcript's 60, capped at six rows with the rest counted. Nested values are re-serialised rather than printed as `[object Object]`, since the shape is part of what is being authorised, and a malformed payload degrades to one raw row for the same reason the summary does.

What *is* typed and is projected by the reducer: `TurnEndReasonMap.blocked`, which `dsh-agent` documents as a pre-step rejection — the turn was refused before it reached the model and the messages it had claimed were discarded with it. That is the one approval-shaped fact reachable today, and it renders as a note saying the turn never ran rather than as the raw word `blocked`.

**A `turn/end` reason this build does not name still prints.** `TurnEndReasonMap` is merge-extensible, so the reducer's reason switch keeps a `default` arm that prints the bare `kind`. That arm is not dead code and is not a `TODO`: it is what a forward-compatible union looks like on the read side, and `state.spec.ts` covers it with a deliberately fabricated variant.

### 3.3 Slash command contract

`/exit` and `/quit` release Ink before asking the launcher to dispose the runtime, following the same order as a confirmed Ctrl-C exit.

`commands.ts` is a **pure dispatcher**: `(raw: string, ctx: CommandContext) → CommandResult`. The Prompt calls it; the renderer handles the result.

- Slash commands are case-sensitive: `/exit`, not `/Exit`.
- A line is a slash command iff it starts with `/` and matches a known name.
- Unknown `/foo` returns `{ kind: 'unknown' }`. The renderer turns it into a failed `command` entry in the log; it is **not** forwarded to the model, which would spend a turn having the model guess at a typo.
- A `handled` result with no `message` prints nothing. Output that exists is appended as a `command` entry — never written to `stdout`/`stderr`, see §1.5.
- Reserved prefixes (`/`, `!`) cannot be redefined.
- During a running turn, only the explicitly listed local/input commands in §1.6 reach dispatch. Other slash commands are refused with a note and are never steered to the model. `!` escapes are unaffected.
- Adding a slash command requires:
  1. A case in `commands.ts`
  2. A test in `tests/commands.spec.ts` (every command, every invalid input shape)
  3. An entry in `README.md` and `README.zh.md` slash-command table
  4. A frame assertion in `tests/command-output.spec.ts` if it prints anything — that its text reaches the screen, which unit tests over `dispatch` cannot see

#### 3.3.1 How the dispatcher grew an argument, a model, and a resume

This section used to record why `/model` and `/resume` could not be built. Both
are built. The blockers were real and each was removed deliberately, so the
resolutions are kept here — the shape of the fix is the part worth reusing.

**`dispatch` is now async and reads arguments.** The signature is
`(raw: string, cmd: CommandContext) => Promise<CommandResult>`, and the line is
split on whitespace rather than reduced to its first token. Synchronous commands
still resolve immediately. The caller in `renderer.tsx` drives the promise with
`void dispatch(...).then(...)` and appends the entry when it settles, so the
prompt stays live while a provider call is in flight — Ink ignores a handler's
return value, which is why the promise cannot simply be awaited at the call site.

**`/model <provider>/<name>` switches the live agent and the default.** The two
are different facts and both have to be written, in this order:

- `modelRef.current = { provider, model }` mutates the `ModelSelectionRef` handed
  to `installModelSelection(agentCtx, ref)` in `index.ts`. That ref is what
  actually routes the next request. It reaches the App as a prop, which is the
  whole fix: the ref used to live only in `run()`'s closure.
- `agentDefaultModel.saveSelection()` persists the choice through dsh-base's
  `settings` provider, which is what the *next* launch starts with.

Writing only the second was the trap named here before: the status bar would
have agreed with the setting and disagreed with the running session. A bare
`/model` prints the current selection instead of switching.

**The status bar follows, because the selection is state.** `renderer.tsx` holds
it in `useState` and `/model` calls `refreshSelection()` after the switch. The
old `useMemo(…, [ctx])` read once per mount and would have left the header naming
the model the session opened with.

**`/resume` is discovery, and discovery is `SessionPersistence`.** `resume.ts`
lists stored session headers through that service and picks a target;
`AgentRegistry.resume({ resumeSessionId })` does the rest, including durably
closing an interrupted final turn. `DSH_TUI_RESUME=last` continues the newest
stored session and any other value is taken as an id. The three failure paths —
no persistence plugin mounted, an empty store, an id that is not there — are all
user-visible choices rather than errors: each starts a fresh session and states
why, as a note in the transcript. That notice cannot be a write to stderr,
because the alternate screen erases anything printed before Ink's first frame.

**What was missing was not resume but discovery of the ids to resume.** A
`tui-<uuid>` id is 40 characters that appear nowhere the user can read them, so
`DSH_TUI_RESUME` was a documented feature nobody could aim. `/sessions`
(§1.5.7) prints the store, and the two ends had to be designed together: the
listing abbreviates ids to twelve characters, and `planResume` accepts a unique
prefix, checking an exact match first so a full id can never be read as a prefix
of a longer one. An ambiguous prefix is refused with its match count rather than
resolved by picking one — resuming the wrong history is a failure the user only
discovers after reading a transcript that is not theirs.

Even abbreviated, a worst-case row is about 95 columns. Widening the terminal's
share further would mean dropping the timestamp or the cwd, which are the
columns that tell two sessions apart, so the row is allowed to overflow and the
*order* of loss is what is guaranteed instead: the `(this one)` marker sits
before the summary, so an 80-column cut takes the summary's tail and leaves
"you are here" standing.

**The agent-swap path this section sized turned out to be mostly built.** The
prediction was that mid-session switching needed real work because `index.ts`
creates the agent before `inkRender` and passes it as a prop. What that missed
is that the App was already written to tolerate a changing agent: the
`session/event` subscription filters on `agent.session.id` and re-subscribes
when it changes, and `useShell`, `useApprovalRequests` and `useRegistryCommands`
all key their effects on the agent itself. Exactly one thing did not follow —
the reducer's lazy initialiser, which runs once at mount, so the projection
stayed on the old session's entries.

So `/resume` (§1.5.8) is a re-seed plus a mutable handle. `useSessionEvents`
compares the session id **during render** and dispatches a `seed` action when it
changes; doing it in an effect would draw one frame of the previous transcript
before replacing it, which in a terminal is a visible flash. `index.ts` keeps
the whole `AgentHandle` rather than destructuring `agent` out of it, swaps it,
calls `rerender`, and only then awaits `dispose()` on the previous one — that
order means no frame is ever rendered against a disposed agent. Holding the
handle also fixes a leak that boot-only resume hid: `dispose()` is what unwinds
an agent's scope, and it was being dropped on the floor.

Three cases are refused rather than performed. A target equal to the live
session returns "already here", because `agents.resume()` would reject a second
agent on a registered id and the user would read a registry error where the
honest answer is that nothing needs to happen. A load or setup failure is caught
at the swap, since only there is it known that nothing was swapped — the message
can say the session is intact instead of reading like a lost transcript. And a
request that `planResume` resolves to nothing does **not** start a fresh session
the way a boot does: mid-session that would trade the user's actual work for a
typo.

`agent.status === 'running'` is also refused, and this is now the *second* of
two guards rather than depth behind an impossibility. It used to be depth: the
prompt was inert for the whole turn, so a user could not type `/resume` at that
moment at all. Steering (§1.6) removed that inertness — the box takes input
during a turn — and the App therefore refuses every slash command while
`state.status === 'running'` before `dispatch` is reached. This check remains
because it guards the function rather than the keystroke: `dispatch` is
reachable from a test and from any future caller that is not the prompt. A
running `!` command still needs no check of its own, since a running shell does
close the box.

#### 3.3.2 `/cost` cannot be built, and `/context` can

`/cost` is named in §1.5 as future work. It should be un-named: **there is no
price data anywhere in the peer tree.** `TokenUsage` counts tokens,
`LlmModelInfo` and `LlmResolvedModelInfo` carry identity, context capacity,
output caps and reasoning metadata — and nothing carries a rate. A currency
figure would therefore have to come from a price table hardcoded in this
package, which would be stale on the day it shipped, wrong per provider, and
wrong again across the three separately-priced input tiers (uncached, cache
read, cache write). Showing a confidently wrong number about the user's money is
worse than showing nothing. If pricing ever becomes a provider-owned fact the
adapter reports, revisit; until then the token counts in the status bar *are*
the cost surface.

A **context-window percentage** is a different matter, and `/context` is built.
It reports the model, the advertised window, cumulative billed input, cumulative
output, and a live occupancy with its percentage. Two notes, both resolutions —
and the second one is the more useful of the two, because the warning that
caught it was written in this section *before* the command existed and then not
heeded when it was built.

- **The denominator did not need a promise after all.** This section predicted
  `ctx.llm.resolveModelInfo(provider, model, signal)` and therefore a
  `useEffect`. What ships reads `agent.session.requestContext()?.contextWindow`
  — the capacity the last request actually carried, folded into the session and
  available synchronously. It is still optional, so an adapter that never
  advertised one leaves the field `unknown` rather than zero, and the percentage
  is omitted entirely rather than shown as `0%`.
- **The numerator was wrong for one release, and the reason is worth keeping.**
  The first `/context` summed billed input across *every* assistant entry and
  divided that by the window. That is cumulative spend, not occupancy: each
  request resends the conversation, so the sum counts the same prefix once per
  turn. The percentage climbed past 100% on a long session while the context was
  half empty, and — the part that made it useless rather than merely wrong — it
  could never fall after a `/compact`, which is the one moment a user consults
  it. The two quantities are identical for exactly one turn, which is how a
  test suite can pass over the mistake.

  The fix is `contextOccupancy` in [`src/commands/usage.ts`](./../src/commands/usage.ts): read the
  **latest** assistant entry's billed input plus its output, and nothing else.
  That module now owns both readings side by side, with the distinction stated
  at the top, because the bug's habitat was two copies of the same loop — one in
  `StatusBar.tsx`, one inlined into `commands.ts` to avoid importing a React
  module. `/context` labels them apart on screen too (`billed input (session):`
  versus `in context now:`); a percentage with an ambiguous numerator is a
  number a user cannot check.

  It is deliberately approximate: it cannot see anything appended since the last
  reply, and it trusts the provider's count rather than re-tokenizing. Both
  errors under-report, which is the safe direction for a gauge whose job is to
  warn. Before any turn has reported usage the line is omitted entirely — absent
  is not the same as zero.

### Session commands on dsh 0.2.1-rc.5

`/sessions` lists persistence snapshots by header creation time and opens read handles only for the displayed rows. Each handle closes after the summary read, including on failure. `/resume` resolves full IDs, unique prefixes and `last` from the same headers. Registry commands receive the submitted line, an empty attachment list for a text command and its cancellation signal.

### 3.4 Testing

The compatibility workflow runs the full suite, typecheck, build and package-export checks on macOS, Linux and Windows with Node 22.19.0 and 22.23.1. It runs for ordinary pull requests and main pushes, including source and dependency changes. This automated matrix does not certify native terminal interactions.

`test:terminal` builds the real fixture with the same Ink transform. The Unix PTY driver waits for observable fresh frames and overlay dismissal; Escape and resize use test-only event acknowledgements. Because the spawned PTY is not a controlling terminal, resize sends SIGWINCH explicitly and verifies 80×24 dimensions. Driver tests cover fragmented/delayed frames, stale output, EOF and stdout draining. These checks do not replace native GUI acceptance.

Reducer and frame fixtures record real `session/event` notifications from an rc.5 SessionStore. The fake persistence handle reads from that record through the same bounded interface used by the TUI.


| Surface | Required coverage |
|---|---|
| `state.ts` | 100% (every event type, every branch) |
| `commands.ts` | 100% (every command, every invalid input shape) |
| `markdown.ts` | Every block-level construct (heading, paragraph, code, list, blockquote, hr) + at least one inline construct + the failure-mode fallback (unclosed fence, stray delimiter) + every prefix of a whole answer, since streaming renders all of them (§1.9) |
| `highlight.ts` | Token shaping including `fontStyle: -1` (a naive bit test on -1 sets every flag at once) + which languages count as plain + the cache's re-tokenize count on prepend/edit/append, against a fake tokenizer + the real-Shiki equality: line-by-line with threaded state must equal a whole-block highlight byte for byte |
| `clipboard.ts` | The exact sequence against literal base64 (not against another `Buffer` call) + UTF-8 including a surrogate pair + the tmux wrap's escape doubling and its undoubled terminator + `TMUX` detection, and that `TERM` is not consulted + what `pickCopyText` reaches past + the clamp's byte boundary. Plus a frame test: the bytes must actually reach the stream, which no unit test over the builder can see |
| `theme.ts` | The OSC 11 reply parser across the shapes terminals actually send (`rgb:` at every hex width, `#RRGGBB`, BEL- and ST-terminated, garbage) + the luminance threshold, including a case an averaging implementation gets wrong + `COLORFGBG` fallback + `probeAppearance` against a fake stdin: the reply path, the silent-terminal deadline, raw mode restored either way |
| `hooks/*` | Whatever the hook actually owns. A hook that only wires a pure module to React is covered by that module's spec plus a frame test; a hook that owns state or a timer gets a mounted probe (`tests/running-clock.spec.ts`, `tests/session-events.spec.ts` are the two patterns) |
| `components/*` | Frame-level, through the fake TTY. See below — there are no snapshots and no `renderHook` in this package |
| `resize.ts` | A settled drag always ends with a frame on screen — including the drags that produce a byte-identical frame (height-only, and back to the starting width) |
| Command output | Frame-level, in `tests/command-output.spec.ts`: every command that prints reaches the screen, an unknown command is reported in the log, and nothing is ever written to `stderr`. `dispatch` returning the right string is not evidence the user saw it |
| `index.ts` | Smoke test: instantiate the plugin with a mock Agent and assert `render` was called |

Use `vitest`. Tests live in `tests/` mirroring `src/`. Run with `pnpm test`. Test files do **not** import from `lib/`; they import from `src/`.

**Where a test goes.** The package tests along a seam, not per file, and the seam is *pure module vs. React*:

- **Pure modules get direct unit specs.** `state.ts`, `markdown.ts`, `scroll.ts`, `resize.ts`, `message-layout.ts`, `prompt-layout.ts`, `prompt-editing.ts`, `attachments.ts`, `skills.ts`, `width.ts` are all reachable without booting anything, so they are tested by calling them.
- **Components are tested through the frame**, by rendering the real tree onto a fake TTY and asserting on the characters that reach the screen. `Markdown.tsx`, `MessageList.tsx`, `Prompt.tsx` and `SlashPalette.tsx` therefore have no file named after them in `tests/` — they are covered by `prompt-frame.spec.ts`, `message-scroll.spec.ts`, `command-output.spec.ts` and friends. This is deliberate: a component spec asserting on a React tree would pin the implementation, while the frame test pins the thing the user actually looks at. **An empty row in a file-to-spec table is not automatically a gap here** — check the frame specs before filing one.
- **Hooks split by what they own.** A hook that only adapts a pure module to React needs no spec of its own. A hook that owns state or a timer gets a mounted probe, because its contract is a sequence over time and no single frame can show it.

Do not add a snapshot test. There is no snapshot in this package and no `renderHook`: Ink ships its own reconciler, so `react-dom/test-utils` is not installed and `act` comes from the `react` root export.

**What the suite structurally cannot reach, and what discharges it.** Every test runs with no TTY and with chalk's color level pinned to 0. Four shipped behaviours are therefore covered only as arithmetic: the OSC 11 probe never gets a reply, the OSC 52 write never reaches a clipboard, no assertion can say whether a chosen color is legible, and no frame carries the SGR bytes that would show a hook's two weights (§1.15) apart. `docs/TUI-ROADMAP.md` §7 makes "it works in a real TTY" an acceptance rule, so those four are discharged by `scripts/tty-check.ts` (`pnpm tty-check`) — a diagnostic a human runs in their own terminal.

Two rules govern it. It **imports the real modules** (`src/terminal/theme.ts`, `src/commands/clipboard.ts`, `src/render/highlight.ts`, `src/render/banner-art.ts`, `src/render/hook-runs.ts`) rather than reimplementing the sequences: a checker carrying its own copy of the OSC 11 parser would verify the terminal and prove nothing about the code that ships. And it prints the three human-answerable checks **as questions**, never as ticks — a program cannot see whether a comment token is readable, and a script that claims it can is worse than no script. This is not a test, it does not run in CI, and `package.json#files` excludes `scripts/` so it does not ship.

### 3.5 Secret handling

- API keys **never** appear in chat, code, commit messages, or issues.
- The runtime credentials file is `~/.dsh/.env` (mode `0600`). `dsh-app-boot/loadLayeredEnv` reads it on every launch.
- Project-local `.env` and `.env.*` are git-ignored. `.env.example` is allowed and is the place to put a placeholder.
- Rotating the key: edit the env file. No shell restart required; the next `dsh` launch reads the new value.
- When pasting config that contains a key, redact it as `sk-…` or `sk-replace-me`. Never paste a real key.

### 3.6 Platform handling

- **TTY required.** Ink needs a real TTY. `run()` tests `process.stdin.isTTY` (raw mode reads keys through it) *and* `process.stdout.isTTY` (the renderer needs a column count), prints a one-line error to stderr naming which stream failed, and exits 1.
- **Windows.** PowerShell 7 + Windows Terminal. Before probing appearance, entering raw mode or creating an agent, startup requires a nonempty `WT_SESSION` host marker. `TERM` and `DSH_TUI_TERMINAL` protocol overrides cannot bypass this check; unknown Windows hosts fail with a localized one-line error. The marker identifies the documented host, not the parent shell version. The README documents the long-path registry key (`LongPathsEnabled = 1`).
- **macOS / Linux.** Any ANSI-capable terminal. iTerm, Terminal.app, GNOME Terminal, Kitty, Alacritty, WezTerm all work.
- **No `cmd.exe` / `conhost`.** They don't render Ink correctly. Document this in the README.
- **Color.** Respect the `NO_COLOR` env var. Default to TTY detection otherwise.

### 3.7 Versioning

- Pin the launcher, base bundle and dsh peer packages to the same tested release. This branch targets `0.2.1-rc.5`. Use explicit versions in both installation guides.

### 3.8 Publish flow

`pack:check` executes npm through Node and its JavaScript CLI entry, including on Windows. It verifies every declared export target and relative JavaScript import against the actual tarball file list. Source subpaths are not public exports; the package ships compiled entry points, runtime chunks and declarations. Bundled Ink dependencies include their notices in `lib/THIRD-PARTY-LICENSES.txt`; the optional React DevTools import stays lazy, so normal startup does not require DevTools.

```sh
# 1. Update version in package.json (and the lockstep dsh-* peers)
# 2. Update version pin in README.md and README.zh.md
# 3. Verify and build from a clean, committed checkout
pnpm test && pnpm run typecheck && pnpm run lint && pnpm run build
pnpm run pack:check
# 4. Publish the checked artifact with explicit tags
npm pack
npm publish ./qiao-qyn-dsh-tui-0.2.1-rc.5.tgz --access public --tag latest
npm dist-tag add @qiao-qyn/dsh-tui@0.2.1-rc.5 next
npm view @qiao-qyn/dsh-tui dist-tags --json
```

After publish, the dsh-tui bundle becomes available as `@qiao-qyn/dsh-tui@<version>`. The launcher reads `package.json#dsh.bundle.patch` to wire the bundle into profiles.

### 3.9 Git workflow

- `main` is the only long-lived branch. Releases are tagged `v0.1.0-rc.N`.
- Feature branches: `feat/<short-name>`, `fix/<short-name>`, `docs/<short-name>`.
- Commit messages: `type(scope): subject` (Conventional Commits). One subject, one change.
- PRs require green CI (typecheck + test + build).
- Don't commit generated files (`lib/`, `.tsbuildinfo`, `coverage/`). The `.gitignore` should already exclude them; if it doesn't, add it in the same PR.

### 3.10 i18n

The interface is bilingual; everything a contributor reads is English.

- **On-screen strings: English and Chinese, from one catalog.** Every string this UI can put on screen lives in `src/core/i18n.ts`, once per language. English is the source of truth — `EN` is typed as `Catalog`, so a key added without an English string fails to compile, and `tests/i18n.spec.ts` fails when the Chinese side is missing one. Components read strings through `useStrings()`, never as literals.
- **`/language` switches the chrome, not the conversation.** The command changes the language of the TUI's own text and nothing else. It does not instruct the model, does not touch the prompt, and does not appear in the session log as anything but a command entry. The choice persists in `~/.dsh/tui.json`.
- **Four things stay untranslated, deliberately.** Brand art (the whale, the wordmark, the slogan) is a logo. Key names (`Tab`, `Esc`, `Enter`) are what is printed on the keyboard. Plugin command descriptions come from another package's registry and are shown as written. Identifiers a plugin chose — producer names, form names, model and provider ids — are names, not prose.
- **`(+N more)` used to stay untranslated, and no longer does.** `src/render/message-layout.ts` is measured by `src/render/scroll.ts` and rendered by `MessageList`, and the two must agree on the row count to the character — so a language-dependent summary string would have meant threading the catalog into the scroll geometry. The fix was to stop returning a string. `outputPreview` returns `{ lines, hidden }`, the renderer draws `hidden` through `entries.hiddenLines(n)`, and every row it draws is `wrap="truncate"` — so the *height* stays language-independent even though the *text* is not. Reach for that shape whenever measurement and translation seem to be in conflict; `shellStatusKinds` is the same move.
- **Column width, not character count.** A CJK glyph occupies two terminal columns. Any string that is padded, centred, or truncated must be measured with `displayWidth` from `src/core/width.ts`. Counting characters lets a row through at twice its budget, the terminal wraps it, and Ink — which erases by logical line count — under-erases it on every redraw. See `docs/lessons/resize-reflow.md`.
- **README: bilingual.** English in `README.md`, Chinese in `README.zh.md`. Update both in the same PR.
- **Spec, comments, commit messages, PR descriptions: English.** Even when the surrounding repo uses Chinese for communication.

### 3.11 Dependencies

- Prefer the existing `dsh-*` peer tree. Don't reach for a new npm package when a peer already covers the need.
- Native modules need `pnpm approve-builds`. The current approval list: `node-pty`, `koffi`, `protobufjs`, `@deepseek-ai/dsh-subprocess-local`. Adding a new native module requires documenting it in the README.
- React/Ink ecosystem is open (`ink`, `ink-text-input`, etc.) but new UI deps should be justified in the PR description.
- `shiki` is a runtime dependency, imported dynamically rather than at boot (§1.9). It is a large package for what it does, and it is here because the alternative for TextMate-grammar-accurate highlighting is shipping and maintaining our own grammars. It is pure JavaScript — no native module, no `node-pty` — so it adds nothing to the approval list above, and a session that never renders a code block never pays for it.

### 3.12 Docs track code (in the same PR)

Code and docs ship in lockstep. A change to `src/` without a matching doc update is a bug, not a draft.

| Code change | Doc update |
|---|---|
| New `SessionEvent` type | `state.ts` case in `tests/state.spec.ts` + reducer contract section if it introduces a new rule |
| New slash command | `commands.ts` + `tests/commands.spec.ts` + slash-command table in `README.md` and `README.zh.md` |
| New `UiEntry` kind | `scroll.ts` `estimateEntryRows` + `MessageList.tsx` case + a row-count case in `tests/scroll.spec.ts` + Part 1 if it has a glyph or color |
| New on-screen string | `Catalog` in `src/core/i18n.ts` + **both** the `EN` and `ZH` entries (English alone does not compile; a missing translation fails `tests/i18n.spec.ts`) |
| New platform behavior (env, build step, native dep) | `README.md` "Use it" / "Develop it" + Windows callout if relevant |
| New color, glyph, border, layout rule | `docs/SPEC.md` Part 1 — Style |
| New milestone or completed feature | `docs/SPEC.md` Part 2 — Roadmap (move from planned to shipped) |
| New convention or rule | `docs/SPEC.md` Part 3 — Conventions |
| New contributor-facing note | This file (`AGENT.md`) |

The same rule ships with `AGENTS.md` rule 8, in summary form, for agents that only read `AGENTS.md`. Both are binding.

**Why `AGENTS.md` (not `AGENT.md` or `CLAUDE.md`).** Aider, Cursor, Continue, and several other tools look for the filename `AGENTS.md` (uppercase, plural) when an agent joins a repo. Using that exact name — instead of a tool-specific name like `CLAUDE.md` — means the same file is picked up by any agent, not just the one that created it. The `S` matters: tools match the filename literally.

---

## How to evolve this document

This file is the source of truth for the project's design contract.

**To change a rule:**
1. Open a PR that updates both the code and the relevant section of this file.
2. Get one approval from a project maintainer.
3. Land them in the same commit (small changes) or split into two commits (large changes, so one can be reverted without the other).

**To add a roadmap item:** add it to the earliest milestone it could plausibly fit in. Don't pre-commit to a release date — milestones slide; intent is what matters. Aspirational items live in their own section, not the dated milestones.

---

## Part 4 · The `!` shell escape

### 4.1 Syntax

A prompt line whose first non-space character is `!` is a shell escape, not a
message. `!!` is tested before `!`, because the shorter sigil is a prefix of the
longer one — checked the other way round, `!!ls` would run the command `!ls`.

| Input | Runs | Model sees |
|---|---|---|
| `!<command>` | yes | no |
| `!!<command>` | yes | command + output |
| `!cd <path>` | no subprocess — the TUI moves itself | always, either sigil |
| `!` alone | no | no — the row is the usage note |

The escape is refused, with a one-line note and no subprocess, when the command
is empty or another `!` command is still in flight. A note rather than a shell
row: nothing ran, so there is no command and no output to show.

### 4.2 The working directory

On rc.5, `!cd` calls `workingDirectory.set(agent, path)`. The service commits the directory for this session and supplies the model’s working-directory context. Shell subprocesses, file mentions, skill lookup and image attachments resolve against the same directory. Resuming another session restores its directory. The immutable header retains the original project. A minimal assembly without the directory service falls back to a process-local directory change and a TUI notice.

Only a line that is *entirely* a `cd` invocation is intercepted: `cd`, `cd ~`,
`cd -`, `cd <path>`, and one quoted operand. `cd src && ls` goes to the shell
whole, where its directory change dies with the child exactly as in a shell
script. The alternative is this parser holding an opinion about `&&`, `;`, `|`
and subshells in order to guess which half to keep.

### 4.3 The child process

- `stdio` is `['ignore', 'pipe', 'pipe']`. Never `inherit`: Ink owns the screen
  and raw-mode stdin, and a child sharing them would read the user's keystrokes
  out from under the prompt. Never a live stdin: a command waiting for input
  would wait forever against a terminal that will never give it any. `'ignore'`
  turns that hang into an immediate end-of-file.
- stdout and stderr are concatenated **in arrival order** into one stream, which
  is what a real terminal shows. Separating them would move a build's errors away
  from the lines that explain them.
- Shell: `$SHELL` or `/bin/sh` with `-c`; on Windows `%ComSpec%` or `cmd.exe`
  with `/d /s /c`.
- Timeout `SHELL_TIMEOUT_MS` (120s): POSIX commands have a separate process group,
  signalled with `SIGTERM`, then `SIGKILL` after 2 seconds, including same-group
  descendants after the shell closes. Windows terminates the tree with
  `taskkill /T /F` before the parent can be orphaned. A request already aborted
  never starts a subprocess. Independently daemonized processes are outside the
  POSIX process-group guarantee. Ctrl-C aborts the same way, and outranks both the turn-cancel and the
  exit branches of the interrupt dispatch — a `!` command can only be submitted
  while the agent is idle, so the two are never both running.
- Output cap `SHELL_MAX_BYTES` (128 KiB), measured in UTF-8 bytes because that
  is what the pipe delivers, and cut back to a whole code point so the result is
  never a lone surrogate half. The **head** is kept: a command that produces too
  much is almost always one whose interesting part is at the top. Hitting the cap
  does **not** kill the child — that would report an exit status the command
  never produced.

### 4.4 Approval, deliberately absent

`!` commands do not go through `ApprovalService`. That seam exists to gate what
the *model* does; a human who typed `!rm` already has a terminal, and asking them
to approve their own keystroke is ceremony, not safety.

### 4.5 The row

One `shell` `UiEntry`: the echoed command, the program's own output, and at most
one status row. Outcome lives in fields (`exitCode`, `signal`, `timedOut`,
`truncated`, `injected`) rather than baked into `output`, so the suffixes stay
translatable and the state layer stays free of presentation. `output` is the
program's bytes and is **never** translated.

A command that exited `0` with intact output gets no status row at all — it
reports success by having worked.

The status row is drawn `wrap="truncate"`, so it is exactly one row in every
language and at every width. That is what lets `scroll.ts` know a shell entry's
height without knowing which catalog is loaded; see §3.10 and AGENTS.md rule 12.

### 4.6 Out of scope

Interactive and full-screen commands (`vim`, `top`, `less`). Supporting them
means unmounting Ink, handing the terminal over with `stdio: 'inherit'`, and
remounting — including re-emitting a `<Static>` banner that by construction
writes once. Also out: shell history, path completion after `!`, and piping a
command's output into the next prompt.

### Terminal adapter boundary

`terminal/adapters/profiles.ts` is the pure registry of emulator policy and
host/transport detection. A profile is expected capability, not observed success.
An explicit `DSH_TUI_TERMINAL` override wins over environment hints; unknown
emulators use generic VT. tmux/screen, SSH and WSL are orthogonal overlays.
Remote image helpers are disabled unless `DSH_TUI_REMOTE_CLIPBOARD=host` explicitly
selects the execution host. `DSH_TUI_WSL_CLIPBOARD=windows` opts into Windows
clipboard interop. See [TERMINAL-ADAPTERS.md](TERMINAL-ADAPTERS.md) for rollout and
acceptance gates.

The shared input decoder streams paste bodies, buffers only incomplete protocol
prefixes, and isolates terminal replies from typing. It emits semantic pointer,
navigation, paste and key events. The boundary retains Ink-compatible legacy key
flags without importing private Ink parsers. Extended keyboard modes remain off.
One lifecycle owner restores wrapping, paste, mouse, cursor and alternate screen
on handoff/exit, with idempotent disposal and cleanup after failed entry.

The adapter service now owns the Ink input subscription through
`TerminalProvider`. Prompt, approval, task disclosure and history scrolling consume
semantic events. Bracketed paste is decoded incrementally, CRLF is normalized
across chunk boundaries, and pasted control sequences never trigger shortcuts.
Each event dispatch snapshots its subscribers so clearing a draft cannot also
arm application exit on the same Ctrl-C. Standalone Escape uses a 25 ms
sequence-disambiguation window. External-editor handoff clears partial input and
suspends/restores the same mode owner used at startup and exit.
Clipboard, notification and appearance requests use that service; SSH image
clipboard reads are disabled unless explicitly opted into the host clipboard.

`/terminal` reports the active adapter, environment evidence, clipboard host,
requested interaction mode and observed event categories. Labels are bilingual;
JSON fields remain stable machine identifiers. No clipboard contents or arbitrary
environment values are included. Every terminal defaults to selection/alternate
scrolling; mouse reporting is requested only after `/mouse on` (or F2).
`DSH_TUI_TERMINAL` overrides detection; it does not override native terminal key
bindings. Legacy prompt paste parsing is retired in favor of the adapter decoder.

Clipboard image reads do not lock ordinary draft editing or text paste. A single
measured status row shows import progress. Sending, external editing and session
selector entry wait for import completion without automatically sending later.
Idle Ctrl-C abandons both the draft and its pending image request; a late result
from an abandoned request or unmounted session cannot restore an attachment.

Content-addressed clipboard cache files are reused only after their bytes match
the requested image and their permissions are private. A corrupt entry is
atomically replaced, including when the cache has 64 entries; capacity checks
exclude the entry being replaced. Cache validation does not follow symlinks.

Terminal handoff disposal is final. If the UI closes before or during an
external editor, the late completion cannot re-enter the screen, restore raw
mode, reconnect input readers or repaint the unmounted App. SIGINT forwarding
cleanup runs on disposal and on editor completion, including rejected handoffs.

The input decoder isolates OSC, DCS, APC, PM and SOS control strings before
key dispatch. Only OSC accepts BEL as a terminator; other strings wait for ST.
The same rule applies after the bounded buffer enters discard mode. Protocol
reply payloads (including Kitty graphics replies) must never enter the draft.

Coalesced control-key bursts are decoded as individual semantic keys, preserving
their order; non-whitespace C0/DEL bytes must not become draft text. Bracketed
paste still treats all contents as text, and multiline unbracketed paste keeps
its existing newline normalization fallback.

### Running build provenance

`/terminal` includes `build`: package version, build-time Git commit and dirty
flag, requested launcher profile, real loaded module path and SHA-256. The path
and fingerprint come from the loaded bundle, never the user's working directory.
Installed-package detection recognizes complete `node_modules` path segments with
both Windows and POSIX separators.
`requestedProfile` is the explicit launcher argument (null when unspecified),
not a claim that a default profile was discovered. Installed node_modules and
source/local builds are distinguished. Missing build metadata is null; packaged
builds without Git remain usable. No environment dump or credential is included.

### Transcript browsing and contextual actions

F3 or `/search <text>` opens editable search results with highlighted previews,
arrow selection and Enter navigation. F4 opens message-first actions: navigate,
inspect full text, copy, recorded diff and export Markdown. Queries and export
paths remain free text. Esc returns one level or closes; Ctrl-C closes the
browser without cancelling the agent. The prompt stays mounted and retains its
draft. Opening/closing without selecting preserves the reading offset. Selecting
a hit expands collapsed tasks and navigates to the original message. Export
uses the selected message snapshot, not an index into a different history view.
The browser replaces the transcript viewport, using its measured height so
short terminals cannot grow a second scrolling screen. F3/F4 support both
legacy SS3 and numbered CSI encodings; native-terminal verification is pending.

### Focused attachment management

F5 opens a draft attachment list. Arrow keys select, Delete/Backspace removes
only the selected item (undoable with Ctrl-Z), Enter opens a local preview and
Esc closes. Draft text and other images survive. Reopening refreshes file
availability; submission still reads and validates the actual bytes. Preview
uses Preview on macOS or xdg-open on local Linux, without a shell. Remote,
WSL, multiplexer and unsupported hosts report unavailable rather than opening
an unrelated machine's viewer. Missing files and failed viewers are explicit.

### Selective file checkpoint contract

Implemented `/checkpoint` with guided known choices and free-text capture paths.
The complete boundaries and recovery flow are in [FILE-CHECKPOINTS.md](FILE-CHECKPOINTS.md).
Capture is explicit and local, limited to one regular file at a time. Restore
requires a sealed after-state, preview and confirmation, refuses changed files,
and retains both snapshots. It is not a rollback of external effects. Restore
is idle-only and assumes external writers are stopped; there is no force mode.

### Sequential session tabs

`/tabs` offers new/next/previous/close and known session IDs. More than one tab
adds a compact position count to the existing status row. Tabs retain order for
this process; drafts retain their per-session persistence. The runner switches
through its existing resume transaction and disposes the old owned handle.
Closing a tab never deletes the durable session and the last tab stays open.
Running tasks refuse switches. These are sequential tabs, not concurrent agents.
The verified runtime and remote-attachment boundary is in
[SESSION-LIFECYCLE.md](SESSION-LIFECYCLE.md); remote attachment remains unimplemented.

### Performance acceptance

[PERFORMANCE.md](PERFORMANCE.md) defines the 10k-entry and real Ink frame
benchmarks, explicit budgets and reproducible command. The measured baseline
passes without dropping durable history. Native GUI acceptance is separate;
`scripts/terminal-acceptance.mjs` emits only allowlisted environment facts and an
unfilled checklist, never fabricating observed native results.

### Final result hierarchy

The activity projection marks only the last assistant answer in a completed task
with view-only `finalOutput`. MessageList renders a bold foreground “assistant ·
result” header, keeping the role glyph and dimming provenance. Intermediate
steps retain their role accent. Headers truncate to one row, preserving the
existing scroll estimator contract. This field does not change reducer events,
model input, recorded history, failure visibility or responsive welcome states.

The reserved tail hint row advertises F3/F4/F5 when no queue or exit warning takes precedence; it adds no layout height.
