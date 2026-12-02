# KEM

KEM 在独立的 Electron Node 子进程里运行 Cordis 4.1 和 Loader。每个窗口有自己的 Cordis Context，Svelte 5 渲染插件面板，工作台统一使用 Skeleton 主题和基础控件。设置页使用 `WorkbenchSwitch`，插件管理页用按钮启停插件并使用 Skeleton Tabs。保留 Bits UI 依赖供 Skeleton 难以覆盖的交互按需使用。

## 运行

```sh
pnpm install
pnpm start
```

`pnpm typecheck` 检查 TypeScript 和 Svelte，`pnpm test` 在纯 Node 环境验证 Host，`pnpm package` 构建桌面应用。源码测试使用支持原生 TypeScript 类型擦除的 Node，当前验证环境为 Node 26。

在控制台停用 `clock`，依赖它的 `diagnostics` 会进入「等待依赖」，窗口中的诊断面板随之卸载。重新启用 `clock` 可恢复两者。启停选择在重启应用后保留。

## 从本地插件包安装

在侧栏打开「插件」，点击「导入本地插件」，选择用 `pnpm pack` 或 `npm pack` 打好的 KEM `.tgz` 包，再点击「确认安装」。例如，导入按当前客户端契约打包的本地播放器后，可从侧栏打开它。安装会保留到下次启动，启停和卸载都在「插件」页操作。

本地导入使用离线模式，支持最大 32 MiB 的包。请将运行时依赖打入发布包，且仅安装信任的插件，因为 Host 代码以当前用户身份运行。

## 开发时直连插件目录

调试独立仓库的插件（例如 `D:\projects\kem-local-player` 与 `D:\projects\kem-local-player-lyrics`）时，不必每次 `pnpm pack` 再导入。先让每个插件产出 `dist/`（`pnpm dev` 或 `pnpm build`），再带环境变量启动 KEM。多个目录用 `;`（Windows 的 `path.delimiter`）分隔：

```powershell
$env:KEM_DEV_PLUGIN='D:\projects\kem-local-player;D:\projects\kem-local-player-lyrics'
pnpm start
```

Host 按每个目录 `package.json` 的 `kem.manifest` / `kem.configuration` 引用读取 `manifest.json` 与 `config.json`，再加载 manifest 中的 `host` 与 `client.root`，不做 npm 安装、不写入 `market-packages`，并优先于同 ID 的已安装市场包；两个目录声明相同 `manifest.id` 时启动会报错。每个 `client.root` 都会被独立监听：任一插件端 `pnpm dev` 重新构建后，窗口里的客户端插件按新哈希重新挂载；依赖它的插件（例如 `local-lyrics` 依赖 `local-player`）会先卸载再按依赖顺序重建。修改 `host`、`manifest.json` 或 `config.json` 后，在「运行时」点击「重载 Host」。该变量仅用于开发，打包应用不要设置。

也可以不设环境变量，在「设置 → 插件开发」中一行一个目录并保存，再点击「重载 Host」。该值保存在 `userData/settings.json` 的 `plugins.devDirectories`，重启后保留；留空则回退到启动时的 `KEM_DEV_PLUGIN` 环境变量。旧的单目录设置 `plugins.devDirectory` 会在读取时自动迁移。

## 添加 Host 插件

在 Electron 的 `userData` 目录（Windows 默认为 `%APPDATA%\kem`）创建 `composition.json` 和 `sample.mjs`，然后重启应用。`composition.json` 是有序的组合 patch；`disabled` 只记录与下层默认值的差异。Host 以当前用户身份执行这些模块，请使用受信任的插件。

```json
{
  "version": 1,
  "patch": [
    {
      "id": "sample",
      "name": "./sample.mjs",
      "config": { "label": "Sample" }
    }
  ]
}
```

```js
export default {
  inject: ['clock'],
  apply(ctx, config) {
    ctx.provide('sample', {
      label: config.label,
      startedAt: ctx.clock.startedAt,
    });
    ctx.effect(() => {
      const timer = setInterval(() => console.log(config.label), 60000);
      return () => clearInterval(timer);
    });
  },
};
```

需要共享预设时，在 `composition.json` 增加 `"layers": ["presets/music.json"]`；该文件为 patch 行数组，用户启停不会改写它。

