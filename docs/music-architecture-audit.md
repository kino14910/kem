# KEM 与音乐插件架构验收

审查基于 KEM、`kem-local-player`、`kem-local-player-lyrics` 的工作树以及本地 `deepseek-harness` 的 `841f76d3c5`。以下路径按所属仓库解析。KEM 和两插件按独立仓库构建与安装。

## 架构选型

| 维度                | DSH 实现                                                                                                                                                                                                                                                                                                                                        | KEM 裁决和源码证据                                                                                                                                                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Context、加载与卸载 | `packages/boot/app-boot/src/index.ts` 的 `boot` 创建根 Context，挂载 Loader、根 include，等候 Loader 稳定，失败时回收根 Fiber。`packages/client/web/src/boot-client.ts` 在浏览器也挂载 Loader 并审计实际 Fiber 状态。                                                                                                                           | Host 保留官方 Loader。`src/host/runtime.ts` 把配置、市场清单和开发目录解析成 Loader 条目，从真实 entry/fiber 生成快照。每个窗口建立独立 Context。`src/client/plugins.ts` 只记录模块 ID、制品修订与 Fiber 的对应关系，执行同版本换包、Host 换代和局部重试。由 Cordis 执行注入、服务等待、再激活和销毁。 |
| 注入、事件与扩展    | `packages/host/directory-picker/src/index.ts` 声明可替换服务。`packages/boot/plugin-manager/src/index.ts` 用 `static inject`、`ctx.inject`、`ctx.effect` 管可选能力。`packages/extensions/ui-cordis/src/client/index.ts` 分别使用 `ctx.on` 和 `ctx.remote.$on`。`packages/client/ui-action-cards/src/client/registry.ts` 按业务键保存 UI 贡献。 | 采用进程内 `Service`、`provide`、`inject` 和 Fiber。Footer、设置、快捷键、Provider 的集合保存贡献、排序和回调。运行时 SSE 传递已提交状态，Svelte store 驱动视图，Host 监听 Cordis `internal/status`。这三种订阅各有独立的所有者和消费者。                                                              |
| 跨进程与授权        | DSH 的客户端模块系统和远端事件适配其 Web/Host 连接。                                                                                                                                                                                                                                                                                            | Electron Main 持有操作系统句柄和设置文件，Preload 提供列举的通道。Host 在子进程运行，受限 IPC 与带 Bearer 的回环 HTTP/SSE 负责传输。保留这两种传输分别满足原生句柄管理和可独立重启的 Host。                                                                                                            |

## 整改前的依赖风险

```mermaid
flowchart LR
  Lyrics[歌词] -->|清单硬编码插件 ID| Player[local-player]
  Lyrics -. 私有模块级 current .-> Page[歌词页及底栏]
  Player -. 模块级 playerService .-> View[播放器页面及底栏]
  Lyrics -->|跨层直接取原生桥| Native[window.kemDesktop]
  Media[单会话媒体服务] -. 隐式 get .-> Tray[托盘菜单]
  UI[Renderer 设置] -->|绕过 Host schema| Disk[Main 设置文件]
  Args[插件 Host 扫描入口] -->|仅检查绝对路径| FS[文件系统]
  classDef risk fill:#fff1d6,stroke:#995500,color:#351900
  class Player,Page,View,Native,Tray,Disk,FS risk
```

## 整改后的依赖图

```mermaid
flowchart LR
  subgraph Native[Electron Main]
    M[活动文档与 Host 身份校验]
    OS[Tray / globalShortcut / caption / settings.json]
    M --> OS
  end
  subgraph Renderer[每窗口 Renderer]
    W[Cordis Context 与客户端 Fiber]
    UI[导航 / Footer / settings / tray]
    MS[媒体会话选择 / 系统媒体键]
    P[播放器激活实例与队列]
    L[歌词控制器与 Provider]
    B[File / Blob 句柄与 Web Audio]
    W --> UI
    W --> MS
    P -->|注册会话| MS
    P --> B
    L -->|inject player 和 lyrics| P
    L -. 可选 librarySource / footerActions .-> P
    P --> UI
    L --> UI
  end
  subgraph Host[Node Host]
    G[已认证 Gateway / SSE]
    H[Cordis Loader 与配置事务]
    SC[快捷键声明]
    DB[可选 localPlayerLibrary / canonical allowedRoots / SQLite]
    G --> H
    H --> SC
    H -->|挂载播放器 Host 入口| DB
  end
  W <-->|Bearer HTTP / SSE / 修订资源| G
  W -->|调用宿主能力| Pre[Preload]
  UI --> Pre
  L -->|桌面字幕| Pre
  Pre <-->|受限 IPC| M
  SC <-->|子进程 IPC| M
  H <-->|设置落盘与 ACK| M
```

