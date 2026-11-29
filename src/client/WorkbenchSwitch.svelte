<script lang="ts">
  import { Switch } from '@skeletonlabs/skeleton-svelte';
  import type { Snippet } from 'svelte';

  interface Props {
    label: string;
    checked: boolean;
    disabled?: boolean;
    showLabel?: boolean;
    thumb?: Snippet<[checked: boolean]>;
    onCheckedChange: (checked: boolean) => void;
  }

  let {
    label,
    checked,
    disabled = false,
    showLabel = false,
    thumb,
    onCheckedChange,
  }: Props = $props();
</script>

<Switch
  {checked}
  {disabled}
  onclick={(event) => {
    // Only the switch itself toggles. Label activation forwards a synthetic
    // click to the hidden input, so that path must stay enabled.
    const target = event.target as Element;
    if (!target.closest('[data-part="control"]') && target.tagName !== 'INPUT') {
      event.preventDefault();
    }
  }}
  class={[
    'shrink-0 has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
    showLabel && 'w-full justify-between',
  ]}
  onCheckedChange={({ checked }) => onCheckedChange(checked)}
>
  <Switch.Label class={showLabel ? 'text-base' : 'sr-only'}>{label}</Switch.Label>
  <Switch.Control class={disabled ? undefined : 'cursor-pointer'}>
    <Switch.Thumb>{@render thumb?.(checked)}</Switch.Thumb>
  </Switch.Control>
  <Switch.HiddenInput
    role="switch"
    onchange={({ currentTarget }) => {
      // A native click changes the input before its owner accepts the new value.
      currentTarget.checked = checked;
    }}
  />
</Switch>
