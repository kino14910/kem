# 插件架构与 fork 开发指南

## 适用范围

KEM 支持手工配置的可信 Node 插件、随 fork 构建的源码插件，以及从市场安装的 npm 插件。源码插件和市场插件都可在应用上下文内提供 Svelte 界面：同一个 Renderer document、同一个 Cordis 树、同一份 Svelte 运行时。市场包的界面契约见 [插件市场](plugin-market.md)。

| 架构问题           | 实现与取舍                                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 谁负责发现插件     | Host 从内置 manifest 与已安装包的声明生成窗口模块图。目录名是内置插件 ID。Renderer 的构建清单只负责把 ID 解析到代码，不决定哪些插件应挂载。                                                                                                 |
| 跨进程如何协作     | Host 发布已提交的快照和模块图，窗口只按图挂载。SSE 首次连接、重连和变更都直接发送完整快照，不要求窗口再发 GET。                                                                                                                             |
| 资源属于谁         | 插件 Fiber 拥有导航、底栏、侧栏、后台服务和桌面作用域。切换页面只卸载当前视图，底栏与侧栏保持挂载。插件停用或依赖挂起时，窗口同步快照后释放资源。                                                                                           |
| 原生操作在哪里执行 | 主进程持有唯一的 Tray、Menu、BrowserWindow。Preload 只传递校验后的托盘状态、稳定命令 ID 和浮窗纯文本；播放与歌词能力留在 Renderer 的公开服务之后。主进程检查主窗口、主 frame、页面 URL 和作用域所有者。窗口导航、崩溃和销毁都会回收作用域。 |
| 一个插件出错怎么办 | 普通 Host 模块导入失败会保留失败条目，其他插件继续工作。客户端加载失败记录在该窗口的插件详情中，下次刷新会重试。Host 进程本身崩溃仍按应用级故障处理。                                                                                       |
| 谁可以安装插件     | Host 模块以当前用户身份运行；窗口模块与主界面同一个 document，可访问暴露给页面的桌面桥。独立的模块导出和 Fiber 都不是安全沙箱，只安装受信包。                                                                                               |

## 组合层

每个 profile 目录有一个 `composition.json`。内置清单和受管安装清单提供基础行，`layers` 中的只读 patch 文件从左到右生效，最后应用用户 `patch`。每层按字段覆盖，同一 `config` 整体替换，不做深合并。启动、安装和升级均使用最终行的 `name/config/disabled`，不会有另一套热安装默认值。

```json
{
  "version": 1,
  "patch": [
    {
      "id": "sample",
      "name": "./plugin.mjs",
      "config": { "log": "events.txt" }
    },
    { "id": "clock", "disabled": true }
  ]
}
```

- 内置插件（含随 fork 构建的 `manifest.ts`）是第一层，行上带 `bundle`，默认 `kem`。
- patch 按 `id` 命中已有行：可以覆盖 `config` 和 `disabled`，但不能替换内置或市场插件的模块名。
- 没有命中、且带 `name` 的行会插入一个 profile 插件；只带 `disabled` 或 `config` 的行保持 pending，等市场安装同 ID 的包后再应用。
- 可在顶层添加 `"layers": ["presets/music.json", "machine.json"]`。每个文件是 patch 行的 JSON **数组**，路径相对当前 profile，不可越界。例如 `presets/music.json` 的内容可以是 `[{"id":"local-player","disabled":true}]`。
- UI 启停仅写用户层；恢复下面各层的有效默认值时会移除冗余 `disabled`，不展开或改写那些文件。
- `kem --dump-config` 在本地输出层顺序、含有效 `config` 的最终行、`pending` 和诊断；请勿共享含密钥的配置转储；启动时遇到 error 级诊断会拒绝启动。开发环境可用 `pnpm composition:dump`，后面直接跟 profile 路径（不要加 `--`）。
- 外部修改 `composition.json` 后，在「运行时」页点击「重载 Host」。Host 会重启并按新组合启动插件，插件内存态会清空。

