import { isRecord } from './market-index.ts';

export type ShortcutScope = 'app' | 'global';
export type ShortcutPlatform = 'win32' | 'darwin' | 'linux';
export type ShortcutFocusPolicy = 'ignore-editing' | 'allow-editing';

export const shortcutSettingsVersion = 1;
export const maxShortcutAcceleratorLength = 64;

export function shortcutPlatform(value: string): ShortcutPlatform {
  return value === 'darwin' ? 'darwin' : value === 'linux' ? 'linux' : 'win32';
}

export interface ShortcutBindingOverride {
  app?: string;
  global?: string;
}

/** Persisted under the app-owned `shortcuts` key in settings.json. */
export interface ShortcutSettings {
  version: number;
  globalEnabled: boolean;
  mediaKeysEnabled: boolean;
  bindings: Record<string, ShortcutBindingOverride>;
}

export function defaultShortcutSettings(): ShortcutSettings {
  return {
    version: shortcutSettingsVersion,
    globalEnabled: false,
    mediaKeysEnabled: false,
    bindings: {},
  };
}

export type ShortcutGlobalStatus =
  | 'disabled'
  | 'unavailable'
  | 'pending'
  | 'registered'
  | 'failed'
  | 'conflict';

/** Snapshot projection of one declared shortcut; callbacks stay in the Host. */
export interface ShortcutInfo {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  description?: string;
  appAccelerator: string;
  defaultAppAccelerator: string;
  globalAccelerator: string;
  defaultGlobalAccelerator: string;
  allowGlobal: boolean;
  configurable: boolean;
  focusPolicy: ShortcutFocusPolicy;
  /** Conflicting shortcut keys per scope; an empty scope is conflict-free. */
  conflict?: { app?: string[]; global?: string[] };
  globalStatus: ShortcutGlobalStatus;
  globalError?: string;
}

export interface ShortcutSnapshot {
  globalEnabled: boolean;
  mediaKeysEnabled: boolean;
  items: ShortcutInfo[];
}

export interface GlobalShortcutRequest {
  key: string;
  accelerator: string;
}

export interface GlobalShortcutResult extends GlobalShortcutRequest {
  ok: boolean;
  error?: string;
}

export type AcceleratorError =
  | 'empty'
  | 'format'
  | 'modifier-only'
  | 'missing-modifier'
  | 'media-key'
  | 'reserved'
  | 'unsupported-key';

export function shortcutErrorText(reason: AcceleratorError): string {
  switch (reason) {
    case 'empty':
      return '请按下快捷键组合';
    case 'modifier-only':
      return '需要同时按下主按键，不能只使用修饰键';
    case 'missing-modifier':
      return '快捷键至少需要 Ctrl、Alt 或 Meta，或使用 F1–F24';
    case 'media-key':
      return '系统媒体按键由「使用系统媒体快捷键」统一管理，不能设置为普通快捷键';
    case 'reserved':
      return '该组合被操作系统保留，无法使用';
    case 'unsupported-key':
      return '不支持该按键';
    default:
      return '快捷键格式无效';
  }
}

const shortcutIdPattern = /^[a-z][a-z0-9-]{0,63}$/;
const shortcutKeyPattern = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]{0,63}$/;

export function isShortcutId(value: unknown): value is string {
  return typeof value === 'string' && shortcutIdPattern.test(value);
}

/** Persistent config key: `<plugin-id>/<shortcut-id>`. */
export function shortcutConfigKey(pluginId: string, id: string): string {
  return `${pluginId}/${id}`;
}

export function isShortcutKey(value: unknown): value is string {
  return typeof value === 'string' && shortcutKeyPattern.test(value);
}

const modifierOrder = ['ctrl', 'alt', 'shift', 'meta'] as const;
type Modifier = (typeof modifierOrder)[number];

const modifierLabels: Record<Modifier, string> = {
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
};

const namedKeys: Record<string, string> = {
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  printscreen: 'PrintScreen',
  capslock: 'Capslock',
  numlock: 'Numlock',
  scrolllock: 'Scrolllock',
  pause: 'Pause',
  plus: 'Plus',
  numdec: 'numdec',
  numadd: 'numadd',
  numsub: 'numsub',
  nummult: 'nummult',
  numdiv: 'numdiv',
  mediaplaypause: 'MediaPlayPause',
  medianexttrack: 'MediaNextTrack',
  mediaprevioustrack: 'MediaPreviousTrack',
  mediastop: 'MediaStop',
  volumeup: 'VolumeUp',
  volumedown: 'VolumeDown',
  volumemute: 'VolumeMute',
};

