import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  validateFilePath,
  validateFilePaths,
} from '../src/desktop/boundary.ts';

const file = resolve('music', '01 Song.mp3');

test('file actions accept absolute printable paths only', () => {
  assert.equal(validateFilePath(file), file);
  assert.equal(
    validateFilePath(join(file, '..', '02.mp3')),
    join(file, '..', '02.mp3'),
  );

  for (const input of [
    '',
    'music/01.mp3',
    'music\n/01.mp3',
    'music\0/01.mp3',
    7,
  ]) {
    assert.throws(() => validateFilePath(input), /Invalid file path/);
  }
  assert.throws(
    () => validateFilePath(file + 'x'.repeat(4096)),
    /Invalid file path/,
  );
});

test('file action batches reject empty, oversized and malformed input', () => {
  const other = resolve('music', '02 Song.mp3');
  assert.deepEqual(validateFilePaths([file, other, file]), [file, other]);

  for (const input of [
    [],
    [file, 'relative.mp3'],
    'not-an-array',
    Array(201).fill(file),
  ]) {
    assert.throws(() => validateFilePaths(input), /Invalid file path/);
  }
});
