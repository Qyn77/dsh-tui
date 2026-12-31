import { describe, expect, it } from 'vitest'
import { isRenderMode, resolveRenderMode } from '../src/terminal/render-mode.ts'
import { isMutableEntry, settledCount } from '../src/terminal/inline.ts'
import type { UiEntry } from '../src/core/types.ts'
import { paintApp } from './fake-tty.ts'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { headToBudget, tailToBudget } from '../src/components/InlineTranscript.tsx'

const note: UiEntry = { kind: 'note', text: 'settled' }
const streaming: UiEntry = { kind: 'assistant', turn: 1, step: 1, text: 'partial', finalized: false }
const finalized: UiEntry = { kind: 'assistant', turn: 1, step: 1, text: 'done', finalized: true }
const runningTool = (): UiEntry => ({ kind: 'tool', callId: 'c1' as never, name: 'read', args: '{}', turn: 1, step: 1, status: 'running' })
const doneTool = (): UiEntry => ({ kind: 'tool', callId: 'c1' as never, name: 'read', args: '{}', turn: 1, step: 1, status: 'ok' })

describe('render mode policy', () => {
  it('parses render-mode preferences', () => {
    expect(isRenderMode('inline')).toBe(true)
    expect(isRenderMode('screen')).toBe(true)
    expect(isRenderMode('auto')).toBe(false)
    expect(isRenderMode(undefined)).toBe(false)
  })

  it('resolves the mode from env, a flag, then the saved preference', () => {
    expect(resolveRenderMode(undefined, {}, [])).toBe('screen')
    expect(resolveRenderMode('inline', {}, [])).toBe('inline')
    expect(resolveRenderMode('screen', { DSH_TUI_MODE: 'inline' }, [])).toBe('inline')
    expect(resolveRenderMode('inline', {}, ['node', 'dsh', '--screen'])).toBe('screen')
    expect(resolveRenderMode('screen', { DSH_TUI_MODE: 'bogus' }, [])).toBe('screen')
  })
})

describe('settled prefix', () => {
  it('treats in-flight entries as mutable and settled entries as printable', () => {
    expect(isMutableEntry(streaming, true)).toBe(true)
    expect(isMutableEntry(finalized, true)).toBe(false)
    expect(isMutableEntry(runningTool(), true)).toBe(true)
    expect(isMutableEntry(doneTool(), true)).toBe(false)
    expect(isMutableEntry({ kind: 'compaction', stage: 'start' }, true)).toBe(true)
    expect(isMutableEntry({ kind: 'compaction', stage: 'end' }, true)).toBe(false)
    // A trailing todo list can still be replaced by the next todo/write snapshot.
    expect(isMutableEntry({ kind: 'todo', todos: [] }, true)).toBe(true)
    expect(isMutableEntry({ kind: 'todo', todos: [] }, false)).toBe(false)
  })

  it('counts only the settled prefix before the first mutable entry', () => {
    expect(settledCount([])).toBe(0)
    expect(settledCount([note, finalized, streaming])).toBe(2)
    expect(settledCount([note, runningTool(), note])).toBe(1)
    expect(settledCount([note, finalized])).toBe(2)
  })
})

describe('inline renderer', () => {
  it('prints settled entries and keeps the prompt at the bottom', async () => {
    const tty = await paintApp({ turns: 2, renderMode: 'inline' })
    try {
      const screen = tty.screen()
      expect(screen).toContain('answer 01')
      expect(screen).toContain('answer 02')
      expect(screen).toContain('Ask dsh anything')
      // The banner is printed once, as the first ledger item, not repeated per turn.
      expect(screen).toContain('探索未至之境')
      expect(screen.match(/探索未至之境/g)?.length).toBe(1)
    } finally { tty.unmount() }
  })

  it('streams the live answer, then prints it once settled', async () => {
    const tty = await paintApp({ turns: 0, renderMode: 'inline' })
    try {
      await tty.stream('hel')
      await tty.stream('lo')
      expect(tty.screen()).toContain('hello')
      await tty.finalize('hello')
      const settled = tty.screen()
      expect(settled).toContain('hello')
    } finally { tty.unmount() }
  })
})

