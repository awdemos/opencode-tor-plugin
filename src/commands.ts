import { isProxyReachable, parseProxyUrl, type TorConfig } from './config.js'
import type { Part, TextPart, UserMessage } from '@opencode-ai/sdk'

const IP_ECHO_URL = 'https://icanhazip.com'

async function fetchIp(
  fetcher: typeof fetch,
  timeoutMs = 10000,
): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetcher(IP_ECHO_URL, { signal: controller.signal })
    if (!response.ok) return null
    const text = (await response.text()).trim()
    return text || null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function isTorCommand(content: string): boolean {
  return /^@tor(?:\s+|$)/.test(content)
}

function extractTextFromParts(parts: Part[]): string {
  let text = ''
  for (const part of parts) {
    if (part.type === 'text' && typeof part.text === 'string') {
      text += part.text
    }
  }
  return text.trim()
}

export interface CommandHandlerOptions {
  checkProxy?: (proxy: string) => Promise<boolean>
  originalFetch?: typeof fetch
  proxiedFetch?: typeof fetch
  dedup?: CommandDedup
}

async function executeTorCommand(
  config: TorConfig,
  save: () => Promise<void>,
  content: string,
  options: CommandHandlerOptions = {},
): Promise<string> {
  const checkProxy = options.checkProxy ?? isProxyReachable
  const originalFetch = options.originalFetch ?? globalThis.fetch
  const proxiedFetch = options.proxiedFetch ?? globalThis.fetch

  const tokens = content.split(/\s+/)
  const subcommand = tokens[1]

  switch (subcommand) {
    case 'on': {
      config.enabled = true
      await save()
      return `[tor] enabled. routing outbound HTTP(S) through ${config.proxy}`
    }
    case 'off': {
      config.enabled = false
      await save()
      return '[tor] disabled. outbound requests use direct routing'
    }
    case 'status': {
      return `[tor] ${config.enabled ? 'ENABLED' : 'disabled'} via ${config.proxy}`
    }
    case 'proxy': {
      if (tokens[2]) {
        // Validate before assigning: a malformed proxy would silently fall
        // back to direct routing while reporting "enabled".
        if (!parseProxyUrl(tokens[2])) {
          return `[tor] invalid proxy URL: ${tokens[2]} (expected socks5://host:port or socks5h://host:port)`
        }
        config.proxy = tokens[2]
        await save()
        return `[tor] proxy set to ${config.proxy}`
      }
      return `[tor] current proxy: ${config.proxy}`
    }
    case 'test': {
      const reachable = await checkProxy(config.proxy)
      if (reachable) {
        return `[tor] proxy ${config.proxy} is reachable`
      }
      return `[tor] proxy ${config.proxy} is unreachable — outbound requests will fall back to direct routing`
    }
    case 'verify': {
      const directIp = await fetchIp(originalFetch)
      const proxiedIp = await fetchIp(proxiedFetch)

      const lines: string[] = [
        `[tor] direct IP: ${directIp ?? 'unknown'}`,
        `[tor]  proxied IP: ${proxiedIp ?? 'unknown'}`,
      ]

      if (!directIp && !proxiedIp) {
        lines.push('[tor] verify failed: could not determine either IP address')
      } else if (proxiedIp && proxiedIp !== directIp) {
        lines.push('[tor] verify OK: traffic is routing through the proxy')
      } else if (proxiedIp) {
        lines.push('[tor] verify warning: proxied IP matches direct IP — traffic may not be going through Tor')
      } else {
        lines.push('[tor] verify warning: could not fetch IP through proxy')
      }

      return lines.join('\n')
    }
    default: {
      return [
        '[tor] usage: @tor on | off | status | test | verify | proxy <socks5-url>',
        '[tor] example: @tor proxy socks5h://127.0.0.1:9050',
      ].join('\n')
    }
  }
}

type SessionKey = `${string}:${string}`
const DEDUP_WINDOW_MS = 250

export interface CommandDedup {
  markHandled(sessionID: string, content: string): void
  wasHandledRecently(sessionID: string, content: string): boolean
}

export function createCommandDedup(): CommandDedup {
  const handledCommands = new Map<SessionKey, string>()

  function markHandled(sessionID: string, content: string): void {
    const key: SessionKey = `${sessionID}:${content}`
    handledCommands.set(key, content)
    setTimeout(() => handledCommands.delete(key), DEDUP_WINDOW_MS)
  }

  function wasHandledRecently(sessionID: string, content: string): boolean {
    return handledCommands.has(`${sessionID}:${content}`)
  }

  return { markHandled, wasHandledRecently }
}

function makeTextPart(sessionID: string, messageID: string, text: string): TextPart {
  return {
    id: `tor-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    sessionID,
    messageID,
    type: 'text',
    text,
  }
}

export function createChatMessageHandler(
  config: TorConfig,
  save: () => Promise<void>,
  options: CommandHandlerOptions = {},
): (
  input: { sessionID: string; agent?: string; model?: { providerID: string; modelID: string }; messageID?: string; variant?: string },
  output: { message: UserMessage; parts: Part[] },
) => Promise<void> {
  const dedup = options.dedup ?? createCommandDedup()

  return async function handleChatMessage(input, output) {
    const content = extractTextFromParts(output.parts)
    if (!isTorCommand(content)) return

    const messageID = input.messageID ?? output.message.id ?? input.sessionID
    const result = await executeTorCommand(config, save, content, options)
    dedup.markHandled(input.sessionID, content)
    console.log(result)

    for (const part of output.parts) {
      if (part.type === 'text') {
        part.ignored = true
      }
    }

    output.parts.push(makeTextPart(input.sessionID, messageID, result))
  }
}

export function createCommandExecuteBeforeHandler(
  config: TorConfig,
  save: () => Promise<void>,
  options: CommandHandlerOptions = {},
): (
  input: { command: string; sessionID: string; arguments: string },
  output: { parts: Part[] },
) => Promise<void> {
  const dedup = options.dedup ?? createCommandDedup()

  return async function handleTorCommand(input, output) {
    if (input.command !== 'tor') return

    const content = `@tor ${input.arguments}`.trim()
    if (dedup.wasHandledRecently(input.sessionID, content)) return

    const result = await executeTorCommand(config, save, content, options)
    console.log(result)

    const messageID = input.sessionID
    output.parts.push(makeTextPart(input.sessionID, messageID, result))
  }
}

