# REM2 → Cordis 彻底重构方案

> 状态：架构分析与方案设计，不包含代码修改。
>
> 源码依据：
>
> - Cordis 4.1.0 源码副本：`D:\projects\deepseek-harness\vendor\cordis`
> - Cordis Loader / Include / Group / HMR / Timer：`D:\projects\deepseek-harness\vendor`
> - DSH 宿主与桌面实现：`D:\projects\deepseek-harness\apps\desktop`、`apps\desktop-host`、`packages\boot`、`packages\client`
> - REM2 当前实现：`D:\projects\rem2\src`
>
> 结论先行：**应当推倒重来，而不是在现有 Kernel 上继续改造。**
>
> 但“推倒重来”指的是**运行时、内核、宿主组合模型和前端插件模型**，不是把 UI 组件、安装器、市场、Electron 壳的工程资产全部丢弃。旧仓库应作为迁移参考和资产来源，最终只保留可迁移的资产，不保留旧架构。
>
> **本版修订（基于 DSH 实际源码）：**
>
> 1. **删除插件能力权限模型。** DSH 没有 per-plugin capability/permission；它的权限是工具执行的沙箱模式 + 一次性审批 + 权限预设 + 非 owner Peer ACL。REM2 当前是插件宿主，不应实现 `CapabilityGuard`/`requires`/grant。
> 2. **删除 Worker 插件运行时。** DSH 产品形态不把插件树放进 Worker；Worker 只做 CPU/进程/PTC 任务。实验性 `webworker-runtime` 是“整棵 Harness 树跑在一个 Web Worker”的预览载体，不是单插件隔离。REM2 的 Worker 只作为 `ctx.jobs` 的实现细节。
> 3. **Host 统一用 Electron Node 模式启动，不打包独立 Node。** DSH 的实际实现就是 Electron Main 启动 Electron Node 模式的 Host 子进程，Host 复用 CLI profile runner；签名资源携带运行时，插件管理使用捆绑 pnpm。
> 4. **Svelte 5 客户端运行时单独设计。** DSH 的 React slot renderer 不能照搬；REM2 用 `@rem2/build-client` + `SVELTE_PLATFORM_MODULES` + `ctx.slots`/`ctx.ui` 解决 Svelte 编译产物、共享 runtime、CSS/asset、HMR 和 Fiber 卸载。

---

## 0. 最终结论

### 0.1 推荐方案

1. **删除 `rem2-kernel` 概念。Cordis 就是内核。**
   - 不再实现 Context、Fiber、Effect、Service Injection、Events、Registry、生命周期、作用域隔离、资源回收。
   - REM2 只保留一层很薄的“产品运行时”：插件元数据、插件数据目录、插件库存、应用启动、插件包管理、进程桥接。
2. **每个进程/文档一棵 Cordis 树。**
   - Host 进程一棵树，Renderer 一棵树。
   - **Worker 不是插件运行时，也不建 Cordis 树**；它只是 `ctx.jobs` / `ctx.subprocess` 背后的执行细节。
   - Context、Fiber、Service 对象不跨进程；跨进程只传协议定义过的纯数据。
3. **Electron Main 不运行 Cordis。**
   - Main 只负责窗口、原生菜单/托盘、原生对话框、自动更新、单实例、进程生命周期。
   - 业务与服务图运行在独立的 Host 进程。
   - Renderer 通过 loopback HTTP + 类型化 RPC 访问 Host；Main 与 Host 只通过 Node IPC 传递生命周期和原生能力。
4. **插件形态从“7 个生命周期钩子”改为 Cordis 的 `apply(ctx, config)` + `ctx.effect()`。**
   - 注册即副作用，副作用必须可逆。
   - 不再有 `onConfigure/onStart/onStop/onUnload/onDispose` 的物理阶段表。
   - 依赖通过 `inject` 声明，服务出现/消失自动驱动插件加载/卸载。
5. **扩展点模型从中央注册表改为 Service + Events + 作用域内注册表。**
   - 跨插件能力 = 服务。
   - 拦截/策略 = typed events，尤其是 `waterfall`。
   - 多贡献集合（工具、命令、UI 插槽、主题）= 一个注册表服务，`register()` 返回 disposer。
   - 不再有 `ui.panel` / `ui.route` / `ui.theme` / `scheduler.replace` / `resolver.replace` / `loader.replace` 扩展点。
6. **UI 从“宿主声明式数据 + IPC 白名单”改为“浏览器端 Cordis 插件树”。**
   - 每个客户端插件是真正的 Cordis 插件，可以注册 Svelte 组件、服务、事件、设置页、侧边栏插槽。
   - 宿主不再物化 panel/route 数据；ThemeRegistry 与扩展槽的双源问题消失。
7. **插件分发从“独立 `plugin.json` + 目录扫描 + 自研依赖图”改为“npm 包 + `package.json#rem2` + profile 组合”。**
   - Loader entry 是插件启停的唯一单位。
   - 依赖顺序由 `inject` 表达，不再需要运行期拓扑排序。
   - 安装/更新由插件管理器修改 profile 的包依赖与 patch 行。
8. **不实现插件能力权限模型。**
   - 删除 `CapabilityGuard`、`PermissionManager`、`TrustPolicy`、`manifest.requires`、`plugin.permission.grant`。
   - DSH 的权限不是“插件能力授权”，而是对**模型/工具执行**的沙箱与一次性审批；插件代码本身按 Host 权限运行。
   - REM2 当前是插件宿主，不执行模型工具，因此不需要这套执行权限；安装确认、摘要校验、构建脚本批准属于安装器 UX，不是运行时权限。
   - 服务冲突与单例约束由 Cordis 服务作用域/注册表结构解决，不需要“能力声明”。

### 0.2 为什么不是渐进改造

旧 Kernel 与 Cordis 不是“API 形状不同”，而是**运行时模型不同**：

| 维度 | REM2 旧 Kernel | Cordis |
| --- | --- | --- |
| 插件输入 | 普通对象 `PluginContext` | Context 代理，支持 `ctx.inject/plugin/effect/provide` |
| 生命周期 | 7 个显式钩子 + 状态机 + 回滚 | Fiber 状态 + `apply` + effect 自动回滚 |
| 服务 | 自研 Container + Token + Lifetime | Context 属性解析 + Service + isolate/intercept |
| 事件 | 自研 EventBus，含 request/respond | Cordis Events，5 种 dispatch 模式，无 RPC |
| 扩展点 | 中央 `ExtensionPointRegistry` | 服务、事件、注册表服务 |
| 依赖 | 运行期 manifest 依赖图 + 拓扑排序 | `inject` 按服务可用性驱动 |
| 资源回收 | onUnload/onDispose + 按 pluginId 强制回收 | fiber effect 逆序回收，依赖方先卸载 |
| Worker | 转发 7 个钩子的 RPC 代理 | DSH 不把插件树放进 Worker；Worker 只是 CPU/进程任务的实现细节 |
| UI | Host 物化 panel/route/theme 数据 | Renderer 自有 Cordis 树，插件直接注册 UI |

任何适配层都只能二选一：

- 要么把旧 `PluginContext` 包成 Cordis Context 的外观，但旧插件仍然无法使用 `inject/effect/plugin`，也无法被服务替换驱动；
- 要么同时维护“旧 Container/EventBus/ExtensionPoint”和“Cordis Context/Events/Service”两套机制。

这两条路都会把旧架构的抽象保留下来，使新架构永远无法获得 Cordis 的隔离、替换、重启和可逆副作用能力。因此应选**新仓库/新运行时**，旧代码只作为资产来源。

---

## 1. Cordis 与 DSH 的实际架构结论

### 1.1 Cordis 是进程内插件框架，不是分布式框架

这是整个方案最重要的判断。

Cordis 的核心对象全部是**进程内对象图**：

- `Context` 是对普通对象的 Proxy，属性读取会进入服务解析；
- `Fiber` 持有 `Context`、`disposables`、`committed` 服务实现、`inject` 映射；
- `Service` 实例通过 `ctx.reflect.provide()` 注册在某个 Context 的隔离作用域；
- `EventsService` 的监听器是进程内函数；
- `Loader` 的 Entry 树持有 `Fiber`、模块命名空间、父 Entry 引用。

源码位置：