const punctuation = new Set([
  '-',
  '=',
  '[',
  ']',
  '\\',
  ';',
  "'",
  '`',
  ',',
  '.',
  '/',
]);

const mediaKeys = new Set([
  'MediaPlayPause',
  'MediaNextTrack',
  'MediaPreviousTrack',
  'MediaStop',
  'VolumeUp',
  'VolumeDown',
  'VolumeMute',
]);

const shiftedPunctuation: Record<string, string> = {
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: '-',
  '+': 'Plus',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '~': '`',
  '<': ',',
  '>': '.',
  '?': '/',
};

const codeTokens: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Escape: 'Escape',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  PrintScreen: 'PrintScreen',
  CapsLock: 'Capslock',
  NumLock: 'Numlock',
  ScrollLock: 'Scrolllock',
  Pause: 'Pause',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
};

function modifierAlias(token: string, platform: ShortcutPlatform) {
  switch (token) {
    case 'ctrl':
    case 'control':
      return 'ctrl' as const;
    case 'alt':
    case 'option':
      return 'alt' as const;
    case 'shift':
      return 'shift' as const;
    case 'meta':
    case 'cmd':
    case 'command':
    case 'super':
    case 'win':
      return 'meta' as const;
    case 'cmdorctrl':
    case 'commandorcontrol':
      return platform === 'darwin' ? ('meta' as const) : ('ctrl' as const);
    default:
      return undefined;
  }
}

function canonicalKey(token: string): string | undefined {
  const lower = token.toLowerCase();
  const named = namedKeys[lower];
  if (named) return named;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return 'F' + lower.slice(1);
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase();
  if (/^[0-9]$/.test(lower)) return lower;
  if (/^num[0-9]$/.test(lower)) return lower;
  if (punctuation.has(token)) return token;
  return undefined;
}

