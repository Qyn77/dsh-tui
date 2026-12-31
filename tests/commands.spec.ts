import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
/**
 * Slash command dispatch. The commands run asynchronously against a real Cordis
 * context (minimal: only the services each command consults) and a real
 * Agent-shaped stand-in, then assert the `CommandResult` and the recorded
 * process effects.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Session, SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { dispatch, filterCommands, registryCommands, type CommandResult, type CommandContext } from '../src/commands/commands.ts'
import { createTerminalService } from '../src/terminal/adapters/service.ts'
import { catalog } from '../src/core/i18n.ts'
import type { UiState } from '../src/core/types.ts'
import { OSC52_MAX_BYTES, osc52 } from '../src/commands/clipboard.ts'
import { EXPANDED_MAX_LINES, PREVIEW_MAX_LINES } from '../src/render/message-layout.ts'
import { MAX_SESSION_ROWS } from '../src/commands/sessions.ts'

interface Stand {
  ctx: Context
  exits: number[]
}

function makeStand(): Stand {
  const ctx = new Context()
  const exits: number[] = []
  ctx.provide('appExit', (code: number) => { exits.push(code) })
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
  } as never)
  return { ctx, exits }
}

function handledText(result: CommandResult): string | undefined {
  expect(result.kind).toBe('handled')
  return result.kind === 'handled' ? result.message : undefined
}

function emptyState(): UiState {
  return { entries: [], status: 'idle', currentTurn: 0 }
}

/**
 * A real `Session`, because `/context` reads `requestContext()` off it. The
 * other commands never touch the session, but `Agent.session` is not optional
 * in the type — an agent stand-in without one would only be papering over the
 * cast, and `/context` would crash on it exactly as it did the first time.
 */
function makeSession(): Session {
  return Session.create(SessionId('tui-test'))
}

function makeCommand(overrides?: Partial<CommandContext>): { cmd: CommandContext; reset: ReturnType<typeof vi.fn> } {
  const stand = makeStand()
  const reset = vi.fn()
  const cmd: CommandContext = {
    ctx: stand.ctx,
    agent: { id: 'tui-1' as never, session: makeSession() } as never,
    resetView: reset,
    setModel: vi.fn().mockResolvedValue(undefined),
    refreshSelection: vi.fn(),
    state: emptyState(),
    ...overrides,
  }
  return { cmd, reset }
}

/**
 * Build a CommandContext whose `ctx` has no `appExit` service registered.
 * Cordis `Context` has no public unregister for provided services, so we
 * construct a separate `Context` and only install the services the dispatch
 * path consults before falling back to `process.exit`.
 */
function makeStandWithoutExit(): Context {
  const ctx = new Context()
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
  } as never)
  return ctx
}

