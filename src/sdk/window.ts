import { getContext } from 'svelte';
import type { Context } from '@deepseek-ai/cordis';
export const windowContext = Symbol('kem.windowContext');
export function useWindowContext() {
  return getContext<Context>(windowContext);
}
