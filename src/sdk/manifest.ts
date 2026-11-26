import type { Plugin } from '@deepseek-ai/cordis';

/** Source-bundled plugin contract. The directory name is its persistent ID. */
export interface BundledPlugin {
  apiVersion: 1;
  author: string;
  version: string;
  description: string;
  /** Built-in composition bundle; defaults to `kem`. */
  bundle?: string;
  defaultEnabled?: boolean;
  /** Declares the bundled client.ts and any prerequisite client entry IDs. */
  client?: { requires?: string[] };
  host?: Plugin;
}