describe('slash command dispatch', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('validates context inspection commands without calling prompt assembly or mutating the session', async () => {
    const { cmd } = makeCommand()
    const inspectContext = vi.fn()
    const before = cmd.agent.session.seq
    const live = { ...cmd, inspectContext }
    const request = await dispatch('/context request', live)
    expect(request.kind).toBe('handled')
    if (request.kind === 'handled') expect(request.message).toContain('No loop request captured')
    const view = await dispatch('/context view', live)
    expect(view.kind).toBe('handled')
    if (view.kind === 'handled') expect(view.message).toContain('No effective messages')
    const tools = await dispatch('/context view tools', live)
    expect(tools.kind).toBe('handled')
    if (tools.kind === 'handled') expect(tools.message).toContain('Opened read-only')
    expect(inspectContext).toHaveBeenCalledWith('/context view tools', expect.stringContaining('Tool declarations'))
    for (const input of ['/context bad', '/context view 0', '/context view 999', '/context view 1 extra']) {
      const result = await dispatch(input, live)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') expect(result.message).toContain('/context view [N|tools]')
    }
    expect(cmd.agent.session.seq).toBe(before)
  })

  it('context view reads the canonical replaced surface rather than the expanded human transcript', async () => {
    const { cmd } = makeCommand()
    const session = cmd.agent.session
    const old = session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'shadowed old content' }] }), { surfaceOp: 'append' })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'effective compacted summary' }] }),
      { surfaceOp: { op: 'replace', startSeq: old.seq, endSeq: old.seq }, sourceEventSeqs: [old.seq] })
    const before = session.seq
    const result = await dispatch('/context view', cmd)
    expect(result.kind).toBe('handled')
    if (result.kind === 'handled') expect(result.message).toContain('effective compacted summary')
    if (result.kind === 'handled') expect(result.message).not.toContain('shadowed old content')
    expect(session.seq).toBe(before)
  })

  it('lists and mutates only pending next-turn messages by stable identity', async () => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'later' }] })
    const inbox = { nextTurn: [message], nextStep: [], replace: vi.fn().mockReturnValue(true),
      remove: vi.fn().mockReturnValue(false), splice: vi.fn() }
    const { cmd } = makeCommand()
    const live = { ...cmd, agent: { ...cmd.agent, inbox } as never }
    expect(handledText(await dispatch('/queue', live))).toContain(message.id)
    await dispatch(`/queue edit ${message.id} new task`, live)
    expect(inbox.replace).toHaveBeenCalledWith(message.id, expect.objectContaining({ id: message.id }))
    expect(await dispatch(`/queue remove ${message.id}`, live)).toMatchObject({ failed: true })
    await dispatch('/queue clear', live)
    expect(inbox.splice).toHaveBeenCalledWith('next-turn', 0, 1, [])
    const enqueueText = vi.fn().mockResolvedValue(undefined)
    await dispatch('/queue add next task', { ...live, enqueueText })
    expect(enqueueText).toHaveBeenCalledWith('next task')
    expect(await dispatch('/queue edit bad', live)).toMatchObject({ failed: true })
    expect(await dispatch('/queue', cmd)).toMatchObject({ failed: true })
  })

  it('sets and tests task notifications without waking the agent', async () => {
    const { cmd } = makeCommand()
    const setNotificationMode = vi.fn()
    const testNotification = vi.fn()
    await dispatch('/notify desktop', { ...cmd, setNotificationMode })
    expect(setNotificationMode).toHaveBeenCalledWith('desktop')
    await dispatch('/notify test', { ...cmd, testNotification })
    expect(testNotification).toHaveBeenCalledOnce()
    expect(await dispatch('/notify bad', cmd)).toMatchObject({ failed: true })
  })

  it('branches only through the runner and validates the selected turn', async () => {
    const { cmd } = makeCommand()
    const forkSession = vi.fn().mockResolvedValue({ kind: 'switched', id: 'child' })
    expect(handledText(await dispatch('/branch 2', { ...cmd, forkSession }))).toContain('child')
    expect(forkSession).toHaveBeenCalledWith(2)
    expect(await dispatch('/branch bad', { ...cmd, forkSession })).toMatchObject({ failed: true })
    expect(forkSession).toHaveBeenCalledOnce()
  })

  it('offers recovery without automatically replaying completed tools', async () => {
    const { cmd } = makeCommand()
    const followup = vi.fn()
    const restoreDraft = vi.fn()
    const state: UiState = { status: 'idle', currentTurn: 1, lastReason: { kind: 'interrupted' }, entries: [
      { kind: 'user', message: createUserMessage({ content: [{ type: 'text', text: 'original request' }], source: { kind: 'user' } }) },
    ] }
    const agent = { ...cmd.agent, status: 'idle', followup } as never
    expect(handledText(await dispatch('/retry', { ...cmd, state, agent }))).toContain('/retry continue')
    expect(followup).not.toHaveBeenCalled()
    await dispatch('/retry continue', { ...cmd, state, agent })
    expect(followup).toHaveBeenCalledOnce()
    await dispatch('/retry draft', { ...cmd, state, agent, restoreDraft })
    expect(restoreDraft).toHaveBeenCalledWith('original request')
    expect(handledText(await dispatch('/retry', cmd))).toContain('No failed')
  })

  it('reports task-scoped file changes and commands from full history', async () => {
    const { cmd } = makeCommand()
    const source: UiState = { ...emptyState(), tasks: [{ turn: 1, startIndex: 0, endIndex: 1 }], entries: [{ kind: 'tool',
      callId: 'call' as never, name: 'edit', args: '{"command":"pnpm test"}', turn: 1, step: 1, status: 'error',
      resultMeta: { diffs: [{ path: 'file.ts', oldText: 'old', newText: 'new' }] } }] }
    const output = handledText(await dispatch('/changes 1', { ...cmd, exportState: source }))
    expect(output).toContain('file.ts · +1 −1')
    expect(output).toContain('[error] pnpm test')
    expect(output).toContain('/inspect 1')
    expect(await dispatch('/changes 99', { ...cmd, exportState: source })).toMatchObject({ failed: true })
    expect(await dispatch('/changes', { ...cmd, historyReady: false })).toMatchObject({ failed: true })
  })

  it('renders persisted file diffs and rejects unknown entry numbers', async () => {
    const { cmd } = makeCommand()
    expect(handledText(await dispatch('/diff', cmd))).toContain('No recorded')
    expect(await dispatch('/diff 99', cmd)).toMatchObject({ failed: true })
  })

  it('searches and addresses older transcript entries', async () => {
    const { cmd } = makeCommand()
    const state: UiState = { entries: [{ kind: 'note', text: 'needle' }], status: 'idle', currentTurn: 0 }
    const inspectEntry = vi.fn()
    const jumpEntry = vi.fn()
    expect(handledText(await dispatch('/search needle', { ...cmd, state }))).toContain('1. note')
    await dispatch('/inspect 1', { ...cmd, state, inspectEntry })
    await dispatch('/jump 1', { ...cmd, state, jumpEntry })
    expect(inspectEntry).toHaveBeenCalledWith(0)
    expect(jumpEntry).toHaveBeenCalledWith(0)
    expect(await dispatch('/inspect 99', { ...cmd, state, inspectEntry })).toMatchObject({ failed: true })
    const emit = vi.fn()
    expect(handledText(await dispatch('/copy 1', { ...cmd, state, emit }))).toContain('entry 1')
    expect(emit).toHaveBeenCalledOnce()
  })

  it('exports a menu-selected entry with a leading selector and a user-entered quoted path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tui-menu-export-'))
    try {
      const { cmd } = makeCommand()
      const state: UiState = { entries: [{ kind: 'note', text: 'include-me' }, { kind: 'note', text: 'exclude-me' }], status: 'idle', currentTurn: 0 }
      expect(await dispatch('/export --entry=1 "chosen message.md"', { ...cmd, state, cwd: root })).not.toMatchObject({ failed: true })
      const content = readFileSync(join(root, 'chosen message.md'), 'utf8')
      expect(content).toContain('include-me')
      expect(content).not.toContain('exclude-me')
      expect(await dispatch('/export --entry=1', { ...cmd, state, cwd: root })).toMatchObject({ failed: true })
      expect(await dispatch('/export --entry=0 invalid.md', { ...cmd, state, cwd: root })).toMatchObject({ failed: true })
      expect(await dispatch('/export --entry=99 invalid.md', { ...cmd, state, cwd: root })).toMatchObject({ failed: true })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('requires a path for exporting and waits for history hydration', async () => {
    const { cmd } = makeCommand()
    expect(await dispatch('/export', cmd)).toMatchObject({ failed: true })
    expect(await dispatch('/export ignored.md', { ...cmd, historyReady: false })).toMatchObject({ failed: true })
  })

  it('switches mouse input policy and rejects invalid values', async () => {
    const { cmd } = makeCommand()
    const setMouse = vi.fn()
    expect(await dispatch('/mouse on', { ...cmd, setMouse })).toMatchObject({ kind: 'handled' })
    expect(setMouse).toHaveBeenCalledWith('on')
    expect(await dispatch('/mouse invalid', { ...cmd, setMouse })).toMatchObject({ failed: true })
    expect(setMouse).toHaveBeenCalledTimes(1)
  })

  it('expands and collapses task activity through its own command', async () => {
    const { cmd } = makeCommand()
    const setActivity = vi.fn()
    await dispatch('/activity all', { ...cmd, setActivity })
    await dispatch('/activity none', { ...cmd, setActivity })
    expect(setActivity.mock.calls).toEqual([['all'], ['none']])
    expect(await dispatch('/activity nope', { ...cmd, setActivity })).toMatchObject({ failed: true })
  })

  it('tells the reader about the `!` escape, which is not a command', async () => {
    // `!` cannot be in the registry, and a user looking for "how do I run a
    // shell command" looks in `/help` and nowhere else.
    const { cmd } = makeCommand()
    const result = await dispatch('/help', cmd)
    expect(result.kind).toBe('handled')
    if (result.kind !== 'handled') return
    expect(result.message).toContain(catalog('en').shell.usage)
  })

  it('returns handled with the help text for /help', async () => {
    const { cmd } = makeCommand()
    const result = await dispatch('/help', cmd)
    expect(result.kind).toBe('handled')
    if (result.kind === 'handled') {
      expect(result.message).toMatch(/Available commands/)
      expect(result.message).toMatch(/\/exit/)
    }
  })

  it('clears the visible view for /clear', async () => {
    const { cmd, reset } = makeCommand()
    const result = await dispatch('/clear', cmd)
    expect(result.kind).toBe('handled')
    expect(reset).toHaveBeenCalledOnce()
    // Silent on purpose: command output is an entry in the log, so any
    // message here would leave the log one entry long and suppress the
    // banner the empty log is supposed to bring back.
    if (result.kind === 'handled') expect(result.message).toBeUndefined()
  })

  it('reports the current model and session for /status', async () => {
    const { cmd } = makeCommand()
    const result = await dispatch('/status', cmd)
    expect(result.kind).toBe('handled')
    if (result.kind === 'handled') {
      expect(result.message).toContain('test-provider/test-model')
      expect(result.message).toContain('tui-1')
    }
  })

  it('reports the model as unknown when no default-model service is mounted', async () => {
    // `service()` returns `undefined` for a service nobody provided, and that is
    // legitimate: a bare `dsh-tui` in a harness has no `agentDefaultModel`.
    // `/status` has to degrade to a word rather than print `undefined/undefined`.
    const ctx = new Context()
    const cmd: CommandContext = {
      ctx,
      agent: { id: 'tui-1' as never, session: makeSession() } as never,
      resetView: vi.fn(),
      setModel: vi.fn().mockResolvedValue(undefined),
      refreshSelection: vi.fn(),
      state: emptyState(),
    }
    const result = await dispatch('/status', cmd)
    expect(result.kind).toBe('handled')
    if (result.kind === 'handled') {
      expect(result.message).toContain('model: unknown')
      expect(result.message).toContain('tui-1')
    }
  })

  it('names the effective permission preset on /status when a projection is mounted', async () => {
    const { cmd } = makeCommand()
    cmd.ctx.provide('permissionPresets', {
      current: () => 'danger-full-access',
      catalog: () => ({ options: [{ value: 'danger-full-access', name: 'Danger: full access' }] }),
    } as never)
    const result = await dispatch('/status', cmd)
    expect(result.kind).toBe('handled')
    if (result.kind === 'handled') {
      expect(result.message).toContain('permissions: danger-full-access')
    }
  })

  it('closes the terminal before the launcher tears down the live agent', async () => {
    const order: string[] = []
    const ctx = makeStandWithoutExit()
    ctx.provide('appExit', () => { order.push('host') })
    const { cmd } = makeCommand({ ctx, closeUi: () => { order.push('ink') } })
    await dispatch('/quit', cmd)
    expect(order).toEqual(['ink', 'host'])
  })

  it('asks the launcher to exit for /exit and /quit (case + trailing whitespace)', async () => {
    const { cmd, reset: resetA } = makeCommand()
    expect((await dispatch('/exit', cmd)).kind).toBe('exit')

    const { cmd: cmdB } = makeCommand()
    expect((await dispatch('/quit', cmdB)).kind).toBe('exit')
    expect((await dispatch('/QUIT  ', cmdB)).kind).toBe('exit')

    // The first command was /exit (no clear), so its resetter was untouched.
    expect(resetA).not.toHaveBeenCalled()
  })

  it('returns unknown for unrecognised commands', async () => {
    const { cmd } = makeCommand()
    const result = await dispatch('/fly', cmd)
    expect(result).toEqual({ kind: 'unknown', input: '/fly' })
  })

  describe('plugin command registry fall-through', () => {
    /**
     * Stand in for `ctx.commands`. Only `execute` is exercised: the fall-through
     * hands the whole line over and reads back a `CommandExecution`, so the
     * registry's parsing and logging are its own business, not this surface's.
     */
    function withRegistry(execute: (line: string) => unknown): CommandContext {
      const { cmd } = makeCommand()
      cmd.ctx.provide('commands', {
        execute: (_agent: unknown, line: string) => Promise.resolve(execute(line)),
      } as never)
      return cmd
    }

    it('routes a name the built-in table does not own to the registry', async () => {
      const lines: string[] = []
      const cmd = withRegistry((line) => {
        lines.push(line)
        return { commandId: 'c1', result: { kind: 'success', text: 'compacted 12 nodes' } }
      })
      const result = await dispatch('/compact', cmd)
      // The whole line, leading slash included — `execute` parses it itself.
      expect(lines).toEqual(['/compact'])
      expect(result).toEqual({ kind: 'handled', message: 'compacted 12 nodes' })
    })

    it('passes the argument text through untouched', async () => {
      const lines: string[] = []
      const cmd = withRegistry((line) => {
        lines.push(line)
        return { commandId: 'c1', result: { kind: 'success' } }
      })
      await dispatch('/goal  ship the thing', cmd)
      expect(lines).toEqual(['/goal  ship the thing'])
    })

    it('marks a registry error as a failed outcome rather than an unknown command', async () => {
      // The distinction is what the view renders: a command that ran and failed
      // gets its own message, an unrecognised one gets "unknown command".
      const cmd = withRegistry(() => ({
        commandId: 'c1',
        result: { kind: 'error', text: 'nothing useful to compact' },
      }))
      const result = await dispatch('/compact', cmd)
      expect(result).toEqual({ kind: 'handled', message: 'nothing useful to compact', failed: true })
    })

    it('stays unknown when the registry does not resolve the name either', async () => {
      const cmd = withRegistry(() => undefined)
      const result = await dispatch('/fly', cmd)
      expect(result).toEqual({ kind: 'unknown', input: '/fly' })
    })

    it('keeps a built-in name out of the registry', async () => {
      // `/clear` is the TUI's own view state; a registry that also defined it
      // must not shadow the local handler.
      const lines: string[] = []
      const cmd = withRegistry((line) => {
        lines.push(line)
        return { commandId: 'c1', result: { kind: 'success', text: 'from the registry' } }
      })
      const result = await dispatch('/clear', cmd)
      expect(lines).toEqual([])
      expect(result).toEqual({ kind: 'handled' })
    })
  })

  it('falls back to process.exit when no appExit is provided', async () => {
    const ctx = makeStandWithoutExit()
    const reset = vi.fn()
    const cmd: CommandContext = {
      ctx,
      agent: { id: 'tui-1' as never, session: makeSession() } as never,
      resetView: reset,
      setModel: vi.fn().mockResolvedValue(undefined),
      refreshSelection: vi.fn(),
      state: emptyState(),
    }
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)
    const result = await dispatch('/exit', cmd)
    expect(result.kind).toBe('exit')
    expect(exitSpy).toHaveBeenCalledWith(0)
    // resetView was never called — the command was an exit, not a clear.
    expect(reset).not.toHaveBeenCalled()
  })

  describe('/plugins', () => {
    const updates: { id: string; options: unknown }[] = []

    /**
     * A loader stand-in: `entries()` is a generator method, as cordis's is, and
     * `update()` records instead of writing. The real one rewrites the user's
     * config file, so the assertions here are about *whether* it is called at
     * all as much as about the message.
     */
    function withLoader(entries: readonly unknown[], fail?: Error): CommandContext {
      const ctx = new Context()
      ctx.provide('loader', {
        * entries() { yield* entries },
        update: (id: string, options: unknown) => {
          if (fail) return Promise.reject(fail)
          updates.push({ id, options })
          return Promise.resolve()
        },
      } as never)
      return {
        ctx,
        agent: { id: 'tui-1' as never, session: makeSession() } as never,
        resetView: vi.fn(),
        setModel: vi.fn().mockResolvedValue(undefined),
        refreshSelection: vi.fn(),
        state: emptyState(),
      }
    }

    it('lists what the loader has, broken first', async () => {
      const cmd = withLoader([
        { id: 'a', disabled: false, options: { name: 'pkg-ok' }, fiber: { state: 2 } },
        { id: 'b', disabled: false, options: { name: 'pkg-bad' }, fiber: { state: 3 } },
      ])
      const result = await dispatch('/plugins', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind !== 'handled') return
      const lines = result.message?.split('\n') ?? []
      expect(lines[0]).toBe('plugins (2):')
      expect(lines[1]).toContain('pkg-bad')
      expect(lines[1]).toContain('failed')
      expect(lines[2]).toContain('pkg-ok')
    })

    it('reads the loader again on every call, so a state change shows', async () => {
      // The loader is the authority; nothing here caches its answer. A plugin
      // that fails after startup has to be visible without a restart.
      const entries = [{ id: 'a', disabled: false, options: { name: 'pkg' }, fiber: { state: 2 } }]
      const cmd = withLoader(entries)
      const before = await dispatch('/plugins', cmd)
      entries[0].fiber.state = 3
      const after = await dispatch('/plugins', cmd)
      if (before.kind !== 'handled' || after.kind !== 'handled') throw new Error('unreachable')
      expect(before.message).toContain('active')
      expect(after.message).toContain('failed')
    })

    it('says so when the loader has nothing rather than printing a bare heading', async () => {
      const result = await dispatch('/plugins', withLoader([]))
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.noPlugins)
    })

    it('degrades when no loader is mounted, as an embedded assembly has none', async () => {
      const cmd: CommandContext = {
        ctx: new Context(),
        agent: { id: 'tui-1' as never, session: makeSession() } as never,
        resetView: vi.fn(),
        setModel: vi.fn().mockResolvedValue(undefined),
        refreshSelection: vi.fn(),
        state: emptyState(),
      }
      const result = await dispatch('/plugins', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.noLoader)
    })

    it('reports in the caller language', async () => {
      const cmd = withLoader([
        { id: 'a', disabled: false, options: { name: 'pkg' }, fiber: { state: 2 } },
      ])
      const result = await dispatch('/plugins', { ...cmd, lang: 'zh' })
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toContain('插件（1）：')
      expect(result.message).toContain('运行中')
    })

    describe('enable and disable', () => {
      const off = { id: 'off', disabled: true, options: { name: 'pkg-off', disabled: true } }
      const on = { id: 'on', disabled: false, options: { name: 'pkg-on' }, fiber: { state: 2 } }

      beforeEach(() => { updates.length = 0 })

      it('disables a running plugin by deleting nothing and setting the flag', async () => {
        const result = await dispatch('/plugins disable pkg-on', withLoader([on]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(updates).toEqual([{ id: 'on', options: { disabled: true } }])
        expect(result.message).toContain('pkg-on')
        expect(result.failed).toBeUndefined()
      })

      it('re-enables by deleting the flag rather than writing false', async () => {
        // Writing `disabled: false` would leave a key in the user's config that
        // was not there before they typed the command.
        await dispatch('/plugins enable pkg-off', withLoader([off]))
        expect(updates).toEqual([{ id: 'off', options: { disabled: null } }])
      })

      it('writes nothing when the plugin is already in that state', async () => {
        const result = await dispatch('/plugins enable pkg-on', withLoader([on]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(updates).toEqual([])
        expect(result.message).toBe(catalog('en').output.pluginUnchanged('pkg-on', true))
      })

      it('refuses to switch off the interface running the command', async () => {
        const self = {
          id: 'tui', disabled: false, options: { name: '@qiao-qyn/dsh-tui' }, fiber: { state: 2 },
        }
        const result = await dispatch('/plugins disable dsh-tui', withLoader([self]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(updates).toEqual([])
        expect(result.failed).toBe(true)
      })

      it('refuses to overwrite a switch that is an expression', async () => {
        const expr = {
          id: 'x', disabled: false, options: { name: 'pkg-x', disabled: { __jsExpr: 'env.CI' } },
          fiber: { state: 2 },
        }
        const result = await dispatch('/plugins disable pkg-x', withLoader([expr]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(updates).toEqual([])
        expect(result.message).toBe(catalog('en').output.pluginLockedExpression('pkg-x'))
      })

      it('sends the user to the group when the group is what is off', async () => {
        const inherited = { id: 'g', disabled: true, options: { name: 'pkg-g' } }
        const result = await dispatch('/plugins enable pkg-g', withLoader([inherited]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(updates).toEqual([])
        expect(result.message).toBe(catalog('en').output.pluginLockedInherited('pkg-g'))
      })

      it('reports an ambiguous target instead of picking one', async () => {
        const twin = { id: 'on2', disabled: false, options: { name: 'pkg-on-extra' }, fiber: { state: 2 } }
        // `pkg-o` is a prefix of both, and neither name matches it exactly.
        const result = await dispatch('/plugins disable pkg-o', withLoader([on, twin]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(updates).toEqual([])
        expect(result.failed).toBe(true)
        expect(result.message).toContain('pkg-on-extra')
      })

      it('reports a target that names nothing', async () => {
        const result = await dispatch('/plugins disable nope', withLoader([on]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(result.failed).toBe(true)
        expect(result.message).toBe(catalog('en').output.pluginNotFound('nope'))
      })

      it('repeats the loader’s own reason when the switch throws', async () => {
        // `update` both restarts the plugin and writes the file, so a throw can
        // mean either half failed — inventing a reason would hide which.
        const result = await dispatch(
          '/plugins enable pkg-off',
          withLoader([off], new Error('module not found')),
        )
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(result.failed).toBe(true)
        expect(result.message).toContain('module not found')
      })

      it('prints usage for a verb it does not know', async () => {
        const result = await dispatch('/plugins toggle pkg-on', withLoader([on]))
        if (result.kind !== 'handled') throw new Error('unreachable')
        expect(result.message).toBe(catalog('en').output.pluginUsage)
      })
    })
  })

  describe('/mcp', () => {
    /**
     * A tools-registry stand-in. The real one namespaces every bridged MCP
     * tool as `mcp__<server>__<raw>`; the stand-in serves whatever names the
     * test seeds, so the grouping is exercised through the same `schemas()`
     * call the command makes.
     */
    function withTools(names: string[]): CommandContext {
      const ctx = new Context()
      ctx.provide('tools', {
        schemas: () => names.map(name => ({ name, description: '' })),
      } as never)
      return {
        ctx,
        agent: { id: 'tui-1' as never, session: makeSession() } as never,
        resetView: vi.fn(),
        setModel: vi.fn().mockResolvedValue(undefined),
        refreshSelection: vi.fn(),
        state: emptyState(),
      }
    }

    it('lists one block per server with its tools indented beneath', async () => {
      const result = await dispatch('/mcp', withTools([
        'bash',
        'mcp__github__create_issue',
        'mcp__github__search',
        'mcp__memory__read_graph',
      ]))
      if (result.kind !== 'handled') throw new Error('unreachable')
      const lines = (result.message ?? '').split('\n')
      expect(lines[0]).toBe('MCP servers (2):')
      expect(lines).toContain('  github — 2 tools')
      expect(lines).toContain('    create_issue')
      expect(lines).toContain('  memory — 1 tool')
      expect(lines).toContain('    read_graph')
    })

    it('reads the registry again on every call, so a re-sync shows', async () => {
      // The bridge replaces a server's whole tool generation on reconnect;
      // `/mcp` must not describe the generation it saw last time. One command
      // context, one mutable registry, two dispatches.
      const names = ['mcp__github__create_issue']
      const cmd = withTools(names)
      const before = await dispatch('/mcp', cmd)
      if (before.kind !== 'handled') throw new Error('unreachable')
      expect(before.message).toContain('github — 1 tool')
      names.push('mcp__github__search')
      const after = await dispatch('/mcp', cmd)
      if (after.kind !== 'handled') throw new Error('unreachable')
      expect(after.message).toContain('github — 2 tools')
    })

    it('explains how to connect one when the registry has no MCP tools', async () => {
      const result = await dispatch('/mcp', withTools(['bash', 'fs_read']))
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.mcpNone)
    })

    it('says so when the assembly has no tools service at all', async () => {
      const stand = makeStand()
      const cmd: CommandContext = {
        ctx: stand.ctx,
        agent: { id: 'tui-1' as never, session: makeSession() } as never,
        resetView: vi.fn(),
        setModel: vi.fn().mockResolvedValue(undefined),
        refreshSelection: vi.fn(),
        state: emptyState(),
      }
      const result = await dispatch('/mcp', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.mcpNoTools)
    })
  })

  describe('/approval', () => {
    /**
     * An approval-service stand-in. The command only reads `overrideOf` and
     * writes `setPolicy`; everything else on the real service answers a
     * Cordis waterfall the REPL never touches.
     */
    function withApproval(override?: string): {
      cmd: CommandContext
      setPolicy: ReturnType<typeof vi.fn>
    } {
      const setPolicy = vi.fn()
      const ctx = new Context()
      ctx.provide('approval', { overrideOf: () => override, setPolicy } as never)
      return {
        setPolicy,
        cmd: {
          ctx,
          agent: { id: 'tui-1' as never, session: makeSession() } as never,
          resetView: vi.fn(),
          setModel: vi.fn().mockResolvedValue(undefined),
          refreshSelection: vi.fn(),
          state: emptyState(),
        },
      }
    }

    it('reports the deployment default when the session never switched', async () => {
      const result = await dispatch('/approval', withApproval().cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.approvalUsageDefault)
    })

    it('reports the session override when there is one', async () => {
      const result = await dispatch('/approval', withApproval('never').cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.approvalUsage('never'))
    })

    it.each(['ask', 'never'])('switches the session to %s', async (policy) => {
      const { cmd, setPolicy } = withApproval()
      const result = await dispatch(`/approval ${policy}`, cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(setPolicy).toHaveBeenCalledWith(cmd.agent, policy)
      expect(result.message).toBe(catalog('en').output.approvalSwitched(policy))
    })

    it('refuses a word that is not a policy, and does not set anything', async () => {
      // Fail closed on the way in: a typo'd `/approval nver` that fell through
      // to the service would be a silent no-op the user reads as a switch.
      const { cmd, setPolicy } = withApproval()
      const result = await dispatch('/approval nver', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(setPolicy).not.toHaveBeenCalled()
      expect(result.message).toBe(catalog('en').output.approvalUnknown('nver', ['ask', 'never']))
    })

    it('says so when the assembly has no approval service', async () => {
      const stand = makeStand()
      const cmd: CommandContext = {
        ctx: stand.ctx,
        agent: { id: 'tui-1' as never, session: makeSession() } as never,
        resetView: vi.fn(),
        setModel: vi.fn().mockResolvedValue(undefined),
        refreshSelection: vi.fn(),
        state: emptyState(),
      }
      const result = await dispatch('/approval never', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.approvalNoService)
    })
  })

  describe('/language', () => {
    it('shows usage and the current language when no argument is given', async () => {
      const setLanguage = vi.fn()
      const { cmd } = makeCommand({ setLanguage })
      const result = await dispatch('/language', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('Usage: /language')
        expect(result.message).toContain('Current: en')
      }
      // Reporting is not switching.
      expect(setLanguage).not.toHaveBeenCalled()
    })

    it('switches the interface language and confirms in the new one', async () => {
      const setLanguage = vi.fn()
      const { cmd } = makeCommand({ setLanguage })
      const result = await dispatch('/language zh', cmd)
      expect(setLanguage).toHaveBeenCalledWith('zh')
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        // Written in Chinese on purpose: the confirmation is the first thing
        // the user reads in the language they just asked for, so a mistyped
        // code is visible immediately rather than being reported in a
        // language they cannot check.
        expect(result.message).toBe(catalog('zh').output.languageSwitched)
        expect(result.failed).not.toBe(true)
      }
    })

    it('accepts the aliases a bilingual user is likely to type', async () => {
      for (const arg of ['ZH', 'cn', '中文', 'zh-CN']) {
        const setLanguage = vi.fn()
        const { cmd } = makeCommand({ setLanguage })
        await dispatch(`/language ${arg}`, cmd)
        expect(setLanguage).toHaveBeenCalledWith('zh')
      }
    })

    it('reports an unknown language as a failure and changes nothing', async () => {
      const setLanguage = vi.fn()
      const { cmd } = makeCommand({ setLanguage })
      const result = await dispatch('/language fr', cmd)
      expect(setLanguage).not.toHaveBeenCalled()
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).toBe(true)
        expect(result.message).toContain('fr')
      }
    })

    it('writes its own output in the language in force when it was typed', async () => {
      // A user already in Chinese asking for the usage line gets it in Chinese.
      const { cmd } = makeCommand({ lang: 'zh' })
      const result = await dispatch('/language', cmd)
      if (result.kind === 'handled') {
        expect(result.message).toBe(catalog('zh').output.languageUsage('zh'))
      }
    })

    it('still reports the switch when no handler was wired', async () => {
      // `setLanguage` is optional, so a context built without one — the shape
      // most tests use — must not throw on a `/language` line.
      const { cmd } = makeCommand()
      const result = await dispatch('/language zh', cmd)
      expect(result.kind).toBe('handled')
    })
  })

  describe('/theme', () => {
    it('shows usage, the setting, and what the setting resolved to', async () => {
      const setTheme = vi.fn()
      const { cmd } = makeCommand({ setTheme, themePref: 'auto', appearance: 'light' })
      const result = await dispatch('/theme', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('Usage: /theme')
        // Both halves: "auto" alone does not tell the user which way it went,
        // and which way it went is the only reason to run the command.
        expect(result.message).toContain('Current: auto')
        expect(result.message).toContain('light')
      }
      expect(setTheme).not.toHaveBeenCalled()
    })

    it('does not report a detected appearance when the setting is explicit', async () => {
      const { cmd } = makeCommand({ themePref: 'dark', appearance: 'dark' })
      const result = await dispatch('/theme', cmd)
      if (result.kind === 'handled') {
        expect(result.message).toContain('Current: dark')
        expect(result.message).not.toContain('detected')
      }
    })

    it('switches to an explicit appearance', async () => {
      const setTheme = vi.fn()
      const { cmd } = makeCommand({ setTheme })
      const result = await dispatch('/theme light', cmd)
      expect(setTheme).toHaveBeenCalledWith('light')
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') expect(result.failed).not.toBe(true)
    })

    it('switches back to auto and says what auto found', async () => {
      const setTheme = vi.fn()
      const { cmd } = makeCommand({ setTheme, themePref: 'light', appearance: 'dark' })
      const result = await dispatch('/theme auto', cmd)
      expect(setTheme).toHaveBeenCalledWith('auto')
      if (result.kind === 'handled') {
        // The measurement, not the word "auto": the user is switching *to* a
        // guess and the useful part of the answer is what the guess was.
        expect(result.message).toContain('dark')
      }
    })

    it('rejects anything else without switching', async () => {
      const setTheme = vi.fn()
      const { cmd } = makeCommand({ setTheme })
      const result = await dispatch('/theme solarized', cmd)
      expect(setTheme).not.toHaveBeenCalled()
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).toBe(true)
        expect(result.message).toContain('solarized')
      }
    })

    it('reports without a handler rather than throwing', async () => {
      // `setTheme` is optional so most tests can omit it; a `/theme` line that
      // lands in one of those contexts must still answer.
      const { cmd } = makeCommand({})
      const result = await dispatch('/theme dark', cmd)
      expect(result.kind).toBe('handled')
    })
  })

  describe('/sessions', () => {
    /** A persistence stand-in: `list` returns headers, `inspect` returns logs. */
    function withStore(
      headers: readonly { id: string; createdAt: number; cwd?: string }[],
      logs: Record<string, SessionEvent[] | Error> = {},
    ): CommandContext {
      const ctx = new Context()
      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
      } as never)
      ctx.provide('sessionPersistence', {
        list: () => Promise.resolve(headers.map(h => ({ header: { version: 4, ...h } }))),
        open: (id: string) => {
          const log = logs[id]
          if (log instanceof Error) return Promise.reject(log)
          return Promise.resolve({ read: async () => ({ events: log ?? [] }), close: async () => {} })
        },
      } as never)
      const { cmd } = makeCommand({ ctx })
      return cmd
    }

    /** A `user/message` event the summariser will accept. */
    function said(text: string): SessionEvent {
      return {
        type: 'user/message',
        seq: SessionSeq(0),
        surfaceOp: 'append',
        time: 0,
        data: createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        }),
      }
    }

    it('organizes existing sessions and uses local labels in filtered listings', async () => {
      const cmd = withStore([{ id: 'first', createdAt: 1 }, { id: 'second', createdAt: 2 }, { id: 'old', createdAt: 3 }])
      const metadata: Record<string, { title: string; favorite?: boolean; archived?: boolean }> = {
        first: { title: 'Pinned project', favorite: true }, second: { title: 'Recent work' }, old: { title: 'Archived project', archived: true },
      }
      const update = vi.fn().mockReturnValue(true)
      const onLibraryChange = vi.fn()
      const live = { ...cmd, sessionLibrary: { read: (id: string) => ({ metadata: metadata[id] ?? {} }), update }, onLibraryChange }
      const normal = handledText(await dispatch('/sessions', live)) ?? ''
      expect(normal.indexOf('Pinned project')).toBeLessThan(normal.indexOf('Recent work'))
      expect(normal).not.toContain('Archived project')
      expect(handledText(await dispatch('/sessions all', live))).toContain('Archived project')
      const archived = handledText(await dispatch('/sessions archived', live)) ?? ''
      expect(archived).toContain('Archived project')
      expect(archived).not.toContain('Recent work')
      await dispatch('/sessions rename first New name', live)
      expect(update).toHaveBeenCalledWith('first', { title: 'New name' })
      await dispatch('/sessions favorite current on', live)
      expect(update).toHaveBeenCalledWith(cmd.agent.session.id, { favorite: true })
      await dispatch('/sessions archive first off', live)
      expect(update).toHaveBeenCalledWith('first', { archived: false })
      await dispatch('/sessions rename first --reset', live)
      expect(update).toHaveBeenCalledWith('first', { title: null })
      expect(onLibraryChange).toHaveBeenCalledTimes(4)
      expect(await dispatch('/sessions rename missing Name', live)).toMatchObject({ failed: true })
      expect(await dispatch('/sessions archive first maybe', live)).toMatchObject({ failed: true })
      expect(await dispatch('/sessions rename first bad\nname', live)).toMatchObject({ failed: true })
    })

    it('reports the missing service rather than throwing', async () => {
      // An embedded assembly can store nothing at all. That is a missing
      // feature, not a failure, and the same shape `/plugins` uses for a
      // missing loader.
      const { cmd } = makeCommand()
      const result = await dispatch('/sessions', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).not.toBe(true)
        expect(result.message).toContain(catalog('en').output.noPersistence)
      }
    })

    it('says the store is empty rather than printing a heading over nothing', async () => {
      const result = await dispatch('/sessions', withStore([]))
      if (result.kind === 'handled') {
        expect(result.message).toBe(catalog('en').output.noStoredSessions)
      }
    })

    it('lists newest first and marks the running session', async () => {
      const cmd = withStore(
        [
          { id: 'tui-old', createdAt: 1_000 },
          { id: 'tui-test', createdAt: 3_000 },
          { id: 'tui-mid', createdAt: 2_000 },
        ],
        { 'tui-old': [said('the old one')], 'tui-mid': [said('the middle one')] },
      )
      const result = await dispatch('/sessions', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind !== 'handled') return
      const lines = (result.message ?? '').split('\n')
      const order = ['tui-test', 'tui-mid', 'tui-old']
        .map(id => lines.findIndex(line => line.includes(id)))
      expect(order).toEqual([...order].sort((a, b) => a - b))
      // `makeSession()` is `tui-test`, so that row is the one being used.
      expect(lines.find(line => line.includes('tui-test')))
        .toContain(catalog('en').output.sessionLabels.current)
      expect(result.message).toContain('the old one')
    })

    it('still lists a session whose log cannot be read', async () => {
      // A corrupt or version-mismatched log is exactly when the user is
      // hunting for a session to escape to. It costs its own summary, and
      // nothing else.
      const cmd = withStore(
        [{ id: 'tui-bad', createdAt: 2_000 }, { id: 'tui-ok', createdAt: 1_000 }],
        { 'tui-bad': new Error('unsupported format version'), 'tui-ok': [said('readable')] },
      )
      const result = await dispatch('/sessions', cmd)
      if (result.kind === 'handled') {
        expect(result.message).toContain('tui-bad')
        expect(result.message).toContain('readable')
        expect(result.message).not.toContain('unsupported format version')
      }
    })

    it('caps the table and reads no more logs than it prints', async () => {
      // The read budget is the whole reason the slice happens before the
      // summaries: a large store must not mean a large number of full-log
      // parses on one keystroke.
      const headers = Array.from({ length: MAX_SESSION_ROWS + 5 }, (_, i) => ({
        id: `tui-${i}`,
        createdAt: 1_000 + i,
      }))
      const inspected: string[] = []
      const ctx = new Context()
      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
      } as never)
      ctx.provide('sessionPersistence', {
        list: () => Promise.resolve(headers.map(h => ({ header: { version: 4, ...h } }))),
        open: (id: string) => {
          inspected.push(id)
          return Promise.resolve({ read: async () => ({ events: [] }), close: async () => {} })
        },
      } as never)
      const { cmd } = makeCommand({ ctx })
      const result = await dispatch('/sessions', cmd)
      expect(inspected).toHaveLength(MAX_SESSION_ROWS)
      if (result.kind === 'handled') {
        expect(result.message).toContain(catalog('en').output.sessionsHeading(headers.length))
        expect(result.message).toContain(catalog('en').output.sessionLabels.earlier(5))
      }
    })

    it('says how to continue one, because the listing is useless without it', async () => {
      const result = await dispatch('/sessions', withStore([{ id: 'tui-a', createdAt: 1 }]))
      if (result.kind === 'handled') {
        expect(result.message).toContain('DSH_TUI_RESUME')
      }
    })
  })

  describe('/resume', () => {
    const swapped = { kind: 'switched', id: 'tui-9f3c1a2b-0000-4000-8000-000000000001' } as const

    it('prints usage for a bare line, and points at /sessions for the ids', async () => {
      // Unlike `/verbose`, there is no "the other one" to toggle to: the
      // argument is the whole command, and it is not guessable.
      const swapSession = vi.fn()
      const { cmd } = makeCommand({ swapSession })
      const result = await dispatch('/resume', cmd)
      expect(swapSession).not.toHaveBeenCalled()
      if (result.kind === 'handled') expect(result.message).toContain('/sessions')
    })

    it('reports a host that wired no swap rather than throwing', async () => {
      // Same shape as `/model` without a `modelRef`: a missing capability is a
      // sentence, not an exception.
      const { cmd } = makeCommand()
      const result = await dispatch('/resume tui-a', cmd)
      expect(result.kind).toBe('handled')
    })

    it('passes the request through untouched, including `last`', async () => {
      // The command does no parsing of its own: `planResume` owns what an id
      // may look like, so that a boot and a mid-session switch cannot drift
      // into accepting different things.
      const swapSession = vi.fn().mockResolvedValue(swapped)
      const { cmd } = makeCommand({ swapSession })
      await dispatch('/resume last', cmd)
      expect(swapSession).toHaveBeenCalledWith('last')
    })

    it('names the session it landed in, abbreviated the way /sessions prints it', async () => {
      const swapSession = vi.fn().mockResolvedValue(swapped)
      const { cmd } = makeCommand({ swapSession })
      const result = await dispatch('/resume tui-9f3c1a2b', cmd)
      if (result.kind === 'handled') {
        expect(result.message).toContain('tui-9f3c1a2b')
        expect(result.message).not.toContain('0000-4000')
        expect(result.failed).not.toBe(true)
      }
    })

    it('explains a running turn instead of switching away from it', async () => {
      const swapSession = vi.fn().mockResolvedValue({ kind: 'busy' })
      const { cmd } = makeCommand({ swapSession })
      const result = await dispatch('/resume tui-a', cmd)
      if (result.kind === 'handled') expect(result.message).toContain('Ctrl-C')
    })

    it('passes a refusal through as its own words', async () => {
      // The refusals come from `planResume`, which already phrases them; a
      // second layer of wording here would be a chance to contradict it.
      const swapSession = vi.fn().mockResolvedValue({
        kind: 'refused',
        notice: 'Cannot resume: "tui-9f" matches 2 stored sessions. Use more of the id.',
      })
      const { cmd } = makeCommand({ swapSession })
      const result = await dispatch('/resume tui-9f', cmd)
      if (result.kind === 'handled') expect(result.message).toContain('matches 2 stored sessions')
    })

    it('says so when the target is the session already on screen', async () => {
      const swapSession = vi.fn().mockResolvedValue({ kind: 'current', id: 'tui-here-0000' })
      const { cmd } = makeCommand({ swapSession })
      const result = await dispatch('/resume tui-here', cmd)
      if (result.kind === 'handled') {
        expect(result.message).toContain('tui-here')
        expect(result.failed).not.toBe(true)
      }
    })

    it('says the history is hidden when the switch landed with it hidden', async () => {
      // Under `hide` there is no transcript underneath the success line to
      // evidence the switch, so the line itself has to say where the history
      // went — otherwise an empty screen reads as a failed resume.
      const swapSession = vi.fn().mockResolvedValue(swapped)
      const { cmd } = makeCommand({ swapSession, historyPref: 'hide' })
      const result = await dispatch('/resume tui-9f3c1a2b', cmd)
      if (result.kind === 'handled') {
        expect(result.message).toContain('tui-9f3c1a2b')
        expect(result.message).toContain('/history show')
        expect(result.failed).not.toBe(true)
      }
    })
  })

  describe('/skill', () => {
    it('prints usage for a bare line rather than claiming to have run anything', async () => {
      // The picker lives in the buffer; a submitted bare line has no picker
      // to open, so it points the reader at one.
      const { cmd } = makeCommand()
      const result = await dispatch('/skill', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).not.toBe(true)
        expect(result.message).toContain('/skill')
      }
    })

    it('routes `/skill <name> args` as `/<name> args`', async () => {
      const { cmd } = makeCommand()
      const result = await dispatch('/skill review the auth change', cmd)
      expect(result).toEqual({ kind: 'skill', input: '/review the auth change' })
    })

    it('keeps the prose spacing after the one separator it removes', async () => {
      const { cmd } = makeCommand()
      const result = await dispatch('/skill\treview  the diff', cmd)
      expect(result).toEqual({ kind: 'skill', input: '/review  the diff' })
    })
  })

  describe('/keybinds', () => {
    it('reads without writing when bare, unlike /history', async () => {
      // Deliberately not a toggle. These two states change what every
      // subsequent keystroke *means*, so a user who typed `/keybinds` to find
      // out which one is on must not be switched by the asking.
      const setKeybinds = vi.fn()
      const { cmd } = makeCommand({ setKeybinds, keybindPref: 'vim' })
      const result = await dispatch('/keybinds', cmd)
      expect(setKeybinds).not.toHaveBeenCalled()
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).not.toBe(true)
        expect(result.message).toContain('Current: vim')
      }
    })

    it('sets explicitly, ignoring what is already in force', async () => {
      const setKeybinds = vi.fn()
      const { cmd } = makeCommand({ setKeybinds, keybindPref: 'vim' })
      await dispatch('/keybinds vim', cmd)
      expect(setKeybinds).toHaveBeenCalledWith('vim')
      await dispatch('/keybinds default', cmd)
      expect(setKeybinds).toHaveBeenLastCalledWith('default')
    })

    it('fails on a keymap it does not have, naming the ones it does', async () => {
      const setKeybinds = vi.fn()
      const { cmd } = makeCommand({ setKeybinds, keybindPref: 'default' })
      const result = await dispatch('/keybinds emacs', cmd)
      expect(setKeybinds).not.toHaveBeenCalled()
      if (result.kind === 'handled') {
        expect(result.failed).toBe(true)
        expect(result.message).toContain('emacs')
        expect(result.message).toContain('vim')
      }
    })

    it('reports without a handler rather than throwing', async () => {
      const { cmd } = makeCommand({})
      const result = await dispatch('/keybinds vim', cmd)
      expect(result.kind).toBe('handled')
    })
  })

  describe('/history', () => {
    it('toggles when bare, rather than printing usage', async () => {
      // Same bargain as `/verbose`: two states, so the usage line would be a
      // detour on the way to the other one.
      const setHistory = vi.fn()
      const { cmd } = makeCommand({ setHistory, historyPref: 'show' })
      const result = await dispatch('/history', cmd)
      expect(setHistory).toHaveBeenCalledWith('hide')
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') expect(result.failed).not.toBe(true)
    })

    it('sets explicitly, ignoring what is already in force', async () => {
      const setHistory = vi.fn()
      const { cmd } = makeCommand({ setHistory, historyPref: 'hide' })
      await dispatch('/history hide', cmd)
      expect(setHistory).toHaveBeenCalledWith('hide')
      await dispatch('/history show', cmd)
      expect(setHistory).toHaveBeenLastCalledWith('show')
    })

    it('prints usage naming what is in force for an argument it does not know', async () => {
      const setHistory = vi.fn()
      const { cmd } = makeCommand({ setHistory, historyPref: 'show' })
      const result = await dispatch('/history maybe', cmd)
      expect(setHistory).not.toHaveBeenCalled()
      if (result.kind === 'handled') {
        expect(result.failed).toBe(true)
        expect(result.message).toContain('Usage: /history')
        expect(result.message).toContain('Current: show')
      }
    })

    it('reports without a handler rather than throwing', async () => {
      const { cmd } = makeCommand({})
      const result = await dispatch('/history show', cmd)
      expect(result.kind).toBe('handled')
    })
  })

  describe('/verbose', () => {
    it('toggles on when bare and off, rather than printing usage', async () => {
      // Unlike `/theme`, a bare line acts: there are only two states, so the
      // usage line would be a detour on the way to the other one.
      const setVerbose = vi.fn()
      const { cmd } = makeCommand({ setVerbose, verbose: false })
      const result = await dispatch('/verbose', cmd)
      expect(setVerbose).toHaveBeenCalledWith(true)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).not.toBe(true)
        expect(result.message).toContain(String(EXPANDED_MAX_LINES))
      }
    })

    it('toggles back off when bare and on', async () => {
      const setVerbose = vi.fn()
      const { cmd } = makeCommand({ setVerbose, verbose: true })
      const result = await dispatch('/verbose', cmd)
      expect(setVerbose).toHaveBeenCalledWith(false)
      if (result.kind === 'handled') expect(result.message).toContain(String(PREVIEW_MAX_LINES))
    })

    it('sets explicitly, ignoring what is already in force', async () => {
      // `on` while already on must stay on — a script or a habit that types it
      // twice should not land in the opposite state.
      const setVerbose = vi.fn()
      const { cmd } = makeCommand({ setVerbose, verbose: true })
      await dispatch('/verbose on', cmd)
      expect(setVerbose).toHaveBeenCalledWith(true)
      await dispatch('/verbose off', cmd)
      expect(setVerbose).toHaveBeenLastCalledWith(false)
    })

    it('prints usage and both budgets for an argument it does not know', async () => {
      const setVerbose = vi.fn()
      const { cmd } = makeCommand({ setVerbose, verbose: false })
      const result = await dispatch('/verbose loud', cmd)
      expect(setVerbose).not.toHaveBeenCalled()
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).toBe(true)
        expect(result.message).toContain('Usage: /verbose')
        expect(result.message).toContain('Current: off')
        expect(result.message).toContain(String(PREVIEW_MAX_LINES))
        expect(result.message).toContain(String(EXPANDED_MAX_LINES))
      }
    })

    it('reports without a handler rather than throwing', async () => {
      const { cmd } = makeCommand({})
      const result = await dispatch('/verbose on', cmd)
      expect(result.kind).toBe('handled')
    })
  })


  describe('/copy', () => {
    /** A state whose newest assistant entry is `text`. */
    function withReply(text: string): UiState {
      return {
        entries: [{ kind: 'assistant', turn: 1, step: 1, text, finalized: true }],
        status: 'idle',
        currentTurn: 1,
      }
    }

    it('emits the newest reply and reports what it sent', async () => {
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit, state: withReply('the answer') })
      const result = await dispatch('/copy', cmd)
      expect(emit).toHaveBeenCalledWith(osc52('the answer'))
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.failed).not.toBe(true)
        // The unit is bytes, and it is the byte count of what was actually sent.
        expect(result.message).toContain('10 bytes')
      }
    })

    it('emits the newest code block for `code`', async () => {
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit, state: withReply('try:\n\n```sh\nls -la\n```') })
      await dispatch('/copy code', cmd)
      expect(emit).toHaveBeenCalledWith(osc52('ls -la'))
    })

    it('refuses an empty conversation without emitting', async () => {
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit })
      const result = await dispatch('/copy', cmd)
      expect(emit).not.toHaveBeenCalled()
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') expect(result.failed).toBe(true)
    })

    it('refuses `code` when the conversation holds no fence', async () => {
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit, state: withReply('no code here') })
      const result = await dispatch('/copy code', cmd)
      expect(emit).not.toHaveBeenCalled()
      if (result.kind === 'handled') expect(result.failed).toBe(true)
    })

    it('prints usage for an unrecognised argument rather than guessing', async () => {
      // Copying the whole reply for `/copy codee` would be discovered on paste,
      // which is the worst place to discover it.
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit, state: withReply('```ts\nx\n```') })
      const result = await dispatch('/copy codee', cmd)
      expect(emit).not.toHaveBeenCalled()
      if (result.kind === 'handled') {
        expect(result.failed).toBe(true)
        expect(result.message).toContain('/copy code')
      }
    })

    it('prints usage for a second argument', async () => {
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit, state: withReply('```ts\nx\n```') })
      const result = await dispatch('/copy code please', cmd)
      expect(emit).not.toHaveBeenCalled()
      if (result.kind === 'handled') expect(result.failed).toBe(true)
    })

    it('clamps an oversized reply and says so', async () => {
      const emit = vi.fn()
      const { cmd } = makeCommand({ emit, state: withReply('x'.repeat(OSC52_MAX_BYTES + 100)) })
      const result = await dispatch('/copy', cmd)
      expect(emit).toHaveBeenCalledWith(osc52('x'.repeat(OSC52_MAX_BYTES)))
      if (result.kind === 'handled') {
        // Reported, not silent: a half-copied file is indistinguishable from a
        // whole one until the user pastes it.
        expect(result.message).toContain('truncated')
      }
    })

    it('reports without a handler rather than throwing', async () => {
      // `emit` is optional, like `setTheme`. A `/copy` in a context without one
      // still answers instead of crashing the turn.
      const { cmd } = makeCommand({ state: withReply('the answer') })
      const result = await dispatch('/copy', cmd)
      expect(result.kind).toBe('handled')
    })
  })

  describe('/model', () => {
    it('shows usage and current model when no argument is given', async () => {
      const { cmd } = makeCommand()
      const result = await dispatch('/model', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('Usage: /model <name>')
        expect(result.message).toContain('test-provider/test-model')
      }
    })

    it('switches to the named model within the current provider', async () => {
      const setModel = vi.fn().mockResolvedValue(undefined)
      const refreshSelection = vi.fn()
      const { cmd } = makeCommand({ setModel, refreshSelection })
      const result = await dispatch('/model deepseek-v4', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('Switched to test-provider/deepseek-v4')
      }
      expect(setModel).toHaveBeenCalledWith('test-provider', 'deepseek-v4')
      expect(refreshSelection).toHaveBeenCalledOnce()
    })

    it('switches provider and model with a /-separated argument', async () => {
      const setModel = vi.fn().mockResolvedValue(undefined)
      const { cmd } = makeCommand({ setModel })
      const result = await dispatch('/model other-provider/gpt-4', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('other-provider/gpt-4')
      }
      expect(setModel).toHaveBeenCalledWith('other-provider', 'gpt-4')
    })

    it('reports unavailability when no default-model service is mounted', async () => {
      const ctx = new Context()
      const cmd: CommandContext = {
        ctx,
        agent: { id: 'tui-1' as never, session: makeSession() } as never,
        resetView: vi.fn(),
        setModel: vi.fn().mockResolvedValue(undefined),
        refreshSelection: vi.fn(),
        state: emptyState(),
      }
      const result = await dispatch('/model deepseek-v4', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('No default model service')
      }
    })
  })

  describe('/provider', () => {
    /** A context whose `llm` registers two routes, one the selection is on. */
    function makeLlmStand(): Context {
      const ctx = new Context()
      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
      } as never)
      ctx.provide('llm', {
        listProviders: () => [
          { id: 'test-provider', name: 'Test Provider' },
          { id: 'other-provider', name: 'Other Provider' },
        ],
      } as never)
      return ctx
    }

    it('lists the routes and ticks the live one', async () => {
      const { cmd } = makeCommand({ ctx: makeLlmStand() })
      const result = await dispatch('/provider', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind !== 'handled') return
      expect(result.message).toContain('Provider routes (2):')
      expect(result.message).toContain('✓ test-provider — Test Provider')
      expect(result.message).toContain('other-provider — Other Provider')
    })

    it('reports no service when none is mounted', async () => {
      const { cmd } = makeCommand()
      const result = await dispatch('/provider', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toContain('No llm service')
    })

    it('refuses an argument — the command is read-only', async () => {
      const { cmd } = makeCommand({ ctx: makeLlmStand() })
      const result = await dispatch('/provider add openai', cmd)
      expect(result).toMatchObject({ kind: 'handled', failed: true })
      if (result.kind !== 'handled') return
      expect(result.message).toContain('Usage: /provider')
    })
  })

  describe('/usage', () => {
    it('says so before any turn has reported tokens', async () => {
      const { cmd } = makeCommand()
      const result = await dispatch('/usage', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      expect(result.message).toBe(catalog('en').output.noUsage)
    })

    it('prints one row per turn and a total', async () => {
      const state: UiState = {
        entries: [
          {
            kind: 'assistant', turn: 1, step: 0, text: 'a', finalized: true,
            usage: { inputTokens: 100, outputTokens: 10 },
          },
          {
            kind: 'assistant', turn: 2, step: 0, text: 'b', finalized: true,
            usage: { inputTokens: 200, outputTokens: 20 },
          },
        ],
        status: 'idle',
        currentTurn: 2,
      }
      const { cmd } = makeCommand({ state })
      const result = await dispatch('/usage', cmd)
      if (result.kind !== 'handled') throw new Error('unreachable')
      const lines = result.message?.split('\n') ?? []
      expect(lines[0]).toBe('token spend, 2 turns:')
      expect(lines).toHaveLength(5)
      expect(lines.at(-1)).toContain('300')
    })
  })

  describe('/context', () => {
    it('reports unknown context window before any request', async () => {
      const { cmd } = makeCommand()
      const result = await dispatch('/context', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('test-provider/test-model')
        expect(result.message).toContain('context window: unknown')
        expect(result.message).toContain('billed input (session): 0')
        expect(result.message).toContain('output (session): 0')
        // No occupancy line at all before a turn has reported usage — a `0%`
        // here would be a claim about a window nothing has measured.
        expect(result.message).not.toContain('in context now')
        expect(result.message).not.toContain('%')
      }
    })

    it('shows the context window but no occupancy until a turn reports usage', async () => {
      const session = makeSession()
      session.append('request/context', {
        provider: 'test-provider',
        model: 'test-model',
        contextWindow: 128_000,
      })
      const { cmd } = makeCommand({
        agent: { id: 'tui-1' as never, session } as never,
      })
      const result = await dispatch('/context', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('128,000')
        expect(result.message).not.toContain('in context now')
      }
    })

    it('sums billed input across assistant entries with usage', async () => {
      const session = makeSession()
      const state: UiState = {
        entries: [
          { kind: 'assistant', turn: 1, step: 1, text: 'hi', finalized: true, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 900 } },
          { kind: 'assistant', turn: 2, step: 1, text: 'bye', finalized: true, usage: { inputTokens: 50, outputTokens: 10, cacheWriteTokens: 200 } },
        ],
        status: 'idle',
        currentTurn: 2,
      }
      const { cmd } = makeCommand({ state, agent: { id: 'tui-1' as never, session } as never })
      const result = await dispatch('/context', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        // input = 100 + 900 + 50 + 200 = 1250
        expect(result.message).toContain('billed input (session): 1,250')
        expect(result.message).toContain('output (session): 30')
      }
    })

    it('takes the percentage from the newest turn, not from the running total', async () => {
      // The reported bug. Cumulative billed input here is 132,000 — more than
      // the whole window — while the conversation in front of the model is
      // 12,600 tokens. The old report said `usage: 103%`.
      const session = makeSession()
      session.append('request/context', {
        provider: 'test-provider',
        model: 'test-model',
        contextWindow: 128_000,
      })
      const state: UiState = {
        entries: [
          { kind: 'assistant', turn: 1, step: 1, text: 'a', finalized: true, usage: { inputTokens: 60_000, outputTokens: 200 } },
          { kind: 'assistant', turn: 2, step: 1, text: 'b', finalized: true, usage: { inputTokens: 60_000, outputTokens: 200 } },
          { kind: 'assistant', turn: 3, step: 1, text: 'c', finalized: true, usage: { inputTokens: 12_000, outputTokens: 600 } },
        ],
        status: 'idle',
        currentTurn: 3,
      }
      const { cmd } = makeCommand({ state, agent: { id: 'tui-1' as never, session } as never })
      const result = await dispatch('/context', cmd)
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('billed input (session): 132,000')
        // 12,600 / 128,000 = 9.84% → 10%.
        expect(result.message).toContain('in context now: 12,600 (10%)')
        expect(result.message).not.toContain('103%')
      }
    })
  })
})

