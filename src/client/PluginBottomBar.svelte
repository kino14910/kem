<script lang="ts">
  import type { BottomBar } from './bottom-bar';

  let { label, bar }: { label: string; bar: BottomBar } = $props();
</script>

<section class="bar" aria-label={label}>
  <div class="info">
    <small>{label}</small>
    <strong title={bar.text}>{bar.text}</strong>
  </div>
  <div class="controls">
    {#each bar.controls as control (control.id)}
      {#if control.kind === 'button'}
        <button type="button" disabled={control.enabled === false} aria-pressed={control.pressed}
          onclick={() => bar.activate(control.id)}>{control.label}</button>
      {:else}
        <label>{control.label}
          <input type="range" min="0" max="100" step="1" value={control.value}
            disabled={control.enabled === false} aria-valuetext={`${control.value}%`}
            oninput={(event) => bar.activate(control.id, event.currentTarget.valueAsNumber)} />
          <span>{control.value}%</span>
        </label>
      {/if}
    {/each}
  </div>
</section>

<style>
  .bar, .controls, label { display: flex; align-items: center; gap: .6rem; }
  .bar { justify-content: space-between; flex-wrap: wrap; padding: .65rem 1.25rem; border-top: 1px solid var(--line); background: var(--panel-bg); }
  .info { display: grid; flex: 1 1 10rem; min-width: 0; }
  small, label { color: var(--muted); }
  strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .controls { flex-wrap: wrap; }
  button { padding: .3rem .7rem; border: 1px solid var(--line); border-radius: .45rem; }
  button:enabled { cursor: pointer; }
  button:enabled:hover, button[aria-pressed='true'] { color: var(--accent); border-color: currentColor; }
  button:disabled { opacity: .5; }
  input { width: 6rem; accent-color: var(--accent); }
  label { font-size: .85rem; }
  label span { min-width: 4ch; font-variant-numeric: tabular-nums; }
</style>
