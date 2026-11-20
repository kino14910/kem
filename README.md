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

在侧栏打开「插件」，点击「导入本地插件」，选择用 `pnpm pack` 或 `npm pack` 打好的 KEM `.tgz` 包，再点击「确认安装」。例如，导入 `kem-local-player-1.1.0.tgz` 后，启用状态下可从侧栏打开「本地播放器」。安装会保留到下次启动，启停和卸载都在「插件」页操作。

本地导入使用离线模式，支持最大 32 MiB 的包。请将运行时依赖打入发布包，且仅安装信任的插件，因为 Host 代码以当前用户身份运行。

## 添加 Host 插件

在 Electron 的 `userData` 目录（Windows 默认为 `%APPDATA%\kem`）创建 `plugins.json` 和 `sample.mjs`，然后重启应用。`plugins.json` 描述 Loader entry，`profile.json` 由控制台保存各 entry 的启停选择。Host 以当前用户身份执行这些模块，请使用受信任的插件。

```json
[{ "id": "sample", "name": "./sample.mjs", "config": { "label": "Sample" } }]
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

## 实现范围

- `src/host` 从 profile 组装插件，提供状态查询、启停和关闭时回收的 loopback HTTP 网关。
- `src/main.ts` 管理 Host 与窗口生命周期。preload 仅向应用页面的主 frame 提供连接参数，HTTP 请求使用每次启动生成的 token。
- `src/client` 提供面板插槽、控制台和诊断面板。内置客户端插件用 `ctx.effect` 将插槽注册绑定到 Fiber 的生命周期。
- 支持本地和市场 Host 插件，以及随应用构建的客户端插件。外部 Svelte 客户端包构建和 HMR 属于后续平台工作。

## 插件市场

在「运行时 → 发现」输入已发布市场的 GitHub 仓库名（`owner/kem-plugins`），或添加可信的 HTTPS 索引地址。新 profile 的索引源为空。选定版本后确认安装，已安装插件可在运行时列表启停。

发布方式、索引生成和 Windows 打包验收见 [插件市场指南](docs/plugin-market.md)。设置页的 Electron 会话代理只影响 Chromium，Host 的索引请求和 npm registry 请求各自走 Node/npm 网络路径。

## 客户端导航插件

在 Renderer 的 Cordis 树用 `ctx.plugin()` 安装客户端插件，声明 `inject: ['navRail']`，然后注册 Svelte 页面。`placement` 可取 `main` 或 `footer`，默认位于主导航区。

```ts
import type { Context } from '@deepseek-ai/cordis';
import { FileText } from '@lucide/svelte';
import Report from './Report.svelte';

export default {
  inject: ['navRail'],
  apply(ctx: Context) {
    ctx.navRail.add({
      id: 'reports',
      label: '报告',
      icon: FileText,
      view: Report,
    });
  },
};
```

插件运行期间可调用 `await ctx.navRail.remove('reports')`，也可调用 `add` 返回的清理函数。Cordis 在插件卸载时回收该插件的全部入口。`id` 在同一窗口内唯一。

底部的设置页可配置 Electron 会话的系统、直连和手动代理。设置保存在 `userData/settings.json`，界面显示 Chromium 对 GitHub API 地址解析出的代理。窗口顶部可拖动，按 F12 打开或关闭开发者工具。

## 本地播放器与插件开发

从配置的市场源安装 `local-player`，启用后打开导航栏的「本地播放器」并选择音乐文件夹。播放器支持托盘控制和同目录、同名 `.lrc` 的桌面歌词。切换导航会继续播放。停用、升级、卸载或关闭窗口会释放旧页面、音频和桌面资源。

市场包的 HTML 页面契约和 Electron 验收步骤见 [插件市场](docs/plugin-market.md)。随 fork 构建的 Svelte/Host 插件仍可使用现有 SDK，见 [插件架构与 fork 开发指南](docs/plugin-architecture.md)。
