import type { Component } from 'svelte';

export type SettingValue = string | number | boolean;
export interface ClientSnapshot {
  bootId: string;
  revision: number;
  plugins: { id: string; settings?: Record<string, SettingValue> }[];
}

export interface TrayItem {
  id: string;
  label: string;
  type?: 'normal' | 'checkbox';
  checked?: boolean;
  enabled?: boolean;
  visible?: boolean;
  order?: number;
  onSelect?: () => void | Promise<void>;
}

export interface SettingBinding {
  key: string;
  get(): SettingValue;
  set(value: SettingValue): Promise<void> | void;
  subscribe(listener: (value: SettingValue) => void): () => void;
  available?(): boolean;
}

export interface DesktopMediaState {
  track: { id: string; title: string; artist?: string } | null;
  playback: 'playing' | 'paused' | 'stopped' | 'loading';
}
export interface DesktopMediaSession {
  readonly id: string;
  getState(): DesktopMediaState | Promise<DesktopMediaState>;
  subscribe(listener: (state: DesktopMediaState) => void): () => void;
  play(): Promise<void>;
  pause(): Promise<void>;
  previous(): Promise<void>;
  next(): Promise<void>;
  stop?(): Promise<void>;
  dispose?(): void;
}

export type CaptionLayout = 'center' | 'left' | 'right' | 'split';

export interface CaptionLine {
  text: string;
  /** Render this line dimmer than the primary line. */
  dim?: boolean;
  /** Render this line at a smaller font size. */
  smaller?: boolean;
}

/** One or two lines of plain text; the host owns typography and placement. */
export interface CaptionContent {
  layout?: CaptionLayout;
  /** Dual-line mode is active even when this frame carries a single line. */
  dual?: boolean;
  lines: [CaptionLine] | [CaptionLine, CaptionLine];
}

/** A display preference chosen from the caption overlay controls. */
export type CaptionAction =
  | { type: 'line-mode'; dual: boolean }
  | { type: 'layout'; layout: CaptionLayout }
  | { type: 'close' };

export interface CaptionHandle {
  set(content: string | CaptionContent | null): Promise<void>;
  close(): Promise<void>;
  /** Overlay controls report display preferences or a close request. */
  onAction(listener: (action: CaptionAction) => void): () => void;
}

export type DesktopFileErrorCode =
  | 'INVALID_PATH'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'FAILED';

export interface DesktopFileActionResult {
  path: string;
  ok: boolean;
  code?: DesktopFileErrorCode;
  message?: string;
  /** The path no longer exists; callers may treat the source as deleted. */
  missing?: boolean;
}

export interface DesktopFilesApi {
  /**
   * Absolute path of a user-granted `File`, or an empty string when the host
   * cannot resolve one. No path is fabricated for synthetic files.
   */
  pathFor(file: File): string;
  /** Reveal a regular file in the OS file manager. */
  reveal(path: string): Promise<DesktopFileActionResult>;
  /** Move regular files to the OS trash, one result per validated path. */
  trash(paths: readonly string[]): Promise<DesktopFileActionResult[]>;
}

export interface DesktopApi {
  openCaption(): Promise<CaptionHandle>;
  setSetting(key: string, value: SettingValue): Promise<void>;
  files: DesktopFilesApi;
}

/** Renderer plugin capabilities. Declare the services used in the Cordis inject list. */
export interface ClientServices {
  desktop: DesktopApi;
  navRail: {
    add(item: {
      id: string;
      label: string;
      icon?: Component<{ size?: number }>;
      view: Component | Component<{ snapshot: ClientSnapshot | null }>;
    }): () => Promise<void>;
  };
  surfaces: {
    register(
      name: 'footer' | 'sidebar',
      id: string,
      view: Component | Component<{ snapshot: ClientSnapshot | null }>,
    ): () => Promise<void>;
  };
  tray: {
    registerItem(item: TrayItem): () => void;
    updateItem(id: string, patch: Partial<Omit<TrayItem, 'id'>>): void;
    removeItem(id: string): void;
  };
  mediaSession: { registerPlayer(session: DesktopMediaSession): () => void };
  settingBindings: { bind(binding: SettingBinding): () => void };
  runtimeSnapshot: {
    get(): ClientSnapshot | null;
    subscribe(listener: (snapshot: ClientSnapshot | null) => void): () => void;
  };
}
