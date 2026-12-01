import type {
  CaptionAction,
  CaptionContent,
  CaptionLayout,
  CaptionLine,
} from '../../packages/client-api/index.ts';

/** UTF-16 limit for one native caption line. */
export const MAX_CAPTION_TEXT = 2048;

/** Space reserved above the lyrics for the hover controls. */
export const CAPTION_CONTROLS_HEIGHT = 44;

/** Extra space above the controls while the settings popover is open. */
export const CAPTION_POPOVER_HEIGHT = 232;

const LAYOUTS = new Set<CaptionLayout>(['center', 'left', 'right', 'split']);

export type CaptionValue = string | CaptionContent;

function invalid(): never {
  throw new Error('Invalid caption');
}

/**
 * Validate a caption payload from a plugin.
 *
 * Strings stay single-line and unchanged. Objects carry one or two lines with
 * optional dim/smaller hints; the host decides fonts, spacing and window size.
 * `dual` only reports whether dual-line mode is active so the overlay's
 * settings popover can stay in sync when a frame has no second line.
 */
export function normalizeCaption(value: unknown): CaptionValue | null {
  if (value === null) return null;
  if (typeof value === 'string') {
    if (value.length > MAX_CAPTION_TEXT) invalid();
    return value;
  }
  if (typeof value !== 'object') invalid();
  const record = value as { layout?: unknown; dual?: unknown; lines?: unknown };
  const layout = record.layout;
  if (
    layout !== undefined &&
    (typeof layout !== 'string' || !LAYOUTS.has(layout as CaptionLayout))
  )
    invalid();
  if (record.dual !== undefined && typeof record.dual !== 'boolean') invalid();
  if (
    !Array.isArray(record.lines) ||
    record.lines.length < 1 ||
    record.lines.length > 2
  )
    invalid();
  const lines = record.lines.map(normalizeLine);
  return {
    ...(layout === undefined ? {} : { layout: layout as CaptionLayout }),
    ...(record.dual === undefined ? {} : { dual: record.dual }),
    lines: lines as [CaptionLine] | [CaptionLine, CaptionLine],
  };
}

function normalizeLine(value: unknown): CaptionLine {
  if (typeof value !== 'object' || value === null) invalid();
  const record = value as { text?: unknown; dim?: unknown; smaller?: unknown };
  if (typeof record.text !== 'string' || record.text.length > MAX_CAPTION_TEXT)
    invalid();
  const line: CaptionLine = { text: record.text };
  for (const key of ['dim', 'smaller'] as const) {
    const flag = record[key];
    if (flag === undefined || flag === false) continue;
    if (flag !== true) invalid();
    line[key] = true;
  }
  return line;
}

/** Validate an overlay control action before forwarding it to the owner. */
export function normalizeCaptionAction(value: unknown): CaptionAction {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid caption action');
  const action = value as { type?: unknown; dual?: unknown; layout?: unknown };
  if (action.type === 'close') return { type: 'close' };
  if (action.type === 'line-mode' && typeof action.dual === 'boolean')
    return { type: 'line-mode', dual: action.dual };
  if (
    action.type === 'layout' &&
    typeof action.layout === 'string' &&
    LAYOUTS.has(action.layout as CaptionLayout)
  )
    return { type: 'layout', layout: action.layout as CaptionLayout };
  throw new Error('Invalid caption action');
}

/** Stable identity for de-duplicating repeated writes to one overlay. */
export function captionKey(value: CaptionValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Window height for the lyrics body.
 *
 * Two stacked rows need more room; split layout keeps them on one row. The
 * host keeps the bottom edge fixed while resizing.
 */
export function captionHeight(value: CaptionValue): number {
  if (typeof value === 'string') return 96;
  return value.lines.length > 1 && value.layout !== 'split' ? 132 : 96;
}

/** Total overlay height: lyrics, hover controls and the settings popover. */
export function captionWindowHeight(
  value: CaptionValue,
  popover = false,
): number {
  return (
    captionHeight(value) +
    CAPTION_CONTROLS_HEIGHT +
    (popover ? CAPTION_POPOVER_HEIGHT : 0)
  );
}
