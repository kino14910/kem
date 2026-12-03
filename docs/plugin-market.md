# 插件市场

## 使用

在「运行时 → 发现 → 管理索引源」输入 GitHub 仓库名 `owner/kem-plugins` 或仓库首页 `https://github.com/owner/kem-plugins`。KEM 会读取该项目的默认 Pages 索引 `https://owner.github.io/kem-plugins/index.json`。请将 `owner` 换成发布者的账号或组织名。使用自定义域名或其他 HTTPS 市场时，直接填写索引文件的完整地址，例如 `https://plugins.example.org/index.json`。

新 profile 没有默认源。选定源后可以搜索，并在确认对话框核对插件 ID、npm 包名、精确版本、registry 和 API 版本。首次安装一律启用（覆盖旧的禁用记录）。可在运行时列表启停，或在「插件 → INSTALLED」选中市场插件并卸载。升级保留启停选择，启用中的候选版本如果激活失败，Host 会恢复旧版本。移除索引源只移除发现入口，已安装的版本仍可运行，重启后也会保留。

Electron 设置页的会话代理只应用于 Chromium。索引由 Host 的 Node `fetch` 获取，registry 安装由 Host 启动的 npm 进程执行，两者各自走 Node/npm 网络路径。选择源和插件相当于信任其发布方。Host 插件及其依赖以当前用户身份执行，具有该用户的权限。市场支持 API v1 的 Host 模块和可选的客户端 UI 包，后者在 Renderer 的 Cordis 树中与随应用构建的插件同等运行。

## 发布 npm 包

插件包由 `package.json`、`manifest.json`、可选的 `config.json`、Host 入口和构建产物组成。`package.json` 只保留标准 npm 字段，并用 `kem` 引用两个静态文档：

```json
{
  "name": "@example/kem-sample",
  "version": "1.0.0",
  "author": "Example team",
  "type": "module",
  "files": ["manifest.json", "config.json", "host.mjs", "dist"],
  "kem": {
    "manifest": "./manifest.json",
    "configuration": "./config.json"
  }
}
```

`manifest.json` 描述插件身份、元信息与运行时入口，并将 `host` 指定的模块编译并包含在发布包里。模块的默认导出应是 Cordis 插件。

```json
{
  "id": "sample",
  "apiVersion": 1,
  "host": "./dist/host.mjs",
  "title": "Sample",
  "description": "An example Host plugin",
  "category": "productivity",
  "tags": ["sample"]
}
```

`config.json` 只声明设置项，与内置 manifest 的 `configuration` 使用相同格式：键必须以 `<id>.` 开头，支持 `string`、`number`、`boolean`，可带 `enum`、`minimum`、`maximum`、`step`、`title` 和 `description`。没有设置项时省略 `kem.configuration` 和该文件。

```json
{
  "sample.autoStart": {
    "type": "boolean",
    "default": true,
    "description": "启动时自动运行"
  }
}
```

生效值保存在 profile 同级的 `settings.json` 顶层，设置页会自动生成对应控件；卸载插件不会删除这些键，残留值在读取时被忽略。包名、版本和作者仍以 `package.json` 为准，不要在 `manifest.json` 中重复。

`id` 以小写字母开头，后续允许小写字母、数字和连字符，总长最多 64 个字符。保持 ID、包名和 registry 稳定。Host 拒绝内置插件或手工 `plugins.json` 的冲突，也会拒绝把已管理的 ID 切换到另一包名或 registry。`host` 是包内以 `./` 开头的路径，`manifest` 与 `configuration` 引用同样必须是包内相对路径且不能越出包目录。安装使用精确版本和锁文件，禁用 npm lifecycle scripts 和 Git、本地文件、目录依赖，因此发布包应包含可直接使用的构建产物。

## 客户端插件包

