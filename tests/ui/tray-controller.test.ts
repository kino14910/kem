import { beforeEach, describe, expect, test, vi } from 'vitest';

const trays: FakeTray[] = [];
const menuTemplates: any[][] = [];

class FakeTray {
  readonly handlers = new Map<string, () => void>();
  contextMenu: any[] | undefined;
  poppedMenu: any[] | undefined;
  tooltip = '';
  destroyed = false;
  constructor(readonly image: unknown) {
    trays.push(this);
  }
  on(event: string, handler: () => void) {
    this.handlers.set(event, handler);
    return this;
  }
  setContextMenu(menu: any[]) {
    this.contextMenu = menu;
  }
  popUpContextMenu(menu: any[]) {
    this.poppedMenu = menu;
  }
  setToolTip(text: string) {
    this.tooltip = text;
  }
  destroy() {
    this.destroyed = true;
  }
}

vi.mock('electron', () => ({
  Tray: FakeTray,
  Menu: {
    buildFromTemplate: (template: any[]) => {
      menuTemplates.push(template);
      return template;
    },
  },
  nativeImage: {
    createFromBitmap: () => ({
      addRepresentation() {},
      setTemplateImage() {},
    }),
  },
}));

const { createTrayController } = await import('../../src/desktop/tray');
const { emptyTrayState } = await import('../../src/shared/tray');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function item(template: any[], id: string) {
  return template.find((entry) => entry.id === id);
}

function playingState(overrides = {}) {
  return {
    currentTrack: { id: 't1', title: '夜航', artist: 'Kino' },
    playbackState: 'playing',
    hasPlayer: true,
    items: [
      {
        id: 'local-lyrics.desktop',
        label: '桌面歌词',
        type: 'checkbox',
        checked: true,
        enabled: true,
        order: 0,
      },
    ],
    ...overrides,
  } as any;
}

function setup(overrides: Record<string, unknown> = {}) {
  const commands: string[] = [];
  const states: any[] = [];
  const controller = createTrayController({
    platform: 'win32',
    showWindow: () => commands.push('show'),
    togglePlayerWindow: () => commands.push('toggle'),
    sendCommand: (command) => commands.push(command),
    onStateChange: (state) => states.push(state),
    openSettings: () => commands.push('settings'),
    quit: () => commands.push('quit'),
    ...overrides,
  });
  return { controller, commands, states };
}

beforeEach(() => {
  trays.length = 0;
  menuTemplates.length = 0;
});

describe('tray controller', () => {
  test('creates one tray and coalesces state updates into one rebuild', async () => {
    const { controller, commands, states } = setup();
    controller.initialize();
    controller.initialize();
    expect(trays).toHaveLength(1);
    expect(menuTemplates).toHaveLength(1);
    expect(item(menuTemplates[0], 'track-title').label).toBe('未在播放');

    controller.setState(playingState());
    controller.setState(playingState({ playbackState: 'paused' }));
    controller.setState(playingState({ playbackState: 'paused' }));
    await flush();
    expect(menuTemplates).toHaveLength(2);
    const template = menuTemplates.at(-1)!;
    expect(item(template, 'track-title').label).toBe('夜航');
    expect(item(template, 'previous')).toBeUndefined();
    expect(item(template, 'play-pause')).toBeUndefined();
    expect(item(template, 'item:local-lyrics.desktop').checked).toBe(true);
    expect(trays[0].tooltip).toBe('KEM · 夜航 — Kino');
    expect(controller.getState().playbackState).toBe('paused');
    expect(states.map((state) => state.playbackState)).toEqual([
      'playing',
      'paused',
    ]);

    item(template, 'item:local-lyrics.desktop').click();
    item(template, 'show-window').click();
    item(template, 'settings').click();
    item(template, 'quit').click();
    expect(commands).toEqual([
      'item:local-lyrics.desktop',
      'show',
      'settings',
      'quit',
    ]);

    controller.destroy();
    controller.destroy();
    expect(trays[0].destroyed).toBe(true);
    await flush();
    expect(menuTemplates).toHaveLength(2);
  });

  test('reset returns to the empty menu and tray clicks toggle the player window', async () => {
    const { controller, commands, states } = setup();
    controller.initialize();
    controller.setState(playingState());
    await flush();
    controller.reset();
    await flush();
    const template = menuTemplates.at(-1)!;
    expect(item(template, 'track-title').label).toBe('未在播放');
    expect(item(template, 'item:local-lyrics.desktop')).toBeUndefined();
    expect(controller.getState()).toEqual(emptyTrayState());
    expect(states.at(-1)).toEqual(emptyTrayState());

    trays[0].handlers.get('click')?.();
    expect(commands).toEqual(['toggle']);
    controller.destroy();
  });

  test('an empty state update is ignored until the menu actually changes', async () => {
    const { controller } = setup();
    controller.initialize();
    controller.setState(emptyTrayState());
    await flush();
    expect(menuTemplates).toHaveLength(1);
    controller.destroy();
  });

  test('macOS keeps a detached native menu on right click', async () => {
    const { controller, commands } = setup({ platform: 'darwin' });
    controller.initialize();
    expect(trays[0].contextMenu).toBeUndefined();
    trays[0].handlers.get('right-click')?.();
    expect(trays[0].poppedMenu).toBe(menuTemplates.at(-1));
    trays[0].handlers.get('click')?.();
    expect(commands).toEqual(['toggle']);
    controller.destroy();
  });
});
