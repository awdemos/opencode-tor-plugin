import type { Config, Plugin } from '@opencode-ai/plugin'
import { loadConfig } from './config.js'
import { createChatMessageHandler, createCommandExecuteBeforeHandler, createCommandDedup } from './commands.js'
import { installTorFetch } from './proxy.js'

const TOR_COMMANDS: NonNullable<Config['command']> = {
  tor: {
    template: '@tor status',
    description: 'Show Tor proxy status',
  },
  'tor-on': {
    template: '@tor on',
    description: 'Enable Tor routing for outbound HTTP(S) requests',
  },
  'tor-off': {
    template: '@tor off',
    description: 'Disable Tor routing for outbound HTTP(S) requests',
  },
  'tor-test': {
    template: '@tor test',
    description: 'Check whether the configured SOCKS5 proxy is reachable',
  },
  'tor-verify': {
    template: '@tor verify',
    description: 'Compare direct and proxied public IP to confirm Tor routing',
  },
  'tor-proxy': {
    template: '@tor proxy $ARGUMENTS',
    description: 'Set a custom SOCKS5 proxy URL (default: socks5h://127.0.0.1:9050)',
  },
}

export const TorPlugin: Plugin = async ({ project, client }) => {
  const { config, save } = loadConfig(project)
  const originalFetch = globalThis.fetch

  // Keep the restore closure so the patched fetch is unwound when the
  // plugin unloads instead of leaking for the whole process.
  const restoreFetch = installTorFetch(config)

  const logMessage = `loaded (tor ${config.enabled ? 'enabled' : 'disabled'} via ${config.proxy})`
  if (client?.app?.log) {
    await client.app.log({
      body: {
        service: 'opencode-tor-plugin',
        level: 'info',
        message: logMessage,
      },
    })
  } else {
    console.log(`[opencode-tor-plugin] ${logMessage}`)
  }

  const dedup = createCommandDedup()
  const commandOptions = { originalFetch, proxiedFetch: globalThis.fetch, dedup }

  return {
    config: async (projectConfig) => {
      projectConfig.command = { ...projectConfig.command, ...TOR_COMMANDS }
    },
    'chat.message': createChatMessageHandler(config, save, commandOptions),
    'command.execute.before': createCommandExecuteBeforeHandler(config, save, commandOptions),
    dispose: async () => {
      restoreFetch()
    },
  }
}

export default TorPlugin
