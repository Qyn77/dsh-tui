import { createTerminalService } from '../src/terminal/adapters/service.ts'
import type { TerminalId } from '../src/terminal/adapters/profiles.ts'
/**
 * A fake TTY pair for frame-level tests: render the real `App` into a
 * string buffer, feed it keystrokes, and read the pixels back.
 *
 * Unit tests over the layout modules cannot see the bugs these harness
 * users care about — a window sliced by entry count while the box clips by
 * row, a key handler compared against a string Ink never delivers, a box
 * that grows past its cap because Ink re-wrapped a row. All of those are
 * properties of the composed frame.
 * @module @qiao-qyn/dsh-tui/tests/fake-tty
 */

import { recordedEvents, recordedSession } from './recorded-session.ts'
import { EventEmitter } from 'node:events'
import React from 'react'
import { render } from 'ink'
import { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createUserMessage, LlmAttemptId } from '@deepseek-ai/dsh-llm'
import type { SkillDefinition, SkillSummary } from '@deepseek-ai/dsh-skill'
import { App } from '../src/renderer.tsx'
import type { Lang } from '../src/core/i18n.ts'
import type { Appearance, ThemePref } from '../src/terminal/theme.ts'
import type { KeybindPref } from '../src/prompt/vim.ts'

/** Built, never quoted: an invisible ESC byte in source is unreviewable. */
export const ESC = String.fromCharCode(27)

/** A stdout that records every frame Ink writes instead of drawing it. */
export interface FakeStdout extends EventEmitter {
  columns: number
  rows: number
  isTTY: boolean
  write: (chunk: string) => boolean
  frames: string[]
}

export function fakeStdout(columns: number, rows: number): FakeStdout {
  const out = new EventEmitter() as FakeStdout
  out.columns = columns
  out.rows = rows
  // Claims a TTY because the runner refuses to boot without one, so every
  // production frame is drawn on the TTY branch. A fake without it sent the
  // App down the `<Static>` banner path, which no real run takes.
  out.isTTY = true
  out.frames = []
  out.write = (chunk: string) => {
    out.frames.push(chunk)
    return true
  }
  return out
}

/**
 * A stdin that claims to be a TTY *and* can be fed keystrokes the way Ink
 * actually consumes them: Ink 5 attaches a `readable` listener and drains
 * `stdin.read()` in a loop, so a fake that only emits `data` delivers
 * nothing at all. Queue the chunk, hand it out once from `read()`, then
 * report empty.
 */
export function fakeTtyStdin(): NodeJS.ReadStream & { send: (data: string) => void } {
  const queue: string[] = []
  const stdin = new EventEmitter() as never as NodeJS.ReadStream & { send: (data: string) => void }
  return Object.assign(stdin, {
    isTTY: true,
    setEncoding: () => stdin,
    setRawMode: () => stdin,
    read: () => queue.shift() ?? null,
    ref: () => stdin,
    unref: () => stdin,
    resume: () => stdin,
    pause: () => stdin,
    send: (data: string) => {
      queue.push(data)
      ;(stdin as unknown as EventEmitter).emit('readable')
    },
  })
}

/**
 * Strip SGR/cursor escapes so assertions read the visible characters.
 *
 * The `ESC` prefix is part of the match on purpose. Without it the pattern
 * consumes only the `[2J` half of `\x1b[2J` and leaves the bare ESC byte
 * behind, so `screen()` returned a string that looked visually clean but still
 * carried one invisible character per escape — enough to skew any assertion
 * that measures a width or compares a whole line. `ESC` is built with
 * `String.fromCharCode` rather than written literally so this file holds no
 * raw control character.
 */
