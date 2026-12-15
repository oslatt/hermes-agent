import { useEffect, useRef, useState } from 'react'

import { capabilityScoped, type ProfileScope } from '@/api/client'
import { deleteEnvVar, setEnvVar } from '@/api/config'
import { checkFishAccess, type FishAccess } from '@/api/fish-live'
import { StatusLabel } from '@/app/redesign/status-label'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { type Translations, useI18n } from '@/i18n'
import { apiKeysTarget } from '@/lib/api-keys-target'
import { isSubmitEnter } from '@/lib/ime'
import { queryClient } from '@/lib/query-client'
import { fetchVoiceLiveStatus, type LiveEngineStatus } from '@/lib/voice-live'
import { confirmInScope } from '@/store/confirm'
import { requestRoute } from '@/store/recovery-requests'
import { liveCredentialsChanged } from '@/store/voice-live'

import { CredentialDocsLink } from './credential-key-ui'
import { useDeepLinkHighlight } from './use-deep-link-highlight'

const ACCESS_ID = 'setting-field-voice.fish_live.access'
const SHARED_KEY = 'FISH_API_KEY'
const CALL_KEY = 'FISH_REALTIME_API_KEY'
const FISH_KEYS = 'https://fish.audio/app/api-keys/'

interface FishAccessProps {
  held: NonNullable<LiveEngineStatus['credentials']>
  keysEditable: boolean
  onSaved: () => void
  scope?: ProfileScope
}

type Outcome = FishAccess | { status: 'writeFailed' }
type Action = 'check' | 'restore' | 'save'

function problemText(c: Translations['composer'], result: null | Outcome): string {
  switch (result?.status) {
    case 'classic':
      return c.voiceFishClassic
    case 'permissions':
      return c.voiceFishMissing(
        result.missing.length > 1 ? 'both' : result.missing[0] === 'tokens:mint' ? 'tokens' : 'calls'
      )
    case 'invalid':
      return c.voiceFishInvalid
    case 'unavailable':
      return c.voiceFishUnavailable
    case 'writeFailed':
      return c.voiceFishWriteFailed
    default:
      return ''
  }
}

/** A separate call key always takes priority. Never replace an existing shared key. */
async function writeCheckedKey(
  owner: ProfileScope,
  action: 'restore' | 'save',
  held: FishAccessProps['held'],
  key: string,
  confirmTitle: string,
  signal: AbortSignal
) {
  if (action === 'restore' && !(await confirmInScope({ destructive: true, title: confirmTitle }))) {
    return null
  }

  // Another window may have configured a key since this form opened.
  const fresh = (await fetchVoiceLiveStatus(owner))?.engines['fish-live']?.credentials
  if (signal.aborted) {
    return null
  }
  if (fresh?.fishShared !== held.fishShared || fresh?.fishCalls !== held.fishCalls) {
    return { ok: false }
  }

  if (action === 'restore') {
    return deleteEnvVar(CALL_KEY, owner)
  }

  return setEnvVar(held.apiKey ? CALL_KEY : SHARED_KEY, key, owner)
}

function useFishAccess({ held, onSaved, scope }: FishAccessProps) {
  const { t } = useI18n()
  const [draft, setDraft] = useState<null | string>(null)
  const [result, setResult] = useState<null | Outcome>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const invalidate = () => setResult(null)
    window.addEventListener('focus', invalidate)

    return () => {
      // A late permission check must never save after switching profiles.
      pending.current?.abort()
      window.removeEventListener('focus', invalidate)
    }
  }, [])

  function edit(value: null | string) {
    setResult(null)
    setDraft(value)
  }

  async function run(action: Action) {
    const owner = capabilityScoped(scope)
    const key = draft?.trim() ?? ''
    if (pending.current || (action === 'save' && !key)) {
      return
    }

    pending.current = new AbortController()
    const { signal } = pending.current
    setBusy(true)
    setResult(null)
    try {
      const body = action === 'save' ? { key } : action === 'restore' ? { shared: true as const } : {}
      const access = await checkFishAccess(owner, body)

      if (signal.aborted) {
        return
      }
      if (access.status === 'missing') {
        onSaved()
        return
      }
      if (access.status !== 'ready' || action === 'check') {
        setResult(access)
        return
      }

      const saved = await writeCheckedKey(owner, action, held, key, t.composer.voiceFishRestore, signal)
      if (saved === null) {
        return
      }
      if (!saved?.ok) {
        setResult({ status: 'writeFailed' })
        onSaved()
        return
      }

      liveCredentialsChanged()
      void queryClient.invalidateQueries({ queryKey: ['desktop-settings-search-env-vars'] })
      if (!signal.aborted) {
        setDraft(null)
        setResult(access)
        onSaved()
      }
    } catch {
      // A transport error can include the pasted key. Never display it.
      setResult({ status: 'writeFailed' })
    } finally {
      pending.current = null
      setBusy(false)
    }
  }

  return { busy, draft, edit, result, run }
}