interface ParsedParts {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

function parseParts(value: string): ParsedParts | undefined {
  if (!value.trim()) return undefined;
  const parts = value.split('+');
  const modifiers = new Set<Modifier>();
  let key: string | undefined;
  for (const part of parts) {
    const token = part.trim();
    if (!token) return undefined;
    const modifier = modifierAlias(token.toLowerCase(), 'win32');
    if (modifier && !punctuation.has(token)) {
      if (modifiers.has(modifier)) return undefined;
      modifiers.add(modifier);
      continue;
    }
    if (key !== undefined) return undefined;
    key = canonicalKey(token);
    if (!key) return undefined;
  }
  if (!key) return undefined;
  return {
    ctrl: modifiers.has('ctrl'),
    alt: modifiers.has('alt'),
    shift: modifiers.has('shift'),
    meta: modifiers.has('meta'),
    key,
  };
}

function buildAccelerator(parts: ParsedParts): string {
  const tokens = modifierOrder
    .filter((modifier) => parts[modifier])
    .map((modifier) => modifierLabels[modifier]);
  return [...tokens, parts.key].join('+');
}

function isReserved(parts: ParsedParts, platform: ShortcutPlatform): boolean {
  const { ctrl, alt, shift, meta, key } = parts;
  // Operating-system shortcuts cannot be delivered reliably to the app.
  if (key === 'F4' && alt && !ctrl && !meta && !shift) return true;
  if (key === 'Delete' && ctrl && alt) return true;
  if (key === 'Tab' && alt && !ctrl && !meta) return true;
  if (key === 'Escape' && (alt || ctrl) && !meta) return true;
  if (platform === 'darwin') {
    if (key === 'Tab' && meta) return true;
    if (key === 'Space' && meta && !ctrl && !alt) return true;
    if (key === 'Q' && meta) return true;
    return false;
  }
  if (platform === 'win32') {
    if (key === 'Tab' && meta) return true;
    if (meta && !ctrl && !alt && ['L', 'D', 'E', 'R'].includes(key))
      return true;
    return false;
  }
  if (key === 'Tab' && (meta || (alt && !ctrl))) return true;
  return false;
}

export type AcceleratorValidation =
  | { ok: true; accelerator: string }
  | { ok: false; reason: AcceleratorError };

export function validateAccelerator(
  value: unknown,
  platform: ShortcutPlatform = 'win32',
): AcceleratorValidation {
  if (typeof value !== 'string' || !value.trim())
    return { ok: false, reason: 'empty' };
  if (value.length > maxShortcutAcceleratorLength)
    return { ok: false, reason: 'format' };

  const parts = value.split('+');
  const modifiers = new Set<Modifier>();
  let key: string | undefined;
  for (const part of parts) {
    const token = part.trim();
    if (!token) return { ok: false, reason: 'format' };
    const modifier = modifierAlias(token.toLowerCase(), platform);
    if (modifier) {
      if (modifiers.has(modifier)) return { ok: false, reason: 'format' };
      modifiers.add(modifier);
      continue;
    }
    if (key !== undefined) return { ok: false, reason: 'format' };
    key = canonicalKey(token);
    if (!key) return { ok: false, reason: 'format' };
  }
  if (!key) return { ok: false, reason: 'modifier-only' };
  if (mediaKeys.has(key)) return { ok: false, reason: 'media-key' };

  const parsed: ParsedParts = {
    ctrl: modifiers.has('ctrl'),
    alt: modifiers.has('alt'),
    shift: modifiers.has('shift'),
    meta: modifiers.has('meta'),
    key,
  };
  const functionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (!parsed.ctrl && !parsed.alt && !parsed.meta && !functionKey)
    return { ok: false, reason: 'missing-modifier' };
  if (isReserved(parsed, platform)) return { ok: false, reason: 'reserved' };
  return { ok: true, accelerator: buildAccelerator(parsed) };
}

export interface ParsedAccelerator extends ParsedParts {
  accelerator: string;
}

export function parseAccelerator(
  value: unknown,
  platform: ShortcutPlatform = 'win32',
): ParsedAccelerator | undefined {
  const result = validateAccelerator(value, platform);
  if (!result.ok) return undefined;
  const parts = parseParts(result.accelerator);
  return parts && { ...parts, accelerator: result.accelerator };
}

/** Canonical storage format shared by Electron registration and conflict checks. */
export function normalizeAccelerator(
  value: unknown,
  platform: ShortcutPlatform = 'win32',
): string | undefined {
  const result = validateAccelerator(value, platform);
  return result.ok ? result.accelerator : undefined;
}

function keyLabel(key: string): string {
  if (/^num[0-9]$/.test(key)) return 'Num' + key.slice(3);
  if (key === 'Capslock') return 'CapsLock';
  if (key === 'Numlock') return 'NumLock';
  if (key === 'Scrolllock') return 'ScrollLock';
  return key;
}

function keyLabelMac(key: string): string {
  switch (key) {
    case 'Up':
      return '↑';
    case 'Down':
      return '↓';
    case 'Left':
      return '←';
    case 'Right':
      return '→';
    case 'Enter':
      return '⏎';
    case 'Escape':
      return '⎋';
    case 'Backspace':
      return '⌫';
    case 'Delete':
      return '⌦';
    case 'Tab':
      return '⇥';
    case 'PageUp':
      return '⇞';
    case 'PageDown':
      return '⇟';
    default:
      return keyLabel(key);
  }
}

export function formatAccelerator(
  value: string,
  platform: ShortcutPlatform = 'win32',
): string {
  const parsed = parseAccelerator(value, platform);
  if (!parsed) return '';
  if (platform === 'darwin') {
    const modifiers =
      (parsed.ctrl ? '⌃' : '') +
      (parsed.alt ? '⌥' : '') +
      (parsed.shift ? '⇧' : '') +
      (parsed.meta ? '⌘' : '');
    return modifiers + keyLabelMac(parsed.key);
  }
  const tokens = [
    parsed.ctrl && 'Ctrl',
    parsed.alt && 'Alt',
    parsed.shift && 'Shift',
    parsed.meta && (platform === 'win32' ? 'Win' : 'Super'),
    keyLabel(parsed.key),
  ].filter((token): token is string => Boolean(token));
  return tokens.join('+');
}

const modifierKeyNames = new Set([
  'Control',
  'Shift',
  'Alt',
  'AltGraph',
  'Meta',
  'OS',
  'Super',
  'Hyper',
  'Fn',
  'FnLock',
  'Symbol',
  'SymbolLock',
]);

const modifierCodes = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
]);

export interface KeyboardStroke {
  code?: string;
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
}