迁移旧格式时，没有 `composition.json` 会先导入 `plugins.json` 与 `profile.json`；第一次写组合文件后，两者不再参与组合，但仍保留在磁盘上。市场包仍由 `market-packages/inventory.json` 管理。

## 状态同步

Host 快照是窗口的事实来源。`GET /api/runtime` 返回 `{ bootId, revision, plugins, clientGraph, report }`；`plugins` 展示 Host 状态，`clientGraph` 专门描述**这个窗口应该运行哪些客户端模块**。不把 Host 插件的私有配置发给窗口。

- `clientGraph.entries` 按前置模块先于消费者排序。每项包含 `{ id, kind, version, revision, requires }`。`requires` 是窗口模块 ID；Cordis `inject` 是服务名，二者不能混用。缺失、未启用或循环的依赖进入 `clientGraph.blocked`，不拖累其他分支，Host 插件仍可以运行。
- 窗口逆序卸载失效项，正序建立新 Fiber。产物变化时连同依赖它的分支重新挂载；无关 Fiber 不变。单窗口执行失败记为 `clientError`，刷新可重试，不回写 Host 状态。
- `/api/runtime/events` 的首帧和变更帧都是 `event: snapshot`。断线不回放历史：重连即取得最新已提交快照。每个慢连接只保留最新待发快照，不积压逐个变更。`GET /api/runtime?since=<revision>&boot=<bootId>` 仍供显式查询使用，不是推送协议的一环。
- 同一 `bootId` 内快照按 `revision` 排序，窗口串行应用 HTTP 和 SSE 的结果；换代后丢弃旧 Host 的迟到结果。Host 事务完成后才发布；Cordis 自身造成的插件状态变化也会在稳定后重新核对。

**与 DeepSeek Harness 的取舍。** 复制的是共享配置解析、Host 生成模块图、按图协调 Fiber 和连接首帧全量同步。KEM 交付单个 Electron 应用，不复制 Web 首屏的 combo 分批、远程 Peer 身份模型或多应用 launcher。市场客户端通过浏览器原生 ESM 加载，一个默认导出入口可包含相对分块与二进制资源。宿主与插件共享 import map 映射的 Svelte 模块。整份客户端目录以内容哈希标识；开发者可显式重新导入同版本本地包，或在「设置 → 插件开发」填写一个或多个插件目录（也可用 `KEM_DEV_PLUGIN` 环境变量，多个目录以 `;` 分隔）在开发时直连插件（每个目录独立监听客户端根目录，Host 代码仍由「重载 Host」重启）。市场安装目录没有目录 watcher，也不把改写安装目录当作发布操作。

## 添加源码插件

> 源码插件随应用一起构建，使用 TypeScript `manifest.ts` 并直接持有 `host` 运行时代码；可发布的插件包则是 `package.json` + `manifest.json` + `config.json` 的静态声明，两者不要混用。发布包格式见[插件市场](plugin-market.md)。

1. 在 `src/plugins/<id>/` 创建 `manifest.ts`。目录名使用小写字母开头，可包含小写字母、数字和连字符。
2. 默认导出 `BundledPlugin`，设置 `apiVersion: 1`、`author`、`version` 和 `description`。可用 `defaultEnabled` 控制初始状态，用 `bundle` 指定内置组合层（默认 `kem`），用 `host` 注册 Cordis 插件。
3. 如需窗口端功能，在 manifest 声明 `client: {}`（可选 `requires`）并添加 `client.ts` 并默认导出 Cordis 插件。可通过 `ctx.navRail.add` 注册页面，通过 `useWindowContext()` 在页面获取窗口上下文。
4. 运行 `pnpm start`，在「运行时」启用插件。验证命令为 `pnpm test`、`pnpm typecheck`、`pnpm build`。

### 插件设置

manifest 可以用 `configuration` 声明设置项。键必须以 `<插件 id>.` 开头，值写入 profile 同级的 `settings.json` 顶层，与 `workbench.*`、`proxy.*` 等应用设置共用同一文件。

