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
  class={[
    'shrink-0 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2',
    !disabled && 'cursor-pointer',
    showLabel && 'w-full justify-between',
  ]}
  onCheckedChange={({ checked }) => onCheckedChange(checked)}
>
  <Switch.Label class={showLabel ? undefined : 'sr-only'}>{label}</Switch.Label>
  <Switch.Control>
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