describe('filterCommands', () => {
  it('returns every command when the buffer is just `/`', () => {
    const result = filterCommands('/').map(c => c.name)
    expect(result).toEqual([
      '/activity', '/approval', '/branch', '/changes', '/checkpoint', '/clear', '/context', '/copy', '/diff', '/exit', '/export', '/help', '/history', '/inspect', '/jump', '/keybinds', '/language',
      '/mcp', '/model', '/mouse', '/notify', '/plugins', '/provider', '/queue', '/quit', '/resume', '/retry', '/search', '/sessions', '/skill', '/status', '/tabs', '/terminal', '/theme',
      '/usage', '/verbose',
    ])
  })

  it('filters to commands whose names start with the buffer (case-insensitive)', () => {
    const result = filterCommands('/h').map(c => c.name)
    expect(result).toEqual(['/help', '/history'])
  })

  it('distinguishes /clear from /context under a shared prefix', () => {
    // Both start with `/c`, so the palette must offer both rather than
    // silently completing to the first.
    expect(filterCommands('/c').map(c => c.name)).toEqual(['/changes', '/checkpoint', '/clear', '/context', '/copy'])
    expect(filterCommands('/co').map(c => c.name)).toEqual(['/context', '/copy'])
  })

  it('matches /mcp and /model under /m prefix', () => {
    expect(filterCommands('/m').map(c => c.name)).toEqual(['/mcp', '/model', '/mouse'])
  })

  it('matches /quit under /Q prefix', () => {
    const result = filterCommands('/Q').map(c => c.name)
    expect(result).toEqual(['/queue', '/quit'])
  })

  it('returns an empty list when no command matches', () => {
    expect(filterCommands('/xyz')).toEqual([])
  })

  it('returns an empty list when the buffer does not start with `/`', () => {
    // The palette must not show for non-slash input — that would be
    // a UX bug. Anything else is filtered out.
    expect(filterCommands('hello')).toEqual([])
    expect(filterCommands('  /help')).toEqual([])
  })

  it('always returns results sorted alphabetically', () => {
    // Order is independent of the registry's source order; we use
    // `localeCompare` so the result is stable across runs.
    const result = filterCommands('/').map(c => c.name)
    const sorted = [...result].sort((a, b) => a.localeCompare(b))
    expect(result).toEqual(sorted)
  })

  describe('with plugin registry rows', () => {
    const extra = [
      { name: '/compact', description: 'Compact the conversation' },
      { name: '/goal', description: 'Set the goal' },
    ]

    it('offers registry commands alongside the built-in table', () => {
      expect(filterCommands('/', extra).map(c => c.name)).toEqual([
        '/activity', '/approval', '/branch', '/changes', '/checkpoint', '/clear', '/compact', '/context', '/copy', '/diff', '/exit', '/export', '/goal', '/help', '/history', '/inspect', '/jump', '/keybinds',
        '/language',
        '/mcp', '/model', '/mouse', '/notify', '/plugins', '/provider', '/queue', '/quit', '/resume', '/retry', '/search', '/sessions', '/skill', '/status', '/tabs', '/terminal', '/theme',
        '/usage', '/verbose',
      ])
    })

    it('sorts registry rows in with the built-ins rather than after them', () => {
      // `/compact` shares `/c` with two built-ins and must land between them,
      // not in a separate block — the palette is one list to arrow through.
      expect(filterCommands('/c', extra).map(c => c.name))
        .toEqual(['/changes', '/checkpoint', '/clear', '/compact', '/context', '/copy'])
    })

    it('lets a built-in win a name collision', () => {
      // `dispatch` handles `/clear` before the registry is consulted, so a
      // registry definition of that name can never run. Advertising its
      // description would describe behaviour the user cannot reach.
      const shadowing = [{ name: '/clear', description: 'something else entirely' }]
      const rows = filterCommands('/clear', shadowing)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.description).toBe(catalog('en').commands['/clear'])
    })
  })
})

