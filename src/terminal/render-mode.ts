/**
 * How the app draws its transcript: on the alternate screen (the original
 * full-frame renderer) or inline in the terminal's main buffer.
 *
 * Inline mode exists because the alternate screen keeps the transcript out of
 * the terminal's own scrollback, so wheel scrolling depends on DECSET 1007
 * (which some emulators, notably Apple Terminal.app, ignore) and selection or
 * scrollback is entirely the app's job. In the main buffer the transcript is
 * ordinary terminal output: the wheel, drag-selection and scrollback are the
 * terminal's own on every emulator. The cost is that printed entries are
 * append-only — see docs/INLINE-MODE.md.
 */

export type RenderMode = 'screen' | 'inline'

export const RENDER_MODES: readonly RenderMode[] = ['screen', 'inline']

export function isRenderMode(value: unknown): value is RenderMode {
  return value === 'screen' || value === 'inline'
}

/**
 * Resolve the mode for this launch. An explicit `--inline` / `--screen`
 * argument or `DSH_TUI_MODE` wins over the saved preference (`mode` in
 * `~/.dsh/tui.json`); absent both, the full-frame alternate-screen renderer
 * stays the default.
 *
 * Arguments come from the process argv only when this file is run directly;
 * under the dsh launcher the app's arguments arrive through the environment
 * (`DSH_TUI_MODE`), the same convention `DSH_TUI_RESUME` uses for resuming.
 */
export function resolveRenderMode(
  preference: RenderMode | undefined,
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): RenderMode {
  const fromEnv = env['DSH_TUI_MODE']?.trim().toLowerCase()
  if (isRenderMode(fromEnv)) return fromEnv
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--') break
    if (argv[i] === '--inline') return 'inline'
    if (argv[i] === '--screen') return 'screen'
  }
  return preference ?? 'screen'
}
