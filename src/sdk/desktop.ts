import { Service, type Context } from '@deepseek-ai/cordis';
import type {
  CaptionAction,
  CaptionContent,
  DesktopApi,
  SettingValue,
} from '../../packages/client-api/index.ts';

/** Native handles belong to the Cordis caller, including an open still in flight. */
export class DesktopService extends Service implements DesktopApi {
  private readonly write: DesktopApi['setSetting'];

  constructor(ctx: Context, write: DesktopApi['setSetting']) {
    super(ctx, 'desktop');
    this.write = write;
  }

  /** File handles come from the page's user grant; Main revalidates each path. */
  readonly files: DesktopApi['files'] = {
    pathFor: (file) => window.kemDesktop.files.pathFor(file),
    reveal: (path) => window.kemDesktop.files.reveal(path),
    trash: (paths) => window.kemDesktop.files.trash(paths),
  };

  async openCaption() {
    const bridge = window.kemDesktop.contributions;
    const opening = bridge.open();
    let closed = false;
    let stopAction: (() => void) | undefined;
    const actionListeners = new Set<(action: CaptionAction) => void>();
    const dispose = this.ctx.effect(() => async () => {
      closed = true;
      stopAction?.();
      actionListeners.clear();
      await opening.then(
        (key) => bridge.close(key),
        () => {},
      );
    });
    const key = await opening;
    if (closed) throw new Error('Caption scope has closed');
    return {
      set: async (content: string | CaptionContent | null) => {
        if (closed) throw new Error('Caption scope has closed');
        await bridge.caption(key, content);
      },
      close: async () => {
        await dispose();
      },
      onAction(listener: (action: CaptionAction) => void) {
        // Subscribe once per handle; the scope key filters other overlays.
        stopAction ??= bridge.onAction((scope, action) => {
          if (closed || scope !== key) return;
          for (const entry of actionListeners) {
            try {
              entry(action);
            } catch (error) {
              console.error(error);
            }
          }
        });
        actionListeners.add(listener);
        return () => {
          actionListeners.delete(listener);
        };
      },
    };
  }

  setSetting(key: string, value: SettingValue) {
    return this.write(key, value);
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    desktop: DesktopService;
  }
}
