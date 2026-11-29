import type { ContributionBridge } from './contributions';
import type { Appearance } from './appearance';
import type { Connection } from './protocol';
import type { PluginSettingValue } from './plugin-settings';
import type { ProxySettings, ProxySettingsDto } from './proxy-settings';

export interface DevPluginSettings {
  /** Directory saved in settings.json; empty when unset. */
  directory: string;
  /** Directory the next Host spawn uses, from settings or the environment. */
  effective?: string;
  /** KEM_DEV_PLUGIN inherited from the launching environment. */
  environment?: string;
}

export interface DesktopBridge {
  contributions: ContributionBridge;
  connect(): Promise<Connection>;
  reloadHost(): Promise<void>;
  getAppearance(): Promise<Appearance>;
  setAppearance(settings: Appearance): Promise<Appearance>;
  getProxy(): Promise<ProxySettingsDto>;
  setProxy(settings: ProxySettings): Promise<ProxySettingsDto>;
  getDevPlugin(): Promise<DevPluginSettings>;
  setDevPlugin(directory: string): Promise<DevPluginSettings>;
  /** Persist one declared plugin setting in settings.json. */
  setPluginSetting(key: string, value: PluginSettingValue): Promise<void>;
}