```ts
export default {
  apiVersion: 1,
  author: 'kino',
  version: '1.0.0',
  description: '本地播放器',
  configuration: {
    'local-player.volume': {
      type: 'number',
      default: 80,
      minimum: 0,
      maximum: 100,
      description: '默认音量',
    },
    'local-player.fade': { type: 'boolean', default: true },
    'local-player.theme': {
      type: 'string',
      enum: ['light', 'dark'],
      default: 'dark',
    },
  },
} satisfies BundledPlugin;
```

Host 启动时读取 settings.json，把已声明键的生效值（存储值合法时优先，否则用默认值）放进快照，设置页据此自动生成开关、输入框或下拉框。写入由主进程串行完成，Host 收到通知后重新读取；文件损坏时保留上一次有效值。插件卸载不会删除其键，其他插件与应用的残留键在读取时被忽略。

需要在 Host 插件中读取设置时声明 `inject: ['configuration']`：

```ts
export default {
  inject: ['configuration'],
  apply(ctx) {
    const volume = ctx.configuration.get('local-player.volume'); // 生效值
    const all = ctx.configuration.getAll();
    ctx.configuration.onChange(({ key, value }) => {});
    void ctx.configuration.update('local-player.volume', 60); // 校验并请求主进程持久化
  },
};
```

默认设置项通过已认证的 Host 命令校验当前 manifest 声明和值类型，由 Main 持久化并确认。如果设置必须“写入即生效”并同步到 Footer、托盘等多个入口，可把它声明为 `clientControlled: true`，并在客户端插件中提供实时绑定：

```ts
export default {
  inject: ['settingBindings'],
  apply(ctx) {
    ctx.settingBindings.bind({
      key: 'local-lyrics.desktopCaption', // 必须已在 manifest 声明
      get: () => state.enabled,
      set: async (value) => {
        if (typeof value !== 'boolean') throw new Error('无效的值');
        await applyAndPersist(value); // 失败时抛出，设置页保持旧值
      },
      subscribe: (listener) => onStateChange(() => listener(state.enabled)),
      available: () => state.available,
    });
  },
};
```

- 设置页对已绑定的键调用 `set()` 并读取 `get()`，不会绕过插件直接写文件。
- `subscribe` 必须在真实状态变化时通知；`available()` 为假时该项隐藏，避免显示无法生效的控件。
- `clientControlled` 项没有活动绑定时完全隐藏；绑定随客户端插件 Fiber 自动注销。
- 客户端插件可通过 `inject: ['runtimeSnapshot']` 在 `apply` 中读取已提交快照（`ctx.runtimeSnapshot.get()`），用于在注册入口前恢复持久化状态；UI 贡献仍通过 props 接收快照。

### 快捷键

快捷键由 KEM 内核统一管理。Host 插件在 `apply` 中声明快捷键；声明、用户配置、冲突检测、应用内分发、Electron `globalShortcut` 注册和插件生命周期回收都由 `ctx.shortcuts` 负责。插件不要自行监听 `keydown`，也不要调用 Electron `globalShortcut`。

```ts
import type { BundledPlugin } from '../../sdk/manifest';

export default {
  inject: ['shortcuts'],
  apply(ctx) {
    ctx.shortcuts.register({
      id: 'toggle-panel',
      title: '切换面板',
      description: '显示或隐藏播放面板',
      defaultAccelerator: 'Ctrl+Shift+P',
      defaultGlobalAccelerator: 'Alt+Shift+P',
      onTrigger: () => {
        // 在插件上下文中执行；插件停用后不会再被调用
      },
    });
    ctx.shortcuts.register({
      id: 'next-track',
      title: '下一首',
      defaultAccelerator: 'Ctrl+Shift+Right',
      allowGlobal: false,
      onTrigger: () => {},
    });
    // 监听所有由本插件或其他来源触发的快捷键事件
    ctx.effect(() =>
      ctx.on('shortcut/trigger', ({ key, pluginId }) => {
        if (pluginId === 'example') console.log(key);
      }),
    );
  },
} satisfies BundledPlugin['host'];
```

