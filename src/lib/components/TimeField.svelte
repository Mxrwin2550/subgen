<script lang="ts">
  import { formatTime, parseTime } from '../srt'

  interface Props {
    label: string
    value: number
    /** Returns an error message, or null if `t` is acceptable. */
    validate: (t: number) => string | null
    onchange: (t: number) => void
    onnudge: (delta: number) => void
    onplayhead: () => void
  }

  let { label, value, validate, onchange, onnudge, onplayhead }: Props = $props()

  let draft = $state<string | null>(null)
  const shown = $derived(draft ?? formatTime(value))
  const error = $derived.by(() => {
    if (draft === null) return null
    const t = parseTime(draft)
    return t === null ? 'Use mm:ss.mmm' : validate(t)
  })

  function commit() {
    if (draft === null) return
    const t = parseTime(draft)
    if (t !== null && !validate(t)) onchange(t)
    draft = null
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      commit()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      draft = null
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      draft = null
      onnudge(e.key === 'ArrowUp' ? 0.1 : -0.1)
    }
  }
</script>

<div class="field">
  <span class="label">{label}</span>
  <div class="controls">
    <button class="nudge" title="−0.1 s" aria-label="{label} minus 0.1 seconds" onclick={() => onnudge(-0.1)}>−</button>
    <input
      class:invalid={!!error}
      value={shown}
      spellcheck="false"
      aria-label="{label} time"
      aria-invalid={!!error}
      oninput={(e) => (draft = e.currentTarget.value)}
      onblur={commit}
      {onkeydown}
    />
    <button class="nudge" title="+0.1 s" aria-label="{label} plus 0.1 seconds" onclick={() => onnudge(0.1)}>+</button>
    <button class="playhead" title="Set to playhead" aria-label="Set {label.toLowerCase()} to playhead" onclick={onplayhead}>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 1.5v13M4.5 1.5h7L8 5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
      </svg>
    </button>
  </div>
  {#if error}<span class="error">{error}</span>{/if}
</div>

<style>
  .field {
    display: grid;
    gap: 3px;
  }

  .label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }

  .controls {
    display: flex;
    align-items: center;
    gap: 3px;
  }

  input {
    width: 92px;
    height: 26px;
    padding: 0 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: 12px;
    text-align: center;
    user-select: text;
  }

  input:focus {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  input.invalid {
    border-color: var(--danger);
    outline-color: var(--danger);
  }

  .nudge,
  .playhead {
    display: grid;
    place-items: center;
    width: 24px;
    height: 26px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text-2);
    font-size: 14px;
  }

  .nudge:hover,
  .playhead:hover {
    color: var(--accent-text);
    background: var(--accent-soft);
  }

  .error {
    font-size: 11px;
    color: var(--danger);
  }
</style>
