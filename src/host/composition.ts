import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

export interface CompositionSource {
  patch: CompositionPatch[];
  source: 'composition' | 'legacy';
  file?: string;
  exists: boolean;
}

export interface ResolvedComposition {
  rows: CompositionRow[];
  patch: CompositionPatch[];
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
  patch: CompositionPatch[],
): ResolvedComposition {
  const rows = [...builtinRows, ...marketRows].map((row) => ({ ...row }));
  const diagnostics: CompositionDiagnostic[] = [];
  const accepted: CompositionPatch[] = [];
  const pending = new Map<string, CompositionPatch>();
  let insertAt = builtinRows.length;

  for (const raw of patch) {
    const row = normalizePatchRow(raw, diagnostics);
    if (!row) continue;
    accepted.push(row);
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
      rows.splice(insertAt++, 0, {
        id: row.id,
        name: row.name,
        ...(row.config !== undefined && { config: row.config }),
        ...(row.disabled !== undefined && { disabled: row.disabled }),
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
    patch: accepted,
    pending: [...pending.values()],
    diagnostics,
  };
}

export function isDisabledByPatch(patch: CompositionPatch[], id: string) {
  return patch.findLast((row) => row.id === id)?.disabled === true;
}

export function updateCompositionPatch(
  baseRows: CompositionRow[],
  patch: CompositionPatch[],
  id: string,
  enabled: boolean,
) {
  const resolved = resolveComposition(baseRows, [], patch);
  const current = resolved.rows.find((row) => row.id === id);
  if (!current) throw new Error('Unknown plugin: ' + id);
  const rows = resolved.patch.map((row) => ({ ...row }));
  const disabled = !enabled;
  const base = baseRows.find((row) => row.id === id);
  const baseDisabled = Boolean(base?.disabled);

  if (disabled === baseDisabled) {
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (row.id !== id) continue;
      const { disabled: _disabled, ...rest } = row;
      if (rest.name === undefined && rest.config === undefined)
        rows.splice(index, 1);
      else rows[index] = rest;
    }
  } else {
    const index = rows.findLastIndex((row) => row.id === id);
    if (index >= 0) rows[index] = { ...rows[index], disabled };
    else rows.push({ id, disabled });
  }

  return {
    patch: rows,
    disabled,
    changed: JSON.stringify(rows) !== JSON.stringify(resolved.patch),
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
    (data.patch !== undefined && !Array.isArray(data.patch))
  )
    throw new Error(`Invalid composition file: ${file}`);
  const unknown = Object.keys(data).filter(
    (key) => key !== 'version' && key !== 'patch' && key !== '$schema',
  );
  if (unknown.length)
    throw new Error(`Unknown composition fields: ${unknown.join(', ')}`);
  return {
    patch: (data.patch as CompositionPatch[] | undefined) ?? [],
    source: 'composition',
    file,
    exists: true,
  };
}

export async function writeCompositionFile(
  profileFile: string,
  patch: CompositionPatch[],
) {
  const file = compositionPath(profileFile);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file + '.tmp',
    JSON.stringify({ version: 1, patch }, null, 2) + '\n',
  );
  await rename(file + '.tmp', file);
}

export async function readProfileRows(
  profileFile: string | undefined,
  builtinRows: CompositionRow[],
) {
  const source = await readComposition(
    profileFile,
    builtinRows.map(({ id }) => id),
  );
  return resolveComposition(builtinRows, [], source.patch).rows;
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