describe('registryCommands', () => {
  it('returns an empty list when no registry is mounted', () => {
    const { cmd } = makeCommand()
    expect(registryCommands(cmd.ctx, cmd.agent)).toEqual([])
  })

  it('prefixes registry names with a slash and keeps their descriptions', () => {
    const { cmd } = makeCommand()
    cmd.ctx.provide('commands', {
      list: () => [{ name: 'compact', description: 'Compact the conversation' }],
    } as never)
    expect(registryCommands(cmd.ctx, cmd.agent)).toEqual([
      { name: '/compact', description: 'Compact the conversation' },
    ])
  })
})

describe('/help with a registry', () => {
  it('lists plugin commands alongside the built-in ones', () => {
    const { cmd } = makeCommand()
    cmd.ctx.provide('commands', {
      list: () => [{ name: 'compact', description: 'Compact the conversation' }],
    } as never)
    return dispatch('/help', cmd).then((result) => {
      expect(result.kind).toBe('handled')
      if (result.kind === 'handled') {
        expect(result.message).toContain('/compact')
        expect(result.message).toContain('Compact the conversation')
        expect(result.message).toContain('/help')
      }
    })
  })
})


describe('/terminal diagnostics', () => {
  it('reports the active adapter and distinguishes requested from observed support', async () => {
    const terminal = createTerminalService({ env: { TERM_PROGRAM: 'vscode', API_KEY: 'must-not-leak' } })
    terminal.resume()
    const { cmd } = makeCommand({ terminalDiagnostics: terminal.diagnostics })
    const result = handledText(await dispatch('/terminal', cmd))
    expect(result).toContain('"adapter": "vscode"')
    expect(result).toContain('"requestedMode": "alternate"')
    expect(result).toContain('"pointer": false')
    expect(result).not.toContain('must-not-leak')
    terminal.dispose()
  })
  it('requests reporting only when the user opts in', async () => {
    const terminal = createTerminalService({ env: { TERM_PROGRAM: 'vscode' }, mouse: 'on' })
    terminal.resume()
    const { cmd } = makeCommand({ terminalDiagnostics: terminal.diagnostics })
    const result = handledText(await dispatch('/terminal', cmd))
    expect(result).toContain('"requestedMode": "mouse"')
    terminal.dispose()
  })
  it('rejects unsupported arguments instead of changing terminal settings', async () => {
    const { cmd } = makeCommand()
    expect(await dispatch('/terminal apple', cmd)).toMatchObject({ kind: 'handled', failed: true })
  })
  it('has a Chinese report and appears in completion/help', async () => {
    const { cmd } = makeCommand({ lang: 'zh' })
    expect(handledText(await dispatch('/terminal', cmd))).toContain('终端适配器诊断')
    expect(handledText(await dispatch('/help', cmd))).toContain('/terminal')
    expect(filterCommands('/term').some(command => command.name === '/terminal')).toBe(true)
  })
})