图中 `P` 表示当前提供音乐领域服务的插件。歌词声明服务名，播放实例可以更换。Renderer 导入文件得到浏览器授权的 `File`，`librarySource.open` 提供可关闭的数据 reader。Host 的 SQLite 扫描器面向 Host 服务调用方。播放器界面目前以窗口曲库为数据源，两者没有同步 RPC。以现有需求保留此边界。

## 审查发现与实际处理

| 原始问题                                                                                                             | 整改与验证入口                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 窗口把等待注入的 Fiber 显示为已激活。`slots.register` 由调用方手工回收。Footer 的公开快照暴露 owner/disposer。       | 显示本地等待态，保留 pending Fiber，使另一个 ID 的提供者出现时可以接管。SlotService 把面板归属调用 Fiber，Surface 快照只公开 ID 与组件。`tests/client-graph.test.mjs` 使用两个不同的服务提供者验证等待、替换、卸载和面板消失。                                                                                        |
| `mediaSession` 占用唯一播放器位置，隐式查找托盘，普通托盘项的投影依赖媒体服务。                                      | `src/client/media-session.ts` 支持不同 ID 的会话，当前播放优先，其次是最近播放过的会话；回收后自动重选。`src/client/tray-projection.ts` 将菜单与选中的媒体状态组合发送到 Main。`tests/media-session.test.mjs` 验证晚到的状态和卸载后的异步结果。                                                                      |
| Host 只在启动时捕获设置声明。Renderer 可以绕过声明校验写配置。Host 曾经发送写盘消息就报告成功。                      | `src/host/configuration.ts`、`runtime.ts` 在安装/升级事务中切换声明与有效值，失败恢复。`src/host/gateway.ts` 在 `POST /api/settings/plugin` 校验声明，调用同一配置服务。Main 回执成功后才发布新值，Host 断开或写盘失败会拒绝调用。`tests/plugin-settings.test.mjs` 发送真实 HTTP 请求验收拒绝和回滚。                 |
| 主窗口权限、过期托盘和快捷键回调、开发目录的验证和消费存在边界缺口。                                                 | `src/main.ts`、`src/preload.ts` 和 `src/desktop/` 依据活动文档或活动 Host 处理消息，限制页面导航、权限和原生作用域。`tests/desktop-boundary.test.mjs` 覆盖文档换代、失效回调、scope 上限和写盘归属。                                                                                                                  |
| 两仓手抄 `@kem/plugin-api`，插件各自声明宿主接口，歌词直接获取 Preload 桥，manifest 指名 `local-player`。            | `packages/client-api` 是 KEM 的类型契约，根 Renderer 对 `ClientServices` 做编译期校验。音乐类型源归播放器 `packages/plugin-api`。两个独立 checkout 从 `vendor/` 的版本化 type-only npm 包构建。歌词运行时经 `ctx.desktop`、`player`、`lyrics` 和可选注入通信。删除歌词仓的 SDK 源码副本与 `src/runtime.ts` 全局引用。 |
| 原生 SQLite addon 依赖安装脚本和 Electron ABI。Host 扫描仅验证绝对路径，重叠根可改写记录归属，取消与写库间存在竞态。 | 播放器 `host/database/connection.ts` 使用 `node:sqlite`，`host/library/paths.ts` 解析显式授权的规范目录。`host/library/service.ts` 在扫描、写入和关闭边界处理授权、取消、重叠和任务收尾。浏览器文件导入沿用用户选择的文件。                                                                                           |
| 播放/导入异步任务和组件可能长于插件激活。歌词页、底栏曾通过模块变量相连。                                            | 播放器的队列、引擎、URL 与导入任务按所有者回收。歌词控制器绑定到当次激活的组件，`src/plugin.ts` 动态持有 Provider 和 reader，`src/desktop-caption.ts` 串行发送字幕。歌词单测覆盖来源晚到、替换、窗口错误和卸载。                                                                                                      |

### 依赖风险标记

