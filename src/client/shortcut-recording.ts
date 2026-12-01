let active = 0;

/**
 * The recorder and the application-shortcut dispatcher share this guard.
 * Recording is a kernel-internal state, not a plugin registry.
 */
export function beginShortcutRecording() {
  active += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active = Math.max(0, active - 1);
  };
}

export function isShortcutRecording() {
  return active > 0;
}