- Context 构造与代理：[context.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/context.ts#L71-L84)
- `extend/isolate/intercept`：[context.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/context.ts#L99-L145)
- Fiber 状态、effect、依赖重算：[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L184-L339)、[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L424-L567)、[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L617-L646)
- 服务解析 Proxy handler：[reflect.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/reflect.ts#L141-L219)
- Service 注册与拦截配置合并：[service.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/service.ts#L42-L102)
- Registry 与 Fiber 创建：[registry.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/registry.ts#L300-L336)
- Events 五种模式：[events.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/events.ts#L130-L324)

因此本方案不会尝试“跨进程共享 Context”。跨进程时，每个进程各建一棵 Cordis 树，进程边界只保留**类型化服务/事件接缝**。

### 1.2 Cordis 机制采用决策

| 机制 | 直接采用 | 扩展 | 独立实现 | 说明 |
| --- | --- | --- | --- | --- |
| Context / extend / isolate / intercept | ✅ |  |  | 不包一层 REM2 Context；直接用 Cordis 语义 |
| Fiber / Effect / 自动回滚 | ✅ |  |  | 插件资源全部通过 effect 注册 |
| Service / inject / provide / resolveConfig | ✅ |  |  | 服务定义与声明合并是插件 SDK 的核心 |
| Registry / plugin 运行时 | ✅ |  |  | `ctx.plugin()` 用于嵌套插件 |
| Events 五种 dispatch | ✅ |  |  | 业务事件通过 declaration merging 建类型 |
| Logger / exporter | ✅ |  |  | 不再自研 LogService |
| Loader / EntryTree / EntryGroup | ✅ | 子类加入 REM2 元数据 |  | 继续使用 Entry 作为启停单位 |
| Include / Group / HMR / Timer / Schemastery / Cosmokit | ✅ |  |  | 直接 vendor |
| DSH app-boot 的 profile/patch 模型 | ✅（模式） |  |  | 实现 `@rem2/app-boot`，不依赖 DSH 包 |
| DSH 的浏览器 Cordis + client module system | ✅（模式） |  |  | 实现 `@rem2/client-web` / `@rem2/client-modules` |
| DSH 的类型化 RPC Gateway | ✅（模式） |  |  | 实现更轻的 descriptor gateway |
| DSH 的插件管理器 | ✅（模式） |  |  | 继续用 profile 包 + patch 行管理 |
| DSH 的 Worker 方案 |  |  | ✅ | 产品形态下 Worker 只做 CPU/native/PTC；实验性的 `webworker-runtime` 把**整棵** Harness 树放进一个 dedicated Web Worker 做浏览器预览，不是单插件隔离 |
| REM2 旧 Kernel 的 DI/生命周期/事件/扩展点 |  |  |  | 全部删除 |

### 1.3 DSH 的真实进程模型

DSH 的桌面应用不是“Electron Main 跑 Cordis”：

```text
Electron Main（壳）
  ├─ 窗口 / 菜单 / 托盘 / 原生对话框 / 更新 / 单实例
  └─ spawn Desktop Host（Electron Node 模式，ELECTRON_RUN_AS_NODE=1）
        ├─ runProfile(...) → 一棵 Cordis Host 树
        ├─ Web Server + 认证 + /api
        └─ 返回 ready(url) 给 Main
BrowserWindow → loadURL(host url)
  └─ Renderer 文档
        ├─ new Context() → 一棵独立的 Cordis Client 树
        ├─ Cordis Loader + 浏览器模块系统
        ├─ 客户端插件注册 UI
        └─ 通过 Host /api 访问服务
```

源码证据：

- Desktop Host 调用 `runProfile`，产出 `ctx`、Web Server 和认证 URL，然后向 Main 发送 `ready`：[desktop-host/index.ts](file:///D:/projects/deepseek-harness/apps/desktop-host/src/index.ts#L22-L143)
- Main 侧管理 Host 子进程、URL、Node IPC 生命周期与崩溃诊断：[host-process.ts](file:///D:/projects/deepseek-harness/apps/desktop/src/host-process.ts#L1-L120)
- Main 以 `contextIsolation: true`、`sandbox: true` 创建窗口并 `loadURL`：[main.ts](file:///D:/projects/deepseek-harness/apps/desktop/src/main.ts#L263-L307)、[main.ts](file:///D:/projects/deepseek-harness/apps/desktop/src/main.ts#L507-L515)
- Renderer 启动时 `new Context()`，装载 `Loader`，按 boot manifest 创建客户端插件条目，审计 required entry，再挂载 UI：[boot.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/boot.ts#L51-L101)、[boot-client.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/boot-client.ts#L57-L78)、[mount.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/mount.ts#L19-L23)
- Host 侧 `boot()` 也是 `new Context()` + `ctx.plugin(Loader)` + 根 Include + 启动审计：[app-boot/index.ts](file:///D:/projects/deepseek-harness/packages/boot/app-boot/src/index.ts#L1200-L1246)

DSH 的 Worker 情况，需要分两层看：

1. **产品形态：Worker 不是插件运行时。**
   - `plugin-market` 的 Worker 只解析索引 JSON：[worker.ts](file:///D:/projects/deepseek-harness/packages/boot/plugin-market/src/worker.ts#L1-L8)
   - `directory-picker-native` 的 Worker 只做原生对话框调用；
   - `app-boot` 的 Worker bootstrap 只安装模块解析表：[profile-resolution/worker-bootstrap.ts](file:///D:/projects/deepseek-harness/packages/boot/app-boot/src/profile-resolution/worker-bootstrap.ts)
   - PTC 的 `ProgramWorker` 在独立进程/Worker 中执行**模型程序**，不是插件树：[execution.ts](file:///D:/projects/deepseek-harness/packages/ptc-runtime/ptc-runtime-node/src/execution.ts#L86-L114)
   - 索引解析、Excel/PDF 预览、文件上传、typert 生成、Session 迁移校验等 Worker 都是 CPU 任务。
2. **实验性预览形态：整棵 Harness 树可以跑在一个 dedicated Web Worker 里。**
   - `@deepseek-ai/dsh-experimental-webworker-runtime` 在浏览器 Worker 中挂载 VFS、模块加载器、`dsh-app-boot` 和完整 profile 插件树，再通过 postMessage HTTP 隧道服务页面。
   - 这不是“每个插件一个 Worker”，也不是产品桌面架构；它只是浏览器预览/打包回归载体。
   - 参考：[webworker-runtime/README.zh.md](file:///D:/projects/deepseek-harness/packages/experimental/webworker-runtime/README.zh.md#L10-L40)

结论：

- **DSH 没有把 Cordis 插件树按插件拆进 Worker。**
- REM2 不应引入“Worker 插件运行时”。如果确实需要故障隔离，应隔离**整个 Host 进程**，或做类似 DSH 的“整棵应用跑在一个 Web Worker”的预览载体，而不是每个插件一棵 Worker Cordis 树。
- 普通 CPU/进程任务使用 `ctx.jobs` / `ctx.subprocess`，Worker 是这些服务的实现细节。

### 1.4 DSH 的 Profile / Loader 组合模型

DSH 的启动单位不是“扫描插件目录”，而是：

- **profile**：一个目录，保存组合包列表、用户 patch 文件、安装的树外插件；
- **bundle**：一个可安装包，携带 YAML patch 文件，向 profile 插入插件行；
- **patch 层**：bundle 层 → profile patch → home patch → 启动 overlay，按顺序叠加；
- **Loader Entry**：每一行配置就是一个 Entry，拥有独立 Context、config、fiber、生命周期；
- **依赖**：运行期靠 Cordis `inject`，安装期靠包依赖/版本兼容检查；
- **HMR**：监视模块和配置文件，调用 Entry 更新/重建 Fiber。

源码位置：

- Loader 的 Entry/EntryTree/EntryGroup：[loader/src/index.ts](file:///D:/projects/deepseek-harness/vendor/loader/src/index.ts#L77-L217)、[loader/src/config/entry.ts](file:///D:/projects/deepseek-harness/vendor/loader/src/config/entry.ts#L43-L238)、[loader/src/config/tree.ts](file:///D:/projects/deepseek-harness/vendor/loader/src/config/tree.ts#L44-L205)
- DSH 启动审计、profile、patch：[app-boot/README.zh.md](file:///D:/projects/deepseek-harness/packages/boot/app-boot/README.zh.md#L47-L73)、[app-boot/README.zh.md](file:///D:/projects/deepseek-harness/packages/boot/app-boot/README.zh.md#L95-L124)
- 插件管理器通过 patch 行启停与包操作：[plugin-manager/README.zh.md](file:///D:/projects/deepseek-harness/packages/boot/plugin-manager/README.zh.md#L29-L74)

这是 REM2 应当直接采用的产品级组合模型。

### 1.5 DSH 客户端模块系统

DSH 的浏览器端不是“每个插件一个 `<script>` 各自打包 Cordis”，而是：

- Host 扫描已启用的 Loader 条目，组合 `BootManifest`；
- 每个插件包通过 `dsh.client` 声明浏览器入口；
- Host 在 `/plugins` 下提供 bundle 与 assets；
- 浏览器侧有一个模块系统，维护共享平台模块表、懒加载 factory、资源 revision、HMR；
- 客户端插件是真正的 Cordis 插件，运行在页面自己的 Context 中；
- 启动后审计 required entries，失败必须显式报告。

源码与文档：

- Host 组合与提供：[client/modules/README.zh.md](file:///D:/projects/deepseek-harness/packages/client/modules/README.zh.md#L10-L60)
- 浏览器启动与审计：[boot.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/boot.ts#L51-L101)、[boot-client.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/boot-client.ts#L57-L134)
- UI 挂载通过依赖 Fiber：[mount.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/mount.ts#L19-L23)

这证明 Cordis 可以直接运行在浏览器中，并且“UI 也是插件”是可行的。

### 1.6 DSH 类型化 RPC

DSH 的 `api/` 组把 Host 能力拆成：

- `remotes`：声明 Client 可消费哪些能力；
- `gateway`：承载类型化一元调用、带 Client 上行的多路复用流、Host 事件转发；
- 各 controller 包：拥有具体业务服务，同时注册自己的 Remote 方法；
- `connection`：网络载体、认证、`/api` 路由；
- `typert`：共享类型定义 + 生成。

参考：[api/README.zh.md](file:///D:/projects/deepseek-harness/packages/api/README.zh.md#L10-L40)

REM2 不需要完整复制 Typert 的复杂度，但应采用同一原则：**协议描述是唯一真源，Client 代理和 Host 校验器由它生成，不手写 DTO 双份。**

---

## 2. REM2 现状逐模块审查

### 2.1 当前结构

当前 REM2 是：

```text
frontend (Svelte)
  → window.rem2（IPC 白名单）
host/ipc
  → Kernel 公共入口
kernel
  ← plugins（通过 rem2-kernel 公共出口）
```

硬约束：

- Kernel 零第三方依赖；
- frontend 不得 import kernel/host；
- plugin 只能 import `rem2-kernel` 公共出口；
- host 的 `electron/**` 才能 import Electron。

参考：[01-architecture-overview.md](file:///D:/projects/rem2/docs/01-architecture-overview.md#L17-L75)

这个结构在“自研小内核”前提下是自洽的，但与 Cordis 的模型冲突。下面逐目录判定。

### 2.2 Kernel 模块判定

| 当前模块 | 判定 | 目标替代 | 理由 |
| --- | --- | --- | --- |
| `kernel/index.ts` 公共出口 | 删除 | `@rem2/plugin` + `@rem2/protocol` | SDK 按环境拆分，不再导出一个大桶 |
| `kernel/kernel.ts` 编排 | 删除 | Cordis Registry + Loader + `@rem2/app-boot` | 启停、重载、卸载由 Fiber/Entry 负责 |
| `kernel/composition.ts` 装配 | 删除 | bundle patch + profile | 服务由插件自己提供，不再 `new` 一堆实现 |
| `kernel/define-plugin.ts` | 重写 | `definePlugin(meta, apply)` | Cordis Plugin 形态，不再返回 hooks |
| `kernel/state-machine.ts` | 删除 | Cordis FiberState | 不再维护第二套状态机 |
| `kernel/lifecycle/**` | 删除 | `ctx.effect()` + Fiber 状态 | 阶段表/回滚/超时由 effect 与 Fiber 处理 |
| `kernel/di/**` | 删除 | Context + Service + inject | 不再有 Container/Token/Lifetime |
| `kernel/dependency/**` | 删除 | 安装期包解析 + 运行期 inject | 运行期不需要拓扑排序；服务可用性驱动加载 |
| `kernel/discovery/**` | 删除 | Loader Entry + 包 manifest | 不再扫描目录/读 plugin.json |
| `kernel/loader/**` | 删除 | `@rem2/cordis-plugin-loader` | 动态 import、Entry、config 都由 Loader 处理 |
| `kernel/isolation/**` | 删除 | `@rem2/host-jobs` 的 Worker/子进程 provider | Worker 不是插件运行时；旧实现只转发钩子，且无法提供/消费服务 |
| `kernel/security/**` | 删除 | 无 | 不实现插件能力权限；服务冲突由服务作用域解决 |
| `kernel/observability/**` | 重写 | Cordis Logger + `@rem2/telemetry` + `@rem2/health` | 不再自研日志/指标/追踪服务 |
| `kernel/config/**` | 拆分 | Loader entry config + `ctx.settings` | 插件配置与用户设置是两类东西 |
| `kernel/events/**` | 删除 | Cordis Events + Gateway 事件投影 | 不再有 request/respond 总线 |
| `kernel/scheduler/**` | 删除/可选 | `ctx.jobs` 插件 | 调度不是内核必备能力 |
| `kernel/registry/**` | 替换 | `@rem2/plugin-inventory` | 只读投影 Loader/Fiber/包元数据 |
| `kernel/extensions/**` | 删除 | 服务 + 注册表服务 + 客户端 slots | 中央扩展点表不再需要 |
| `kernel/context/**` | 删除 | Cordis Context + `ctx.rem2` 元数据 | `PluginContext` 的所有能力由 Cordis 服务提供 |
| `kernel/topics.ts` | 删除 | typed events 目录 | 字符串主题不再集中维护 |
| `kernel/semver/**` | 删除/保留工具 | 包管理器 semver | 只需安装期版本检查 |
| `kernel/util/**` | 少量保留 | `cosmokit` / 新工具包 | disposable/timeout 等优先用 Cordis/cosmokit |

### 2.3 Host / Shared 模块判定

| 当前模块 | 判定 | 目标替代 | 理由 |
| --- | --- | --- | --- |
| `host/electron/main.ts` | 重写为 Shell | `apps/desktop` | Main 不再启动 Kernel，只启动 Host 进程与窗口 |
| `host/electron/preload.ts` | 保留/收窄 | `window.rem2Desktop` | 只暴露窗口/原生壳能力，不暴露业务 IPC |
| `host/electron/window.ts` | 迁移 | `apps/desktop/window.ts` | 仍是壳职责 |
| `host/electron/theme-registry.ts` | 删除 | 客户端 `ctx.theme` | 主题选择属于 UI 端，不属于 Host |
| `host/electron/app-settings-store.ts` | 迁移 | `@rem2/host-settings` 的 file provider | 是设置存储，不是 Electron 专有 |
| `host/electron/*settings-service.ts` | 迁移 | `@rem2/host-settings` + `native` 服务 | 设置域服务化 |
| `host/ipc/bridge.ts` | 删除 | `@rem2/host-gateway` | 类型化 RPC 取代方法白名单桥 |
| `host/ipc/method-handlers.ts` | 删除 | 各 Host 服务的公开方法 | 方法与服务定义同源，不再手工表 |
| `host/ipc/forward-map.ts` | 删除 | Gateway 事件投影 | 事件由服务描述声明，不再手工映射 |
| `host/ipc/validate.ts` | 删除/生成 | 协议生成的 validators | 线边界校验由描述生成 |
| `shared/ipc-contract.ts` | 删除 | `@rem2/protocol` | 不再维护第四份字符串表 |
| `host/plugins/local-plugin-manager.ts` | 重写服务 | `@rem2/host-plugin-manager` | 保留事务/校验/安装内部逻辑，但入口改为服务方法 |
| `host/plugins/*`（除 manager） | 迁移 | plugin-manager 内部模块 | zip、digest、provenance、journal 等与 Cordis 无关 |
| `host/registry/**` | 迁移 | `@rem2/host-plugin-market` | registry index/cache/parser 可继续使用 |
| `host/settings/**` | 迁移 | `@rem2/host-settings` | 文件存储/代理设置保留 |
| `host/cli/**` | 重写 | `apps/cli` + `@rem2/app-boot` | 旧 CLI 启动 Kernel，新 CLI 启动 profile |
| `host/console-log-sink.ts` | 删除 | Logger exporter 插件 | Cordis Logger 自带 exporter 机制 |

### 2.4 Frontend 模块判定

| 当前模块 | 判定 | 目标替代 | 理由 |
| --- | --- | --- | --- |
| `frontend/app/App.svelte` | 重写 | `@rem2/client-ui-layout` | 壳布局变成客户端插件 |
| `frontend/app/Shell.svelte` | 重写 | `@rem2/client-ui-layout` | 同上 |
| `frontend/app/PanelHost.svelte` | 删除 | `ctx.slots` 渲染 | 不再有声明式 panel 宿主 |
| `frontend/app/RouteHost.svelte` | 删除 | `ctx.routes` + 路由插件 | 路由由客户端服务管理 |
| `frontend/app/components/PanelShell.svelte` | 迁移为 UI primitive | `@rem2/client-ui-form` | 通用表单仍可作为基础组件 |
| `frontend/app/components/PluginManager.svelte` | 迁移为客户端插件 | `@rem2/client-plugin-manager` | UI 应通过 `ctx.remote.pluginManager` 调用服务 |
| `frontend/app/components/PluginMarketDetail.svelte` | 迁移 | 同上 | 市场 UI 是插件 |
| `frontend/app/components/SettingsView.svelte` | 迁移 | `@rem2/client-settings` | 设置页是插件 |
| `frontend/app/components/ThemeToggle.svelte` | 迁移 | `@rem2/client-theme` | 主题属于客户端服务 |
| `frontend/lib/stores/*` | 删除/重写 | 客户端服务 + `$state` 局部状态 | 不再通过全局 store 拉 IPC |
| `frontend/lib/ipc-client.ts` | 删除 | `@rem2/client-connection` | `ctx.remote` 取代 `ipc.request` |
| `frontend/lib/bridge-types.ts` | 删除 | `@rem2/protocol` 生成类型 | 单一协议真源 |
| `frontend/lib/dto-guards.ts` | 删除/生成 | 协议 validators | 手写 guard 是重复实现 |
| `frontend/lib/nav-link.ts` | 保留/迁移 | 路由插件内部 | 仍是导航逻辑 |
| `frontend/lib/theme/vars.ts` | 迁移 | `@rem2/client-theme` | CSS 变量应用由主题服务负责 |
| `frontend/lib/ui/**` | 保留 | `@rem2/client-ui` | 设计系统与 primitive 可复用 |
| `frontend/entry-client.ts` | 重写 | `apps/web` + `@rem2/client-web` | 新启动流程 |

### 2.5 旧代码中值得保留的资产

“推倒重来”不等于全部删除。以下与 Cordis 模型无关，应迁移：

1. **Svelte UI 组件与设计系统**：`frontend/lib/ui/**`、`theme/rem.css`、图标、布局样式。
2. **安装/更新事务代码**：
   - `host/plugins/zip-extract.ts`
   - `host/plugins/integrity.ts`
   - `host/plugins/remote-download.ts`
   - `host/plugins/release-source.ts`
   - `host/plugins/transaction-journal.ts`
   - `host/plugins/provenance-store.ts`
   - `host/plugins/safe-fs.ts`
3. **插件市场**：
   - `host/registry/client.ts`
   - `host/registry/cache.ts`
   - `host/registry/parser.ts`
   - `host/registry/compatibility.ts`
   - `REM2-plugins/scripts/generate-registry.mjs`
4. **Electron 壳**：
   - `host/electron/window.ts`
   - 单实例、更新、原生对话框、文件拖拽相关代码
5. **设置/代理**：
   - `host/settings/*`
   - `host/electron/app-settings-store.ts`
   - `host/electron/proxy-settings-service.ts`
   - `host/electron/session-fetch.ts`
6. **测试场景**：安装、更新、主题、插件管理 UI 的行为测试可以作为新架构的验收用例。
7. **插件包校验规则**：`manifest-validator.ts` 的规则可以迁移为 `@rem2/plugin-package` 的 schema。

### 2.6 旧架构中必须删除的“重复真源”

当前代码里已经出现了重复真源带来的实际问题：

- `ui.theme` 扩展槽与 `ThemeRegistry` 是两份主题数据；
- `method-handlers.ts` 必须写 `syncThemeFromExtension()` 在每次读取时把槽同步到 registry；
- 一旦忘了同步，`ui.theme.list` 永远为空，`ui.theme.set` 永远失败。

源码：[method-handlers.ts](file:///D:/projects/rem2/src/host/ipc/method-handlers.ts#L223-L298)

新架构中主题只有一个真源：客户端 `ctx.theme` 服务。Host 只负责持久化用户选择，不保存主题目录。

同类问题还有：

- `plugin.json` 与 `definePlugin` 内联 manifest 的漂移检测；
- `shared/ipc-contract.ts`、`kernel/topics.ts`、`forward-map.ts`、`method-handlers.ts` 四处字符串；
- `plugins` store 通过 IPC 拉取 DTO，再在前端做运行时 guard；
- `PluginContext` 与 `Container/EventBus/ExtensionPoint` 三套并行抽象。

这些都是“旧架构需要靠人工同步维持一致”的证据，说明继续在旧架构上叠加 Cordis 只会增加更多同步点。

### 2.7 为什么旧 Kernel 无法被“包一层 Cordis”救活

1. **插件拿不到 Cordis Context。**
   - 旧插件收到的 `PluginContext` 是普通对象；没有 `ctx.inject()`、`ctx.plugin()`、`ctx.effect()`、`ctx.provide()`。
   - 即便包一个 Proxy 把 `ctx.inject` 转发到外部 Cordis，旧插件也不会在 `onConfigure` 中注册 effect，无法获得自动回收。
2. **生命周期无法对齐。**
   - 旧 `onLoad → onConfigure → onStart` 是手工阶段；Cordis Fiber 在依赖变化时自动 `_unload → _reload`。
   - 把旧钩子映射到 `apply` 只能执行一次，无法处理服务消失/替换后的重载。
3. **双重服务注册。**
   - 旧 `services.register` 与 Cordis `ctx.provide` 必须同时维护；消费者可能从一个注册表看到服务，从另一个注册表解析不到。
4. **双重事件系统。**
   - 旧 `request/respond` 与 Cordis `emit/waterfall` 无法合并；插件会同时订阅两套。
5. **Worker 模型不兼容。**
   - 旧 Worker 代理转发 `onStart/onStop`，不支持 `inject`、服务提供、服务消费。DSH 本身也不做单插件 Worker 运行时；新架构应直接删除 Worker 插件模型，把 Worker 降为 `ctx.jobs` 的实现细节。
6. **UI 模型不兼容。**
   - 旧 UI 是 Host 物化 panel/route/theme 数据，客户端只是渲染器；Cordis 客户端插件需要自己的 Context 和服务。保留旧 UI 模型会让“UI 插件”永远只能填表单。
7. **测试与契约固化旧模型。**
   - `kernel-deps`、`plugin-contract`、`extension-points` 等契约测试都在断言旧架构；渐进迁移会让这些测试长期阻塞新代码。

---

## 3. 目标架构

### 3.1 设计原则

1. **Cordis 是唯一的插件运行时。**
   - 不实现第二套 Context、Fiber、Effect、Service、Events、Registry。
2. **一个进程/文档一棵树。**
   - 跨进程不共享对象图；只共享协议数据。
3. **服务是能力，事件是扩展点。**
   - 跨插件调用优先服务方法；拦截、策略、观察优先 typed events。
4. **注册即副作用，副作用必须可逆。**
   - 所有监听、服务、UI、窗口、Worker、文件监视都通过 `ctx.effect` / `ctx.on` / `ctx.provide`。
5. **产品核心最小化。**
   - 核心只包含插件元数据、启动、库存、包管理、进程桥。
   - 设置、文件、Shell、Jobs、市场、遥测都是插件。
6. **进程边界必须类型化。**
   - 不用字符串方法白名单 + 手写 DTO；用协议描述生成代理和校验器。
7. **不为了旧设计增加适配层。**
   - 旧 API 不保留；新 SDK 重新设计。

### 3.2 进程模型

```mermaid
flowchart TB
  subgraph Shell["Electron Main（壳进程）"]
    M1[窗口 / 菜单 / 托盘]
    M2[原生对话框 / 文件拖拽]
    M3[自动更新 / 单实例]
    M4[Host 子进程监管]
  end

  subgraph Host["Host 进程（Electron Node 模式）"]
    H0[Cordis Root Context]
    H1[Loader / Entry 树]
    H2[Host Services<br/>settings / storage / fs / shell / jobs]
    H3[Web Server + Connection]
    H4[Typed Gateway]
    H5[Plugin Manager / Market]
    H6[Client Modules 服务]
    H7[Jobs / Worker Pool<br/>执行细节，不是 Cordis 树]
  end

  subgraph Renderer["Renderer（浏览器文档）"]
    R0[Cordis Client Root Context]
    R1[Loader + Client Module System]
    R2[Client Services<br/>slots / theme / routes / commands]
    R3[Client Plugins<br/>Svelte UI]
    R4[Remote Service Proxies]
  end

  M4 -->|Node IPC: boot/ready/fatal/shutdown/native| H0
  M1 -->|BrowserWindow loadURL| R0
  H3 -->|HTTP / WS| R4
  H6 -->|boot manifest / bundles| R1
```

关键点：

- **Main 不是 Cordis 树**，只监管 Host 和原生能力。
- **Host 是唯一业务运行时**，包含 Host 插件、Web Server、Gateway。
- **Renderer 是独立 Cordis 树**，客户端插件通过 Gateway 访问 Host。
- **Worker 不是 Cordis 树**，只是 `ctx.jobs` / `ctx.subprocess` 的实现细节；不承载插件生命周期，也不参与服务注入。

### 3.3 分层与依赖方向

```text
vendor/cordis                          ← 框架层
  ↑
@rem2/protocol                         ← 纯类型 + 描述 + 生成器，无运行时依赖
  ↑
@rem2/plugin (host SDK)                ← 插件作者 API（host）
@rem2/plugin-client (client SDK)       ← 插件作者 API（client）
  ↑
@rem2/host-* / @rem2/client-*          ← 服务实现 / 产品功能包
  ↑
@rem2/bundle-*                         ← 组合层（patch + 依赖）
  ↑
apps/desktop | apps/desktop-host | apps/web | apps/cli
```

硬规则：

1. `vendor` 只依赖 npm 基础库，不依赖 REM2。
2. `@rem2/protocol` 不 import Host/Client/Electron/Node，只包含纯类型和 schema。
3. Host 包不得 import Electron；Electron API 只在 `apps/desktop`。
4. Client 包不得 import `node:*`；只能 import 浏览器 API 和 `@rem2/protocol`。
5. 插件只能 import `@rem2/plugin`、`@rem2/plugin-client`、`@rem2/protocol`，不得 import Host 内部包。
6. `apps/*` 只做进程入口和组合，不实现业务。
7. **没有“kernel”包**。

这些规则用 CI 静态检查：

- `verify-layering`（包依赖图 + import 禁止表）
- `verify-protocol`（所有跨边界服务/事件都有描述与 validator）
- `verify-plugin-package`（`package.json#rem2` schema）
- `verify-no-legacy`（禁止 import 旧 `rem2-kernel` / `src/kernel` 路径）

### 3.4 包清单与职责

| 层 | 包 | 职责 | 关键 ctx key |
| --- | --- | --- | --- |
| vendor | `@rem2/cordis` | Context/Fiber/Service/Events/Logger | — |
| vendor | `@rem2/cordis-plugin-loader` | Entry 树、动态 import、配置 | `ctx.loader` |
| vendor | `@rem2/cordis-plugin-include` | YAML include / `!!js` / patch | — |
| vendor | `@rem2/cordis-plugin-group` | 隔离组 | — |
| vendor | `@rem2/cordis-plugin-hmr` | 模块/配置热重载 | `ctx.hmr` |
| vendor | `@rem2/cordis-plugin-timer` | 可回收定时器 | — |
| vendor | `@rem2/cordis-plugin-logger-console` | 控制台 exporter | — |
| vendor | `@rem2/schemastery` / `@rem2/cosmokit` | 配置 schema / 工具 | — |
| protocol | `@rem2/protocol` | 服务描述、事件目录、wire 类型、生成 validator | — |
| protocol | `@rem2/protocol-generator` | 生成 client proxy / host validator / catalog | — |
| runtime | `@rem2/plugin` | `definePlugin`、`PluginMeta`、Host SDK 类型 | `ctx.rem2` |
| runtime | `@rem2/plugin-client` | `defineClientPlugin`、Client SDK 类型 | `ctx.slots` 等 |
| runtime | `@rem2/plugin-package` | `package.json#rem2` schema、兼容性检查 | — |
| runtime | `@rem2/app-boot` | profile 加载、patch 组合、Loader 挂载、启动审计 | `ctx.profile` |
| runtime | `@rem2/profile` | profile / bundle / patch 解析与持久化 | — |
| runtime | `@rem2/plugin-runtime` | 插件元数据、数据目录、插件作用域 | `ctx.rem2` |
| runtime | `@rem2/plugin-inventory` | 只读插件库存/状态/错误 | `ctx.plugins` |
| runtime | `@rem2/plugin-testing` | Context + fake services + 测试夹具 | — |
| build | `@rem2/build-client` | Svelte 编译、CJS factory、CSS/asset 构建、externals 校验 | — |
| host | `@rem2/host-webserver` | HTTP 服务器、命名路由、SPA fallback | `ctx.webServer` |
| host | `@rem2/host-connection` | Peer 认证、Cookie、Origin/Host 检查 | `ctx.connection` |
| host | `@rem2/host-gateway` | 类型化 RPC、流、事件转发 | `ctx.gateway` |
| host | `@rem2/host-client-modules` | 客户端 boot manifest、bundle/asset 路由 | `ctx.clientModules` |
| host | `@rem2/host-settings` | 分层设置、provider、变更事件 | `ctx.settings` |
| host | `@rem2/host-storage` | 插件/工作区命名空间存储 | `ctx.storage` |
| host | `@rem2/host-fs` | 文件系统能力 | `ctx.fs` |
| host | `@rem2/host-shell` | 子进程/命令执行 | `ctx.shell` |
| host | `@rem2/host-jobs` | 后台任务/取消/进度；Worker/子进程池是内部实现 | `ctx.jobs` |
| host | `@rem2/host-workspace` | 工作区实体与作用域 Context | `ctx.workspace` |
| host | `@rem2/host-native` | Main 原生能力代理 | `ctx.native` |
| host | `@rem2/host-telemetry` | 指标/追踪 exporter | `ctx.telemetry` |
| host | `@rem2/host-health` | 健康检查注册与聚合 | `ctx.health` |
| host | `@rem2/host-plugin-manager` | 安装/更新/卸载/启停、事务 | `ctx.pluginManager` |
| host | `@rem2/host-plugin-market` | registry index、市场投影、更新检查 | `ctx.market` |
| host | `@rem2/host-config-editor` | 插件配置 schema 读取/写入 | `ctx.configEditor` |
| client | `@rem2/client-web` | AppWebEntry、boot page、mount | — |
| client | `@rem2/client-modules` | 浏览器模块系统、共享模块、资源 | `ctx.modules` |
| client | `@rem2/client-connection` | 传输、Peer 会话、Remote 代理 | `ctx.remote` |
| client | `@rem2/client-slots` | 框架无关的 UI 插槽注册表 | `ctx.slots` |
| client | `@rem2/client-ui-svelte` | Svelte slot 渲染器 / 动态组件宿主 | `ctx.uiRenderer` |
| client | `@rem2/client-theme` | 主题目录、活跃主题、CSS 变量 | `ctx.theme` |
| client | `@rem2/client-routes` | 客户端路由 | `ctx.routes` |
| client | `@rem2/client-commands` | 客户端命令/快捷键 | `ctx.commands` |
| client | `@rem2/client-ui` | Svelte primitive / 设计系统 | — |
| client | `@rem2/client-ui-layout` | 壳布局/侧边栏/标题栏 | — |
| client | `@rem2/client-settings` | 设置页 | — |
| client | `@rem2/client-plugin-manager` | 插件管理页 | — |
| client | `@rem2/client-plugin-market` | 市场页 | — |
| bundle | `@rem2/bundle-base` | Host 基础服务组合 | — |
| bundle | `@rem2/bundle-web` | Host Web + Client Web 组合 | — |
| bundle | `@rem2/bundle-desktop` | Web + 原生/桌面能力 | — |
| bundle | `@rem2/bundle-headless` | 无 UI 的 Host 组合 | — |

### 3.5 插件生命周期

#### 3.5.1 Host 插件

一个 Host 插件就是 Cordis Plugin：

```ts
// @rem2/plugin
export interface PluginMeta {
  id: string
  version: string
  display: {
    name: string
    description?: string
    icon?: string
    tags?: string[]
  }
  entry: {
    host: string
    client?: string
  }
  engines?: { rem2: string }
}
```

```ts
export default definePlugin(
  {
    id: 'com.example.foo',
    version: '1.0.0',
    display: { name: 'Foo' },
    entry: { host: './lib/host.js' },
  },
  (ctx, config) => {
    ctx.logger.info('foo started')
    ctx.effect(() => {
      const handle = openSomething()
      return () => handle.close()
    }, 'foo: handle')
  },
)
```

Cordis Fiber 状态：

```text
PENDING  —— 等待 inject 的服务
LOADING  —— apply 正在执行
ACTIVE   —— 已加载并提供服务
FAILED   —— apply/config 抛错
UNLOADING—— disposer 正在执行
DISPOSED —— 已移除，不可重启
```

行为：

1. Loader 创建 Entry，Entry 创建 Fiber，Fiber 创建 Entry Context。
2. `apply(ctx, config)` 执行；所有 effect 注册到 Fiber。
3. `inject` 的服务全部存在 → ACTIVE；缺失 → PENDING。
4. 服务出现/消失 → Fiber 自动 `_refresh`，卸载或重载；依赖方先卸载，提供方后释放。
5. `fiber.dispose()` → effect 逆序执行 → 服务注销 → Entry 移除。
6. `entry.update({ config })` → 配置校验 → `fiber.update` → 重启或保留实例。
7. `entry.disabled = true` → Fiber 卸载；`disabled = false` → 重新加载。

源码依据：[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L184-L339)、[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L617-L646)、[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L712-L746)

#### 3.5.2 启停 / 更新 / 卸载

- **启用**：Loader Entry 从 disabled 变为 enabled → 创建 Fiber。
- **禁用**：Entry disabled → `fiber.dispose()`；Entry 保留在 profile patch 中，重启后仍禁用。
- **重载**：`entry.update({})` 或 HMR 触发；Fiber 重新执行 `apply`。
- **更新包**：
  1. 插件管理器安装新版本到 profile 包目录；
  2. 修改 profile 包依赖/patch 行；
  3. 若启用，Loader 重建 entry；失败则回滚包和 patch。
- **卸载**：移除 Entry → 等待 Fiber 卸载 → 删除包目录；数据目录默认保留，用户可选择删除。

不再有 `PluginState = Loaded/Initialized/Configured/Active/Degraded/...` 的 13 状态表；库存只投影：

```ts
type PluginRuntimeState =
  | 'installed'
  | 'disabled'
  | 'pending'
  | 'loading'
  | 'active'
  | 'failed'
  | 'unloading'
  | 'error'
```

其中 `pending` 携带缺失服务列表，`failed` 携带错误与 effect 诊断树。

#### 3.5.3 Client 插件

Client 插件与 Host 插件共享同一套 Cordis 语义，但运行在浏览器：

1. Host `client-modules` 从已启用 Loader Entry 组合 `BootManifest`。
2. 每个 manifest row 包含：插件 id、客户端入口、bundle URL、assets、revision、是否 immediate。
3. 页面启动：
   - `new Context()`；
   - `ctx.plugin(Loader)`；
   - `loader.internal = ClientModuleSystem`；
   - 为每个 row 创建 Entry；
   - `loader.await()`；
   - 审计 required entries；
   - `ctx.inject(['uiRenderer'], scope => scope.uiRenderer.mount(container))`。
4. 客户端插件 `apply(ctx, config)` 注册 slots/routes/theme/commands，并用 effect 挂载 Svelte 组件。
5. 禁用插件：Host 修改 Entry → client HMR 推送 manifest 变化 → 浏览器移除 Entry → Fiber 卸载 → 组件/样式/模块回收。

源码参考：[boot-client.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/boot-client.ts#L57-L134)、[boot.ts](file:///D:/projects/deepseek-harness/packages/client/web/src/boot.ts#L83-L116)

#### 3.5.4 Worker / 子进程不是插件运行时

这是对上一版方案的修正：**删除 Worker Context / Worker Bridge / `defineWorkerPlugin` / `rem2.runtime: 'worker'`。**

理由：

1. **DSH 产品架构不这么做。** DSH 的插件树只跑在 Host 进程（或实验性的整棵 Web Worker 预览载体）；Worker 只用于 CPU 任务、原生调用、PTC 模型程序、文件解析等。
2. **Worker 插件运行时会把架构复杂度翻倍。** 需要第二套 Context、第二套 Loader、服务描述、远程服务代理、事件投影、权限白名单、崩溃恢复；这些都不是 Cordis 自带能力，且会让插件作者在 Host/Worker 两套能力之间做选择。
3. **收益不成立。** 进程内 JS 插件无法被真正“权限隔离”；Worker 只能提供故障隔离。如果产品需要故障隔离，隔离**整个 Host 进程**（每个信任域/每个预览实例）比每个插件一个 Worker 更干净。
4. **普通任务不需要 Cordis。** CPU 密集任务用 `ctx.jobs`；外部进程用 `ctx.shell` / `ctx.subprocess`；它们返回 Promise/stream/取消信号，不暴露插件生命周期。

目标替代：

```ts
interface JobsService {
  run<T>(spec: JobSpec<T>): Promise<JobHandle<T>>
  // JobSpec: { kind: 'worker' | 'process'; entry?: URL; command?: string[]; signal?: AbortSignal }
}

interface JobHandle<T> {
  readonly result: Promise<T>
  readonly progress: AsyncIterable<Progress>
  cancel(): Promise<void>
}
```

- `ctx.jobs` 内部可以使用 Worker Pool / 子进程池；Worker 不是 Cordis 树。
- 如果未来要做浏览器预览（整棵应用跑在 Web Worker，如 DSH 的 `experimental-webworker-runtime`），那是一个**独立的预览载体**，不是核心插件模型。
- 因此目录、API、manifest、生命周期、验收标准中都不再出现“Worker 插件”。

### 3.6 服务注入与替换

#### 3.6.1 Service 定义

每个跨插件能力是一个 `Service` 子类 + Context 声明合并：

```ts
// @rem2/host-settings
export abstract class SettingsService extends Service<SettingsService> {
  static readonly provide = 'settings'

  abstract get<T>(key: string, fallback?: T): T
  abstract set<T>(key: string, value: T): Promise<void>
  abstract watch<T>(key: string, listener: (value: T) => void): Disposable
}

declare module '@rem2/cordis' {
  interface Context {
    settings: SettingsService
  }
}
```

提供者：

```ts
export class FileSettings extends SettingsService {
  constructor(ctx: Context, config: SettingsConfig) {
    super(ctx, 'settings')
    // 注册 provider、加载文件、注册 effect
  }
}

export const settingsPlugin = {
  name: 'settings',
  Config: SettingsConfigSchema,
  apply: (ctx, config) => {
    ctx.plugin(FileSettings, config)
  },
}
```

消费者：

```ts
export const fooPlugin = {
  name: 'foo',
  inject: ['settings'],
  apply: (ctx: Context) => {
    ctx.effect(() => ctx.settings.watch('foo.enabled', value => {
      ctx.logger.info('foo enabled: %s', value)
    }), 'foo: settings watch')
  },
}
```

#### 3.6.2 替换与隔离

- **替换一个能力提供者**：卸载旧 Provider Fiber，加载新 Provider。
  - Cordis 会自动让依赖该服务的 Fiber 卸载/重载。
  - 不再需要 `scheduler.replace` / `resolver.replace` / `loader.replace` 扩展点。
- **多个实现共存**：服务内部维护 `registerProvider()` 注册表，按请求选择。
  - 例如 `FsService.registerProvider('local', impl)` / `registerProvider('remote', impl)`。
  - 这不是 `isolate` 的用途；`isolate` 用于“某个作用域整体换一个实现”。
- **按作用域隔离**：
  ```ts
  const workspaceCtx = ctx
    .isolate('fs')
    .isolate('storage')
  await workspaceCtx.plugin(RemoteFsProvider, { root })
  ```
  在 `workspaceCtx` 下，`ctx.fs` 解析到该作用域的 provider；父 Context 不受影响。
- **按插件拦截配置**：
  ```ts
  ctx.intercept('logger', { level: 'debug' })
  ```
  Service 的 `resolveConfig` 会合并祖先 intercept 配置。

源码：[reflect.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/reflect.ts#L281-L354)、[service.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/service.ts#L86-L102)

#### 3.6.3 不再需要扩展点表

| 旧扩展点 | 新机制 |
| --- | --- |
| `log.sink` | Logger exporter 插件 |
| `metrics.sink` | `ctx.telemetry` exporter 插件 |
| `trace.exporter` | `ctx.telemetry` exporter 插件 |
| `config.provider` | `ctx.settings` 的 provider 注册 |
| `command.provide` | `ctx.commands.register()`（Host） |
| `health.check` | `ctx.health.register()` |
| `ui.theme` | 客户端 `ctx.theme.register()` |
| `ui.panel` | 客户端 `ctx.slots.register()`（真实组件） |
| `ui.route` | 客户端 `ctx.routes.register()` |
| `scheduler.replace` | 替换 `ctx.scheduler` 服务提供者 |
| `resolver.replace` | 无运行期依赖图；安装期由包管理器处理 |
| `loader.replace` | 替换 `ctx.loader` 服务提供者（极少见） |

### 3.7 事件

#### 3.7.1 类型化事件

使用 Cordis 的 declaration merging：

```ts
declare module '@rem2/cordis' {
  interface Events {
    /** 插件运行时状态变化。@mode emit */
    'plugin/state'(record: PluginRecord, previous: PluginRuntimeState): void

    /** 用户设置变化。@mode emit */
    'settings/changed'(key: string, value: unknown): void

    /** Peer 打开/关闭。@mode emit */
    'peer/open'(peer: PeerScope): void
    'peer/close'(peer: PeerScope): void

    /** 后台任务状态。@mode emit */
    'job/state'(id: string, state: JobState): void

    /** 拦截 Host 服务调用。@mode waterfall */
    'rpc/pre-call'(call: RpcCall, next: () => Promise<unknown>): Promise<unknown>

    /** 拦截文件系统访问。@mode waterfall */
    'fs/pre-read'(path: string, next: () => Promise<Uint8Array>): Promise<Uint8Array>
  }
}
```

#### 3.7.2 Dispatch 模式选择

| 需求 | 模式 |
| --- | --- |
| 广播事实 | `emit` |
| 拦截/策略/改写 | `waterfall` |
| 多个监听器并行且等待 | `parallel` |
| 顺序执行，遇到 bail 停止 | `serial` |
| 同步决策，遇到 bail 停止 | `bail` |

规则：

- `waterfall` 监听器必须调用 `next()` 才能委托；不调用即短路。
- 事件名使用领域前缀：`plugin/`、`settings/`、`peer/`、`job/`、`fs/`、`rpc/`。
- 内部事件与公开事件分开：
  - `internal/*` 只给 Cordis 核心/基础设施；
  - `@rem2/protocol` 的公开事件可以跨进程投影；
  - 包内部事件不跨进程。

#### 3.7.3 跨进程事件

不要转发整个事件总线。Gateway 只投影**服务描述中声明的事件**：

```ts
export const settingsDefinition = defineRemoteService({
  name: 'settings',
  methods: {
    get: { args: ..., result: ... },
    set: { args: ..., result: ... },
  },
  events: ['settings/changed'] as const,
})
```

- Host `gateway.expose(settingsDefinition, settingsService)` 自动订阅该服务声明的事件，并推送给对应 Peer。
- Client `ctx.remote.use(settingsDefinition)` 在客户端 Context 上重新 `emit('settings/changed')`。
- 客户端代码仍然使用普通 `ctx.on`，不感知传输层。
- 只允许白名单事件；没有 `bus.on('*')` 转发。

### 3.8 资源清理

Cordis 的 effect 是唯一的资源清理机制。

规则：

1. **每一个注册都必须返回 disposer。**
   - `ctx.effect(() => register(...))`
   - `ctx.on(...)` 自带 disposer
   - `ctx.provide(...)` 自带 disposer
   - 注册表服务的 `register()` 返回 disposer
2. **异步清理必须返回 Promise。**
   - `ctx.effect` 支持 `AsyncDisposable`；Fiber 卸载会等待。
3. **逆序清理。**
   - 同一个 effect 内按注册逆序；Fiber 内 effect 逆序。
4. **依赖方先卸载。**
   - Cordis 的 provider 会持有实现，直到所有 dependent Fiber 完成卸载；这比旧 Kernel 的 `onUnload` 强。
5. **跨进程资源由拥有者清理。**
   - `ctx.jobs` 拥有 Worker/子进程：Job 结束时取消并等待退出。
   - Peer 拥有 RPC 订阅：Peer close → 取消所有 stream/subscription。
   - Renderer 拥有 UI：Fiber dispose → unmount + 移除样式/模块。
6. **禁止裸 `process.on` / `setInterval` / `fs.watch`。**
   - 使用 `ctx.effect` 或 `ctx.timer` 插件。
7. **插件管理器事务不是 effect。**
   - 安装/更新是命令式操作，需要显式 `try/finally` + 事务日志；但管理器自身注册的队列、锁、文件监听用 effect。

源码：[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L424-L567)、[fiber.ts](file:///D:/projects/deepseek-harness/vendor/cordis/src/fiber.ts#L712-L746)

### 3.9 作用域

| 作用域 | 创建者 | 生命周期 | 隔离方式 | 用途 |
| --- | --- | --- | --- | --- |
| Root App | `new Context()` | 进程/文档 | 全局 | Host/Renderer 根 |
| Profile | `@rem2/app-boot` | Host 进程 | `ctx.extend({ profile })` | 一个 profile 的插件树 |
| Entry | Loader | Entry 启停 | `loader.ctx.extend(...)` | 一个插件配置行 |
| Child Plugin | `ctx.plugin()` | 父 Fiber | 子 Context | 插件内部拆分 |
| Workspace | `ctx.workspace.open()` | 工作区关闭 | `ctx.isolate('fs').isolate('storage')` | 每工作区独立的文件/存储 |
| Session | `ctx.sessions.create()` | Session 结束 | `ctx.isolate(...)` + 子插件 | 每会话独立的服务/任务 |
| Peer | `ctx.peers.open()` | 页面/连接关闭 | `ctx.extend({ peer })` | 每个窗口的订阅/状态 |
| Job | `ctx.jobs.run()` | Job 完成/取消 | 独立 Worker/子进程 | CPU/进程任务，不是 Cordis 树 |
| Plugin Data | `ctx.rem2.dataDir` | 插件数据保留 | 目录隔离 | 每插件可写目录 |

规则：

- `isolate` 只影响服务解析，不复制整个对象图；适合“同一服务在子作用域换实现”。
- `intercept` 只影响服务配置合并；适合“子作用域覆盖服务配置”。
- 跨作用域不要共享可变对象；通过服务方法传递不可变数据。
- 每个 Peer 的订阅必须挂在 Peer Context 的 effect 上；Peer 关闭自动取消。

### 3.10 权限：DSH 到底做了什么

先给结论：**DSH 有权限机制，但没有“插件能力权限”。**

DSH 的权限全部作用在**执行动作**上，而不是插件代码上：

| DSH 机制 | 作用对象 | 实现 | 是不是插件权限 |
| --- | --- | --- | --- |
| `ctx.sandbox` | 受限子进程的文件效果 | 每次调用携带 `read-only` / `workspace-write` / `danger-full-access`；Linux bwrap/Landlock、macOS Seatbelt、Windows ACL 后端；无法强制执行则 fail-closed | 否 |
| `ctx.approval` | 敏感工具操作 | 每会话 `ask` / `never`；`approval/request` waterfall；`allowed-once` 一次性授权；无应答者/异常一律 `unavailable` 拒绝 | 否 |
| `ctx.permissionPresets` | UI 权限选择器 | 把沙箱模式 + 审批策略捆绑成预设 | 否 |
| `ctx.remoteAccess` | 非 owner Peer 的 Remote 调用/事件 | 按 principal、资源、action 的 role/binding 判定 | 否（Peer ACL） |
| 插件安装/更新 | npm 包与 profile | 用户主动安装、构建脚本单独批准、版本豁免、摘要校验 | 否（安装器 UX） |
| 插件运行时 | 已安装插件代码 | **无 capability 检查**；插件以 Host 进程权限运行 | 否 |

源码与文档：

- 沙箱模式、逐调用策略、fail-closed：[sandbox.zh.md](file:///D:/projects/deepseek-harness/docs/subsystems/sandbox.zh.md#L9-L43)
- 审批策略、waterfall、`allowed-once`、审计：[approval.zh.md](file:///D:/projects/deepseek-harness/docs/subsystems/approval.zh.md#L9-L49)
- 权限预设绑定沙箱与审批：[permission-presets.zh.md](file:///D:/projects/deepseek-harness/docs/subsystems/permission-presets.zh.md#L9-L55)
- 非 owner Peer 的 Remote ACL：[remote-access/README.zh.md](file:///D:/projects/deepseek-harness/packages/api/remote-access/README.zh.md#L10-L42)
- 插件管理器的构建脚本批准/版本豁免：[plugin-manager/README.zh.md](file:///D:/projects/deepseek-harness/packages/boot/plugin-manager/README.zh.md#L68-L83)

所以对 REM2 的决策是：

1. **删除整个插件能力权限模型。**
   - 删除 `CapabilityGuard`、`PermissionManager`、`TrustPolicy`、`manifest.requires`、`plugin.permission.grant`、`plugin-grants.json`。
   - 删除 `ui.theme` / `ui.panel` / `ui.route` / `kernel.internals` 等“能力”门槛。
   - 删除 `@rem2/host-policy`，不设 `ctx.policy`。
2. **旧 `requires` 的真实作用由结构替代。**
   - 单例能力（主题目录、路由表、命令表）由注册表服务的 id 冲突检测解决。
   - 内核内部替换（scheduler/resolver/loader）由 Cordis 服务提供者替换 + 作用域隔离解决，不再需要 capability。
   - 不允许两个 provider 在同一作用域注册同一服务；Cordis 的 `provide()` 会直接拒绝。
3. **安装器保留“安全 UX”，但不是运行时权限。**
   - 安装前展示包元数据、来源、版本、摘要。
   - 下载后校验 SHA-256；失败拒绝安装。
   - npm 包如果带 install/postinstall 脚本，单独批准（沿用 DSH 的 build approval 思路）。
   - 卸载/更新事务、回滚、provenance 保留。
   - 这些属于 `@rem2/host-plugin-manager`，不是核心，也不是“插件权限”。
4. **如果未来 REM2 真的执行模型工具/命令，再按 DSH 的方式加执行策略。**
   - 新增 `@rem2/host-sandbox`、`@rem2/host-approval`、`@rem2/host-permission-presets` 作为**可选插件**。
   - 它们约束的是工具/子进程调用，不是插件加载。
   - 当前 REM2 是插件宿主，没有模型工具循环，所以不实现。
5. **如果未来有非 owner 远程客户端，再加 Peer ACL。**
   - owner 永远全权限；非 owner 的 Remote 方法/资源由 `remoteAccess` 风格插件判定。
   - 这不是插件权限，是连接级别的访问控制，可后置。

因此，最终方案里**不出现权限检查、权限授予页、capability 声明**。插件安装是“用户主动安装可信代码”，不是“给插件逐项授权”。

### 3.11 跨进程通信

#### 3.11.1 协议描述

所有跨边界服务/事件都必须有描述：

```ts
export interface RemoteMethod {
  args: StandardSchemaV1
  result: StandardSchemaV1
}

export interface RemoteServiceDefinition {
  name: string
  version: string
  methods: Record<string, RemoteMethod>
  events?: readonly string[]
}
```

- 描述由 `@rem2/protocol` 的 IDL/TS 生成器产出。
- Host 侧生成 JSON Schema validator；Client 侧生成类型化 proxy。
- 不在 Host/Client 各写一份 DTO。

#### 3.11.2 Host ↔ Renderer

- 传输：
  - unary：HTTP `POST /api/<service>/<method>`
  - stream/event：WebSocket `/api/stream`（多路复用，带 request id）
- 认证：
  - Host 启动生成一次性 `launchToken`；
  - BrowserWindow 首次加载 URL 携带 token；
  - Host 校验 Origin/Host，写入 HttpOnly SameSite cookie；
  - 只绑定 `127.0.0.1`，端口 0 由 OS 分配。
- 会话：
  - 每个页面连接创建 `PeerScope`；
  - `PeerScope` 拥有该页面的订阅、stream、临时资源；
  - 断线/刷新 → dispose PeerScope。
- 错误：
  - 协议错误返回结构化错误码；
  - 业务错误由服务返回 typed error。

#### 3.11.3 Host ↔ Worker / 子进程（执行细节，不是服务接缝）

Worker 不是 Cordis 宿主，因此这里没有“服务描述/代理服务”：

- `ctx.jobs` 提供 `run(spec)`：
  - `kind: 'worker'`：Host 内部 Worker Pool 执行一个函数模块；
  - `kind: 'process'`：`ctx.shell` / `ctx.subprocess` 执行命令。
- 入参/返回值只允许结构化可克隆数据或 JSON；不传函数、Context、Service。
- 取消：`AbortSignal` 映射为 `cancel` 消息 / 进程信号；Job 结束时等待 Worker 退出或进程终止。
- 事件/进度：Job 产出 `AsyncIterable<Progress>`，由 `ctx.jobs` 转成 typed event；不跨进程转发 Cordis 事件。
- 失败：Worker/进程崩溃只让这个 Job 失败，不影响 Host 插件树；调用方自行重试或报错。
- 如果未来做“整棵应用跑在 Web Worker”的预览载体，它运行完整的 `@rem2/app-boot`，仍然不是单插件 Worker 运行时。

#### 3.11.4 Host ↔ Electron Main

- 传输：Node IPC `process.send` / `message`。
- 用途：
  - 启动：`starting`、`ready(url)`、`fatal`；
  - 关闭：`shutdown`、`shutdown-complete`；
  - 原生能力：`native/request` → Main → `native/response`；
  - 更新/退出检查：`update-tasks`、`quit-inspection`。
- 不用于业务 API。
- Main 侧所有消息都要运行时校验（Node IPC 是进程边界），不能信任 Host 发来的任意对象。

#### 3.11.5 规则

1. Context/Fiber/Service 不跨边界。
2. 只传协议定义过的纯数据。
3. 每个进程一个根 Context，没有全局单例。
4. 服务身份是逻辑的：Host `settings` 与 Client `settings` 是两个服务；Client 的 `settings` 是 Host 服务的代理。
5. 服务拥有者负责清理；代理服务随订阅者/Peer 清理，Job 随 `ctx.jobs` 清理。
6. 事件只在声明范围内投影，不转发总线。

### 3.12 Electron Main 集成

#### 3.12.1 Main 的职责

- 单实例锁；
- 创建 BrowserWindow；
- 菜单、托盘、快捷键；
- 原生对话框（打开目录、确认安装、提示错误）；
- 文件拖拽；
- 窗口控制/标题栏 overlay；
- 自动更新；
- 启动/监管/重启 Host 子进程；
- 接收 Host 的 `ready`、`fatal`、`shutdown-complete`；
- 关闭时先请求 Host graceful shutdown，超时再 kill。

#### 3.12.2 Main 不做什么

- 不 `new Context()`；
- 不加载插件；
- 不提供业务服务；
- 不维护插件状态；
- 不实现主题目录、面板、路由；
- 不把 Electron 对象暴露给插件。

#### 3.12.3 Host 进程启动

```text
Electron Main
  → spawn(hostExecutable, [profileDir, runtimeDir, ...])
  → Host 进程：
      new Context()
      ctx.plugin(LoggerConsole)
      await boot(profileDir)   // Loader + bundle patches + entries
      await ctx.plugin(hostWebBundle)
      ctx.gateway / ctx.webServer / ctx.clientModules 就绪
      send({ type: 'ready', url, token })
  → Main loadURL(url)
```

- 开发与生产统一使用 **Electron Node 模式**：`ELECTRON_RUN_AS_NODE=1`，用同一个 Electron 可执行文件启动 Host。
- 不打包独立 Node 运行时。Host 子进程由 `apps/desktop` 用 Electron 可执行文件 + `ELECTRON_RUN_AS_NODE` 启动，与 DSH 的实际实现一致。
- Host 入口是打包后的 `apps/desktop-host/lib/index.js`；启动参数包含 runtimeDir、profileDir、primaryRuntime、捆绑的 pnpm 与 Node bin。
- 运行时与 Host 依赖树放入签名资源（如 `resources/app.asar/dsh` / `resources/runtime/`）；插件安装/更新使用捆绑的 pnpm，不依赖用户机器上的 Node/pnpm。
- Host 崩溃：Main 显示诊断、保留窗口、提供重启；重启后 reload 页面。

#### 3.12.4 Preload

只暴露 `window.rem2Desktop`：

```ts
interface Rem2Desktop {
  window: {
    minimize(): void
    maximize(): void
    close(): void
    setTitleBarColors(colors: TitleBarColors): void
  }
  files: {
    startDrag(paths: string[]): void
  }
  platform: {
    os: 'win32' | 'darwin' | 'linux'
  }
}
```

- 不暴露 `ipcRenderer`、不暴露任意 channel、不暴露文件系统。
- 业务调用全部走 `ctx.remote`。

### 3.13 Renderer 集成

#### 3.13.1 Client Cordis 树

```ts
const ctx = new Context()
await ctx.plugin(Loader)
const loader = ctx.loader
loader.internal = modules
for (const row of manifest.plugins) {
  loader.create({ id: row.id, name: row.name })
}
await loader.await()
await assertEntriesActive(ctx, modules)
await mountClient(ctx, container)
```

- 客户端插件是 Cordis Plugin；
- 客户端服务通过 declaration merging 暴露；
- 客户端插件可以 `inject` Host 代理服务；
- UI 挂载通过 `ctx.effect`，替换 `uiRenderer` 会自动重挂载。

#### 3.13.2 客户端模块系统

- Host 侧：
  - 扫描启用的 Loader Entry；
  - 读取包的 `rem2.entry.client`；
  - 生成 `BootManifest`；
  - 通过 `/plugins/<id>/client.js` 和 `/plugins/<id>/assets/*` 提供 bundle/assets；
  - 维护 `release`（Host 版本 + commit），页面只接受同 release 的模块。
- Browser 侧：
  - 固定共享平台模块表（`@rem2/cordis`、`svelte`、`@rem2/client-ui` 等）；
  - 动态 bundle 的 external 必须在该表或 manifest 中声明；
  - 懒加载 factory；
  - 卸载时移除未使用的模块与样式；
  - HMR 通过 revision 替换 bundle。

#### 3.13.3 UI 服务

客户端插件使用：

```ts
ctx.slots.register('sidebar.footer', {
  id: 'foo.status',
  order: 10,
  component: FooStatus,
})
```

- `ctx.slots`：命名插槽，注册 Svelte 组件；返回 disposer。
- `ctx.theme`：主题目录 + 活跃主题；注册 token set；返回 disposer。
- `ctx.routes`：路由注册；返回 disposer。
- `ctx.commands`：命令注册；返回 disposer。
- `ctx.remote`：Host 服务代理。

不再有：

- Host `ui.panel` 数据 + `panel.command` + `ui.event`；
- Host `ui.route` 数据；
- Host `ui.theme` 扩展槽 + `ThemeRegistry`；
- 前端 `panels.svelte.ts` / `routes.svelte.ts` 全局 store 拉 IPC。

#### 3.13.4 插件管理 UI

`PluginManager.svelte` 迁移为 `@rem2/client-plugin-manager` 插件：

- 注册一个设置页/侧边栏页面；
- 通过 `ctx.remote.pluginManager.list()`、`install()`、`enable()` 等调用 Host；
- 通过 `ctx.remote.pluginMarket` 拉取市场；
- 通过 `ctx.events.on('plugin/state')` 更新 UI；
- 安装确认走 Host `ctx.native.dialogs.confirm`，Main 执行原生对话框。

#### 3.13.5 Svelte 5 客户端运行时

这是 REM2 与 DSH 最大的实现差异：DSH 的 Client Runtime 是 React，REM2 是 Svelte 5。不能照搬 React 的 `ui-renderer`，但可以照搬它的**模块系统、共享模块表、slot 生命周期和 CSS/asset 归属模型**。

DSH 的实际做法（作为对照）：

- React、`react/jsx-runtime`、`react-dom`、`react-dom/client` 放在 `PLATFORM_MODULES` 共享表里。
- 插件 client bundle 是 CJS closure factory：`window.__ModuleLoader__.load({ id, factory: (require) => ... })`。
- 未在 module table 中的依赖 inline 到插件 bundle；共享模块保持 external。
- CSS modules / global CSS 在 factory 执行时注入带 `data-plugin` 的 `<style>`，由模块系统登记并在插件卸载后移除。
- 图片等资源通过 `require.asset` 解析为 `/plugins/<pkg>/assets/<revisioned-path>`。
- HMR 使旧模块记录失效，Loader 重新执行 entry；CSS 在 Fiber effect 清理后移除。
- UI renderer 用 React `createRoot`/`hydrateRoot`，slot registry 负责组件组合，root 卸载在 effect disposer 中。

REM2 的 Svelte 5 等价设计如下。

##### 1. 编译产物如何加载

- 新增 `@rem2/build-client`（Rolldown/tsdown preset），负责：
  - `.svelte` 编译：`compile(source, { generate: 'client', css: 'external', filename, dev })`；
  - 收集组件 CSS 与全局 CSS；
  - 把静态资源编译成 `require.asset(...)`；
  - 输出 CJS closure factory：
    ```js
    window.__REM2_LOADER__.load({
      id: '@acme/rem2-plugin-foo',
      factory: (require) => {
        const { mount, unmount } = require('svelte')
        const $ = require('svelte/internal/client')
        // 编译后的组件代码
        return module.exports
      },
    })
    ```
  - Svelte 编译输出里的 `import * as $ from 'svelte/internal/client'` 在 CJS 输出中变成 `require('svelte/internal/client')`，由 module table 回答。
- 不使用 SvelteKit，也不在插件 bundle 里启用 `@sveltejs/vite-plugin-svelte` 的 HMR 包装；插件 HMR 是 **Cordis entry 级重载**，不是 Svelte 组件级 fast refresh。
- 组件模块仍然是惰性的：client entry 只在 Loader 需要该 entry 时 materialize；factory 执行时只注册组件函数和 CSS，不立即 mount。

##### 2. 多个插件如何共享同一份 Svelte Runtime

- `PLATFORM_MODULES` 增加一组精确的 Svelte 共享项：
  ```ts
  export const SVELTE_PLATFORM_MODULES = [
    'svelte',
    'svelte/internal/client',
    'svelte/internal/disclose-version',
    'svelte/internal/flags/legacy',
    'svelte/internal/flags/async',
    'svelte/internal/flags/tracing',
    'svelte/store',
    'svelte/reactivity',
    'svelte/motion',
    'svelte/transition',
    'svelte/easing',
    'svelte/animate',
    'svelte/events',
    'svelte/attachments',
    'svelte/legacy',
  ] as const
  ```
- Shell 只 import 一次这些模块，把真实的模块命名空间放入 module table 的 seed：
  ```ts
  import * as svelte from 'svelte'
  import * as svelteInternal from 'svelte/internal/client'
  import * as svelteStore from 'svelte/store'
  // ...
  const seed = new Map([
    ['svelte', svelte],
    ['svelte/internal/client', svelteInternal],
    ['svelte/store', svelteStore],
    // ...
  ])
  ```
- **`svelte` 和 `svelte/internal/client` 必须来自同一棵 shell 模块图。** 它们共享 `component_context`、effect 调度器、`mounted_components` WeakMap 等模块级状态；两个副本会让 `mount()` 与组件函数编译时使用的 `$.push` 分属不同运行时，导致 context/effect 断裂。
- 插件 bundle 必须把所有 `svelte` 和 `svelte/*` 导入保持 external。构建 purity gate 扫描 bundle：
  - 如果发现内联的 Svelte runtime 代码（例如 `component_context`、`append_styles` 实现）→ 构建失败；
  - 如果发现 module table 未提供的 `svelte/*` 精确 specifier → 构建失败并列出可用项。

##### 3. `svelte/internal/client` 等内部模块如何解析

- Module table 使用**精确 specifier 匹配**，不做前缀解析。Svelte 编译器实际产生的直接导入可能是：
  - `svelte/internal/client`
  - `svelte/internal/disclose-version`
  - `svelte/internal/flags/legacy`（组件使用 legacy 语法时）
  - `svelte/internal/flags/async`（启用 async runes 时）
  - 其他公共入口（`svelte`、`svelte/store` 等）
- `svelte/internal/disclose-version` 只负责版本提示，建议 seed 成一个冻结空命名空间，避免每个插件重复触发版本披露。
- **flags 状态必须共享，但 flags 入口要懒执行**：
  - `legacy_mode_flag` / `async_mode_flag` / `tracing_mode_flag` 的真实状态在 `svelte/internal/flags/index.js`；该模块已经随 `svelte/internal/client` 进入 shell 模块图。
  - `svelte/internal/flags/legacy`、`async`、`tracing` 只是调用 `enable_*_mode_flag()` 的副作用入口。module table 应把它们做成**懒 seed**：首次 `require` 时调用对应的 enable 函数并返回空命名空间。
  - 不能在 shell 启动时 eager import 这些入口（会把 legacy/async 模式全局打开），也不能 seed 成纯空模块（legacy 组件会静默失效），更不能 inline 第二份 `flags/index.js`。
- 真正需要共享的状态都在 `svelte/internal/client` 与 `svelte/internal/flags/index.js`。
- 构建时生成一份 `svelte-externals.json`（从 host 的 Svelte 版本与编译输出扫描得到），插件构建只允许这些 exact specifier。运行时 `require` 未命中时报错：
  ```text
  client-modules: cannot resolve "svelte/internal/foo" from plugin "@acme/foo";
  add it to SVELTE_PLATFORM_MODULES or keep the import external to a listed entry.
  ```
- 禁止插件直接 import `svelte/compiler`、`svelte/internal/server`。

##### 4. CSS 和静态资源如何随插件加载、卸载

CSS 方案与 DSH 不同，原因是 Svelte 的 `css: 'injected'` 会在**组件 mount 时**调用 `append_styles()`，把一个无 `data-plugin` 的 `<style>` 插入 `<head>`，且组件卸载时不会移除。这不适合插件生命周期。

因此：

- 插件 `.svelte` 一律 `css: 'external'`。
- `@rem2/build-client` 把该插件所有组件 CSS 与全局 CSS 聚合成一个 `client.css`（按 import 顺序拼接）；组件 scoped class hash 由编译器生成，聚合后仍然匹配。
- 构建把 CSS 文本编译成一个虚拟模块，在 factory 执行时注入：
  ```js
  const tagId = '<plugin-id>/client.css'
  if (!document.querySelector(`style[data-plugin-css="${tagId}"]`)) {
    const tag = document.createElement('style')
    tag.dataset.plugin = '<plugin-id>'
    tag.dataset.pluginCss = tagId
    tag.textContent = css
    document.head.appendChild(tag)
  }
  ```
- 模块系统在 `ClientModuleRecord.styles` 中登记 tagId；插件卸载时，在 Fiber effect 清理完成后按 `data-plugin` 移除。
- CSS 中的相对 `url()` 和 JS 中 import 的图片/字体：
  - 构建期用 lightningcss 的 `Url` visitor 把相对 URL 替换成 `require.asset('plugins/<pkg>/assets/<revisioned>')`；
  - 静态资源 emit 到 `lib/assets/`，文件名带内容 revision；
  - 运行时 `require.asset` 由 module system 解析为 Host 的 `/plugins/<id>/assets/...`；
  - 资源是内容寻址的，不随 Fiber 删除；旧页面仍可请求旧 revision，Host 在构建/更新时清理未引用文件。
- 不建议依赖 `<img src="./x.png">` 这种静态相对路径：Svelte 编译器不会把它改写成插件资源 URL。插件作者应 `import icon from './assets/x.png'` 再绑定。
- 卸载顺序：
  1. Fiber effect 清理 → slot 注册移除、组件卸载；
  2. `flushSync()` / `await tick()` 保证 DOM 已更新；
  3. 移除 `data-plugin` 的 `<style>`；
  4. 使模块记录失效。
  不能先删 CSS 再卸载组件，否则卸载动画/清理期间会出现无样式闪烁。

##### 5. 不同插件的依赖版本如何处理

采用 DSH 的硬规则：**共享运行时只有一份，不做每插件版本协商。**

- 共享（module table）：
  - `svelte` 及 `svelte/*` 公共入口；
  - `@rem2/cordis`；
  - `@rem2/client-ui`（设计系统/primitive）；
  - 其他有跨插件 singleton 状态的库（如 `@rem2/client-slots`）。
- 不共享（inline 到各自 bundle）：
  - 纯函数库、图标、日期库、本地状态库等无跨插件身份依赖的依赖；
  - 每个插件可以有自己的版本，互不影响。
- Svelte 运行时是硬约束：
  - Host 提供一个精确 Svelte 版本；
  - 插件构建必须用同一版本编译（Svelte 编译产物使用 `svelte/internal/*`，不是稳定 ABI）；
  - 插件 `package.json` 声明 `peerDependencies.svelte` 精确匹配，`rem2.clientRuntime.svelte` 记录编译版本；
  - Boot manifest 带 Host 的 `svelteVersion`；client module system 拒绝不匹配的 row，并报告插件名与期望/实际版本。
- 不允许同一页面加载第二个 Svelte runtime。不同 Svelte 版本的插件不是“降级运行”，而是明确拒绝。

##### 6. 插件 HMR 如何替换组件和样式

- Host `client-modules` / HMR 监视插件包文件；变化时生成新 revision，更新 BootManifest row。
- Client module system `invalidate(id, revision)`：
  - 删除该插件的 factories / loadCache / chunk 记录；
  - 保留旧模块记录给仍在运行的旧页面（如果 Host 仍提供旧 revision）；
  - 新 entry 从新 URL import。
- Loader entry 更新流程：
  1. 旧 Fiber 卸载 → slot 注册移除 → Svelte 组件卸载；
  2. 等待 effect 清理；
  3. 移除旧 CSS tag；
  4. 加载新 bundle → factory materialize → 注入新 CSS；
  5. 新 Fiber apply → 重新注册 slot / route / theme；
  6. Svelte slot host 重新渲染。
- 这是**插件级 HMR**，不是 Svelte 组件级 fast refresh：
  - 组件内部 `$state` 会丢失；
  - 持久状态应放在 `ctx.settings`、`ctx.storage` 或插件服务中；
  - 不要同时启用 Svelte HMR runtime，否则它会尝试保留旧组件实例，与 Fiber 的卸载/重建语义冲突。
- CSS HMR：旧组件卸载后删除旧 tag，再注入新 tag；中间可能有一帧无样式，使用 `flushSync` + 同帧插入可避免可见闪烁。
- 资源 HMR：新 revision 文件名，旧资源保留缓存；Host 清理未引用资源。
- Host release 变化（版本/commit 不一致）：不热替换，直接提示刷新页面。

##### 7. 卸载 Fiber 时如何确保 UI 真正销毁

- 插件不应直接调用 `mount()`。UI 注册统一通过：
  - `ctx.slots.register(slot, { id, order, component, props })`：返回 disposer；
  - `ctx.routes.register(...)`：返回 disposer；
  - 自定义 overlay 用 `ctx.ui.mount(component, options)` helper。
- Slot 渲染器本身是一个 Svelte 组件，用动态组件渲染贡献：
  ```svelte
  <script lang="ts">
    let { slot, ctx } = $props()
    let version = $state(0)
    $effect(() => ctx.on('slots/changed', () => { version += 1 }))
    const entries = $derived.by(() => {
      version
      return ctx.slots.entries(slot)
    })
  </script>

  {#each entries as entry (entry.id)}
    <svelte:component this={entry.component} ctx={entry.ctx} {...entry.props} />
  {/each}
  ```
  - 当 slot 条目被移除，Svelte 卸载对应子组件，触发其 `$effect`/`onDestroy` 清理。
  - slot 适配器在 registry 变更时调用 `flushSync()`，保证移除是同步的，再让 module system 删除 CSS。
- 自定义 overlay helper：
  ```ts
  ctx.ui.mount(Component, { target, props })
  // 内部：
  ctx.effect(() => {
    const instance = mount(Component, { target, props })
    return () => unmount(instance, { outro: false })
  }, 'ui: overlay')
  ```
  - `unmount` 返回 Promise；`ctx.effect` 支持异步 disposer，Fiber 卸载会等待。
  - 使用 `outro: false` 保证插件卸载时立即移除 DOM；需要退场动画的地方由插件自己在卸载前处理。
- 禁止在插件里裸用 `mount()`/`unmount()`；`@rem2/build-client` 的 lint/gate 可以拒绝 `mount` 直接导入，只允许 `ctx.ui`。
- 最终保证：
  - Fiber dispose → 所有 slot/route/overlay 的 disposer 执行；
  - Svelte 子组件卸载；
  - 组件内 `$effect` 清理执行；
  - CSS tag 移除；
  - 模块记录失效；
  - 无 DOM、无监听、无样式残留。

### 3.14 Worker 集成：不作为插件运行时

本节是对上一版方案的删除性修正。

- 插件包不再有 `rem2.runtime: 'worker'`、`worker` entry、worker descriptor、worker 服务白名单。
- SDK 不再导出 `defineWorkerPlugin` / `WorkerBridge`。
- Host 不再有 `WorkerSupervisor`、Worker 代理 Service、Worker 事件投影。
- 目录里不再有 `packages/worker/*`。

Worker 仅作为 `ctx.jobs` 的内部实现：

```ts
const job = await ctx.jobs.run({
  kind: 'worker',
  entry: new URL('./lib/parse-worker.js', import.meta.url),
  input: bytes,
})
const result = await job.result
```

- Worker 崩溃 → 该 Job 失败，不影响 Host 插件树。
- Worker 不持有插件生命周期，不参与服务注入，不注册 UI。
- 需要故障隔离时，隔离**整个 Host 进程**或运行“整棵应用”的预览 Worker，而不是单插件 Worker。
- 这与 DSH 的实际产品实现一致；实验性的整棵 Harness Web Worker 预览不作为 REM2 核心架构。

### 3.15 配置与设置的区别

| 类型 | 来源 | 作用域 | 变更语义 | 服务 |
| --- | --- | --- | --- | --- |
| 插件配置 | Loader Entry `config` + `Config` schema | 单个 Entry | 校验 → `fiber.update` → 重启/保留 | `ctx.loader` / `ctx.configEditor` |
| 用户设置 | `settings` 文件/环境/远程 provider | 应用/命名空间 | live watch + 事件 | `ctx.settings` |
| 凭据 | `credentials` provider | 应用 | 加密/授权 | `ctx.credentials` |
| 插件数据 | `plugin-data/<id>` | 插件 | 文件读写 | `ctx.storage` / `ctx.fs` |

旧 `ConfigService` 把“插件配置”和“应用设置”混在一个全局分层快照里，这是错误的方向。新架构中：

- 插件配置由负载器/Entry 自己拥有；插件读到的 `config` 是已校验的实例。
- 应用设置由 `ctx.settings` 服务拥有；插件通过 `ctx.settings.get('appearance.mode')` 读取。
- 插件不应读取其他插件的配置；跨插件配置通过服务方法。

### 3.16 UI 架构

- `@rem2/client-ui-layout` 只负责壳：标题栏、侧边栏、主区域、插槽位置。
- 每个功能 UI 是独立客户端插件：
  - `@rem2/client-settings`
  - `@rem2/client-plugin-manager`
  - `@rem2/client-plugin-market`
  - `@rem2/client-theme`
- 主题插件注册 token set 并应用 CSS 变量；不再有 Host 主题目录。
- 通用配置表单由 `@rem2/client-ui-form` 根据插件 `Config` 的 JSON Schema 渲染；插件也可注册自定义设置卡片。
- Slot 组件使用 Svelte 5，编译时 `svelte` 作为平台共享模块；客户端模块系统负责样式注入/移除。

### 3.17 插件包与分发

推荐使用 npm 包作为分发单位：

```json
{
  "name": "@acme/rem2-plugin-foo",
  "version": "1.0.0",
  "type": "module",
  "exports": {
    ".": "./lib/host.js",
    "./client": "./lib/client.js",
    "./package.json": "./package.json"
  },
  "engines": {
    "rem2": "^1.0.0"
  },
  "peerDependencies": {
    "@rem2/plugin": "^1.0.0",
    "@rem2/plugin-client": "^1.0.0",
    "svelte": "5.57.1"
  },
  "rem2": {
    "manifestVersion": 1,
    "id": "acme.foo",
    "clientRuntime": {
      "svelte": "5.57.1"
    },
    "display": {
      "name": "Foo",
      "description": "…",
      "icon": "./assets/icon.svg",
      "tags": ["ui"]
    },
    "entry": {
      "host": "./lib/host.js",
      "client": "./lib/client.js"
    },
    "contributes": {
      "client": ["sidebar.footer"]
    }
  }
}
```

- `rem2.id` 是稳定市场 ID；包名可改，id 不可改。
- `rem2.entry.host` 必填；纯 UI 插件也提供一个 no-op Host 插件，保证启停只有一个单位。
- `rem2.entry.client` 可选；存在时 Host 组合客户端 manifest。
- `rem2.clientRuntime.svelte` 记录插件编译时使用的 Svelte 版本；必须与 Host 运行时精确一致，否则拒绝加载（Svelte 内部 ABI 不是跨版本稳定的）。
- **没有 `rem2.permissions`**：插件能力权限已删除。安装确认/摘要校验属于插件管理器 UX。
- `rem2.contributes` 只用于市场展示/预览，不参与运行期；运行期以 effect 为准。
- 不再有独立 `plugin.json`，不再有 manifest 漂移检查。

安装：

- 市场/URL 安装下载 npm tarball 或 GitHub Release tarball；
- 插件管理器调用包管理器（pnpm）安装到 profile；
- 在 profile `package.json` 记录依赖，在 `cordis.patch.yml` 写入条目；
- 保留当前 zip/digest/provenance/事务逻辑作为管理器内部实现。

### 3.18 Profile 与启动组合

推荐 DSH 风格的 profile：

```text
<rem2-home>/profiles/desktop/
├─ package.json          # { "rem2": { "profile": { "bundles": [...] } } }
├─ cordis.patch.yml      # 用户/插件管理器写入的条目 patch
└─ compatibility.json    # 可选版本豁免
```

profile `package.json`：

```json
{
  "name": "rem2-profile-desktop",
  "version": "0.0.0",
  "private": true,
  "rem2": {
    "profile": {
      "bundles": [
        "@rem2/bundle-base",
        "@rem2/bundle-desktop"
      ]
    }
  }
}
```

bundle 包：

```json
{
  "name": "@rem2/bundle-desktop",
  "version": "1.0.0",
  "rem2": {
    "bundle": {
      "patch": "./cordis.patch.yml",
      "platforms": ["win32", "darwin", "linux"]
    }
  }
}
```

`cordis.patch.yml`：

```yaml
- id: rem2-desktop
  name: '@rem2/host-desktop'
  config:
    webServer:
      host: 127.0.0.1
      port: 0

- id: theme-switcher
  name: '@rem2/plugin-theme-switcher'
  config:
    mode: system
```

启动层：

1. bundle patch 层（按 profile bundle 列表顺序）
2. profile `cordis.patch.yml`
3. home `cordis.patch.yml`
4. CLI/启动参数 overlay

这与 DSH 的 `readProfilePatches()` 一致；REM2 实现 `@rem2/app-boot` 即可。

---

## 4. 最终目录结构

```text
REM2/
├─ pnpm-workspace.yaml
├─ package.json
├─ tsconfig.base.json
├─ tsconfig.host.json
├─ tsconfig.client.json
├─ vendor/
│  ├─ cordis/
│  ├─ cordis-loader/
│  ├─ cordis-include/
│  ├─ cordis-group/
│  ├─ cordis-hmr/
│  ├─ cordis-logger-console/
│  ├─ cordis-timer/
│  ├─ cosmokit/
│  └─ schemastery/
├─ packages/
│  ├─ protocol/
│  │  ├─ core/
│  │  │  ├─ service-descriptor.ts
│  │  │  ├─ event-catalog.ts
│  │  │  ├─ wire.ts
│  │  │  └─ errors.ts
│  │  ├─ host/
│  │  │  ├─ settings.ts
│  │  │  ├─ storage.ts
│  │  │  ├─ plugin-manager.ts
│  │  │  ├─ plugin-market.ts
│  │  │  ├─ native.ts
│  │  │  └─ ...
│  │  ├─ client/
│  │  │  ├─ slots.ts
│  │  │  ├─ theme.ts
│  │  │  ├─ routes.ts
│  │  │  ├─ commands.ts
│  │  │  └─ remote.ts
│  │  └─ desktop/
│  │     └─ preload.ts
│  ├─ protocol-generator/
│  ├─ sdk/
│  │  ├─ plugin/
│  │  ├─ plugin-client/
│  │  └─ plugin-testing/
│  ├─ runtime/
│  │  ├─ app-boot/
│  │  ├─ profile/
│  │  ├─ plugin-package/
│  │  ├─ plugin-runtime/
│  │  └─ plugin-inventory/
│  ├─ host/
│  │  ├─ webserver/
│  │  ├─ connection/
│  │  ├─ gateway/
│  │  ├─ client-modules/
│  │  ├─ settings/
│  │  ├─ storage/
│  │  ├─ fs/
│  │  ├─ shell/
│  │  ├─ jobs/
│  │  ├─ workspace/
│  │  ├─ native/
│  │  ├─ telemetry/
│  │  ├─ health/
│  │  ├─ plugin-manager/
│  │  ├─ plugin-market/
│  │  └─ config-editor/
│  ├─ build/
│  │  └─ client/                # @rem2/build-client：Svelte 编译 + 模块工厂 + CSS/asset
│  ├─ client/
│  │  ├─ web/
│  │  ├─ modules/
│  │  ├─ connection/
│  │  ├─ slots/
│  │  ├─ ui-svelte/
│  │  ├─ theme/
│  │  ├─ routes/
│  │  ├─ commands/
│  │  ├─ ui/
│  │  ├─ ui-layout/
│  │  ├─ ui-form/
│  │  ├─ settings/
│  │  ├─ plugin-manager/
│  │  └─ plugin-market/
│  └─ bundle/
│     ├─ base/
│     ├─ web/
│     ├─ desktop/
│     └─ headless/
├─ apps/
│  ├─ desktop/                 # Electron Main + preload + windows + native + updater
│  ├─ desktop-host/            # Host 进程入口：profile + web server + gateway
│  ├─ web/                     # 浏览器 SPA 入口/构建
│  ├─ cli/                     # 无 UI profile 启动器
│  └─ plugin-market-generator/ # registry index 生成
├─ profiles/
│  ├─ desktop/
│  ├─ web/
│  └─ headless/
├─ plugins/                    # 第一方内置插件（可选）
├─ tests/
│  ├─ contract/
│  ├─ integration/
│  ├─ e2e/
│  └─ fixtures/
├─ scripts/
│  ├─ verify-layering.ts
│  ├─ verify-protocol.ts
│  ├─ verify-plugin-package.ts
│  └─ gen-catalog.ts
└─ docs/
   ├─ architecture.md
   ├─ plugin-authoring.md
   ├─ protocol.md
   └─ decisions/
```

`REM2-plugins` 仓库保留为外部插件市场仓库，但插件目录结构改为：

```text
REM2-plugins/
├─ theme-switcher/
│  ├─ package.json        # @rem2/plugin-theme-switcher + rem2 字段
│  ├─ src/
│  │  ├─ host.ts          # 设置持久化 + 主题服务
│  │  ├─ client.tsx       # 主题 UI / 设置卡片
│  │  └─ descriptor.ts    # 如需要跨进程
│  ├─ lib/                # 构建产物（host/client）
│  └─ tests/
├─ registry/index.json
└─ scripts/generate-registry.mjs
```

---

## 5. 核心 API 设计

### 5.1 Host 插件 SDK

```ts
// @rem2/plugin
import type { Context, Plugin, Disposable } from '@rem2/cordis'
import type { StandardSchemaV1 } from '@standard-schema/spec'

export interface PluginMeta {
  id: string
  version: string
  display: {
    name: string
    description?: string
    icon?: string
    tags?: string[]
  }
  entry: {
    host: string
    client?: string
  }
  engines?: { rem2: string }
}

export interface PluginDefinition<Config> extends Plugin {
  readonly meta: PluginMeta
}

export function definePlugin<Config>(
  meta: PluginMeta,
  setup: (
    ctx: Context,
    config: Config,
  ) => void | Disposable | Iterable<Disposable> | Promise<void | Disposable>,
): PluginDefinition<Config>
```

实现只是把 `meta` 挂到 Cordis Plugin 上，并设置 `name`、`Config`、`inject`（如有）。**不重新实现生命周期。**

### 5.2 服务定义

```ts
// @rem2/host-settings
import { Service } from '@rem2/cordis'
import type { Disposable } from '@rem2/cordis'

export abstract class SettingsService extends Service<SettingsService> {
  static readonly provide = 'settings'

  abstract get<T>(key: string, fallback?: T): T
  abstract set<T>(key: string, value: T): Promise<void>
  abstract watch<T>(key: string, listener: (value: T) => void): Disposable
}

declare module '@rem2/cordis' {
  interface Context {
    settings: SettingsService
  }
}
```

### 5.3 插件元数据与数据目录

```ts
declare module '@rem2/cordis' {
  interface Context {
    rem2: Rem2PluginRuntime
  }
}

export interface Rem2PluginRuntime {
  readonly id: string
  readonly version: string
  readonly packageName: string
  readonly dataDir: string
  readonly source: 'builtin' | 'user' | 'workspace'
}
```

- Loader 子类在 Entry Context 上设置 `ctx.rem2`；
- `ctx.storage` 默认绑定到 `ctx.rem2.dataDir`；
- 不再有 `ctx.resolvePath` / `ctx.dataPath` 的路径字符串 API。

### 5.4 插件库存

```ts
export interface PluginRecord {
  id: string
  packageName: string
  version: string
  display: PluginMeta['display']
  state: PluginRuntimeState
  entryId: string
  fiber?: Fiber
  missingServices: readonly string[]
  error?: string
}

export interface PluginInventory {
  list(): readonly PluginRecord[]
  get(id: string): PluginRecord | undefined
  onDidChange(listener: (record: PluginRecord) => void): Disposable
}

declare module '@rem2/cordis' {
  interface Context {
    plugins: PluginInventory
  }
}
```

### 5.5 插件管理器

```ts
export interface PluginManagerService {
  list(): Promise<PluginList>
  detail(id: string): Promise<PluginDetail>

  install(source: PluginSource, options?: InstallOptions): Promise<PluginRecord>
  remove(id: string, options?: RemoveOptions): Promise<void>
  update(id: string, version?: string): Promise<PluginRecord>

  enable(id: string): Promise<void>
  disable(id: string): Promise<void>
  reload(id: string): Promise<void>

  checkUpdates(): Promise<UpdateCheck>
  onProgress(listener: (event: InstallProgress) => void): Disposable
}

declare module '@rem2/cordis' {
  interface Context {
    pluginManager: PluginManagerService
  }
}
```

- 管理的是 profile 的包依赖 + patch 行；
- 不直接操作 Loader 内部对象；
- 通过 `ctx.plugins` 读取状态。

### 5.6 远程服务描述与 Gateway

```ts
// @rem2/protocol/core
export interface RemoteMethod<A = unknown, R = unknown> {
  args: StandardSchemaV1<unknown, A>
  result: StandardSchemaV1<unknown, R>
}

export interface RemoteServiceDefinition<
  M extends Record<string, RemoteMethod> = Record<string, RemoteMethod>,
> {
  name: string
  version: string
  methods: M
  events?: readonly string[]
}

export function defineRemoteService<const D extends RemoteServiceDefinition>(def: D): D
```

Host：

```ts
export interface GatewayService {
  expose<D extends RemoteServiceDefinition>(
    definition: D,
    impl: RemoteImpl<D>,
  ): Disposable

  onPeerOpen(listener: (peer: PeerScope) => void): Disposable
  onPeerClose(listener: (peer: PeerScope) => void): Disposable
}

declare module '@rem2/cordis' {
  interface Context {
    gateway: GatewayService
    peers: PeerRegistry
  }
}
```

Client：

```ts
export interface RemoteService {
  use<D extends RemoteServiceDefinition>(definition: D): RemoteProxy<D>
  stream<D extends RemoteServiceDefinition, K extends keyof D['methods']>(
    definition: D,
    method: K,
    args: ParametersOf<D['methods'][K]>,
    signal?: AbortSignal,
  ): AsyncIterable<ResultOf<D['methods'][K]>>
}

declare module '@rem2/cordis' {
  interface Context {
    remote: RemoteService
  }
}
```

生成器从描述产出：

- `RemoteProxy<D>` 的类型化方法；
- Host validator；
- Client validator；
- JSON Schema / 文档。

### 5.7 客户端插件 SDK

```ts
// @rem2/plugin-client
export function defineClientPlugin<Config>(
  meta: PluginMeta,
  setup: (ctx: Context, config: Config) => void | Disposable,
): PluginDefinition<Config>
```

客户端服务：

```ts
declare module '@rem2/cordis' {
  interface Context {
    slots: SlotService
    theme: ThemeService
    routes: RouteService
    commands: CommandService
    remote: RemoteService
    ui: UiService
  }
}

export interface SlotService {
  register<K extends keyof SlotMap>(
    slot: K,
    contribution: SlotMap[K],
  ): Disposable
}

import type { Component } from 'svelte'

/** Svelte 5 组件函数（编译产物默认导出）。 */
export type SvelteComponent<Props = Record<string, unknown>> = Component<Props>

export interface SlotContribution {
  id: string
  order: number
  component: SvelteComponent
}

export interface UiService {
  /** 唯一允许的独立挂载入口；内部用 ctx.effect 绑定 mount/unmount。 */
  mount<Props>(
    component: SvelteComponent<Props>,
    options: { target: HTMLElement; props: Props },
  ): Disposable
}
```

### 5.8 客户端模块系统

```ts
export interface BootManifest {
  release: {
    version: string
    commit: string
  }
  runtime: {
    svelte: string
    cordis: string
    clientApi: string
  }
  plugins: readonly BootManifestRow[]
}

export interface BootManifestRow {
  id: string
  name: string
  entry: string
  /** 插件编译时使用的 Svelte 版本；必须等于 runtime.svelte。 */
  svelteVersion: string
  assets: readonly string[]
  revision: string
  immediate?: boolean
}

export interface ClientModuleSystem {
  readonly manifest: BootManifest
  import(id: string): Promise<unknown>
  prefetch(id: string): Promise<void>
  resolveAsset(path: string): string
}
```

### 5.9 Jobs / Worker / 子进程

```ts
// @rem2/host-jobs
export interface JobSpec<T> {
  kind: 'worker' | 'process'
  /** Worker 入口（kind = worker）。 */
  entry?: URL
  /** 命令 argv（kind = process）。 */
  command?: string[]
  input?: unknown
  signal?: AbortSignal
  timeoutMs?: number
}

export interface JobHandle<T> {
  readonly result: Promise<T>
  readonly progress: AsyncIterable<Progress>
  cancel(): Promise<void>
}

export interface JobsService {
  run<T>(spec: JobSpec<T>): Promise<JobHandle<T>>
  list(): readonly JobRecord[]
}

declare module '@rem2/cordis' {
  interface Context {
    jobs: JobsService
  }
}
```

### 5.10 Peer / 作用域

```ts
export interface PeerScope {
  id: string
  kind: 'window' | 'browser'
  ctx: Context
  dispose(): Promise<void>
}

export interface PeerRegistry {
  current(): PeerScope
  list(): readonly PeerScope[]
  open(kind: PeerScope['kind']): PeerScope
}

declare module '@rem2/cordis' {
  interface Context {
    peers: PeerRegistry
  }
}
```

### 5.11 配置/设置

```ts
export interface SettingsProvider {
  name: string
  priority: number
  load(): Promise<Record<string, unknown>>
  save?(key: string, value: unknown): Promise<void>
  watch?(listener: (keys: string[]) => void): Disposable
}

export interface SettingsService {
  registerProvider(provider: SettingsProvider): Disposable
  get<T>(key: string, fallback?: T): T
  set<T>(key: string, value: T): Promise<void>
  watch<T>(key: string, listener: (value: T) => void): Disposable
}
```

### 5.12 Profile / 启动

```ts
export interface AppBootOptions {
  profileDir: string
  homeDir: string
  patchFiles?: string[]
  requiredEntries?: string[]
}

export interface RunningApp {
  ctx: Context
  shutdown(reason?: string): Promise<void>
}

export async function boot(options: AppBootOptions): Promise<RunningApp>
```

---

## 6. 模块职责

### 6.1 核心运行时

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| `@rem2/app-boot` | profile 组合、Loader 挂载、启动审计、关闭 | 业务服务、Electron、UI |
| `@rem2/profile` | profile/bundle/patch 解析与持久化 | 插件运行 |
| `@rem2/plugin-package` | `package.json#rem2` schema、兼容性 | 下载/安装 |
| `@rem2/plugin-runtime` | 插件元数据、数据目录、Entry 上下文扩展 | 生命周期（Cordis 负责） |
| `@rem2/plugin-inventory` | Loader/Fiber 状态投影 | 启停决策（plugin-manager 负责） |

### 6.2 Host 服务

| 模块 | 负责 | 关键约束 |
| --- | --- | --- |
| `webserver` | HTTP 监听、路由、SPA fallback | 不服务业务逻辑 |
| `connection` | Peer 认证、Cookie、Origin/Host 检查 | 只绑定 loopback |
| `gateway` | RPC/流/事件投影、Peer 生命周期 | 只按描述暴露 |
| `client-modules` | boot manifest、bundle/assets | 只服务启用条目 |
| `settings` | provider 分层、变更 | 不拥有插件配置 |
| `storage` | 命名空间 KV/文件 | 按 `ctx.rem2` 隔离 |
| `fs` | 文件能力 | 不做插件权限检查；按作用域/根目录限制 |
| `shell` | 子进程 | 不隐式执行用户输入 |
| `jobs` | 后台任务/取消 | effect 可回收 |
| `workspace` | 工作区实体、作用域 Context | 子 Context 关闭即回收 |
| `native` | Main 原生能力代理 | 只暴露白名单能力 |
| `plugin-manager` | 安装/更新/卸载/启停、事务 | 不直接改 Loader 内部 |
| `plugin-market` | registry/index/市场投影 | 不执行下载的插件代码 |
| `config-editor` | 配置 schema 读取/写入 | 不绕过 Loader 校验 |

### 6.3 Client

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| `client-web` | 启动页、boot、mount | 业务服务 |
| `client-modules` | bundle 加载、共享模块、资源、HMR | Host 模块解析 |
| `client-connection` | 传输、Remote 代理、Peer | 业务方法定义 |
| `client-slots` | 框架无关的 UI 插槽注册表 | 组件渲染 |
| `client-ui-svelte` | Svelte slot 渲染、动态组件、`flushSync` 卸载 | 业务逻辑 |
| `build-client` | Svelte 编译、CJS factory、CSS/asset、externals 校验 | 运行时 |
| `client-theme` | 主题目录/CSS 变量 | Host 持久化 |
| `client-routes` | 路由 | 页面内容 |
| `client-commands` | 命令/快捷键 | Host 命令执行 |
| `client-ui-layout` | 壳布局 | 功能 UI |
| `client-settings` | 设置页 | 设置存储 |
| `client-plugin-manager` | 插件管理页 | 安装逻辑 |
| `client-plugin-market` | 市场页 | registry 逻辑 |

### 6.4 Apps

| App | 职责 |
| --- | --- |
| `apps/desktop` | Electron Main、窗口、原生、更新、Host 监管 |
| `apps/desktop-host` | Host 进程入口；profile + webserver + gateway |
| `apps/web` | 浏览器入口；构建 SPA；加载 client bundles |
| `apps/cli` | headless profile 启动器；诊断/健康/配置 dump |
| `apps/plugin-market-generator` | 生成 registry index |

---

## 7. 完整重构路线

### Phase 0 — 架构冻结与新仓库

**目标**：建立新仓库骨架，冻结旧仓库。

- 创建新 monorepo，vendor Cordis 及其插件（记录 manifest + local modifications）。
- 写 ADR：
  - 无 Kernel；
  - 每进程一棵树；
  - Main 不跑 Cordis；
  - package.json#rem2；
  - 类型化 RPC；
  - UI 客户端插件；
  - 无插件权限模型，Worker 不是插件运行时。
- 建立 `verify-layering`、`verify-protocol`、`verify-plugin-package` 脚本。
- 定义 `@rem2/plugin`、`@rem2/plugin-client`、`@rem2/protocol` 的空壳与类型。
- 旧仓库 `rem2` 标记为 `legacy`，只读参考。

**退出条件**：空仓库可以 `pnpm build && pnpm test`；Cordis vendor 测试通过；ADR 通过评审。

### Phase 1 — Headless Host 核心

**目标**：证明 Cordis 核心、Loader、Effect、Inject、Profile 可用。

- 实现 `@rem2/profile`、`@rem2/app-boot`、`@rem2/plugin-package`。
- 实现 `@rem2/plugin-runtime`、`@rem2/plugin-inventory`。
- 实现 `@rem2/host-settings`、`@rem2/host-storage`、`@rem2/host-fs`、`@rem2/host-shell`、`@rem2/host-jobs`。
- 实现 `@rem2/bundle-headless`。
- 实现 `apps/cli`：`rem2 --profile headless`。
- 写 demo Host 插件，验证：
  - `inject` 等待服务；
  - 服务出现/消失触发重载；
  - `ctx.effect` 逆序/异步回收；
  - `ctx.isolate` 每工作区 fs；
  - profile patch 启停。
- 测试：
  - 单元测试用 `@rem2/plugin-testing` 建 Context + fake services；
  - 集成测试启动 headless profile。

**退出条件**：无 Electron 可启动 Host；插件可启停/重载；无资源泄漏；所有旧生命周期场景有对应测试。

### Phase 2 — 协议、Gateway、Web Client

**目标**：建立 Host ↔ Renderer 的类型化边界。

- 实现 `@rem2/protocol` descriptor 与生成器。
- 实现 `@rem2/host-webserver`、`@rem2/host-connection`、`@rem2/host-gateway`。
- 实现 `@rem2/host-client-modules`。
- 实现 `@rem2/client-web`、`@rem2/client-modules`、`@rem2/client-connection`。
- 实现 `@rem2/client-slots`（框架无关注册表）、`@rem2/client-ui-svelte`（Svelte slot 渲染/卸载）。
- 实现 `@rem2/client-theme`、`@rem2/client-routes`、`@rem2/client-commands`。
- 实现 `@rem2/client-ui`、`@rem2/client-ui-layout`。
- 实现 `@rem2/build-client`：Svelte 编译、CJS factory、CSS/asset、Svelte externals 校验。
- 建立 `SVELTE_PLATFORM_MODULES` 并验证 `svelte` / `svelte/internal/client` 只有一份实例。
- 实现 `@rem2/bundle-web`、`apps/web`。
- 用一个 demo 客户端插件验证：
  - boot manifest；
  - required entry 审计；
  - Svelte 组件注册/卸载；
  - CSS 注入/移除与静态资源 revision；
  - unary/stream/event；
  - Peer 断开清理。

**退出条件**：浏览器可打开 Host 页面；Svelte 客户端插件可加载/卸载；卸载后无 DOM/CSS 残留；Host 服务可被类型化调用；没有手写 DTO 双份。

### Phase 3 — Desktop Shell

**目标**：Electron 壳与 Host 进程分离。

- 实现 `apps/desktop`：
  - 单实例；
  - 窗口创建；
  - preload（`window.rem2Desktop`）；
  - Host 子进程 spawn/监管/重启；
  - `ready/fatal/shutdown` Node IPC；
  - 原生对话框、菜单、托盘、文件拖拽；
  - 更新。
- 实现 `apps/desktop-host`：
  - `boot(profile)`；
  - Web Server + Connection + Gateway；
  - `ctx.native` 原生代理；
  - 发送 ready URL；
  - graceful shutdown。
- Host 子进程统一用 Electron Node 模式（`ELECTRON_RUN_AS_NODE=1`），不引入独立 Node 运行时。
- 打包签名资源：Host 依赖树、primary runtime、捆绑 pnpm、前端 dist；插件安装/更新使用捆绑 pnpm。
- 实现 `@rem2/bundle-desktop`。
- 验证：
  - Host 崩溃 → 诊断 + 重启；
  - 退出 → graceful；
  - 窗口 reload 复用 Host；
  - 多窗口 → 多 Peer；
  - loopback token/cookie/Origin 校验。

**退出条件**：桌面应用可用；Main 无 Cordis；Host 可独立重启；窗口崩溃不影响 Host。

### Phase 4 — 插件平台

**目标**：安装、更新、启停、HMR。

- 实现 `@rem2/host-plugin-manager`：
  - 包安装/更新/卸载；
  - profile patch 启停；
  - 事务 journal、rollback；
  - 进度/取消；
  - 兼容性检查。
- 实现 `@rem2/host-plugin-market`：
  - registry index；
  - 本地状态 join；
  - 更新检查。
- 实现 `@rem2/host-config-editor` 与客户端配置 UI。
- 集成 `@rem2/cordis-plugin-hmr`：
  - profile patch 监视；
  - entry reload；
  - 失败策略。
- 迁移 `theme-switcher` 为双入口包（host + client）。
- 迁移 `REM2-plugins` registry schema 到 `package.json#rem2`。

**退出条件**：可安装/更新/启停插件；HMR 生效；theme-switcher 在新 UI 上工作。

### Phase 5 — 功能迁移与切换

**目标**：迁移旧 UI/宿主功能，达到产品可用。

- 迁移 `PluginManager.svelte` → `@rem2/client-plugin-manager`。
- 迁移 `SettingsView` / 代理设置 / 日志设置 → `@rem2/client-settings` + `@rem2/host-settings`。
- 迁移主题 → `@rem2/client-theme`。
- 迁移健康/诊断 → `@rem2/host-health` + 客户端 UI。
- 迁移命令 → `@rem2/host-commands` / `@rem2/client-commands`。
- 迁移安装确认 → `ctx.native.dialogs.confirm`。
- 迁移测试场景。
- 旧 `rem2` 仓库归档；REM2-plugins 切换新 SDK。

**退出条件**：旧功能全部可用；新插件不需要旧 Kernel；旧仓库不再被引用。

### Phase 6 — 硬化与发布

- 资源泄漏测试（effect/listener/job/peer）。
- 启动/重载性能基准。
- 协议版本与 Host release 匹配测试。
- 打包/签名/更新测试。
- 插件作者文档、脚手架、示例。
- 生成服务/事件目录。
- 发布 `@rem2/plugin` SDK 与 marketplace schema v2。

**退出条件**：新插件从零到发布不需要阅读 Host 源码；架构验收测试全部通过。

---

## 8. 风险与决策

| 风险/决策 | 处理 |
| --- | --- |
| Cordis 预稳定版本 | vendor + pin + 记录 local modifications；不直接依赖 npm 浮动版本 |
| 浏览器 Loader/模块系统复杂 | 采用 DSH 已验证的 boot/manifest/module 模式；平台模块表尽量小 |
| Worker 不是插件运行时 | 直接删除 worker 插件模型；Worker 只做 `ctx.jobs` 实现细节 |
| 插件包格式变化 | 不提供兼容层；提供迁移文档、脚手架、一次性转换脚本 |
| 插件作者迁移 | 新 SDK + 示例 + codemod；旧插件不自动适配 |
| 调试难度 | boot audit、composition dump、Fiber `getEffects()`、inventory 状态、结构化错误 |
| Electron Main 与 Host 通信 | 只用于生命周期/原生；业务全走 Gateway |
| 多窗口 | 每个页面一个 PeerScope；Host 单树；Peer 资源独立 |
| 插件权限模型 | 不做；删除 CapabilityGuard/requires/grant。DSH 也没有插件能力权限，只有工具执行沙箱/审批 |
| 服务命名冲突 | 服务名是公共 API，按包命名空间；核心服务名短且稳定 |

---

## 9. 旧 → 新 API 映射

| 旧 API | 新 API |
| --- | --- |
| `definePlugin(manifest, setup => hooks)` | `definePlugin(meta, (ctx, config) => { ... })` |
| `onLoad/onConfigure/onStart` | `apply` 函数体 |
| `onStop/onUnload/onDispose` | `ctx.effect` 返回的 disposer |
| `onHealthCheck` | `ctx.health.register()` |
| `ctx.log` | `ctx.logger` |
| `ctx.events.emit/on` | `ctx.emit/on`（typed） |
| `ctx.events.request/respond` | 服务方法 / `ctx.gateway` |
| `ctx.services.register/resolve` | `ctx.provide` / `inject` / `ctx.get` |
| `ctx.api.export/useCapability` | `ctx.provide` + `inject` |
| `ctx.extensions.contribute('ui.theme')` | 客户端 `ctx.theme.register()` |
| `ctx.extensions.contribute('ui.panel')` | 客户端 `ctx.slots.register()` |
| `ctx.extensions.contribute('ui.route')` | 客户端 `ctx.routes.register()` |
| `ctx.extensions.contribute('command.provide')` | `ctx.commands.register()` |
| `ctx.extensions.contribute('log.sink')` | Logger exporter 插件 |
| `ctx.extensions.contribute('health.check')` | `ctx.health.register()` |
| `ctx.config` | 插件 `config` + `ctx.settings` |
| `ctx.dataPath(rel)` | `ctx.rem2.dataDir` / `ctx.storage` |
| `ctx.plugins` | `ctx.plugins`（inventory） |
| `manifest.dependencies` | 包依赖 + `inject` |
| `manifest.optionalDependencies` | 可选 `inject` / `ctx.get` |
| `manifest.contributes` | 仅市场展示；运行期以 effect 为准 |
| `manifest.requires` | 删除；单例冲突由服务注册/作用域解决 |
| `isolation: 'worker'` | 删除；CPU/进程任务用 `ctx.jobs` |
| `plugin.json` | `package.json#rem2` |
| `ui.theme.set` topic | `ctx.theme.activate()` |
| `panel.data-changed` topic | 客户端 store 更新 / `ctx.remote` 事件 |
| IPC 方法白名单 | `@rem2/protocol` 服务描述 + Gateway |
| `shared/ipc-contract.ts` | `@rem2/protocol` |
| `dto-guards.ts` | 协议生成 validator |

---

## 10. 验收标准

架构是否成功，不看“能否把旧代码搬过去”，而看以下条件：

1. **新增能力不需要改核心。**
   - 新 Host 服务、新客户端 UI 都只需新包 + 组合配置。
2. **插件可以只通过 `@rem2/plugin` 编写。**
   - 不需要 import Host 内部实现。
3. **服务可替换、可隔离、可重载。**
   - 卸载一个 Provider 会让依赖方自动卸载；加载新 Provider 会让依赖方自动恢复。
4. **所有资源随 Fiber 回收。**
   - 监听、定时器、文件监视、Job/子进程、UI 组件、样式、RPC 订阅全部可逆。
5. **UI 插件是真正的插件。**
   - 可以注册组件、服务、事件、设置卡片；不是填 panel 数据。
6. **跨进程边界类型化。**
   - 没有手写第二份 DTO；协议描述驱动代理与校验。
7. **同一套 Host 可在 headless、web、desktop 运行。**
   - Electron Main 不参与业务。
8. **Worker 不是第二套插件运行时。**
   - Worker 只由 `ctx.jobs` 使用；崩溃只影响 Job，不影响 Host 插件树；没有 Worker Context/Bridge。
9. **插件包可安装、更新、回滚。**
   - 失败不留下半安装状态；profile patch 与包依赖一致。
10. **旧 Kernel 不再被引用。**
    - CI `verify-no-legacy` 通过。

如果这些条件成立，说明架构是正确的；否则即使功能“看起来都能跑”，也只是把旧模型换了层皮。

---

## 11. 最终推荐

**推荐执行：新仓库推倒重来。**

具体动作：

1. 新建 `REM2` v2 monorepo，vendor Cordis 及官方插件。
2. 按第 7 节 Phase 0–6 实施。
3. 旧 `D:\projects\rem2` 归档为 `legacy` 参考，不参与构建。
4. `REM2-plugins` 迁移到新 SDK，主题插件改为 host+client 双入口。
5. 不做旧 Kernel 兼容层、不做旧 IPC 兼容层、不做旧插件 manifest 兼容层。
6. 只迁移 UI 组件、安装/更新/市场/壳工程资产和测试场景。

这样得到的最终架构是：

- **Cordis 是唯一插件运行时**；
- **Host / Renderer 各一棵 Cordis 树；Worker 不是插件树**；
- **Electron Main 只是壳**；
- **服务是能力，事件是扩展点，effect 是资源边界**；
- **类型化 RPC 是进程边界**；
- **插件包是唯一分发单位**；
- **产品核心只剩启动、组合、库存、包管理和进程桥**。

这是与 REM2 “Kernel + Everything-as-Plugin” 目标一致、但真正把“Everything”交给 Cordis 的版本。