it('opens interactive search when the UI supplies a browser', async () => {
  const openSearch = vi.fn()
  const { cmd } = makeCommand({ openSearch })
  expect(await dispatch('/search 中文', cmd)).toEqual({ kind: 'handled' })
  expect(openSearch).toHaveBeenCalledWith('中文')
})
it('refuses checkpoint writes while a task is running and validates syntax', async () => {
  const { cmd } = makeCommand({ state: { ...emptyState(), status: 'running' } })
  expect(await dispatch('/checkpoint save example.txt', cmd)).toMatchObject({ kind: 'handled', failed: true })
  cmd.state = emptyState()
  expect(handledText(await dispatch('/checkpoint unknown', cmd))).toContain('/checkpoint')
})

it('validates and dispatches session-tab choices', async () => {
  const run = vi.fn(async () => ({ kind: 'switched' as const, id: SessionId('second') }))
  const { cmd } = makeCommand({ tabs: { ids: ['first', 'second'], run } })
  expect(handledText(await dispatch('/tabs', cmd))).toContain('second')
  expect(await dispatch('/tabs next', cmd)).toEqual({ kind: 'handled' })
  expect(run).toHaveBeenCalledWith('next')
  expect(await dispatch('/tabs invalid', cmd)).toMatchObject({ failed: true })
  expect(run).toHaveBeenCalledTimes(1)
})