| 字段                       | 说明                                                                      |
| -------------------------- | ------------------------------------------------------------------------- |
| `id`                       | 插件内唯一，最终配置键为 `<插件 id>/<id>`，重命名插件 ID 会丢失配置。     |
| `title` / `description`    | 设置页显示名称与说明。                                                    |
| `defaultAccelerator`       | 应用内默认值；空表示未分配。只在用户没有覆盖时生效。                      |
| `defaultGlobalAccelerator` | 全局默认值；仅 `allowGlobal` 为真时参与注册。                             |
| `allowGlobal`              | 默认 `true`；为 `false` 时设置页隐藏全局录入。                            |
| `configurable`             | 默认 `true`；为 `false` 时设置页只读。                                    |
| `focusPolicy`              | `ignore-editing`（默认）或 `allow-editing`。后者允许在输入框/浮层中触发。 |
| `onTrigger`                | 触发回调，随插件 Fiber 回收。                                             |

- 应用内快捷键只在 KEM 窗口有焦点时生效；输入框、`textarea`、`select`、`contenteditable` 和打开的 Dialog/Menu/Listbox 默认不触发，除非声明 `focusPolicy: 'allow-editing'`。
- 全局快捷键由主进程注册，只有设置页的「启用全局快捷键」开启时才生效。注册失败会保留配置并在设置页显示原因。
- 同一作用域内相同组合会被标记为冲突，冲突项不会触发；应用内与全局是独立作用域，可以复用组合。
- 用户修改保存在 `settings.json` 的 `shortcuts` 对象中（`version: 1`）。插件卸载后配置保留，重新安装或升级后继续生效；默认值变化不会覆盖用户修改。
- 可用 `ctx.shortcuts.get(id)`、`ctx.shortcuts.list()`、`ctx.shortcuts.conflicts()` 查询状态，用 `ctx.shortcuts.update(id, { app, global })` 以编程方式修改用户配置（`null` 恢复默认，`''` 清空）。插件只能操作自己声明的快捷键。

设置页的快捷键面板由内核生成，插件无需提供 UI。录入控件使用物理按键（`KeyboardEvent.code`）生成 Electron Accelerator 字符串，并在 macOS 上显示 `⌘⌥⌃⇧` 符号。

### 系统媒体快捷键

系统媒体键（播放/暂停、上一首、下一首、停止）不使用 `globalShortcut`，而是由 Renderer 的 `ctx.mediaSession` 通过 `navigator.mediaSession` 接入系统媒体会话。设置页的「使用系统媒体快捷键」开启且存在播放器时才会注册处理函数；没有播放器时释放媒体会话，不影响其他应用。

播放器插件在**客户端插件**中注册能力：

```ts
export default {
  inject: ['mediaSession'],
  apply(ctx) {
    ctx.mediaSession.registerPlayer({
      id: 'local-player',
      getState: () => ({
        track: { id: 't1', title: '曲名', artist: '艺术家' },
        playback: 'playing',
      }),
      subscribe: (listener) => {
        // 曲目或播放状态变化时调用 listener；不要发送进度 tick
        return () => {};
      },
      play: async () => {},
      pause: async () => {},
      previous: async () => {},
      next: async () => {},
      stop: async () => {}, // 可选；缺省时使用 pause
    });
  },
};
```

`registerPlayer` 绑定调用方 Fiber：插件停用、升级或卸载时能力自动注销，无需手动清理。多个不同 ID 的媒体会话可同时注册。当前播放中的会话按最近开始播放排序，空闲时回退到最近播放过的会话，再回退到最早注册的会话。活动会话卸载后重新选择，最后一个会话卸载后禁用播放控制。

### 系统托盘

