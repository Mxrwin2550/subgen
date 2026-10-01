import { mount } from 'svelte'
import '@fontsource-variable/inter'
import './styles/theme.css'
import App from './App.svelte'

const app = mount(App, {
  target: document.getElementById('app')!,
})

// Dev-only hook so automated checks can drive the app over WebView2 remote debugging.
if (import.meta.env.DEV) {
  Promise.all([
    import('./lib/stores/video.svelte'),
    import('./lib/stores/transcription.svelte'),
    import('./lib/stores/cues.svelte'),
    import('./lib/stores/player.svelte'),
    import('./lib/stores/export.svelte'),
  ]).then(([{ video }, { transcription }, { cues }, { player }, { exporter }]) => {
    ;(window as any).__subtly = { video, transcription, cues, player, exporter }
  })
}

export default app