type AccessState = ReturnType<typeof useFishAccess>

function FishKeyForm({ label, state }: { label: string; state: AccessState }) {
  const { t } = useI18n()
  const { busy, draft, edit, run } = state

  return (
    <div className="grid gap-2">
      <label className="grid gap-1">
        <span>{label}</span>
        <Input
          autoComplete="off"
          autoFocus
          disabled={busy}
          onChange={event => edit(event.target.value)}
          onKeyDown={event => {
            if (isSubmitEnter(event)) {
              event.preventDefault()
              void run('save')
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              edit(null)
            }
          }}
          placeholder={t.settings.credentials.pasteKey}
          spellCheck={false}
          type="password"
          value={draft ?? ''}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {t.composer.voiceFishHelp}
        <CredentialDocsLink href={FISH_KEYS} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !draft?.trim()} onClick={() => void run('save')} size="sm" type="button">
          {t.composer.voiceFishCheckSave}
        </Button>
        <Button disabled={busy} onClick={() => edit(null)} size="sm" type="button" variant="ghost">
          {t.common.cancel}
        </Button>
      </div>
    </div>
  )
}

function FishKeyActions({ held, state }: { held: FishAccessProps['held']; state: AccessState }) {
  const { t } = useI18n()
  const c = t.composer
  const { busy, draft, edit, result, run } = state
  const editLabel = held.fishCalls ? c.voiceFishChange : c.voiceFishUseSeparate
  const problem = problemText(c, result)
  const fixKey = result?.status === 'classic' || result?.status === 'permissions' || result?.status === 'invalid'

  return (
    <>
      {draft !== null ? (
        <FishKeyForm label={held.apiKey ? editLabel : c.voiceAccessFishKey} state={state} />
      ) : held.apiKey ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span>{held.fishCalls ? c.voiceFishSeparate : c.voiceFishShared}</span>
          <details className="grow" key={String(fixKey)} open={fixKey}>
            <summary className="cursor-pointer text-muted-foreground">{c.voiceFishAdvanced}</summary>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => edit('')} size="sm" type="button" variant="outline">
                {editLabel}
              </Button>
              {held.fishCalls && held.fishShared && (
                <Button disabled={busy} onClick={() => void run('restore')} size="sm" type="button" variant="outline">
                  {c.voiceFishRestore}
                </Button>
              )}
            </div>
          </details>
        </div>
      ) : null}
      {problem && (
        <div className="flex flex-wrap items-center gap-2 text-xs" role="alert">
          <span className="text-destructive">{problem}</span>
          {draft === null && fixKey && <CredentialDocsLink href={FISH_KEYS} />}
        </div>
      )}
    </>
  )
}

export function FishLiveAccess(props: FishAccessProps) {
  const { t } = useI18n()
  const c = t.composer
  const { held, scope } = props
  const state = useFishAccess(props)
  const { busy, draft, edit, result, run } = state
  const supported = held.fishCalls !== undefined && held.fishShared !== undefined
  const ready = result?.status === 'ready'

  // Start the highlight when the status response has actually mounted this row.
  useDeepLinkHighlight({ elementId: () => ACCESS_ID, param: 'voiceAccess', ready: engine => engine === 'fish-live' })

  return (
    <div className="grid gap-2 rounded-md border px-3 py-2 text-sm" data-engine="fish-live" id={ACCESS_ID}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{c.voiceEngineFishLiveShort}</span>
        <span aria-live="polite">
          {busy ? (
            <StatusLabel>{c.voiceFishChecking}</StatusLabel>
          ) : ready ? (
            <StatusLabel tone="ok">{c.voiceFishReady}</StatusLabel>
          ) : held.apiKey ? (
            <StatusLabel>{c.voiceAccessFishSaved}</StatusLabel>
          ) : null}
        </span>
        {supported && draft === null && (
          <Button
            className="ms-auto"
            disabled={busy}
            onClick={() => (held.apiKey ? void run('check') : edit(''))}
            size="sm"
            type="button"
            variant="outline"
          >
            {held.apiKey ? c.voiceFishCheck : c.voiceEngineFishLiveNeedsKey}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{c.voiceAccessFishCall}</p>
      {supported ? (
        <FishKeyActions held={held} state={state} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">{c.voiceFishUpdate}</span>
          {props.keysEditable && (
            <Button
              onClick={() => requestRoute(apiKeysTarget(CALL_KEY, scope))}
              size="sm"
              type="button"
              variant="outline"
            >
              {t.notifications.actions.openKeys}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
