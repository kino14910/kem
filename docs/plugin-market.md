# 插件市场

## 使用

在「运行时 → 发现 → 管理索引源」输入 GitHub 仓库名 `owner/kem-plugins` 或仓库首页 `https://github.com/owner/kem-plugins`。KEM 会读取该项目的默认 Pages 索引 `https://owner.github.io/kem-plugins/index.json`。请将 `owner` 换成发布者的账号或组织名。使用自定义域名或其他 HTTPS 市场时，直接填写索引文件的完整地址，例如 `https://plugins.example.org/index.json`。

新 profile 没有默认源。选定源后可以搜索，并在确认对话框核对插件 ID、npm 包名、精确版本、registry 和 API 版本。首次安装默认启用。有同 ID 的历史启停记录时沿用记录，包括迁出的 `local-player`。可在运行时列表启停，或在「插件 → INSTALLED」选中市场插件并卸载。升级保留启停选择，启用中的候选版本如果激活失败，Host 会恢复旧版本。移除索引源只移除发现入口，已安装的版本仍可运行，重启后也会保留。

Electron 设置页的会话代理只应用于 Chromium。索引由 Host 的 Node `fetch` 获取，registry 安装由 Host 启动的 npm 进程执行，两者各自走 Node/npm 网络路径。选择源和插件相当于信任其发布方。Host 插件及其依赖以当前用户身份执行，具有该用户的权限。市场支持 API v1 的 Host 模块和可选的客户端 UI 包，后者在 Renderer 的 Cordis 树中与随应用构建的插件同等运行。

## 发布 npm 包

在 npm 包的 `package.json` 声明 `kem`，并将 `host` 指定的模块编译并包含在发布包里。模块的默认导出应是 Cordis 插件。

```json
{
  "name": "@example/kem-sample",
  "version": "1.0.0",
  "author": "Example team",
  "type": "module",
  "kem": {
    "id": "sample",
    "apiVersion": 1,
    "host": "./dist/host.mjs",
    "title": "Sample",
    "description": "An example Host plugin"
  }
}
```

`id` 以小写字母开头，后续允许小写字母、数字和连字符，总长最多 64 个字符。保持 ID、包名和 registry 稳定。Host 拒绝内置插件或手工 `plugins.json` 的冲突，也会拒绝把已管理的 ID 切换到另一包名或 registry。`host` 是包内以 `./` 开头的路径。安装使用精确版本和锁文件，禁用 npm lifecycle scripts 和 Git、本地文件、目录依赖，因此发布包应包含可直接使用的构建产物。

## 客户端插件包

在 npm 包的 `package.json` 中提供 `kem.client` 即可声明界面，例如 `"client": { "entry": "./dist/client.js", "label": "本地播放器" }`。`kem.host` 仍然必填，纯界面插件可导出空函数。Host 从已提交的安装清单核对精确版本及启用状态，再在包内读取最多 4 MiB 的 UTF-8 JavaScript。

```json
{
  "kem": {
    "id": "local-player",
    "apiVersion": 1,
    "host": "./host.mjs",
    "client": { "entry": "./dist/client.js", "label": "本地播放器" }
  }
}
```

`entry` 必须是包内以 `./` 开头、以 `.js` 或 `.mjs` 结尾的文件。包被求值成单个自执行函数，导出 Cordis 插件：

```js
// 构建产物形态：一个 IIFE，挂到 __KEM_CLIENT_PLUGIN__
var __KEM_CLIENT_PLUGIN__ = (function (KEM_PLATFORM) { /* ... */ })(...);
```

插件在 Renderer 里与内置客户端插件共用同一个 Cordis 树、同一个 Svelte 运行时和同一个 document。因此导航页、底栏和桌面贡献共享模块状态，不需要跨帧消息。可贡献的能力如下。

| 能力       | 调用                                                      | 说明                                                            |
| ---------- | --------------------------------------------------------- | --------------------------------------------------------------- |
| 导航页     | `ctx.navRail.add({ id, label, icon?, placement?, view })` | `view` 是 Svelte 组件，`placement` 取 `main` 或 `footer`。      |
| 底栏       | `ctx.surfaces.register('footer', id, component)`          | 常驻主界面底部，跨导航页保持挂载。                              |
| 侧栏       | `ctx.surfaces.register('sidebar', id, component)`         | 与底栏同契约，按需使用。                                        |
| 托盘与浮窗 | `ctx.effect` + `useDesktop(ctx, onAction)`                | 与随应用构建的插件一致，见 [插件架构](plugin-architecture.md)。 |