市场客户端发布 **一个原生 ESM 入口和一个专用的资源目录**。`root` 相对 npm 包根目录，`entry` 相对 `root`，两者都以 `./` 开头。`host` 仍必填，但不能放在公开的客户端目录内。

```json
{
  "type": "module",
  "files": ["manifest.json", "host.mjs", "dist"],
  "kem": { "manifest": "./manifest.json" }
}
```

```json
{
  "id": "local-player",
  "apiVersion": 1,
  "host": "./host.mjs",
  "client": {
    "root": "./dist",
    "entry": "./client.js",
    "label": "本地播放器"
  }
}
```

入口为 `.js` 或 `.mjs`，默认导出 Cordis 插件。入口之外可以放相对静态导入、动态导入和资源。所有相对 URL 都在同一个带修订的目录下解析。例如：

```js
import { writable } from 'svelte/store'; // 宿主提供
import { registerPlayer } from './chunks/player.js'; // 同目录产物
export default {
  apply(ctx) {
    registerPlayer(ctx, writable(null));
  },
};
// 图片或字体可使用 new URL('./assets/cover.png', import.meta.url)
```

`manifest.json` 的 `client.requires` 可声明前置窗口模块，例如 `["media-library"]`；不存在或不能挂载时，Host 或窗口诊断会指出阻塞的 ID，不会影响无关插件。

插件在 Renderer 里与内置客户端插件共用同一个 Cordis 树、同一个 Svelte 运行时和同一个 document。因此导航页、底栏和桌面贡献共享模块状态，不需要跨帧消息。可贡献的能力如下。

| 能力     | 调用                                                       | 说明                                                                |
| -------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| 导航页   | `ctx.navRail.add({ id, label, icon?, placement?, view })`  | `view` 是 Svelte 组件，`placement` 取 `main` 或 `footer`。          |
| 底栏     | `ctx.surfaces.register('footer', id, component)`           | 常驻主界面底部，跨导航页保持挂载。                                  |
| 侧栏     | `ctx.surfaces.register('sidebar', id, component)`          | 与底栏同契约，按需使用。                                            |
| 播放能力 | `ctx.mediaSession.registerPlayer({ id, ... })`             | 供内核托盘和系统媒体键共用，见 [插件架构](plugin-architecture.md)。 |
| 托盘菜单 | `ctx.tray.registerItem({ id, label, type, checked, ... })` | 序列化项由 Main 重建为原生菜单；点击以 `item:<id>` 回传。           |
| 实时设置 | `ctx.settingBindings.bind({ key, get, set, subscribe })`   | 设置页调用插件自己的控制 API；`clientControlled` 项无绑定时隐藏。   |
| 桌面浮窗 | `ctx.desktop.openCaption()` 返回的 `handle.set(text)`      | 只写纯文本浮窗；托盘菜单通过 `ctx.tray` 贡献。                      |

`inject` 必须声明用到的服务，例如 `inject: ['navRail', 'surfaces', 'tray']`，播放器还需声明 `mediaSession`。Cordis 在插件停用、升级、卸载时回收 Fiber，导航项、底栏、浮窗、托盘项、播放能力、设置绑定和组件订阅一并释放；升级后的新版本重新挂载，状态回到初始值。停用期间 Host 拒绝下发客户端包，刷新快照即可看到界面消失。

**构建约束：**输出格式为 `es`，相对导入必须带实际扩展名，不要留下仅由打包器识别的路径别名。`svelte`、`svelte/internal/client`、`svelte/store`、`svelte/reactivity`、`svelte/internal/disclose-version` 保持 external，通过宿主页面的 import map 共用同一份运行时；其他依赖编入发布目录。可以注入组件样式，也可以用模块相对 URL 引用 CSS/图片。单文件最多 4 MiB，整个目录最多 32 MiB、1024 个文件与目录项。不要发布私密配置或无关文件；此目录内容面向窗口，而不是文件系统沙箱。

## 客户端包验收