export type KeyboardAcceleratorResult =
  | { type: 'ignore' }
  | { type: 'modifier'; preview: string }
  | { type: 'complete'; accelerator: string }
  | { type: 'error'; reason: AcceleratorError };

export function isModifierStroke(stroke: KeyboardStroke): boolean {
  return (
    modifierKeyNames.has(stroke.key) ||
    (typeof stroke.code === 'string' && modifierCodes.has(stroke.code))
  );
}

/** Map a physical KeyboardEvent.code to an Electron accelerator main key. */
export function keyFromCode(code: string | undefined): string | undefined {
  if (!code) return undefined;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return 'num' + code.slice(6);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return codeTokens[code];
}

function keyFromLogicalKey(key: string): string | undefined {
  if (key.length === 1) {
    if (/^[a-z]$/i.test(key)) return key.toUpperCase();
    if (/^[0-9]$/.test(key)) return key;
    const shifted = shiftedPunctuation[key];
    if (shifted) return shifted;
    if (punctuation.has(key)) return key;
    return undefined;
  }
  return canonicalKey(key);
}

function modifierPreview(stroke: KeyboardStroke, platform: ShortcutPlatform) {
  if (platform === 'darwin') {
    return (
      (stroke.ctrlKey ? '⌃' : '') +
      (stroke.altKey ? '⌥' : '') +
      (stroke.shiftKey ? '⇧' : '') +
      (stroke.metaKey ? '⌘' : '') +
      '…'
    );
  }
  const tokens = [
    stroke.ctrlKey && 'Ctrl',
    stroke.altKey && 'Alt',
    stroke.shiftKey && 'Shift',
    stroke.metaKey && (platform === 'win32' ? 'Win' : 'Super'),
  ].filter((token): token is string => Boolean(token));
  return [...tokens, '…'].join('+');
}

/** Derive a canonical accelerator from a keydown; physical keys win over layout. */
export function acceleratorFromKeyboardEvent(
  stroke: KeyboardStroke,
  platform: ShortcutPlatform = 'win32',
): KeyboardAcceleratorResult {
  if (
    stroke.isComposing ||
    stroke.key === 'Process' ||
    stroke.key === 'Unidentified'
  )
    return { type: 'ignore' };
  if (isModifierStroke(stroke))
    return { type: 'modifier', preview: modifierPreview(stroke, platform) };

  const key = keyFromCode(stroke.code) ?? keyFromLogicalKey(stroke.key);
  if (!key) return { type: 'error', reason: 'unsupported-key' };
  if (mediaKeys.has(key)) return { type: 'error', reason: 'media-key' };

  const parsed: ParsedParts = {
    ctrl: stroke.ctrlKey === true,
    alt: stroke.altKey === true,
    shift: stroke.shiftKey === true,
    meta: stroke.metaKey === true,
    key,
  };
  const functionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (!parsed.ctrl && !parsed.alt && !parsed.meta && !functionKey)
    return { type: 'error', reason: 'missing-modifier' };
  if (isReserved(parsed, platform))
    return { type: 'error', reason: 'reserved' };
  return { type: 'complete', accelerator: buildAccelerator(parsed) };
}

export function normalizeShortcutSettings(
  value: unknown,
  platform: ShortcutPlatform = 'win32',
): ShortcutSettings {
  const defaults = defaultShortcutSettings();
  if (!isRecord(value)) return defaults;

  const bindings: Record<string, ShortcutBindingOverride> = {};
  if (isRecord(value.bindings)) {
    for (const [key, entry] of Object.entries(value.bindings)) {
      if (!isShortcutKey(key) || !isRecord(entry)) continue;
      const override: ShortcutBindingOverride = {};
      for (const scope of ['app', 'global'] as const) {
        if (!Object.hasOwn(entry, scope)) continue;
        const stored = entry[scope];
        if (stored === '') {
          override[scope] = '';
          continue;
        }
        if (typeof stored !== 'string') continue;
        const accelerator = normalizeAccelerator(stored, platform);
        if (accelerator) override[scope] = accelerator;
      }
      if (Object.keys(override).length) bindings[key] = override;
    }
  }

  return {
    version: shortcutSettingsVersion,
    globalEnabled: value.globalEnabled === true,
    mediaKeysEnabled: value.mediaKeysEnabled === true,
    bindings,
  };
}