describe('inline command semantics', () => {
  it('a task is collapsed by default and /activity toggles its detail panel', async () => {
    const tty = await paintApp({ turns: 0, renderMode: 'inline' })
    try {
      await tty.append('turn/start', { turn: 1 })
      await tty.append('step/start', { turn: 1, step: 1 })
      await tty.append('user/message', { content: [{ type: 'text', text: '查一下目录' }], source: { kind: 'user' } }, { surfaceOp: 'append' })
      await tty.append('tool/call', { callId: 'c1', name: 'bash', arguments: '{"cmd":"pwd"}', turn: 1, step: 1 })
      await tty.append('tool/result', { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '/Users/qiao' }], isError: false } }, { surfaceOp: 'append' })
      await tty.finalize('目录是 /Users/qiao', { turn: 1, step: 1 })
      await tty.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

      // Collapsed by default: summary + final result, no tool detail.
      const collapsed = tty.screen()
      expect(collapsed).toContain('Task 1')
      expect(collapsed).toContain('目录是 /Users/qiao')
      expect(collapsed).not.toContain('bash')

      await tty.send('/activity 1')
      await tty.send('\r')
      const opened = tty.screen()
      expect(opened).toContain('Task 1')
      expect(opened).toContain('bash')
      expect((opened.match(/Task 1/g) ?? []).length).toBeGreaterThanOrEqual(1)

      await tty.send('/activity 1')
      await tty.send('\r')
      const closed = tty.screen()
      expect(closed).not.toContain('bash')
      expect(closed).toContain('目录是 /Users/qiao')
    } finally { tty.unmount() }
  })

  it('prints /inspect output as an entry', async () => {
    const tty = await paintApp({ turns: 1, renderMode: 'inline' })
    try {
      await tty.send('/inspect 1')
      await tty.send('\r')
      expect(tty.screen()).toContain('Entry 1')
      expect(tty.screen()).toContain('question 01')
    } finally { tty.unmount() }
  })
})

describe('inline live-region budget', () => {
  it('keeps the tallest suffix of the in-flight tail within budget', () => {
    const tall: UiEntry = { kind: 'note', text: 'x' }
    const rows = (entries: readonly UiEntry[]) => entries.length
    expect(tailToBudget([tall, tall, tall], 80, false, 2).length).toBeLessThanOrEqual(2)
    expect(rows(tailToBudget([], 80, false, 2))).toBe(0)
    // Keeps the newest entries — the tail — not the oldest.
    const kept = tailToBudget([tall, tall, tall], 80, false, 1)
    expect(kept.length).toBe(1)
  })

  it('keeps the first entries of an expanded panel within budget', () => {
    const first: UiEntry = { kind: 'note', text: 'first' }
    const second: UiEntry = { kind: 'note', text: 'second' }
    expect(headToBudget([first, second], 80, false, 1).map(e => e.kind)).toEqual(['note'])
    expect(headToBudget([], 80, false, 3)).toEqual([])
  })

  it('never lets a long streamed answer trigger Ink clearTerminal (scrollback wipe)', async () => {
    const tty = await paintApp({ turns: 1, rows: 24, renderMode: 'inline', debug: false })
    try {
      const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n')
      await tty.stream(long)
      expect(tty.written()).not.toContain('\u001b[3J')
    } finally { tty.unmount() }
  })
})

describe('inline streaming tail', () => {
  it('shows the newest rows of a long streaming answer, not its head', async () => {
    const tty = await paintApp({ turns: 0, rows: 24, renderMode: 'inline' })
    try {
      for (let i = 1; i <= 40; i += 1) await tty.stream(`line ${i}\n`)
      const screen = tty.screen()
      expect(screen).toContain('line 40')
      expect(screen).not.toContain('line 1\n')
    } finally { tty.unmount() }
  })
})

describe('inline expanded panel', () => {
  it('shows only the hidden detail, never repeating printed content', async () => {
    const tty = await paintApp({ turns: 0, rows: 50, columns: 120, renderMode: 'inline' })
    try {
      await tty.append('turn/start', { turn: 1 })
      await tty.append('step/start', { turn: 1, step: 1 })
      await tty.append('user/message', { content: [{ type: 'text', text: '你好啊，你是什么模型啊' }], source: { kind: 'user' } }, { surfaceOp: 'append' })
      await tty.append('tool/call', { callId: 'c1', name: 'bash', arguments: '{"cmd":"pwd"}', turn: 1, step: 1 })
      await tty.append('tool/result', { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '/Users/qiao' }], isError: false } }, { surfaceOp: 'append' })
      await tty.append('assistant/message', {
        stream: [], turn: 1, step: 1,
        message: createAssistantMessage({ content: [
          { type: 'reasoning', text: 'The user is asking a simple question.' },
          { type: 'text', text: '你好！我是运行在 DeepSeek Harness 里的编程智能体。' },
        ], source: { provider: 'p', model: 'm' } }),
      }, { surfaceOp: 'append' })
      await tty.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

      // Collapsed: summary + final answer, no tool call, no reasoning text.
      const collapsed = tty.screen()
      expect(collapsed).toContain('Task 1')
      expect(collapsed).toContain('你好！我是运行在')
      expect(collapsed).not.toContain('bash')
      expect(collapsed).not.toContain('Reasoning')

      await tty.send('/activity 1')
      await tty.send('\r')
      const opened = tty.screen()
      // The panel reveals the hidden detail without repeating the user text or
      // the final answer, and there is exactly one `Task 1` heading.
      expect(opened).toContain('bash')
      expect(opened).toContain('Reasoning')
      expect((opened.match(/你好啊，你是什么模型啊/g) ?? []).length).toBe(1)
      expect((opened.match(/你好！我是运行在/g) ?? []).length).toBe(1)
      expect((opened.match(/Task 1/g) ?? []).length).toBe(1)
    } finally { tty.unmount() }
  })
})