在播放器项目验证 `dist/client.js` 是可加载的原生 ESM，压缩包包含整个 `dist`，且导出 `{ inject: ['navRail', 'surfaces', 'mediaSession'], apply }`。随后 `pnpm pack` 得到 `.tgz`，在 KEM 的「插件 → 导入本地插件」导入并启用。

1. 打开导航「本地播放器」，选择音频文件夹，确认底栏出现同一首曲目的控制条，播放进度同步。
2. 切换导航到「运行时」再切回，底栏保持挂载，播放不中断。
3. 右键托盘图标确认菜单显示当前曲目，并可用「上一首 / 播放 / 暂停 / 下一首」控制播放；勾选「桌面歌词」后浮窗显示歌词，再点击「设置」聚焦主窗口并打开设置页。
4. 在「运行时」停用播放器插件，曲目消失、播放控制禁用，歌词托盘项一并移除；重新启用后全部恢复且曲库清空。
5. 在「插件 → INSTALLED」卸载，确认上述贡献全部消失。市场下载、升级与回滚由 `pnpm test` 的本地 HTTPS registry 测试覆盖。

### 跨仓库 ESM 冒烟

分别在播放器与模板仓库打出 `.tgz` 后，在 KEM 仓库运行：

```powershell
pnpm build
node scripts/smoke-esm-plugins.mjs <播放器.tgz> <模板.tgz>
```

该检查在临时 profile 中启动真实 Electron Renderer 和 Host，安装两个本地归档并验证模块加载与 UI 生命周期。脚本使用独立的 Main 和桌面桥替身。

Windows 上可用生产 Main、Preload、Host 和 Renderer 验收播放器与歌词插件组合。先在两个插件仓库分别运行 `pnpm pack`，再从 KEM 执行以下命令。脚本使用临时 profile，并为离线安装预热独立的 npm 缓存。

```powershell
pnpm package
node scripts/smoke-music-lifecycle.mjs <播放器.tgz> <歌词.tgz>
```

脚本验证插件加载、播放、字幕、托盘状态和卸载清理。实际系统托盘交互、媒体键和窗口重开可在开发版和打包版分别手动验收。

## 生成和部署索引

先发布 npm 包，再用仓库所用的 Node 运行生成器。传入包名列表，生成器读取选定 HTTPS registry 的 npm 元数据，按 `package.json#kem` 的引用下载对应 tarball，并从 `manifest.json` 读取身份与元信息，筛选公开的 API v1 Host 版本。有效的 `latest` 排在首位，其余匹配同一插件 ID 的版本按版本号降序排列。索引 registry 默认为 `https://registry.npmjs.org/`，可用 `--registry` 指定其他 HTTPS registry。

```powershell
pnpm market:generate --out-dir .\site @example/kem-sample
pnpm market:generate --registry https://npm.example.org/ --title "团队插件" --icons-dir .\market-icons --out-dir .\site @example/kem-sample
```

维护者可通过 `--title` 设置索引标题，通过 `--icons-dir` 提供以 `<id>.png` 命名的 PNG 图标。每张最多 256 KiB。生成器把找到的图标复制为 `icons/<id>.png`，缺少对应文件时省略该条目的 `icon` 字段。

把生成的 `index.json` 和 `icons/`（如有）一起部署到静态 HTTPS 站点，保留相对路径，并把索引文件 URL 发给用户。源和 registry URL 均需可从 Host 直接访问，不能包含账号密码、查询参数或 fragment。索引端点须直接返回 UTF-8 JSON，Host 拒绝索引重定向。索引缓存约五分钟，「刷新」可重新获取。

格式为 `{ "format": 1, "items": [...] }`，顶层可选 `title`。每项包含 `id`、`name`、`title`、`description` 和 `versions`，可选 `icon`，值为 `icons/<id>.png`。每个版本包含 `id`、`name`、`version`、`registry` 和 `apiVersion`，其中 `id` 和 `name` 必须与所属条目相同。索引最多 4 MiB、1,000 个条目，每项最多 100 个版本。索引与 npm registry 可部署在不同站点。

