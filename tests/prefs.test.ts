import { beforeEach, describe, expect, it, vi } from 'vitest'

let installed = { small: true, large: true }

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'list_models') {
      return [
        { id: 'small', label: 'Small', installed: installed.small },
        { id: 'large', label: 'Large', installed: installed.large },
      ]
    }
    throw new Error(`unexpected command ${cmd}`)
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(), open: vi.fn() }))
vi.mock('@crabnebula/tauri-plugin-drag', () => ({ startDrag: vi.fn() }))

async function freshStore() {
  vi.resetModules()
  const { transcription } = await import('../src/lib/stores/transcription.svelte')
  await transcription.refreshModels()
  return transcription
}

describe('language and model defaults', () => {
  beforeEach(() => {
    installed = { small: true, large: true }
  })

  it('defaults to Thai with the Large model', async () => {
    const t = await freshStore()
    expect(t.lang).toBe('th')
    expect(t.model).toBe('large')
  })

  it('falls back to Small when Large is not installed', async () => {
    installed = { small: true, large: false }
    const t = await freshStore()
    expect(t.lang).toBe('th')
    expect(t.model).toBe('small')
  })

  it('choosing Thai switches to Large; other languages keep the chosen model', async () => {
    const t = await freshStore()
    t.model = 'small'
    t.setLang('en')
    expect(t.model).toBe('small')
    t.setLang('th')
    expect(t.model).toBe('large')
    t.model = 'small' // the user can still pick Small for Thai by hand
    expect(t.model).toBe('small')
  })

  it('does not switch to Large for Thai if Large is missing', async () => {
    installed = { small: true, large: false }
    const t = await freshStore()
    t.setLang('th')
    expect(t.model).toBe('small')
  })
})