旧版的 `plugins.json` 与 `profile.json` 会在没有 `composition.json` 时按旧语义导入；第一次在界面启停插件会生成 `composition.json`，此后旧文件不再参与组合。运行 `pnpm composition:dump`（后面直接跟 profile 路径）或打包后的 `kem --dump-config` 可打印最终 Loader 行、待安装选择和诊断信息。外部修改 `composition.json` 后，在「运行时」页点击「重载 Host」即可让 Host 重新读取；重载会重启全部插件并清空插件内存态。

## 实现范围

- `src/host` 从 `composition.json`（或旧版 `plugins.json` / `profile.json`）组装插件，提供状态查询、启停、完整快照/SSE 推送和关闭时回收的 loopback HTTP 网关。
- `src/main.ts` 管理 Host 与窗口生命周期。preload 仅向应用页面的主 frame 提供连接参数，HTTP 请求使用每次启动生成的 token。
- `src/client` 提供导航、面板插槽、底栏/侧栏区域和控制台。内置与市场客户端插件共用同一个 Cordis 树和 Svelte 运行时，贡献都绑定到插件 Fiber；每个窗口按 Host 发布的依赖图挂载，断线重连直接收到完整快照。
- 支持本地和市场 Host 插件，以及随应用构建的源码客户端插件和市场多文件 ESM 客户端（`manifest.json` 的 `client.root` 为专用公开目录，`client.entry` 为相对该目录的入口）。市场代码与资源按整个目录的 SHA-256 修订加载；显式重导本地包可在同一版本替换受影响的模块分支。

## 插件市场

在「运行时 → 发现」输入已发布市场的 GitHub 仓库名（`owner/kem-plugins`），或添加可信的 HTTPS 索引地址。新 profile 的索引源为空。选定版本后确认安装，已安装插件可在运行时列表启停。

发布方式、索引生成和 Windows 打包验收见 [插件市场指南](docs/plugin-market.md)。设置页的 Electron 会话代理只影响 Chromium，Host 的索引请求和 npm registry 请求各自走 Node/npm 网络路径。

## 客户端导航插件

在 Renderer 的 Cordis 树用 `ctx.plugin()` 安装客户端插件，声明 `inject: ['navRail', 'surfaces']`，然后注册 Svelte 页面和常驻区域。`placement` 可取 `main` 或 `footer`，默认位于主导航区。

```ts
import type { Context } from '@deepseek-ai/cordis';
import { FileText } from '@lucide/svelte';
import Report from './Report.svelte';
import ReportBar from './ReportBar.svelte';

export default {
  inject: ['navRail', 'surfaces'],
  apply(ctx: Context) {
    ctx.navRail.add({
      id: 'reports',
      label: '报告',
      icon: FileText,
      view: Report,
    });
    ctx.surfaces.register('footer', 'reports', ReportBar);
  },
};
```

插件运行期间可调用 `await ctx.navRail.remove('reports')`，也可调用 `add` 返回的清理函数。Cordis 在插件卸载时回收该插件的全部入口。`id` 在同一窗口内唯一。底栏和侧栏在导航切换时保持挂载，因此与导航页共享同一模块状态。

底部的设置页可配置 Electron 会话的系统、直连和手动代理。设置保存在 `userData/settings.json`，界面显示 Chromium 对 GitHub API 地址解析出的代理。窗口顶部可拖动，按 F12 打开或关闭开发者工具。

## 本地播放器与插件开发

使用按当前 ESM 目录契约构建的 `local-player`，从配置的市场源安装或导入其 `.tgz`，启用后打开导航栏的「本地播放器」并选择音乐文件夹。KEM 托盘显示当前曲目；点击托盘图标会弹出独立的一行播放控制窗口（上一首、播放/暂停、下一首），右键菜单保留桌面歌词、打开 KEM、设置和退出入口；播放器与歌词插件分别通过公开的 `ctx.mediaSession` 能力接入，托盘、播放窗口和系统媒体键共用同一套播放控制。播放器支持同目录、同名 `.lrc` 的桌面歌词，底栏显示当前曲目与歌词。切换导航时底栏保持挂载、播放不中断。停用、升级、卸载或关闭窗口会释放旧页面、音频和桌面资源。

市场客户端包的构建契约与验收步骤见 [插件市场](docs/plugin-market.md)。随 fork 构建的 Svelte/Host 插件仍可使用现有 SDK，见 [插件架构与 fork 开发指南](docs/plugin-architecture.md)。

## 架构审查与验收

跨仓依赖图、DSH 源码对照和实测结果见 [KEM 与音乐插件架构验收](docs/music-architecture-audit.md)。