托盘由 KEM 内核在 Main 进程统一创建和销毁，插件不能直接接触 Electron `Tray` 或 `Menu`。原生右键菜单固定包含当前曲目、插件贡献项、打开 KEM、设置和退出；曲目标题来自播放器注册的 `ctx.mediaSession` 状态，歌曲切换或播放状态变化时实时更新，没有播放器时显示「未在播放」。

播放控制改由独立的无边框 `BrowserWindow` 承载：左键点击托盘图标显示或隐藏该窗口，失焦或 Esc 自动隐藏。窗口加载独立的 Svelte 页面，一行提供上一首、播放/暂停、下一首，并按同一份 `TrayState` 启用或禁用按钮。Main 只负责窗口生命周期、定位和 IPC 转发，播放命令仍经由 Renderer 的 `ctx.mediaSession` 调用播放器公开 API，不产生第二套播放逻辑。

插件通过 Renderer 的 `ctx.tray.registerItem` 贡献菜单项。项只包含可序列化字段，点击回调留在插件内：

```ts
export default {
  inject: ['tray'],
  apply(ctx) {
    ctx.tray.registerItem({
      id: 'local-lyrics.desktop', // 全局唯一，建议使用 <插件 id>.<项> 形式
      label: '桌面歌词',
      type: 'checkbox', // 'normal' | 'checkbox'，默认 normal
      checked: true,
      enabled: true,
      visible: true,
      order: 0, // 越小越靠前；相同值保持注册顺序
      onSelect: async () => {
        // 只调用插件自己的公开控制 API
      },
    });
  },
};
```

- 状态变化后调用 `ctx.tray.updateItem(id, patch)`；`visible: false` 的项不会进入 Main，也不会留下空位。
- Renderer 把聚合后的 `TrayState` 通过 `window.kemDesktop.tray.setState` 发给 Main；Main 校验后重建原生菜单。点击只回传稳定命令 `item:<id>`，再由 Renderer 路由到注册项，不会有函数跨进程。
- 注册绑定调用方 Fiber，`updateItem` 只允许注册者调用。插件停用、升级或卸载时项自动移除，其他插件不受影响。
- 托盘、自定义播放窗口与系统媒体键共用同一个 `ctx.mediaSession` 目标，因此播放控制最终都调用播放器公开 API，不会产生两套播放逻辑。

桌面歌词是普通托盘贡献而非内核特例：歌词插件注册 checkbox，点击调用自己的 `toggle()`；Footer 按钮、设置页开关和托盘复选框读取同一个桌面歌词状态 API，内核不包含任何歌词业务逻辑。设置入口会聚焦主窗口并切换到内置设置页，不会另建设置窗口或使用 `shell.openExternal()`。

### 界面贡献

界面贡献都绑定到插件的 Fiber，可在 `apply` 里同时注册，互不冲突。这样导航页、底栏、侧栏和桌面贡献共享模块状态，停用时一起回收。

```ts
import type { Context } from '@deepseek-ai/cordis';
import Panel from './Panel.svelte';
import StatusBar from './StatusBar.svelte';

export default {
  inject: ['navRail', 'surfaces'],
  apply(ctx: Context) {
    ctx.navRail.add({ id: 'reports', label: '报告', view: Panel });
    ctx.surfaces.register('footer', 'reports', StatusBar);
  },
};
```

| 服务           | 方法                                             | 生命周期                                                                                |
| -------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `ctx.navRail`  | `add({ id, label, icon?, placement?, view })`    | 入口随 Fiber 创建和回收，`id` 在整个窗口内唯一。                                        |
| `ctx.surfaces` | `register('footer' \| 'sidebar', id, component)` | 贡献在导航切换时保持挂载，`name:id` 唯一，只有所属 Fiber 能撤回。                       |
| `ctx.slots`    | `ctx.slots.register(panelId, component)`         | 供「运行时」等面板使用，`panelId` 与导航项的 `panelId` 对应；注册自动绑定调用方 Fiber。 |

