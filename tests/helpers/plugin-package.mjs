import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Write the split plugin package layout used by all tests. */
export async function writePluginPackage(
  directory,
  {
    name,
    version = '1.0.0',
    author = 'tester',
    manifest,
    configuration,
    host = 'host.mjs',
    hostSource = 'export default { apply() {} };',
  },
) {
  await mkdir(directory, { recursive: true });
  const packageJson = {
    name,
    version,
    ...(author && { author }),
    kem: {
      manifest: './manifest.json',
      ...(configuration !== undefined && { configuration: './config.json' }),
    },
  };
  await writeFile(join(directory, 'package.json'), JSON.stringify(packageJson));
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  if (configuration !== undefined)
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify(configuration),
    );
  if (host) {
    const hostFile = join(directory, host);
    await mkdir(dirname(hostFile), { recursive: true });
    await writeFile(hostFile, hostSource);
  }
  return packageJson;
}
