import { describe, it, expect } from 'vitest'
import TorPlugin from '../src/plugin.js'
import type { PluginInput } from '@opencode-ai/plugin'

function makeInput(): PluginInput {
  return {
    client: undefined as never,
    project: { id: 'p', config: {}, saveConfig: async () => {} } as never,
    directory: '/tmp',
    worktree: '/tmp',
    experimental_workspace: { register: () => {} },
    serverUrl: new URL('http://localhost'),
    $: undefined as never,
  }
}

describe('TorPlugin', () => {
  it('restores the patched fetch on dispose', async () => {
    const original = globalThis.fetch
    const hooks = await TorPlugin(makeInput())

    // installTorFetch patched global fetch.
    expect(globalThis.fetch).not.toBe(original)

    await hooks.dispose?.()

    expect(globalThis.fetch).toBe(original)
  })
})