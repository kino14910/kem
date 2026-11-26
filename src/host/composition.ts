import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep, win32 } from 'node:path';
import { isRecord } from '../shared/market-index.ts';
import { readLegacyEntries, readLegacyProfile } from './profile.ts';

export type CompositionOrigin = 'builtin' | 'profile' | 'market';

export interface CompositionRow {
  id: string;
  name: string;
  config?: unknown;
  disabled?: boolean;
  bundle: string;
  origin: CompositionOrigin;
  patched?: boolean;
  version?: string;
}

export interface CompositionPatch {
  id: string;
  name?: string;
  config?: unknown;
  disabled?: boolean;
}

export interface CompositionDiagnostic {
  level: 'warning' | 'error';
  id?: string;
  message: string;
}

interface CompositionLayer {
  path: string;
  patch: CompositionPatch[];
}

interface CompositionOverrides {
  // Each path in composition.json's optional layers list is relative to the
  // profile directory and points to a read-only JSON array of patch rows.
  // Apply layers in order, then the user patch. Only supplied fields override;
  // config is replaced as a whole. Module paths stay relative to the profile.
  layers?: CompositionLayer[];
  patch: CompositionPatch[];
}

export interface CompositionSource extends CompositionOverrides {
  schema?: unknown;
  source: 'composition' | 'legacy';
  file?: string;
  exists: boolean;
}

export interface ResolvedComposition {
  rows: CompositionRow[];
  pending: CompositionPatch[];
  diagnostics: CompositionDiagnostic[];
}

const patchKeys = new Set(['id', 'name', 'config', 'disabled']);

export function compositionPath(profileFile: string) {
  return join(dirname(profileFile), 'composition.json');
}

export function resolveComposition(
  builtinRows: CompositionRow[],
  marketRows: CompositionRow[],
  overrides: CompositionOverrides,
): ResolvedComposition {
  const rows = [...builtinRows, ...marketRows].map((row) => ({ ...row }));
  const diagnostics: CompositionDiagnostic[] = [];
  const pending = new Map<string, CompositionPatch>();
  let insertAt = builtinRows.length;

  const patches = [
    ...(overrides.layers?.map(({ patch }) => patch) ?? []),
    overrides.patch,
  ];
  for (const raw of patches.flat()) {
    const row = normalizePatchRow(raw, diagnostics);
    if (!row) continue;
    const index = rows.findIndex((item) => item.id === row.id);
    if (index >= 0) {
      const target = rows[index];
      if (row.name !== undefined && row.name !== target.name) {
        if (target.origin === 'builtin' || target.origin === 'market') {
          diagnostics.push({
            level: 'error',
            id: row.id,
            message: `${target.origin} plugin ${row.id} cannot change its module`,
          });
          continue;
        }
        target.name = row.name;
      }
      if (row.config !== undefined) target.config = row.config;
      if (row.disabled !== undefined) target.disabled = row.disabled;
      target.patched = true;
      continue;
    }
    if (row.name !== undefined) {
      const { config, disabled } = { ...pending.get(row.id), ...row };
      pending.delete(row.id);
      rows.splice(insertAt++, 0, {
        id: row.id,
        name: row.name,
        ...(config !== undefined && { config }),
        ...(disabled !== undefined && { disabled }),
        bundle: 'profile',
        origin: 'profile',
        patched: true,
      });
      continue;
    }
    // A selection or config override for a package that is not installed yet.
    // Keep it pending so a later market install can apply it.
    pending.set(row.id, { ...(pending.get(row.id) ?? { id: row.id }), ...row });
  }

  return {
    rows,
    pending: [...pending.values()],
    diagnostics,
  };
}

export function updateCompositionPatch(
  builtinRows: CompositionRow[],
  marketRows: CompositionRow[],
  overrides: CompositionOverrides,
  id: string,
  enabled: boolean,
) {
  // Resolve with just this user's selection removed. The lower default can
  // include pending overrides that only take effect once the user adds a name.
  const inherited = overrides.patch.flatMap<CompositionPatch>((row) => {
    if (row.id !== id || row.disabled === undefined) return [row];
    const { disabled: _disabled, ...rest } = row;
    return rest.name === undefined && rest.config === undefined ? [] : [rest];
  });
  const base = resolveComposition(builtinRows, marketRows, {
    ...overrides,
    patch: inherited,
  }).rows.find((row) => row.id === id);
  if (!base) throw new Error('Unknown plugin: ' + id);

  const disabled = !enabled;
  let patch = inherited;
  if (disabled !== Boolean(base.disabled)) {
    patch = [...overrides.patch];
    const index = patch.findLastIndex((row) => row.id === id);
    if (index >= 0) patch[index] = { ...patch[index], disabled };
    else patch.push({ id, disabled });
  }

  return {
    patch,
    disabled,
    changed: JSON.stringify(patch) !== JSON.stringify(overrides.patch),
  };
}