索引生成器从 npm 元数据读取作者、解包大小、版本发布时间和包更新时间。重新生成并部署索引后，客户端可通过「刷新索引」读取新数据。已安装详情从包内 `package.json` 读取作者，并保留安装时索引提供的时间；「大小」改为统计实际安装目录（含依赖）占用的字节数，由 Host 遍历 `install-*` 目录得出，不使用索引里的 `metadata.unpackedSize`。旧索引及旧安装仍可使用，缺失的详情会显示「暂无」。

## Host 接口与持久化

市场路由使用和运行时路由相同的 loopback 网关、Bearer token 和 Origin 检查。POST 请求体为 JSON 对象。

| 方法和路径                        | 请求体                                                | 响应                          |
| --------------------------------- | ----------------------------------------------------- | ----------------------------- |
| `GET /api/market/sources`         |                                                       | `{ sources }`                 |
| `POST /api/market/sources/add`    | `{ source }`                                          | `{ sources }`                 |
| `POST /api/market/sources/remove` | `{ source }`                                          | `{ sources }`                 |
| `POST /api/market/search`         | `{ source, query, page, refresh }`                    | `{ items, total, installed }` |
| `POST /api/client-entry`          | `{ id, version, revision }`                           | `{ path }`                    |
| `POST /api/market/uninstall`      | `{ id }`                                              | RuntimeSnapshot               |
| `POST /api/market/install`        | `{ source, id, version }`                             | `{ installed }`               |

`/api/client-entry` 需要 Bearer 认证，仅为活动插件的 `{ id, version, revision }` 签发入口路径。Chromium 原生 `import()` 该 URL；同目录的模块和资源使用相对 URL 及只读目录授权，不在 URL 中携带网关 Bearer。签发的路径不能用来查询其他修订、其他插件或调用管理 API。每次资源读取都核对运行状态和已发布资源，不会用其他字节替代旧修订。已加载的模块记录可能被 Chromium 缓存；Fiber 的 `apply`/清理（不是模块顶层）负责每次启停的资源生命周期。

`revision` 是入口选择及整个发布目录（路径、文件内容）的 SHA-256 身份，不是签名。即使入口文件没变，修改相对 chunk 或图片并重新导入本地 `.tgz` 也会发布新修订；同一个归档重复导入不发布。registry 里的精确版本仍视为不可变。

`source` 是索引的 URL。搜索从第 1 页起，每页 20 项，`query: ""` 匹配全部。`installed` 是插件 ID 到已安装版本的映射。安装前 Host 从已配置的索引按 `id` 和 `version` 解析目标，不校验其他确认字段；若同 ID 的已安装版本更高，则保持现状、不降级。卸载只按 `id` 移除已安装插件，不核对版本。npm 将包装入临时目录，Host 验证锁文件和 `kem` 声明，通过后才提交安装清单。索引源位于 `profile.json.market-sources.json`，启停选择位于 `composition.json`（旧 `profile.json` 在没有组合文件时仍会导入），已安装包和 `inventory.json` 位于同级的 `market-packages/` 下。

## Windows 打包验收

```powershell
pnpm package
node scripts/smoke-market.mjs
```

可传入 `kem.exe` 的绝对路径以检查其他 Windows 包。脚本通过 Electron RunAsNode 运行 `resources/app.asar` 中的 Host，并指定 `resources/npm/bin/npm-cli.js`。它在临时目录生成两个无外部依赖的 npm tarball 和索引，用临时 profile 验证空源、添加、发现、安装、重启后启用、失败升级回滚，以及移除索引源后重启仍能运行旧版本。HTTPS fixture 的 CA 只添加到测试进程和 npm 子进程，TLS 和主机名校验保持启用。仓库中的 fixture 证书和密钥仅供 loopback 测试使用。
