# 插件架构与 fork 开发指南

## 适用范围

KEM 支持手工配置的可信 Node 插件、随 fork 构建的源码插件，以及从市场安装的 npm 插件。源码插件和市场插件都可在应用上下文内提供 Svelte 界面：同一个 Renderer document、同一个 Cordis 树、同一份 Svelte 运行时。市场包的界面契约见 [插件市场](plugin-market.md)。

| 架构问题           | 实现与取舍                                                                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 谁负责发现插件     | 构建工具发现 `src/plugins/*/manifest.ts` 和同目录的 `client.ts`。目录名是插件 ID，也是启停配置的持久化键。Manifest 声明 API 版本、描述、默认状态、内置组合层及可选 Host 插件。                            |
| 跨进程如何协作     | Host 的 Cordis Loader 管理启停和依赖。窗口按 Host 快照中的 `active` 状态加载对应客户端插件。每次成功变更递增 revision，并通过 SSE 推送给每个窗口的 peer；窗口带 `since` 拉取快照，revision 未变返回 304。 |
| 资源属于谁         | 插件 Fiber 拥有导航、底栏、侧栏、后台服务和桌面作用域。切换页面只卸载当前视图，底栏与侧栏保持挂载。插件停用或依赖挂起时，窗口同步快照后释放资源。                                                         |
| 原生操作在哪里执行 | 主进程持有 Tray、Menu、BrowserWindow。Preload 为桌面贡献传递结构化菜单、动作 ID 和纯文本。主进程检查主窗口、主 frame、页面 URL 和作用域所有者。窗口导航、崩溃和销毁都会回收作用域。                       |
| 一个插件出错怎么办 | 普通 Host 模块导入失败会保留失败条目，其他插件继续工作。客户端加载失败记录在该窗口的插件详情中，下次刷新会重试。Host 进程本身崩溃仍按应用级故障处理。                                                     |
| 谁可以安装插件     | Host 模块和客户端包都拥有当前用户的权限，并共享应用页面上下文。两者都需要互相信任，安装即授予同等信任。                                                                                                   |

## 组合层

每个 profile 目录有一个 `composition.json`。它按顺序把内置 bundle、用户 patch 和市场包组合成最终的 Loader 行。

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
- 启停只写差异：恢复内置默认值时，纯 `disabled` 覆盖会被删除，`composition.json` 只保留真正的偏离。
- `kem --dump-config` 输出最终行、`pending` 和诊断；启动时遇到 error 级诊断会拒绝启动。开发环境可用 `pnpm composition:dump`，后面直接跟 profile 路径（不要加 `--`）。
- 外部修改 `composition.json` 后，在「运行时」页点击「重载 Host」。Host 会重启并按新组合启动插件，插件内存态会清空。

迁移旧格式时，没有 `composition.json` 会先导入 `plugins.json` 与 `profile.json`；第一次写组合文件后，两者不再参与组合，但仍保留在磁盘上。市场包仍由 `market-packages/inventory.json` 管理。

## 状态同步

Host 为每次成功的启停、安装或卸载递增 `revision`，并通过 `/api/runtime/events` 的 SSE 流广播 `{ revision, ids }`。每个窗口打开一条独立连接，Host 为其保留一个 peer；连接关闭即回收，不影响其他窗口。

- `GET /api/runtime` 返回 `{ bootId, revision, plugins, report }`。
- `GET /api/runtime?since=<revision>&boot=<bootId>` 在 revision 与 bootId 都未变时返回 304。
- 断线后窗口重新连接 SSE；`ready` 事件携带当前 `bootId` 与 revision，窗口用 `since` 拉取快照并重新 reconcile 客户端插件。
- `bootId` 在 Host 重启时变化；窗口据此接受更低 revision 的全量快照。手动「重载 Host」会生成新的 `bootId` 并重新加载窗口。

## 添加源码插件

