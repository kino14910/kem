import { validateMenu, type TrayAction } from '../shared/contributions';

type BarControl = TrayAction &
  ({ kind: 'button'; pressed?: boolean } | { kind: 'percent'; value: number });

export interface BottomBar {
  text: string;
  controls: BarControl[];
  activate: (id: string, value?: number) => void;
}

export function readBottomBar(data: unknown): Omit<BottomBar, 'activate'> {
  if (
    !data ||
    typeof data !== 'object' ||
    !('text' in data) ||
    typeof data.text !== 'string' ||
    data.text.length > 512 ||
    !('controls' in data) ||
    !Array.isArray(data.controls) ||
    data.controls.length > 8
  ) {
    throw new Error('Invalid bottom bar');
  }
  const controls = data.controls;
  const actions = validateMenu(controls);
  return {
    text: data.text,
    controls: actions.map((action, index): BarControl => {
      const { kind, value, pressed } = controls[index];
      if (
        kind === 'button' &&
        (pressed === undefined || typeof pressed === 'boolean')
      )
        return { ...action, kind, pressed };
      if (
        kind === 'percent' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 100
      )
        return { ...action, kind, value };
      throw new Error('Invalid bottom bar control');
    }),
  };
}