`inject` 必须声明用到的服务，例如 `inject: ['navRail', 'surfaces']`。Cordis 在插件停用、升级、卸载时回收 Fiber，导航项、底栏、托盘、浮窗和组件订阅一并释放；升级后的新版本重新挂载，状态回到初始值。停用期间 Host 拒绝下发客户端包，刷新快照即可看到界面消失。

构建约束：bundle 必须是单文件，`svelte`、`svelte/internal/client`、`svelte/store`、`svelte/reactivity`、`svelte/internal/disclose-version` 保持 external，由宿主通过 `KEM_PLATFORM` 注入唯一副本。组件样式需内联到 bundle（`css: 'injected'`），不要产出旁路 `.css` 文件。`kem-local-player` 仓库的 `vite.config.ts` 是可直接复制的参考配置。

## 客户端包验收

在 `kem-local-player` 运行 `pnpm test`，构建产物为 `dist/client.js`，测试会校验它没有残留 ESM 语法并导出 `{ inject: ['navRail', 'surfaces'], apply }`。随后 `pnpm pack` 得到 `.tgz`，在 KEM 的「插件 → 导入本地插件」导入并启用。

1. 打开导航「本地播放器」，选择音频文件夹，确认底栏出现同一首曲目的控制条，播放进度同步。
2. 切换导航到「运行时」再切回，底栏保持挂载，播放不中断。
3. 右键托盘图标选择「播放 / 暂停」，浮窗显示当前曲目与歌词。
4. 在「运行时」停用插件，导航项、底栏和托盘项同时消失；重新启用后全部恢复且曲库清空。
5. 在「插件 → INSTALLED」卸载，确认上述贡献全部消失。市场下载、升级与回滚由 `pnpm test` 的本地 HTTPS registry 测试覆盖。

## 生成和部署索引

先发布 npm 包，再用仓库所用的 Node 运行生成器。传入包名列表，生成器读取选定 HTTPS registry 的 npm 元数据，并按 `package.json#kem` 筛选公开的 API v1 Host 版本。有效的 `latest` 排在首位，其余匹配同一插件 ID 的版本按版本号降序排列。索引 registry 默认为 `https://registry.npmjs.org/`，可用 `--registry` 指定其他 HTTPS registry。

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
| `POST /api/client-bundle`         | `{ id, version }`                                     | `{ code }`                    |
| `POST /api/market/uninstall`      | `{ id, version }`                                     | RuntimeSnapshot               |
| `POST /api/market/install`        | `{ source, id, name, version, registry, apiVersion }` | `{ installed }`               |

`/api/client-bundle` 返回已安装版本的客户端 bundle 源码，其他市场路由都在 `/api/market/` 下。运行时快照的 `revision`、`since` 和 SSE 事件流见[插件架构](plugin-architecture.md#状态同步)。

`source` 是索引的 URL。搜索从第 1 页起，每页 20 项，`query: ""` 匹配全部。`installed` 是插件 ID 到已安装版本的映射。安装前 Host 从已配置的索引重新解析目标，确认字段必须匹配。npm 将包装入临时目录，Host 验证锁文件和 `kem` 声明，通过后才提交安装清单。索引源位于 `profile.json.market-sources.json`，启停选择位于 `composition.json`（旧 `profile.json` 在没有组合文件时仍会导入），已安装包和 `inventory.json` 位于同级的 `market-packages/` 下。

## Windows 打包验收

```powershell
pnpm package
node scripts/smoke-market.mjs
```

可传入 `kem.exe` 的绝对路径以检查其他 Windows 包。脚本通过 Electron RunAsNode 运行 `resources/app.asar` 中的 Host，并指定 `resources/npm/bin/npm-cli.js`。它在临时目录生成两个无外部依赖的 npm tarball 和索引，用临时 profile 验证空源、添加、发现、安装、重启后启用、失败升级回滚，以及移除索引源后重启仍能运行旧版本。HTTPS fixture 的 CA 只添加到测试进程和 npm 子进程，TLS 和主机名校验保持启用。仓库中的 fixture 证书和密钥仅供 loopback 测试使用。
