// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { confirmInScope } from '@/store/confirm'
import { liveCredentialsChanged } from '@/store/voice-live'

import { LiveVoiceAccess } from './live-voice-access'
import { SettingsOwnerContext } from './profile-scope'

vi.mock('@/store/confirm', () => ({ confirmInScope: vi.fn() }))
vi.mock('@/store/voice-live', () => ({ liveCredentialsChanged: vi.fn(), signInForLiveEngine: vi.fn() }))

const owner = { connectionId: 'remote', profile: 'studio' }
const secret = 'synthetic-fish-test'
const checkPath = '/api/audio/voice-live/fish/check'
const ready = { ok: true, source: 'candidate', status: 'ready' }
const restore = 'Remove call key and use saved Fish Audio key'
const separate = 'Use a separate key for calls'

function panel(profile = owner) {
  return (
    <I18nProvider configClient={null} initialLocale="en">
      <SettingsOwnerContext.Provider value={profile}>
        <LiveVoiceAccess authFor={() => undefined} onAuthChange={vi.fn()} />
      </SettingsOwnerContext.Provider>
    </I18nProvider>
  )
}

interface Request {
  body?: { key?: string; shared?: boolean; value?: string }
  method?: string
  path: string
}

function setup(shared = false, calls = false) {
  const check = vi.fn(async (_request: Request): Promise<unknown> => ready)
  const write = vi.fn(async (_request: Request) => ({ ok: true }))
  const keys = { fish_calls: calls, fish_shared: shared }
  const api = vi.fn(async (request: Request) => {
    if (request.path === checkPath) {
      return check(request)
    }
    if (request.path === '/api/env') {
      const saved = await write(request)
      if (saved.ok) {
        keys[request.body?.key === 'FISH_API_KEY' ? 'fish_shared' : 'fish_calls'] = request.method === 'PUT'
      }
      return saved
    }
    if (request.path !== '/api/audio/voice-live/status') {
      throw new Error('Unexpected endpoint')
    }
    const available = keys.fish_calls || keys.fish_shared

    return {
      ok: true,
      mode: 'fish-live',
      available,
      engines: { 'fish-live': { available, credentials: { ...keys, api_key: available, subscription: false } } }
    }
  })
  vi.stubGlobal('hermesDesktop', { api })
  const view = render(panel())

  return { api, check, keys, view, write }
}

const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))

