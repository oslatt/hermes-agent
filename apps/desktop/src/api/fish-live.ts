import { capabilityScoped, hermesApi, type ProfileScope } from './client'

export type FishAccess =
  | { status: 'classic' | 'invalid' | 'missing' | 'ready' | 'unavailable' }
  | { status: 'permissions'; missing: string[] }

/** Check a draft or a saved key without minting a token. Saved keys stay on the gateway.
 *  Only known permissions and statuses reach the UI, even on an unexpected gateway reply. */
export async function checkFishAccess(
  scope: ProfileScope,
  body: { key: string } | { shared?: true } = {}
): Promise<FishAccess> {
  try {
    const result = await hermesApi<{ ok: boolean; status: string; missing?: unknown; source?: string }>({
      ...capabilityScoped(scope),
      path: '/api/audio/voice-live/fish/check',
      method: 'POST',
      body
    })

    if (result?.ok !== true) {
      return { status: 'unavailable' }
    }

    switch (result.status) {
      case 'ready': {
        const expected = 'key' in body ? ['candidate'] : body.shared ? ['shared'] : ['shared', 'calls']
        if (result.source && expected.includes(result.source)) {
          return { status: 'ready' }
        }
        break
      }
      case 'classic':
      case 'invalid':
      case 'missing':
        return { status: result.status }
      case 'permissions': {
        const grants = result.missing
        const missing = ['realtime:write', 'tokens:mint'].filter(name => Array.isArray(grants) && grants.includes(name))
        if (missing.length) {
          return { status: 'permissions', missing }
        }
      }
    }
  } catch {
    // Never copy request/transport errors into the UI. A failed probe leaves saved keys intact.
  }

  return { status: 'unavailable' }
}
