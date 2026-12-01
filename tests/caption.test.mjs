import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAPTION_CONTROLS_HEIGHT,
  CAPTION_POPOVER_HEIGHT,
  captionHeight,
  captionKey,
  captionWindowHeight,
  normalizeCaption,
  normalizeCaptionAction,
} from '../src/shared/caption.ts';

test('dual is a validated display hint, not a rendering payload', () => {
  assert.deepEqual(normalizeCaption({ dual: true, lines: [{ text: 'a' }] }), {
    dual: true,
    lines: [{ text: 'a' }],
  });
  assert.deepEqual(normalizeCaption({ dual: false, lines: [{ text: 'a' }] }), {
    dual: false,
    lines: [{ text: 'a' }],
  });
  assert.throws(
    () => normalizeCaption({ dual: 'yes', lines: [{ text: 'a' }] }),
    /Invalid caption/,
  );
  assert.notEqual(
    captionKey({ dual: false, lines: [{ text: 'a' }] }),
    captionKey({ dual: true, lines: [{ text: 'a' }] }),
  );
});

test('overlay actions accept only the control surface contract', () => {
  assert.deepEqual(normalizeCaptionAction({ type: 'close' }), {
    type: 'close',
  });
  assert.deepEqual(normalizeCaptionAction({ type: 'line-mode', dual: true }), {
    type: 'line-mode',
    dual: true,
  });
  assert.deepEqual(
    normalizeCaptionAction({ type: 'layout', layout: 'split' }),
    {
      type: 'layout',
      layout: 'split',
    },
  );
  for (const invalid of [
    null,
    'close',
    { type: 'line-mode', dual: 1 },
    { type: 'layout', layout: 'top' },
    { type: 'layout' },
  ])
    assert.throws(
      () => normalizeCaptionAction(invalid),
      /Invalid caption action/,
    );
});

test('the window reserves room for controls and the settings popover', () => {
  const single = 'one line';
  const dual = { lines: [{ text: 'a' }, { text: 'b' }] };
  const split = { layout: 'split', lines: [{ text: 'a' }, { text: 'b' }] };
  assert.equal(captionHeight(single), 96);
  assert.equal(captionHeight(dual), 132);
  assert.equal(captionHeight(split), 96);
  assert.equal(captionWindowHeight(single), 96 + CAPTION_CONTROLS_HEIGHT);
  assert.equal(
    captionWindowHeight(dual, true),
    132 + CAPTION_CONTROLS_HEIGHT + CAPTION_POPOVER_HEIGHT,
  );
});
