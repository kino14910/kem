import type { Plugin } from '@deepseek-ai/cordis';
import type { PluginCategory } from '../shared/plugin-metadata.ts';
import type { PluginConfiguration } from '../shared/plugin-settings.ts';

/** Source-bundled plugin contract. The directory name is its persistent ID. */
export interface BundledPlugin {
  apiVersion: 1;
  author: string;
  version: string;
  description: string;
  /** Fixed marketplace category; missing legacy manifests migrate to `other`. */
  category?: PluginCategory;
  /** Free-form searchable tags. */
  tags?: string[];
  /** Built-in composition bundle; defaults to `kem`. */
  bundle?: string;
  defaultEnabled?: boolean;
  /** Settings rendered by the Settings page and stored in settings.json. */
  configuration?: PluginConfiguration;
  /** Declares the bundled client.ts and any prerequisite client entry IDs. */
  client?: { requires?: string[] };
  host?: Plugin;
}