1. 在 `src/plugins/<id>/` 创建 `manifest.ts`。目录名使用小写字母开头，可包含小写字母、数字和连字符。
2. 默认导出 `BundledPlugin`，设置 `apiVersion: 1`、`author`、`version` 和 `description`。可用 `defaultEnabled` 控制初始状态，用 `bundle` 指定内置组合层（默认 `kem`），用 `host` 注册 Cordis 插件。
3. 如需窗口端功能，添加 `client.ts` 并默认导出 Cordis 插件。可通过 `ctx.navRail.add` 注册页面，通过 `useWindowContext()` 在页面获取窗口上下文。
4. 运行 `pnpm start`，在「运行时」启用插件。验证命令为 `pnpm test`、`pnpm typecheck`、`pnpm build`。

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

| 服务           | 方法                                                       | 生命周期                                                                                                  |
| -------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `ctx.navRail`  | `add({ id, label, icon?, placement?, view })`              | 入口随 Fiber 创建和回收，`id` 在整个窗口内唯一。                                                          |
| `ctx.surfaces` | `register('footer' \| 'sidebar', id, component)`           | 贡献在导航切换时保持挂载，`name:id` 唯一，只有所属 Fiber 能撤回。                                         |
| `ctx.slots`    | `ctx.effect(() => ctx.slots.register(panelId, component))` | 供「运行时」等面板使用，`panelId` 与导航项的 `panelId` 对应；返回值不绑定 Fiber，需用 `ctx.effect` 托管。 |

底栏和侧栏的组件都收到 `{ snapshot }`，可用于显示 Host 状态。`ctx.navRail.add` 与 `ctx.surfaces.register` 返回撤回函数，并可省略——Fiber 卸载时贡献一并回收。

### 注册桌面资源

```ts
import type { Context } from '@deepseek-ai/cordis';
import { useDesktop } from '../../sdk/desktop';

export default {
  async apply(ctx: Context) {
    const desktop = await useDesktop(ctx, (id) => {
      if (id === 'status')
        void desktop.caption('当前曲目').catch(console.error);
    });
    await desktop.menu([{ id: 'status', label: '显示曲目信息' }]);
  },
};
```

`menu(items)` 替换当前作用域的菜单贡献，`menu([])` 撤回该组菜单。各插件可复用动作 ID。主进程合并各作用域的菜单到同一托盘，最后一组菜单撤回时销毁图标。单组最多 32 项，动作仅包含 `id`、`label` 和可选的 `enabled`。

`caption(text)` 在主窗口所在屏幕显示置顶、鼠标穿透的纯文本浮窗。再次调用更新文本，`caption(null)` 销毁该窗。文本上限为 2048 个字符。异步调用可能在卸载后失败，调用方应处理 Promise。主进程负责清理失效窗口，插件自己的定时器、音频和订阅通过 `ctx.effect` 回收。

## 验收

启停源码插件，检查导航、底栏和桌面贡献随 Fiber 创建和回收。切换导航后检查底栏保持挂载、后台服务继续运行，关闭或重载窗口时检查旧桌面作用域已释放。打开两个窗口，在其中一个窗口启停插件，另一个窗口应无需操作即可同步；断开 SSE 后应自动重连并按 revision 全量重同步。市场客户端包的验收步骤见 [插件市场](plugin-market.md)。

## 后续完善顺序

| 使用场景               | 优先补齐的能力                                                  | 验收标准                                                 |
| ---------------------- | --------------------------------------------------------------- | -------------------------------------------------------- |
| 大型曲库放入 Host      | 带输入校验和取消机制的类型化插件请求接口，按需分页返回曲目      | 插件读取索引时不阻塞窗口；停用时有明确的请求取消行为     |
| 面向其他开发者独立发版 | 稳定 SDK 包、`KEM_PLATFORM` 版本兼容矩阵、热重载与调试体验      | 旧版兼容插件可加载，不兼容版本给出可操作的错误说明       |
| 接收陌生来源的插件     | 客户端包执行隔离、可撤销授权、来源验证、崩溃诊断与恢复          | 单个插件崩溃时其余插件可继续运行，撤回目录后无法继续读取 |
| 跨平台交付             | macOS 和 Linux 的打包冒烟、托盘交互、多显示器歌词定位及媒体覆盖 | 在所声明支持的平台上跑通上述验收用例                     |
