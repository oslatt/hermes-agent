import type { ProfileScope } from '@/api/client'

/** Settings → API Keys for the key's owner. A pinned agent page carries its agent and machine, so the
 *  link lands on that agent's keys instead of the window's active agent's. */
export function apiKeysTarget(key: string, owner?: ProfileScope, category: 'provider' | 'tool' = 'tool'): string {
  const query = new URLSearchParams(
    category === 'provider' ? { key, pview: 'keys', tab: 'providers' } : { tab: 'keys', key }
  )

  return settingsTarget(query, owner)
}

/** Voice settings handles both Fish credentials in a single connection panel. */
export function fishAccessTarget(owner?: ProfileScope): string {
  const query = new URLSearchParams({ tab: 'config:voice', page: 'conversation', voiceAccess: 'fish-live' })

  return settingsTarget(query, typeof owner === 'string' ? { profile: owner } : owner)
}

function settingsTarget(query: URLSearchParams, owner?: ProfileScope): string {
  if (owner && typeof owner === 'object' && owner.profile) {
    query.set('agentProfile', owner.profile)
    query.set('panel', 'settings')

    if (owner.connectionId) {
      query.set('connection', owner.connectionId)
    }
  }

  return `/settings?${query}`
}