export async function readComposition(
  profileFile: string | undefined,
  builtinIds: string[],
): Promise<CompositionSource> {
  if (!profileFile) {
    return { patch: [], source: 'composition', exists: false };
  }
  const file = compositionPath(profileFile);
  let text: string;
  try {
    text = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {
      patch: await readLegacyPatch(profileFile, builtinIds),
      source: 'legacy',
      file,
      exists: false,
    };
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`composition.json 格式无效: ${file}`);
  }
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    (data.patch !== undefined && !Array.isArray(data.patch)) ||
    (data.layers !== undefined && !Array.isArray(data.layers))
  )
    throw new Error(`Invalid composition file: ${file}`);
  const unknown = Object.keys(data).filter(
    (key) => !['version', 'patch', 'layers', '$schema'].includes(key),
  );
  if (unknown.length)
    throw new Error(`Unknown composition fields: ${unknown.join(', ')}`);
  let layers: CompositionLayer[] | undefined;
  if (Array.isArray(data.layers)) {
    const directory = data.layers.length ? await realpath(dirname(file)) : '';
    layers = await Promise.all(
      data.layers.map((path) => readCompositionLayer(directory, path)),
    );
  }
  return {
    layers,
    schema: data.$schema,
    patch: (data.patch as CompositionPatch[] | undefined) ?? [],
    source: 'composition',
    file,
    exists: true,
  };
}

async function readCompositionLayer(
  directory: string,
  path: unknown,
): Promise<CompositionLayer> {
  if (typeof path !== 'string' || !path.trim() || path.includes('\0'))
    throw new Error('Composition layers must be non-empty relative paths');
  const parts = path.split(/[\\/]/);
  if (win32.parse(path).root || parts.includes('..'))
    throw new Error(`Composition layer must stay inside the profile: ${path}`);

  try {
    const file = await realpath(join(directory, ...parts));
    const within = relative(directory, file);
    if (
      !within ||
      within === '..' ||
      within.startsWith('..' + sep) ||
      isAbsolute(within)
    )
      throw new Error('layer must stay inside the profile directory');
    const patch: unknown = JSON.parse(
      (await readFile(file, 'utf8')).replace(/^\uFEFF/, ''),
    );
    if (!Array.isArray(patch))
      throw new Error('expected a JSON array of patch rows');
    return { path, patch };
  } catch (error) {
    throw new Error(
      `Invalid composition layer (${path}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export async function writeCompositionFile(
  profileFile: string,
  {
    layers,
    patch,
    schema,
  }: Pick<CompositionSource, 'layers' | 'patch' | 'schema'>,
) {
  const file = compositionPath(profileFile);
  const tmp = `${file}.${randomUUID()}.tmp`;
  const data = {
    $schema: schema,
    version: 1,
    layers: layers?.map(({ path }) => path),
    patch,
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  try {
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

export async function readProfileRows(
  profileFile: string | undefined,
  builtinRows: CompositionRow[],
) {
  const source = await readComposition(
    profileFile,
    builtinRows.map(({ id }) => id),
  );
  return resolveComposition(builtinRows, [], source).rows;
}

async function readLegacyPatch(profileFile: string, builtinIds: string[]) {
  const entries = await readLegacyEntries(profileFile, builtinIds);
  const intents = await readLegacyProfile(profileFile);
  const patch: CompositionPatch[] = entries.map(
    ({ id, name, config, disabled }) => ({
      id,
      name,
      ...(config !== undefined && { config }),
      ...(disabled === true || disabled === false ? { disabled } : {}),
    }),
  );
  for (const [id, enabled] of Object.entries(intents)) {
    const index = patch.findLastIndex((row) => row.id === id);
    if (index >= 0) patch[index] = { ...patch[index], disabled: !enabled };
    else patch.push({ id, disabled: !enabled });
  }
  return patch;
}

function normalizePatchRow(
  input: unknown,
  diagnostics: CompositionDiagnostic[],
): CompositionPatch | undefined {
  if (!isRecord(input)) {
    diagnostics.push({
      level: 'error',
      message: 'composition patch rows must be objects',
    });
    return;
  }
  for (const key of Object.keys(input)) {
    if (!patchKeys.has(key)) {
      diagnostics.push({
        level: 'error',
        id: typeof input.id === 'string' ? input.id : undefined,
        message: `unknown composition field: ${key}`,
      });
      return;
    }
  }
  const { id, name, config, disabled } = input;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id)) {
    diagnostics.push({
      level: 'error',
      message: 'composition rows require a valid plugin id',
    });
    return;
  }
  if (
    name !== undefined &&
    (typeof name !== 'string' || !name.trim() || name.includes('\0'))
  ) {
    diagnostics.push({
      level: 'error',
      id,
      message: 'composition name must be a non-empty module specifier',
    });
    return;
  }
  if (disabled !== undefined && typeof disabled !== 'boolean') {
    diagnostics.push({
      level: 'error',
      id,
      message: 'composition disabled must be a boolean',
    });
    return;
  }
  if (name === undefined && disabled === undefined && config === undefined) {
    diagnostics.push({
      level: 'warning',
      id,
      message: 'composition row has no effect',
    });
    return;
  }
  return {
    id,
    ...(name !== undefined && { name: name.trim() }),
    ...(config !== undefined && { config }),
    ...(disabled !== undefined && { disabled }),
  };
}
