import type { ContributionBridge } from './contributions';
import type { Appearance } from './appearance';
import type { Connection } from './protocol';
import type { ProxySettings, ProxySettingsDto } from './proxy-settings';

export interface DesktopBridge {
  contributions: ContributionBridge;
  openMarketWindow(id: string, version: string): Promise<string>;
  closeMarketWindow(url: string): Promise<void>;
  connect(): Promise<Connection>;
  getAppearance(): Promise<Appearance>;
  setAppearance(settings: Appearance): Promise<Appearance>;
  getProxy(): Promise<ProxySettingsDto>;
  setProxy(settings: ProxySettings): Promise<ProxySettingsDto>;
}
