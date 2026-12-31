import { createSessionTabs } from './terminal/session-tabs.ts'
import { watchContextRequests } from './commands/context-view.ts'
import { createTerminalHandoff } from './terminal/handoff.ts'
import { editExternal, type EditExternally } from './terminal/external-editor.ts'
import { createTerminalService } from './terminal/adapters/service.ts'
import { supportsConsole } from './terminal/adapters/profiles.ts'
import { catalog } from './core/i18n.ts'
/**
 * The TUI runner Cordis plugin. It waits for the Loader to settle, creates
 * one long-lived Agent, and renders the Ink application. The Ink app drives
 * the conversation; the runner owns the process-lifetime promise.
 * @module @qiao-qyn/dsh-tui
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, writeFileSync } from 'node:fs'
import React from 'react'
import { render as inkRender } from 'ink'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { installModelSelection, type ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
// Empty type import carries the loader Context merge for the settlement await
// and the cordis EventMap merge for `session/event` and `agent/*`.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { appExit, service, type AppExit } from './core/services.ts'
import { shortId } from './commands/sessions.ts'
import { App } from './renderer.tsx'
import { installResizeOwner, type RepaintRef } from './terminal/resize.ts'
import { createSessionLibrary } from './terminal/session-library.ts'
import { createDraftRepository } from './terminal/drafts.ts'
import { installDiagnostics, type DiagnosticRef } from './terminal/diagnostics.ts'
import { branchSeed } from './commands/session-branch.ts'
import { planResume, requestFromEnv, type SwapSession, type SwapResult } from './commands/resume.ts'
import { readSettings } from './terminal/settings.ts'
import { resolveRenderMode } from './terminal/render-mode.ts'

/** Stable Cordis plugin name. */
export const name = 'tui-runner'

/** Core services required before the interactive REPL can boot. */
export const inject = ['agentDefaultModel', 'agents', 'sessions']

/** Plugin config. */
export interface Config {
  /**
   * Continue a stored session instead of starting a new one. `'last'` picks the
   * most recently created stored session; any other value is a session id.
   * Absent means a fresh session, and `DSH_TUI_RESUME` is consulted as a
   * fallback so a resume does not require editing a patch file.
   */
  resume?: string
}

export const Config: z<Config> = z.object({
  resume: z.string(),
})

/**
 * Process-facing effects of one run. Mirrors `dsh-headless` so future tests
 * can substitute captures, but the TUI keeps the live stdout/stdin here.
 */
interface TuiIo {
  stdout: { write(chunk: string): unknown }
  stderr: { write(chunk: string): unknown }
}

const RESIZE_LOG = '/tmp/dsh-tui-resize.log'
const resizeDebug = process.env['DSH_TUI_DEBUG_RESIZE'] === '1'
function resizeLog(message: string): void {
  if (!resizeDebug) return
  appendFileSync(RESIZE_LOG, `${new Date().toISOString()} ${message}\n`)
}

/** Streams the TUI writes to; tests substitute captures. */
export const internals: TuiIo = {
  stdout: process.stdout,
  stderr: process.stderr,
}

/** Report an unexpected direct-driver failure to stderr. */
function fail(io: TuiIo, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  io.stderr.write(`dsh-tui: ${message}\n`)
}

/**
 * Boot the Ink REPL against one freshly created Agent.
 * @param ctx - plugin context carrying the Agent, default model, and Session services.
 * @param config - validated plugin config; `resume` selects a stored session.
 */