export const strip = (frame: string): string =>
  frame.replace(new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g'), '')

/**
 * Seed a session with `turns` question/answer pairs. Two entries per turn,
 * each labelled with its turn number so a frame assertion can name the
 * oldest and the newest row without counting rows. The numbers are
 * zero-padded because `answer 1` is a substring of `answer 10`, and an
 * assertion that passes on the wrong row is worse than no assertion.
 *
 * `id` defaults to one shared value, which is what almost every caller wants.
 * A test about *switching* sessions has to override it: the projection re-seeds
 * on a change of session id, so two sessions sharing one id would exercise the
 * unchanged path and prove the opposite of what such a test claims.
 *
 * Every session opens with the permission knobs `dsh-permission-presets` writes
 * while constructing one that carries none, because in the assemblies this
 * package actually ships in, every session does. The fixture used to start with
 * an empty log, and that gap cost a shipped regression: `approval/policy` drew
 * an entry, an entry at boot takes the splash banner away (`renderer.tsx` draws
 * it only while there are none), and no test could see it because no test had
 * the seed. Two of these three events are not in `isRenderable`; the third is
 * handled in `onApprovalPolicy`.
 */
export function seedSession(turns: number, id = 'tui-frame'): Session {
  const session = recordedSession(id)
  // `permission/preset` and `sandbox/mode` belong to a package this build does
  // not depend on, so they are not in the typed event map. The cast widens the
  // call rather than detaching the method: `Session.append` uses `this`, so a
  // hoisted reference to it would seed nothing and fail 200 frame tests at once.
  const write = (type: string, data: unknown): void => {
    (session.append as (t: string, d: unknown) => void).call(session, type, data)
  }
  write('permission/preset', { preset: 'workspace-write' })
  write('sandbox/mode', { mode: 'workspace-write' })
  write('approval/policy', { policy: 'ask' })
  for (let turn = 1; turn <= turns; turn += 1) {
    session.append('turn/start', { turn })
    session.append('step/start', { turn, step: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `question ${String(turn).padStart(2, '0')}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: `answer ${String(turn).padStart(2, '0')}` }],
        source: { provider: 'p', model: 'm' },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return session
}

/** Read the detached test session through the same bounded handle as production. */
export function provideHistory(ctx: Context, current: () => Session, reading?: Promise<void>): void {
  ctx.provide('sessionPersistence', {
    open: async () => {
      const session = current()
      return {
        read: async (offset: number, length: number) => {
          await reading
          return { events: recordedEvents(session).slice(offset, offset + length) }
        },
        close: async () => {},
      }
    },
  } as never)
}

/** A mounted `App` under test. */
export interface Painted {
  /** The last frame Ink wrote, escapes removed. */
  screen: () => string
  /** Every rendered frame, including intermediate effect-driven layouts. */
  frames: () => string[]
  /**
   * Every chunk written to stdout, joined, escapes **kept**. `screen()` is the
   * right tool for asking what is on the terminal; this one is for asking what
   * was sent to it — a redraw is an escape sequence followed by a frame, and
   * both halves are invisible to a stripped last-frame read.
   */
  written: () => string
  /** Feed a chunk of stdin and let React settle. */
  send: (data: string) => Promise<void>
  /**
   * Feed one `agent/assistant-stream` delta the way the model does, then settle.
   *
   * Streaming is the one thing the App does that no keystroke can provoke, and
   * `paintApp`'s agent double never produces a turn on its own. Appending to
   * the real `Session` and emitting `session/event` is exactly the path the
   * session plugin takes, so what lands on the frame is what a live answer
   * would land there.
   */
  stream: (text: string, at?: { turn?: number; step?: number }) => Promise<void>
  /** Seal the streamed turn, the way `assistant/message` does. */
  finalize: (text: string, at?: { turn?: number; step?: number }) => Promise<void>
  /**
   * Append any session event and publish it, for the entry kinds that neither
   * a keystroke nor an assistant turn can produce. `plan/mode` is the first:
   * it comes from a plugin this package does not depend on, so the only way to
   * see how the TUI draws it is to write one into the log by hand.
   *
   * `options` reaches `Session.append` untouched. Surface-eligible events
   * (`user/message`, `assistant/message`) are rejected without a `surfaceOp`,
   * so a test writing one by hand has to say where it goes on the surface.
   */
  append: (type: string, data: unknown, options?: unknown) => Promise<void>
  /**
   * Let React settle again without sending anything. `!` commands finish on
   * their own schedule — a real subprocess outlives the default settle — so a
   * frame assertion about one has to be able to wait for it.
   */
  settle: (ms?: number) => Promise<void>
  /**
   * The context the App was mounted on, for the events that arrive as Cordis
   * dispatches rather than as session events — `approval/request` is a
   * waterfall on this, not a row in the log.
   */
  ctx: Context
  /** The agent double the App was mounted with, to address such a request to. */
  agent: unknown
  unmount: () => void
}

/** How to mount the `App` for a frame test. */
export interface PaintOptions {
  terminalProfile?: TerminalId
  contextRequest?: import('../src/commands/context-view.ts').ContextRequestReader
  editExternally?: import('../src/terminal/external-editor.ts').EditExternally
  pasteImage?: import('../src/attachments/clipboard-image.ts').PasteImage
  sessionLibrary?: import('../src/terminal/session-library.ts').SessionLibrary
  drafts?: import('../src/terminal/drafts.ts').DraftRepository
  inbox?: import('@deepseek-ai/dsh-agent').Inbox
  directory?: Pick<import('@deepseek-ai/dsh-working-directory').WorkingDirectoryService, 'get' | 'set'>
  /** Question/answer pairs to seed the log with. Default 0 (banner only). */
  turns?: number
  rows?: number
  columns?: number
  /** A boot notice for the App to show above the first turn. Default none. */
  notice?: string
  /**
   * Whether stdout claims a TTY. Defaults to true, matching every real run —
   * the runner refuses to boot without one. Pass false to exercise the
   * `<Static>` banner fallback the App keeps for a stdout that does not.
   */
  tty?: boolean
  /**
   * The interface language to mount in. Defaults to English — the same default
   * the App applies when the prop is omitted, so every other test in this suite
   * asserts English frames without knowing this option exists.
   */
  lang?: Lang
  /**
   * Which way the terminal's background reads. Defaults to `dark`, matching the
   * App's own default, so every existing frame test paints what it always did.
   */
  appearance?: Appearance
  /** What `/theme` should report as the current setting. Defaults to `auto`. */
  themePref?: ThemePref
  /**
   * Which keymap the prompt boots on. Defaults to `default`, so every existing
   * frame test types into the readline editor it always did.
   */
  keybinds?: KeybindPref
  /**
   * Stand-in for `agent.inject`. Defaults to a no-op; pass a spy to assert what
   * a `!!` escape queued for the model.
   */
  inject?: (message: unknown) => void
  /**
   * Stand-ins for `agent.steer` and `agent.followup`, which are the two ways a
   * submitted line can reach the model. Both default to no-ops; a test that
   * cares which one ran has to pass both, because the whole assertion is that
   * exactly one of them fired.
   */
  steer?: (message: unknown) => void
  followup?: (message: unknown) => void
  /** Stand-in for `agent.cancel`. Defaults to a no-op. */
  cancel?: (cause: unknown) => void
  /**
   * Skill names to mount a fake `skills` registry with. Every skill is
   * user-invocable, describes itself as `does <name>`, and loads a body of
   * `body of <name>` on `get()`. The default fixture includes `clear`, the
   * built-in name a dropped-in skill must never shadow, so the precedence rule
   * is exercised in every mount that opens the picker. Pass `[]` for a registry
   * that discovered nothing.
   */
  skills?: readonly string[]
  /**
   * Effective permission-preset word to mount a fake `sessionProjections`
   * service for. The registry's `permissions` snapshot reports it as current
   * alongside the three dsh-base table keys, the same way
   * `dsh-permission-presets` presents them. Omitted entirely when no value is
   * given — most mounts have no projection service and must draw no chip.
   */
  preset?: string
  /**
   * Plugin command descriptors to mount a fake `ctx.commands` registry with.
   * Each descriptor answers `list()`; its optional handler receives the raw
   * line `/permission` submits and its returned text becomes the command's
   * output. Omitted entirely in most mounts — no registry means plugin names
   * fall through to `unknown`.
   */
  registryCommands?: ReadonlyArray<{ name: string; description?: string; handler?: (raw: string) => string }>
  /**
   * Model ids to mount a fake `llm` service with, advertised to the current
   * provider's `listModels()` in the given order, each describing itself as
   * `name of <id>`. Omitted by default — most mounts have no llm service,
   * which is one of the two states the `/model ` picker must degrade from
   * (the other is an empty catalogue, `models: []`).
   */
  models?: readonly string[]
  /** Alternate-screen frame (default) or main-buffer inline transcript. */
  renderMode?: import('../src/terminal/render-mode.ts').RenderMode
  /**
   * Ink's `debug` render mode, on by default because it writes each frame as
   * one plain chunk and that is what makes `screen()` readable.
   *
   * Pass `false` when the test is about *writing* rather than about content.
   * Debug mode returns early in `onRender` before `lastOutput` is assigned
   * (`ink/ink.js`), so `useStdout().write` — which re-emits `lastOutput` after
   * its payload — emits nothing to re-emit. A redraw looks like a screen clear
   * with no frame behind it, which is precisely the bug the caller is trying
   * to prove absent. Without debug, frames arrive as `log-update` chunks:
   * still greppable through `strip`, just noisier.
   */
  debug?: boolean
}

const selection = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }

/**
 * A fake `ctx.sessionProjections` with only the `permissions` unit, mirroring
 * dsh-permission-presets' dsh-base table. Every snapshot is a fresh object
 * with the same contents, as the real registry returns a fresh cut per read.
 */
function fakeProjections(preset: string) {
  const select = {
    currentValue: preset,
    options: [
      { value: 'read-only', name: 'Read-only' },
      { value: 'workspace-write', name: 'Workspace write' },
      { value: 'danger-full-access', name: 'Danger: full access' },
    ],
  }
  return {
    current: () => preset,
    catalog: () => ({ options: select.options }),
  }
}

/** Default catalog for the fake registry; `clear` is the built-in-shadow case. */
const DEFAULT_SKILLS = ['review', 'refresh', 'changelog', 'clear'] as const

/** Build one user-invocable summary, the same shape the fs provider emits. */
function skillSummary(name: string): SkillSummary {
  return {
    name,
    description: `does ${name}`,
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'project-dsh',
    provider: 'fs',
  }
}

/**
 * A fake `ctx.skills` over a fixed name list: an immediately-complete
 * `snapshot()` and a `get()` that loads a body for any name the snapshot
 * advertised. Mirrors the `fakeCatalog` of skill-runner.spec.ts.
 */
function fakeSkills(names: readonly string[]) {
  const skills = names.map(skillSummary)
  return {
    snapshot: () => Promise.resolve({ skills: [...skills], complete: true }),
    get: (name: string): Promise<SkillDefinition | undefined> => {
      const found = skills.find(s => s.name === name)
      return Promise.resolve(found ? { ...found, content: `body of ${name}` } : undefined)
    },
  }
}

/** Mount the real `App` against a fake TTY of the given size. */
export async function paintApp(
  {
    turns = 0, rows = 40, columns = 100, notice, tty = true, lang = 'en', inject, debug = true,
    appearance = 'dark', themePref = 'auto', keybinds = 'default', steer, followup, cancel,
    skills = DEFAULT_SKILLS, preset, directory, inbox, registryCommands: pluginCommands, models, drafts, sessionLibrary,
    pasteImage, editExternally, contextRequest, terminalProfile, renderMode,
  }: PaintOptions = {},
): Promise<Painted> {
  const stdout = fakeStdout(columns, rows)
  stdout.isTTY = tty
  const stdin = fakeTtyStdin()
  const ctx = new Context()
  if (directory) ctx.provide('workingDirectory', directory as never)
  // Per-mount copy: `saveSelection` mutates it, and the module-level default
  // is shared by every test in a file.
  const current = { ...selection }
  ctx.provide('agentDefaultModel', {
    // A fresh object per read: the App holds the selection in state and
    // `refreshSelection` re-reads it, so returning the same mutated reference
    // would leave a switch invisible to React's identity check.
    currentSelection: () => ({ ...current }),
    saveSelection: (next: { provider: string; model: string }) => {
      current.provider = next.provider
      current.model = next.model
    },
  } as never)
  if (models !== undefined) {
    ctx.provide('llm', {
      // One route for the fake: the mount's selection provider. A test that
      // wants a second route provides its own `llm` through `inject`.
      listProviders: () => [{ id: selection.provider, name: 'Fake Provider' }],
      listModels: (provider: string) => Promise.resolve(
        provider === selection.provider
          ? models.map(id => ({ provider, id, name: `name of ${id}` }))
          : [],
      ),
    } as never)
  }
  ctx.provide('skills', fakeSkills(skills) as never)
  if (preset !== undefined) {
    ctx.provide('permissionPresets', fakeProjections(preset) as never)
  }
  if (pluginCommands !== undefined) {
    ctx.provide('commands', {
      list: () => pluginCommands.map(({ name, description = '' }) => ({ name, description })),
      // The runtime parses the name off the raw line itself; a line that
      // matches no descriptor comes back `undefined` so dispatch calls it
      // unknown. The fake mirrors that for the one name it knows.
      execute: (_agent: unknown, raw: string) => {
        const descriptor = pluginCommands.find(c => raw === `/${c.name}` || raw.startsWith(`/${c.name} `))
        if (descriptor === undefined || descriptor.handler === undefined) return Promise.resolve(undefined)
        return Promise.resolve({
          descriptor,
          result: { kind: 'success', text: descriptor.handler(raw) },
        })
      },
    } as never)
  }
  const session = seedSession(turns)
  provideHistory(ctx, () => session)
  let revision = 0
  let index = 0
  let streaming = false
  // The double's status tracks the turn boundaries a test appends, rather
  // than sitting at 'idle' forever. `handleInterrupt` reads `agent.status`
  // while the frame reads the reducer's, and a double where the two disagree
  // would let a Ctrl-C test pass for the wrong reason.
  let running = false
  const agent = {
    inbox,
    id: session.id,
    session,
    get status() { return running ? 'running' : 'idle' },
    cancel: cancel ?? (() => {}),
    followup: followup ?? (() => {}),
    steer: steer ?? (() => {}),
    inject: inject ?? (() => {}),
    whenIdle: () => Promise.resolve(),
    on: () => () => {},
  }
  const instance = render(
    React.createElement(App, {
      ctx,
      agent: agent as never,
      contextRequest,
      editExternally,
      pasteImage,
      terminalService: createTerminalService({
        env: { ...process.env, ...(terminalProfile ? { DSH_TUI_TERMINAL: terminalProfile } : {}) },
        inline: renderMode === 'inline',
      }),
      ...renderMode === undefined ? {} : { renderMode },
      drafts,
      sessionLibrary,
      exit: () => {},
      lang,
      appearance,
      themePref,
      keybinds,
      ...notice === undefined ? {} : { notice },
    }),
    {
      stdout: stdout as never,
      stdin: stdin,
      patchConsole: false,
      exitOnCtrlC: false,
      debug,
    },
  )
  const settle = (ms = 30): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
  /** Publish the event just appended, the way the session plugin would. */
  const emitLast = async (): Promise<void> => {
    const event = recordedEvents(session).at(-1)
    if (event === undefined) throw new Error('nothing was appended')
    ctx.emit('session/event', session, event)
    await settle()
  }
  await settle()
  return {
    ctx,
    agent,
    screen: () => strip(stdout.frames.at(-1) ?? ''),
    frames: () => stdout.frames.map(strip),
    written: () => stdout.frames.join(''),
    settle,
    async send(data: string) {
      stdin.send(data)
      await settle()
    },
    async stream(text: string, { turn = 1, step = 1 } = {}) {
      const attemptId = LlmAttemptId('frame')
      if (!streaming) {
        index = 0
        ctx.emit('agent/assistant-stream', { agent: agent as never,
          frame: { type: 'start', revision: ++revision, attemptId, turn, step } })
        streaming = true
      }
      ctx.emit('agent/assistant-stream', { agent: agent as never, frame: {
        type: 'chunk', revision: ++revision, attemptId, index: index++, time: 0,
        chunk: { type: 'text-delta', index: 0, text },
      } })
      await settle()
    },
    async finalize(text: string, { turn = 1, step = 1 } = {}) {
      streaming = false
      session.append('assistant/message', {
        stream: [],
        turn,
        step,
        message: createAssistantMessage({
          content: [{ type: 'text', text }],
          source: { provider: 'p', model: 'm' },
        }),
      }, { surfaceOp: 'append' })
      await emitLast()
    },
    async append(type, data, options) {
      // The event map is closed over types this package declares; the whole
      // point here is to write one it does not, so the signature is widened
      // rather than the argument cast into it.
      if (type === 'turn/start') running = true
      if (type === 'turn/end') running = false
      ;(session.append as (t: string, d: unknown, o?: unknown) => void)(type, data, options)
      await emitLast()
    },
    unmount: () => { instance.unmount() },
  }
}