- **反向依赖**　初始 `local-lyrics → local-player` 的 manifest ID 边、业务模块对 `window.kemDesktop` 的直接读取及宿主设置页的开发路径示例均已移除。可选 `footerActions` 属于音乐领域的扩展，KEM 的 `surfaces` 则面向所有插件。
- **循环**　对三个仓业务目录内的相对静态运行时 import/export 和 Svelte script 扫描，未查到模块循环。动态 import、IPC 和 Fiber 依赖需要分别验证。`src/shared/client-graph.ts` 拒绝显式模块环，`tests/client-graph.test.mjs` 证明无关分支继续工作。相互等待的 Cordis 服务可保持 pending，此状态可见。
- **隐式依赖与全局状态**　Electron 的 Tray、系统快捷键和文件写入由 Main 拥有。每个窗口共享同一个 document、Svelte 运行时和根 Context。Cordis 归属和回收描述插件生命周期，窗口里的受信 JS 共享同一权限主体。Host 插件在 Node 进程中运行，拥有该进程可用的文件系统能力。
- **跨层访问**　客户端资源 URL 的授权绑定 Host 密钥、ID、版本与内容修订。`src/host/client-grants.ts` 检查路径分段，`client-artifact.ts` 核验真实文件、链接、大小和摘要。管理路由单独校验 Bearer。歌曲文件、组件、SQLite 连接和函数回调留在所属进程。

## 发布契约维护

KEM 的 `packages/client-api` 和播放器的 `packages/plugin-api` 各有唯一可编辑来源。变更契约时同步提升包版本，在所有者仓中以 `npm pack <包目录> --pack-destination <消费仓的 vendor 目录>` 生成包，并更新消费仓的 devDependency 和 pnpm 锁文件。在发布的插件 `.tgz` 中只装载运行时代码。两个插件的客户端都复用 KEM import map 中的 Svelte 模块。

## 验收记录

| 验收项           | 工作树与产物实测                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KEM              | `pnpm typecheck` 通过，Svelte 0 警告。`pnpm test` 146 项通过，`pnpm test:ui` 27 项通过。`pnpm build` 和 Windows x64 `pnpm package` 成功。                                                                                                                                                                                                                                                                            |
| 播放器           | `pnpm run check` 通过，Svelte 0 警告。`pnpm test` 含完整 Host / Renderer build，175 项通过。`pnpm pack` 成功。`tests/client-lifecycle.test.mjs` 验证两个真实 Cordis Context 独立激活、单侧重载和失败回收。                                                                                                                                                                                                           |
| 歌词             | `pnpm run check` 为 0 错误，两处 Tailwind `@reference` 告警。`pnpm test` 含完整 build，48 项通过。`pnpm pack` 成功。                                                                                                                                                                                                                                                                                                 |
| Windows Electron | `scripts/smoke-music-lifecycle.mjs` 使用 Forge `app.asar` 和两份真实 `.tgz`，隔离临时 profile。空宿主 → 仅装歌词并等待服务 → 装播放器并导入 WAV 和 LRC → 实际播放 → 停歌词 → 卸播放器 → 同窗重装 → 再次播放并退出。停歌词时同一音频从 0.16 s 前进到 0.41 s。检查了 SQLite WAL、Blob URL、AudioContext、caption scope、客户端资源路由、Host 退出状态。测试静音并以替身承载系统托盘图标，保留真实 IPC 与原生菜单构建。 |

三仓共通过 396 项单元、集成和组件测试。独立 ESLint 10 验收检查 235 个 JS、TS 和 Svelte 文件，结果为 0 错误、5 警告。KEM 的 `pnpm lint` 由 Oxlint 和 Oxfmt 组成。Oxlint 通过，Oxfmt 报告 5 个文件在原有 HEAD 中已存在的格式差异，命令退出码为 1。文件为 `docs/cordis-refactor-proposal.md`、`src/client/themes/rem.css`、`tests/market-api.test.mjs`、`tests/market-catalog.test.mjs` 和 `tests/plugin-metadata.test.mjs`。

复验打包场景时在两个插件仓分别执行 `pnpm pack --pack-destination $env:TEMP`。在 KEM 仓执行 `pnpm package`，然后运行：

```powershell
node scripts/smoke-music-lifecycle.mjs "$env:TEMP/kem-local-player-1.1.0.tgz" "$env:TEMP/kem-local-player-lyrics-0.1.0.tgz"
```

