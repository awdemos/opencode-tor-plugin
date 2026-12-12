import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createChatMessageHandler, createCommandExecuteBeforeHandler, createCommandDedup } from '../src/commands.js'
import type { TorConfig } from '../src/config.js'
import type { UserMessage, TextPart, Part } from '@opencode-ai/sdk'

function makeConfig(overrides: Partial<TorConfig> = {}): TorConfig {
  return {
    enabled: false,
    proxy: 'socks5h://127.0.0.1:9050',
    ...overrides,
  }
}

function makeUserMessage(content: string): UserMessage {
  return {
    id: 'msg-1',
    sessionID: 'sess-1',
    role: 'user',
    time: { created: Date.now() },
    agent: 'agent-1',
    model: { providerID: 'provider-1', modelID: 'model-1' },
    summary: { title: '', body: '', diffs: [] },
    system: '',
    tools: {},
  }
}

function makeTextPart(text: string, overrides: Partial<TextPart> = {}): TextPart {
  return {
    id: 'part-1',
    sessionID: 'sess-1',
    messageID: 'msg-1',
    type: 'text',
    text,
    ...overrides,
  }
}

function makeChatInput(content: string): { input: { sessionID: string; messageID?: string }; output: { message: UserMessage; parts: Part[] } } {
  return {
    input: { sessionID: 'sess-1', messageID: 'msg-1' },
    output: {
      message: makeUserMessage(content),
      parts: [makeTextPart(content)],
    },
  }
}

describe('createChatMessageHandler', () => {
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  it('ignores messages that are not @tor commands', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save)
    const { input, output } = makeChatInput('hello world')

    await handler(input, output)

    expect(save).not.toHaveBeenCalled()
    expect(logSpy).not.toHaveBeenCalled()
    expect(output.parts).toHaveLength(1)
    expect(output.parts[0]?.ignored).toBeUndefined()
  })

  it('does not treat @torch or @torrent as @tor commands', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save)

    await handler(...Object.values(makeChatInput('@torch search')) as [typeof makeChatInput extends (...args: infer A) => unknown ? A[0] : never, { message: UserMessage; parts: Part[] }])
    await handler(...Object.values(makeChatInput('@torrent download')) as [Parameters<ReturnType<typeof createChatMessageHandler>>[0], Parameters<ReturnType<typeof createChatMessageHandler>>[1]])

    expect(save).not.toHaveBeenCalled()
    expect(logSpy).not.toHaveBeenCalled()
  })

  it('handles @tor on, marks parts ignored, and appends a response part', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save)

    const { input, output } = makeChatInput('@tor on')
    await handler(input, output)

    expect(config.enabled).toBe(true)
    expect(save).toHaveBeenCalledOnce()
    expect(output.parts[0]?.ignored).toBe(true)
    expect(output.parts).toHaveLength(2)
    expect((output.parts[1] as TextPart).text).toContain('enabled')
  })

  it('handles @tor off and marks parts ignored', async () => {
    const config = makeConfig({ enabled: true })
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save)

    const { input, output } = makeChatInput('@tor off')
    await handler(input, output)

    expect(config.enabled).toBe(false)
    expect(save).toHaveBeenCalledOnce()
    expect(output.parts[0]?.ignored).toBe(true)
  })

  it('shows status via chat.message hook', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save)

    const { input, output } = makeChatInput('@tor status')
    await handler(input, output)

    expect(save).not.toHaveBeenCalled()
    expect(logSpy.mock.calls[0]?.[0]).toContain('disabled via')
    expect(output.parts[0]?.ignored).toBe(true)
  })

  it('reports proxy as reachable for @tor test via chat.message hook', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save, { checkProxy: async () => true })

    const { input, output } = makeChatInput('@tor test')
    await handler(input, output)

    expect(save).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(logSpy.mock.calls[0]?.[0]).toContain('reachable')
    expect(output.parts[0]?.ignored).toBe(true)
  })

  it('concatenates text from multiple parts to build the command', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createChatMessageHandler(config, save)

    const { input, output } = makeChatInput('@tor ')
    output.parts.push(makeTextPart('status', { id: 'part-2', messageID: 'msg-1' }))

    await handler(input, output)

    expect(logSpy.mock.calls[0]?.[0]).toContain('disabled via')
    expect(output.parts.slice(0, 2).every((part) => part.type !== 'text' || part.ignored)).toBe(true)
  })

  it('verifies Tor routing when direct and proxied IPs differ', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const originalFetch = vi.fn(async (): Promise<Response> => new Response('9.8.7.6\n'))
    const proxiedFetch = vi.fn(async (): Promise<Response> => new Response('1.2.3.4\n'))
    const handler = createChatMessageHandler(config, save, { originalFetch, proxiedFetch })

    const { input, output } = makeChatInput('@tor verify')
    await handler(input, output)

    expect(save).not.toHaveBeenCalled()
    expect(originalFetch).toHaveBeenCalledTimes(1)
    expect(proxiedFetch).toHaveBeenCalledTimes(1)
    expect(logSpy.mock.calls[0]?.[0]).toContain('verify OK: traffic is routing through the proxy')
    expect((output.parts[1] as TextPart).text).toContain('verify OK')
  })

  it('warns when proxied IP matches direct IP', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const originalFetch = vi.fn(async (): Promise<Response> => new Response('9.8.7.6\n'))
    const proxiedFetch = vi.fn(async (): Promise<Response> => new Response('9.8.7.6\n'))
    const handler = createChatMessageHandler(config, save, { originalFetch, proxiedFetch })

    const { input, output } = makeChatInput('@tor verify')
    await handler(input, output)

    expect(logSpy.mock.calls[0]?.[0]).toContain('verify warning: proxied IP matches direct IP')
    expect((output.parts[1] as TextPart).text).toContain('verify warning')
  })

  it('reports verify failure when both IP checks fail', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const originalFetch = vi.fn(async (): Promise<Response> => new Response('', { status: 500 }))
    const proxiedFetch = vi.fn(async (): Promise<Response> => new Response('', { status: 500 }))
    const handler = createChatMessageHandler(config, save, { originalFetch, proxiedFetch })

    const { input, output } = makeChatInput('@tor verify')
    await handler(input, output)

    expect(logSpy.mock.calls[0]?.[0]).toContain('verify failed: could not determine either IP address')
    expect((output.parts[1] as TextPart).text).toContain('verify failed')
  })
})