async function run(ctx: Context, config: Config): Promise<void> {
  if (resizeDebug) writeFileSync(RESIZE_LOG, `${new Date().toISOString()} start\n`)
  // Ink needs raw mode on stdin to read keys and a TTY on stdout to know
  // how wide to draw. AGENTS.md rule 6 and docs/SPEC.md have always
  // required the runner to refuse without both; until now that was
  // satisfied by accident, because Ink itself threw from `useInput`. It
  // no longer does: `useInput` raises the failure inside a *passive
  // effect*, and since the banner moved into `<Static>` an error thrown
  // there is swallowed (Static's layout-effect `setState` re-entrantly
  // flushes passive effects, so the throw never reaches Ink's error
  // boundary). Ink would then sit mounted forever with no input, and the
  // observable failure would be a silent hang. A precondition we own
  // cannot be swallowed, trips before a Session is created, and says
  // something more useful than Ink's stdin advice.
  if (!process.stdin.isTTY) {
    throw new Error(
      'needs an interactive terminal — stdin is not a TTY. Run it from a terminal, or use the dsh-headless bundle for non-interactive work.',
    )
  }
  if (!process.stdout.isTTY) {
    throw new Error(
      'needs an interactive terminal — stdout is not a TTY. Piping the UI to a file or another process is not a supported mode.',
    )
  }
  // Read once, before anything else touches the terminal. The App takes the
  // language as a prop and owns it as state from there, so this is the only
  // place the process touches `~/.dsh/tui.json` on the way in; `/language`,
  // `/theme` and `/history` write it back out. It has moved up here because
  // the theme decides whether the appearance probe runs at all.
  const { language, theme, history, keybinds, mouse = 'auto', notifications = 'off', mode: savedMode } = readSettings()
  // `--inline`/`--screen` on the app command line beat the saved preference.
  const renderMode = resolveRenderMode(savedMode)
  // Inline mode needs the main buffer: the terminal's own scrollback, wheel and
  // selection own the transcript, so the alternate screen and `?1007` are never
  // entered. `resolveRenderMode` is the one place that decision is made.
  const inline = renderMode === 'inline'
  if (!supportsConsole(process.env, process.platform)) {
    throw new Error(catalog(language).output.unsupportedWindowsConsole)
  }
  // Asked here and read just before `render()`, with the loader await, the
  // resume plan, and agent creation in between — so the terminal's round trip
  // overlaps work that was happening anyway and costs the boot nothing. It has
  // to happen *before* Ink mounts, because after that stdin is Ink's and a
  // reply would be typed into the prompt; see `probeAppearance`.
  //
  // Only `auto` asks: an explicit `dark` or `light` has already decided, and a
  // probe nobody reads is not merely wasted — it is a data listener competing
  // with Ink's reader if the boot ever outruns the deadline.
  const terminalService = createTerminalService({ mouse, inline, write: text => internals.stdout.write(text) })
  const detecting = theme === 'auto'
    ? terminalService.detectAppearance({
      stdin: process.stdin,
      stdout: process.stdout,
    })
    : undefined
  // Hold the keyboard for the whole boot window.
  //
  // The probe returns the terminal to the mode it found, which at boot is
  // canonical with echo on — and everything between that and Ink's mount (the
  // loader await, the resume plan, agent creation) would otherwise run that
  // way. Keystrokes typed at a screen that looks ready are echoed by the tty
  // at the cursor, above the frame Ink has not drawn yet, and the ones typed
  // while the probe's listener was attached are swallowed into its buffer.
  // Raw mode silences the echo; pausing keeps the bytes queued in the
  // terminal rather than flowing into a stream nobody is reading, so the
  // first keystrokes land in the prompt once Ink mounts and reads. Ink sets
  // its own raw mode at mount and clears it at unmount; the release in the
  // finally below covers the paths that never get that far.
  let heldStdin = false
  try {
    process.stdin.setRawMode(true)
    process.stdin.pause()
    heldStdin = true
  } catch {
    // A stdin that refuses raw mode is the degraded case the probe already
    // tolerates: boot continues, and the boot window keeps its old behaviour
    // rather than failing a UI over an input preference.
  }

  try {
    // Loader siblings mount concurrently. Await the complete application before
    // creating an Agent so its scoped tools and adapters are not half-composed.
    await service(ctx, 'loader')?.await()
    const agents = service(ctx, 'agents')
    const defaultModel = service(ctx, 'agentDefaultModel')
    if (agents === undefined || defaultModel === undefined) return

    const selection = defaultModel.currentSelection()
    // The mutable ref that `installModelSelection` reads at prompt assembly.
    // Hoisted to `run()` scope so it can be passed to the App as a prop —
    // `/model` writes it here, and the next step picks it up.
    const ref: ModelSelectionRef = { current: selection, assembled: undefined }
    // Resolved before the agent exists, because the answer decides which factory
    // call makes it. A request that cannot be honoured does not stop the boot; it
    // becomes a notice the App shows, since anything written to stderr from here
    // is erased by the alternate screen.
    const plan = await planResume(ctx, config.resume ?? requestFromEnv())
    const setup = (agentCtx: Context): void => {
      installModelSelection(agentCtx, ref)
    }
    const agentOptions = { provider: selection.provider, model: selection.model }
    // The whole handle, not just `agent`: `dispose()` is what unwinds an agent's
    // scope, and `/resume` swapping one out mid-session has to call it or every
    // switch leaks the previous agent's listeners and tools. At boot the leak was
    // invisible, because process exit collected it.
    let handle = plan.kind === 'resume'
      ? await agents.resume({ resumeSessionId: plan.id, agentOptions, setup })
      : await agents.create({
        sessionId: SessionId(`tui-${randomUUID()}`),
        meta: { cwd: process.cwd() },
        agentOptions,
        setup,
      })

    // Ctrl-C is handled inside the App via Ink's useInput — Ink's raw mode
    // does not deliver SIGINT on Ctrl-C, so a process-level signal handler
    // is dead code. The exit function still lives here so AGENTS.md rule 7
    // ("no process.exit outside commands.ts and index.ts") is preserved:
    // the App calls it through a prop and never touches process.exit
    // itself. The dispatch logic is in `interrupt.ts`.
    const exitHook: AppExit = appExit(ctx) ?? ((code: number) => process.exit(code))

    const alternateScreen = process.stdout.isTTY
    let restoreDiagnostics: (() => void) | undefined
    let disposeTerminal: (() => void) | undefined
    let disposeContext: (() => void) | undefined
    try {
      terminalService.resume()
      // Filled in by the App's mount effect; the resize owner borrows it to
      // force the settled frame onto the screen. See `resize.ts`.
      const repaint: RepaintRef = { current: undefined }
      const diagnostics: DiagnosticRef = {}
      const drafts = createDraftRepository()
      const sessionLibrary = createSessionLibrary()
      // The probe was started before the hold, so its answer (or its deadline)
      // is already in by now under `auto`; an explicit preference never asked.
      // The App still receives the measurement — under `auto` it is what
      // `/theme` reports back.
      const detected = detecting === undefined ? undefined : await detecting
      // Assigned once Ink has mounted. `swapSession` is built before `instance`
      // exists but only ever called from a keystroke, long after.
      let redraw: () => void = () => {}
      const tabs = createSessionTabs(handle.agent.id)
      const publishHandle = async (next: typeof handle): Promise<SwapResult> => {
        const previous = handle
        handle = next
        tabs.open(next.agent.id)
        redraw()
        try {
          await previous.dispose()
          return { kind: 'switched', id: next.agent.id }
        } catch (error) {
          return { kind: 'switched', id: next.agent.id,
            notice: `Previous session cleanup failed: ${error instanceof Error ? error.message : String(error)}` }
        }
      }
      let switchingSession = false
      const performSwap: SwapSession = async (request) => {
        // Refused rather than cancelled: switching away would make the running
        // turn's output unreachable, and the user asking for another session is
        // not necessarily aware one is still going.
        if (handle.agent.status === 'running') return { kind: 'busy' }
        const target = await planResume(ctx, request)
        if (target.kind === 'fresh') {
          // A boot would start a fresh session here. Mid-session that would be a
          // far worse answer than doing nothing: the user still has the session
          // they were in, and throwing it away to honour a mistyped id is not a
          // trade they asked for.
          return { kind: 'refused', notice: target.notice ?? 'Cannot resume that session.' }
        }
        // `/resume` aimed at the session already on screen. Left to run, the
        // registry would reject a second agent on a live id, and the user would
        // get a registry error where the honest answer is "you are already here".
        if (target.id === handle.agent.id) return { kind: 'current', id: target.id }
        let next
        try {
          next = await agents.resume({ resumeSessionId: target.id, agentOptions, setup })
        } catch (error) {
          // The store listed it a moment ago, so this is a load or setup failure
          // rather than a bad id. Caught rather than left to the dispatcher's
          // rejection path because only here is it known that nothing was
          // swapped: the user still has the session they were in, and the
          // message can say so instead of reading like a lost transcript.
          return {
            kind: 'refused',
            notice: `Cannot resume ${target.id}: ${error instanceof Error ? error.message : String(error)}`,
          }
        }
        return await publishHandle(next)
      }
      const swapSession: SwapSession = async (request) => {
        if (switchingSession) return { kind: 'busy' }
        switchingSession = true
        try { return await performSwap(request) }
        finally { switchingSession = false }
      }
      const forkSession = async (turn?: number): Promise<SwapResult> => {
        if (switchingSession || handle.agent.status === 'running') return { kind: 'busy' }
        const persistence = service(ctx, 'sessionPersistence')
        if (!persistence) return { kind: 'refused', notice: 'Session persistence is unavailable.' }
        switchingSession = true
        let next: typeof handle | undefined
        const previous = handle
        try {
          const cut = previous.agent.session.seq
          await service(ctx, 'sessions')?.flush(previous.agent.session)
          const reader = await persistence.open(previous.agent.id, 'read')
          let seed
          try { seed = branchSeed((await reader.read(0, cut)).events, turn) }
          finally { await reader.close() }
          if (!seed) return { kind: 'refused', notice: `Turn ${turn} has no recorded ending.` }
          next = await agents.create({ sessionId: SessionId(`tui-${randomUUID()}`),
            ...seed, meta: { ...(previous.agent.session.header.cwd === undefined ? {} : { cwd: previous.agent.session.header.cwd }),
              parentSession: previous.agent.id, isSeeded: true },
            agentOptions: { ...agentOptions, ...ref.current }, setup })
          await service(ctx, 'sessions')?.flush(next.agent.session)
          const published = next
          next = undefined
          return await publishHandle(published)
        } catch (error) {
          await next?.dispose()
          return { kind: 'refused', notice: error instanceof Error ? error.message : String(error) }
        } finally { switchingSession = false }
      }
      const tabAction = async (action: string): Promise<SwapResult> => {
        if (switchingSession || handle.agent.status === 'running') return { kind: 'busy' }
        const current = handle.agent.id
        if (action === 'new') {
          switchingSession = true
          try {
            const next = await agents.create({ sessionId: SessionId(`tui-${randomUUID()}`),
              meta: { cwd: process.cwd() }, agentOptions: { ...agentOptions, ...ref.current }, setup })
            return await publishHandle(next)
          } catch (error) { return { kind: 'refused', notice: String(error) } }
          finally { switchingSession = false }
        }
        const closing = action === 'close'
        if (closing && tabs.list().length < 2) return { kind: 'current', id: current }
        const target = closing || action === 'next' || action === 'prev'
          ? tabs.target(current, action === 'prev' ? 'prev' : 'next') : action
        if (!tabs.list().includes(target)) return { kind: 'refused', notice: 'Unknown session tab.' }
        const result = await swapSession(target)
        if (closing && result.kind === 'switched') { tabs.close(current); redraw() }
        return result
      }
      const contextRequests = watchContextRequests(ctx, () => ({ id: handle.agent.id, seq: handle.agent.session.seq }))
      disposeContext = contextRequests.dispose
      const editExternally: EditExternally = (text) => {
        if (handle.agent.status === 'running' || switchingSession) return Promise.resolve({ kind: 'busy' })
        return editExternal(text, undefined, action => terminal.run(action,
          () => { terminalService.suspend() }, () => { terminalService.resume() },
        )).finally(() => {
          if (terminal.disposed) return
          instance.clear()
          instance.rerender(element())
          repaint.current?.(terminalService.clearSequence)
        })
      }
      const element = (): React.ReactElement =>
        React.createElement(App, {
          ctx,
          agent: handle.agent,
          exit: exitHook,
          repaint,
          diagnostics,
          contextRequest: contextRequests.read,
          editExternally,
          terminalService,
          pasteImage: terminalService.readClipboardImage,
          drafts,
          sessionLibrary,
          modelRef: ref,
          lang: language,
          themePref: theme,
          historyPref: history,
          keybinds,
          mouse,
          notifications,
          renderMode,
          onMousePreferenceChange: (next) => { terminalService.modes.setPreference(next) },
          swapSession,
          forkSession,
          tabs: { ids: tabs.list(), run: tabAction },
          ...detected === undefined ? {} : { appearance: detected },
          ...plan.kind === 'fresh' && plan.notice !== undefined ? { notice: plan.notice } : {},
          // A boot resume with the history hidden draws an empty transcript, and
          // an empty transcript after asking for a resume reads as a failure.
          // The notice says what actually happened, in English for the same
          // reason the boot notice is: the language preference has not been read
          // into the App yet, and this line is what it shows first.
          ...plan.kind === 'resume' && history === 'hide'
            ? { notice: `Resumed ${shortId(plan.id)} with its history hidden — the model still reads it. /history show draws it.` }
            : {},
        })
      const terminal = createTerminalHandoff(process.stdin, process.stdout)
      disposeTerminal = () => { terminal.dispose() }
      const instance = inkRender(element(), {
        stdin: terminal.stdin,
        stdout: terminal.stdout,
        stderr: terminal.stdout,
        exitOnCtrlC: false,
        // Providers finish discovery after the first frame and log through
        // console.error/warn. Ink must clear and replay its frame around those
        // writes or its cursor-relative eraser leaves the old top border.
        patchConsole: true,
      })
      restoreDiagnostics = installDiagnostics(diagnostics)
      redraw = () => { instance.rerender(element()) }
      // Resize repainting has exactly one owner and it lives outside React.
      // The primary screen never gets one: without the alternate screen there
      // is no frame of ours to repair.
      let detachResize: (() => void) | undefined
      if (alternateScreen && !inline) {
        detachResize = installResizeOwner({
          stdout: terminal.stdout,
          clear: instance.clear,
          rerender: () => { instance.rerender(element()) },
          repaint,
          log: resizeDebug ? resizeLog : undefined,
        })
      }
      instance.cleanup()
      await instance.waitUntilExit()
      detachResize?.()
      instance.unmount()
    } finally {
      disposeContext?.()
      disposeTerminal?.()
      // If Ink exits through an error, never leave the shell in the alternate
      // screen buffer — or in alternate scroll mode, which would leave the
      // user's wheel sending arrow keys to whatever runs next, or in bracketed
      // paste, which would make the next shell echo `[200~` around every paste,
      // or with autowrap disabled, which would truncate every long line the
      // shell prints from then on.
      restoreDiagnostics?.()
      terminalService.dispose()
      // no signal handler to detach
    }
  } finally {
    // Release the boot hold on every path, including the ones that never reach
    // Ink (a loader failure, a resume that could not load). On the paths that
    // do, Ink's unmount has already restored the mode and this is idempotent;
    // on the ones that do not, the shell is about to be handed back a raw
    // keyboard, where every keystroke arrives unbuffered and unechoed — the
    // state Ink is expected to undo, undone here instead.
    if (heldStdin) {
      try {
        process.stdin.setRawMode(false)
      } catch {
        // Nothing further to try: the same refusal that made the hold partial
        // makes the release partial, and the frame is done either way.
      }
    }
  }
}

/**
 * Mount the interactive terminal driver. The runner is an ordinary Cordis
 * plugin: it consumes the Agent/Session services and the launcher-provided
 * `ctx.appExit` (read through the global store, never via property proxy).
 * @param ctx - plugin context carrying core services and the launcher exit hook.
 * @param config - validated config.
 */
export function apply(ctx: Context, config: Config): void {
  const io: TuiIo = { stdout: internals.stdout, stderr: internals.stderr }
  void run(ctx, config).catch((error: unknown) => {
    fail(io, error)
    const exit = appExit(ctx)
    if (exit !== undefined) exit(1)
    else process.exit(1)
  })
}