首次打包验收发现主窗口回收时 Host 已提前停机。整改后的 Main 在窗口关闭后请求 Host 退出，并等待清理期间的 IPC 完成。最终复跑时 Renderer 和 Preload 无运行错误，Host 以状态码 0 退出。

### 主要修改文件和删除项

各仓保留了开始审查前已有的本地修改。下面列出与整改对应的文件组。

| 仓库   | 实现、契约和调用方                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 删除或替换                                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KEM    | `src/main.ts`、`preload.ts`、`renderer.ts`，`src/desktop/{boundary,contributions,shortcuts,tray,settings-file,proxy}.ts`，`src/host/{runtime,host,configuration,gateway,market-routes,request-body}.ts`，`src/client/{plugins,slots,surfaces,media-session,tray-projection,tray,setting-bindings,plugin-display,nav-rail}.ts`，设置与插件状态视图，`packages/client-api`、`src/sdk/desktop.ts`、共享协议，`docs/plugin-architecture.md`、`docs/plugin-market.md`。 | 独占媒体路由、手工管理的 slot 注册、`useDesktop(ctx)`、Renderer 直写插件设置的 IPC handler。                                                               |
| 播放器 | `host/index.ts`、`host/database/{connection,migrations,repository,transaction}.ts`、`host/library/{paths,scanner,service}.ts`，`src/{client,player-store,core/player-service,audio/engine}.ts`，`PlayerScope.svelte`、`PlayerMain.svelte`、`PlayerFooter.svelte`、`src/services/` 中的播放器、歌词、媒体、底栏和来源适配，`packages/plugin-api`、两个消费示例、SDK 归档、包清单、锁文件、`vite.host.config.ts`。                                                   | 模块级播放器实例、重复的快照类型 `src/shared/protocol.ts`、`better-sqlite3` 及其类型依赖、无运行时实现的公共 DSP、Settings、Metadata 和通用 RPC 草案类型。 |
| 歌词   | `src/{client,plugin,controller,desktop-caption,desktop-lyrics,settings}.ts`，`src/lyrics/{providers,lrc,embedded}.ts`，`LyricsPage.svelte`、`LyricsFooter.svelte`，`docs/local-lyrics.md`，SDK 归档、包清单和锁文件。                                                                                                                                                                                                                                              | `src/runtime.ts` 全局实例、`packages/plugin-api` 重复源码、`manifest.json` 的 `client.requires` 播放器 ID，以及业务代码对 Preload 全局桥的直接读取。       |

主要回归入口还有 KEM 的 `tests/{client-graph,plugin-platform,host-configuration,host-configuration-ipc,plugin-settings,desktop-boundary,media-session}.test.mjs`，播放器的 `tests/{client-lifecycle,host-bundle,library-scanner,library-repository,player-api,audio-engine}.test.mjs`，以及歌词的 `tests/{client-entry,integration,desktop-caption,desktop-lyrics,controller}.test.mjs`。

### 适用边界与评级

| 维度          | 结论       | 边界                                                                                                                                                                              |
| ------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KEM 通用性    | 通过       | 空宿主及独立 Tray 贡献可用。Main 仍提供固定的系统媒体传输菜单，消费通用媒体会话。                                                                                                 |
| Cordis 合规性 | 通过       | Host Loader 和每窗口 Fiber 管理进程内依赖与资源，模块修订协调器负责跨进程收敛。                                                                                                   |
| 播放器解耦    | 通过       | 歌词按服务绑定，可独立安装、等待、卸载和替换。SQLite 曲库和浏览器文件曲库是两个独立入口。                                                                                         |
| 可维护性      | 有条件通过 | SDK 有唯一源码和编译期消费检查。离线类型包发版仍须更新消费仓锁文件。                                                                                                              |
| 可扩展性      | 有条件通过 | 多个不同 ID 的桌面媒体会话已用真实 Fiber 同时注册和切换。完整 `player`、`lyrics` 服务在同一未隔离作用域中各有一个提供者。若多套独立播放器各自绑定歌词，需要明确作用域和选择契约。 |

安全结论适用于可信插件。Renderer 的 Bearer 授予整个窗口管理权限，Host 设置服务校验已声明的键和值。文档身份、Fiber 所有权和目录授权分别约束自己的调用路径。不同插件共享一个 Renderer 或 Node Host 时没有操作系统级隔离，也没有插件身份级 ACL。Windows 实测覆盖打包和生命周期，macOS、Linux、物理媒体键和原生托盘交互仍待平台验收。