底栏和侧栏的组件都收到 `{ snapshot }`，可用于显示 Host 状态。`ctx.navRail.add` 与 `ctx.surfaces.register` 返回撤回函数，并可省略——Fiber 卸载时贡献一并回收。

### 注册桌面浮窗

```ts
import type { Context } from '@deepseek-ai/cordis';

export default {
  inject: ['desktop'],
  async apply(ctx: Context) {
    const caption = await ctx.desktop.openCaption();
    await caption.set('当前内容');
    await caption.set({
      layout: 'split',
      lines: [{ text: '当前句' }, { text: '下一句', dim: true, smaller: true }],
    });
  },
};
```

`caption.set(text)` 在主窗口所在屏幕显示置顶的桌面浮窗。再次调用更新文本，`caption.set(null)` 销毁该窗。字符串保持单行样式；对象可携带 1–2 行文本、`layout`（`center` / `left` / `right` / `split`）、每行的 `dim`、`smaller` 样式提示，以及 `dual`（双行模式是否开启，供浮窗控件同步开关键）。主机负责字体、间距与窗口高度，双行上下排列时窗口向上扩展并保持底边不动。每行文本上限为 2048 个字符。

浮窗默认鼠标穿透，指针进入后显示半透明背景与一排悬浮控件：上一首、播放/暂停、下一首、锁定、设置与关闭。未锁定时可拖动歌词区域移动窗口；锁定后不再响应拖动，悬停只显示解锁按钮且不绘制背景。设置弹出层提供双行开关与对齐方式子菜单（单行模式下隐藏左右分离），并随 `caption.set` 的最新内容保持同步。控件通过 `caption.onAction(listener)` 上报 `line-mode` / `layout` / `close`，由插件决定持久化与关闭语义；播放命令复用托盘播放状态与 `mediaSession`，主机不重复实现播放逻辑。浮窗创建或加载失败时 `caption` 的 Promise 会拒绝，调用方应据此回退状态。主进程负责清理失效窗口，插件自己的定时器、音频和订阅通过 `ctx.effect` 回收。托盘菜单通过上面的 `ctx.tray` 贡献；播放与桌面歌词分别使用 `ctx.mediaSession` 和插件自己的状态 API。

## 验收

启停源码插件，检查导航、底栏和桌面贡献随 Fiber 创建和回收。切换导航后检查底栏保持挂载、后台服务继续运行，关闭或重载窗口时检查旧桌面作用域已释放。打开两个窗口，在其中一个窗口启停插件，另一个窗口应无需操作即可同步；断开 SSE 后应自动重连并按 revision 全量重同步。市场客户端包的验收步骤见 [插件市场](plugin-market.md)。

快捷键验收：在设置页录入、清空、恢复默认快捷键；修改后重启 KEM 检查配置恢复；开启全局快捷键后切到其他应用验证触发，关闭后确认系统注册已释放；制造两个相同组合检查冲突提示；停用插件后确认快捷键立即消失且不再触发；播放器注册后验证系统媒体键，卸载播放器后验证媒体键不再被占用。

## 后续完善顺序

| 使用场景               | 优先补齐的能力                                                  | 验收标准                                                 |
| ---------------------- | --------------------------------------------------------------- | -------------------------------------------------------- |
| 大型曲库放入 Host      | 带输入校验和取消机制的类型化插件请求接口，按需分页返回曲目      | 插件读取索引时不阻塞窗口；停用时有明确的请求取消行为     |
| 面向其他开发者独立发版 | 稳定 SDK 包、窗口模块 ABI 的版本契约、热重载与调试体验          | 旧版兼容插件可加载，不兼容版本给出可操作的错误说明       |
| 接收陌生来源的插件     | 客户端包执行隔离、可撤销授权、来源验证、崩溃诊断与恢复          | 单个插件崩溃时其余插件可继续运行，撤回目录后无法继续读取 |
| 跨平台交付             | macOS 和 Linux 的打包冒烟、托盘交互、多显示器歌词定位及媒体覆盖 | 在所声明支持的平台上跑通上述验收用例                     |