describe('createCommandExecuteBeforeHandler', () => {
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  it('ignores non-tor commands', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createCommandExecuteBeforeHandler(config, save)
    const output = { parts: [] as Part[] }

    await handler({ command: 'other', sessionID: 'sess-1', arguments: '' }, output)

    expect(save).not.toHaveBeenCalled()
    expect(logSpy).not.toHaveBeenCalled()
    expect(output.parts).toHaveLength(0)
  })

  it('handles @tor status as a command', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createCommandExecuteBeforeHandler(config, save)
    const output = { parts: [] as Part[] }

    await handler({ command: 'tor', sessionID: 'sess-1', arguments: 'status' }, output)

    expect(save).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('disabled via')
    expect(output.parts).toHaveLength(1)
    expect((output.parts[0] as TextPart).text).toContain('disabled via')
  })

  it('handles @tor on and off', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createCommandExecuteBeforeHandler(config, save)

    await handler({ command: 'tor', sessionID: 'sess-1', arguments: 'on' }, { parts: [] })
    expect(config.enabled).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)

    await handler({ command: 'tor', sessionID: 'sess-1', arguments: 'off' }, { parts: [] })
    expect(config.enabled).toBe(false)
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('shows usage for unknown subcommands', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createCommandExecuteBeforeHandler(config, save)
    const output = { parts: [] as Part[] }

    await handler({ command: 'tor', sessionID: 'sess-1', arguments: 'unknown' }, output)

    expect(save).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenCalled()
    expect((output.parts[0] as TextPart).text).toContain('usage:')
  })

  it('deduplicates commands handled by the chat.message hook', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const dedup = createCommandDedup()
    const chatHandler = createChatMessageHandler(config, save, { dedup })
    const commandHandler = createCommandExecuteBeforeHandler(config, save, { dedup })

    const { input, output } = makeChatInput('@tor status')
    await chatHandler(input, output)
    const chatLogCount = logSpy.mock.calls.length

    await commandHandler({ command: 'tor', sessionID: 'sess-1', arguments: 'status' }, output)

    expect(logSpy.mock.calls.length).toBe(chatLogCount)
  })

  it('rejects a malformed proxy URL without changing config', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createCommandExecuteBeforeHandler(config, save)
    const output = { parts: [] as Part[] }

    await handler({ command: 'tor', sessionID: 'sess-1', arguments: 'proxy not-a-url' }, output)

    expect(config.proxy).toBe('socks5h://127.0.0.1:9050')
    expect(save).not.toHaveBeenCalled()
    expect((output.parts[0] as TextPart).text).toContain('invalid proxy URL')
  })

  it('accepts a valid socks5 proxy URL', async () => {
    const config = makeConfig()
    const save = vi.fn()
    const handler = createCommandExecuteBeforeHandler(config, save)
    const output = { parts: [] as Part[] }

    await handler(
      { command: 'tor', sessionID: 'sess-1', arguments: 'proxy socks5://10.0.0.1:1080' },
      output,
    )

    expect(config.proxy).toBe('socks5://10.0.0.1:1080')
    expect(save).toHaveBeenCalledOnce()
    expect((output.parts[0] as TextPart).text).toContain('proxy set to')
  })
})