async function pasteKey() {
  await click('Connect Fish Audio')
  const input = screen.getByLabelText('Fish Audio API key')
  fireEvent.change(input, { target: { value: '  ' + secret + '  ' } })
  return input
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Fish Audio setup', () => {
  it('checks one masked key and saves it on the right agent with no plugin or live session', async () => {
    const { api, check, write } = setup()
    const input = await pasteKey()
    expect(input.getAttribute('type')).toBe('password')
    expect(screen.getByRole('link', { name: 'Get a key' }).getAttribute('href')).toBe(
      'https://fish.audio/app/api-keys/'
    )
    expect(screen.queryByText(/FISH_API_KEY|tokens:mint|realtime:write/)).toBeNull()
    expect(check).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    await click('Check and save')
    await screen.findByText('Ready for calls')
    await screen.findByText('Using your saved Fish Audio key.')
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ ...owner, body: { key: secret }, method: 'POST' }))
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ ...owner, body: { key: 'FISH_API_KEY', value: secret }, method: 'PUT' })
    )
    expect(check).toHaveBeenCalledBefore(write)
    expect(liveCredentialsChanged).toHaveBeenCalledOnce()
    expect(screen.queryByDisplayValue(secret)).toBeNull()
    expect(api.mock.calls.some(([request]) => request.path.endsWith('/session'))).toBe(false)
  })

  it('checks the saved shared key only on request, with no rewrite or secret read', async () => {
    const { check, write } = setup(true)
    check.mockResolvedValueOnce({ ...ready, source: 'shared' })
    await screen.findByText('Key found')
    expect(screen.queryByText('Ready for calls')).toBeNull()
    expect(check).not.toHaveBeenCalled()
    await click('Check access')
    await screen.findByText('Ready for calls')
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ ...owner, body: {} }))
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps the plugin key when it cannot start calls and offers an override', async () => {
    const { check, write } = setup(true)
    check.mockResolvedValueOnce({ ok: true, status: 'classic', source: 'shared' })
    await click('Check access')
    expect((await screen.findByRole('alert')).textContent).toContain('Classic keys')
    await click(separate)
    const input = screen.getByLabelText(separate)
    fireEvent.change(input, { target: { value: secret } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('Using a separate key for calls.')
    expect(write).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ ...owner, body: { key: 'FISH_REALTIME_API_KEY', value: secret }, method: 'PUT' })
    )
  })

  it.each([
    [
      { status: 'permissions', missing: ['tokens:mint', secret] },
      'Allow Fish Audio to create temporary tokens for calls.'
    ],
    [{ status: 'permissions', missing: ['realtime:write'] }, 'Allow Realtime calls in Fish Audio.'],
    [
      { status: 'permissions', missing: ['realtime:write', 'tokens:mint'] },
      'Enable Realtime calls and temporary token creation'
    ],
    [{ status: 'invalid' }, 'Fish Audio rejected'],
    [{ status: 'ready', source: 'shared' }, 'Couldn’t check access'],
    [{ status: 'unavailable', detail: secret }, 'Couldn’t check access']
  ] as const)('does not save or echo an unusable result %j', async (reply, message) => {
    const { check, write } = setup()
    check.mockResolvedValueOnce({ ...ready, ...reply })
    await pasteKey()
    await click('Check and save')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(message)
    expect(alert.textContent).not.toContain(secret)
    expect(alert.textContent).not.toContain('realtime:write')
    expect(write).not.toHaveBeenCalled()
    expect(screen.queryByText('Ready for calls')).toBeNull()
  })

  it('checks the shared key and requires confirmation before removing a separate call key', async () => {
    const { check, write } = setup(true, true)
    check.mockResolvedValue({ ...ready, source: 'shared' })
    vi.mocked(confirmInScope).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    fireEvent.click(await screen.findByText('Advanced'))
    await click(restore)
    await screen.findByText('Key found')
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ ...owner, body: { shared: true } }))
    expect(confirmInScope).toHaveBeenCalledOnce()
    expect(write).not.toHaveBeenCalled()
    await click(restore)
    await screen.findByText('Using your saved Fish Audio key.')
    expect(write).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ ...owner, body: { key: 'FISH_REALTIME_API_KEY' }, method: 'DELETE' })
    )
  })

  it('keeps a working override if the shared key fails its check', async () => {
    const { check, write } = setup(true, true)
    check.mockResolvedValueOnce({ ok: true, status: 'invalid', source: 'shared' })
    fireEvent.click(await screen.findByText('Advanced'))
    await click(restore)
    await screen.findByRole('alert')
    expect(confirmInScope).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(screen.getByText('Using a separate key for calls.')).toBeTruthy()
  })

  it('drops the draft and pending save when the editor changes agent', async () => {
    const { check, view, write } = setup()
    let finish = () => {}
    check.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve(ready)
        })
    )
    await pasteKey()
    await click('Check and save')
    await screen.findByText('Checking…')
    view.rerender(panel({ ...owner, connectionId: 'local' }))
    await screen.findByRole('button', { name: 'Connect Fish Audio' })
    await act(async () => finish())
    expect(screen.queryByPlaceholderText('Paste key')).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })

  it('rechecks for keys added in another window before saving the first one', async () => {
    const { keys, write } = setup()
    await pasteKey()
    keys.fish_shared = true
    await click('Check and save')
    await screen.findByRole('alert')
    expect(write).not.toHaveBeenCalled()
  })

  it('does not claim readiness when the gateway refuses the save', async () => {
    const { write } = setup()
    write.mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce(new Error(secret))
    await pasteKey()
    for (let i = 0; i < 2; i++) {
      await click('Check and save')
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('Couldn’t update the key')
      expect(alert.textContent).not.toContain(secret)
      expect(screen.queryByText('Ready for calls')).toBeNull()
    }
  })
})
