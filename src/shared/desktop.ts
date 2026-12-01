import type { DesktopFileActionResult } from '../../packages/client-api/index.ts';
import type { ContributionBridge } from './contributions';
import type { TrayMessage, TrayState } from './tray';
import type { Appearance } from './appearance';
import type { Connection } from './protocol';
import type { ProxySettings, ProxySettingsDto } from './proxy-settings';
import type { ShortcutPlatform, ShortcutScope } from './shortcuts';

export interface TrayBridge {
  /** Report the current tray state, including before the document is ready for commands. */
  setState(state: TrayState): Promise<void>;
  /** Announce that listeners in the current document can receive native commands. */
  ready(): Promise<void>;
  /** Commands use stable ids; no callbacks cross the process boundary. */
  onCommand(listener: (command: TrayMessage) => void): () => void;
}

export interface DevPluginSettings {
  /** Directories saved in settings.json; empty when unset. */
  directories: string[];
  /** Directories the next Host spawn uses, from settings or the environment. */
  effective?: string[];
  /** KEM_DEV_PLUGIN inherited from the launching environment. */
  environment?: string[];
}

export interface FilesBridge {
  /** Resolves a user-granted `File` in the preload; empty when unavailable. */
  pathFor(file: File): string;
  reveal(path: string): Promise<DesktopFileActionResult>;
  trash(paths: readonly string[]): Promise<DesktopFileActionResult[]>;
}

export interface DesktopBridge {
  contributions: ContributionBridge;
  tray: TrayBridge;
  files: FilesBridge;
  platform: ShortcutPlatform;
  connect(): Promise<Connection>;
  reloadHost(): Promise<void>;
  getAppearance(): Promise<Appearance>;
  setAppearance(settings: Appearance): Promise<Appearance>;
  getProxy(): Promise<ProxySettingsDto>;
  setProxy(settings: ProxySettings): Promise<ProxySettingsDto>;
  getDevPlugin(): Promise<DevPluginSettings>;
  setDevPlugin(directories: string[]): Promise<DevPluginSettings>;
  setShortcutOption(
    option: 'globalEnabled' | 'mediaKeysEnabled',
    value: boolean,
  ): Promise<void>;
  /** `null` restores the declared default; an empty string clears the binding. */
  setShortcutBinding(
    key: string,
    scope: ShortcutScope,
    accelerator: string | null,
  ): Promise<void>;
}
