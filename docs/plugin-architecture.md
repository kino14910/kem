# 插件架构与 fork 开发指南

## 适用范围

KEM 支持手工配置的可信 Node 插件、随 fork 构建的源码插件，以及从市场安装的 npm 插件。源码插件和市场插件都可在应用上下文内提供 Svelte 界面：同一个 Renderer document、同一个 Cordis 树、同一份 Svelte 运行时。市场包的界面契约见 [插件市场](plugin-market.md)。

| 架构问题           | 实现与取舍                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 谁负责发现插件     | Host 从内置 manifest 与已安装包的声明生成窗口模块图。目录名是内置插件 ID。Renderer 的构建清单只负责把 ID 解析到代码，不决定哪些插件应挂载。                                         |
| 跨进程如何协作     | Host 发布已提交的快照和模块图，窗口只按图挂载。SSE 首次连接、重连和变更都直接发送完整快照，不要求窗口再发 GET。                                                                     |
| 资源属于谁         | 插件 Fiber 拥有导航、底栏、侧栏、后台服务和桌面作用域。切换页面只卸载当前视图，底栏与侧栏保持挂载。插件停用或依赖挂起时，窗口同步快照后释放资源。                                   |
| 原生操作在哪里执行 | 主进程持有 Tray、Menu、BrowserWindow。Preload 为桌面贡献传递结构化菜单、动作 ID 和纯文本。主进程检查主窗口、主 frame、页面 URL 和作用域所有者。窗口导航、崩溃和销毁都会回收作用域。 |
| 一个插件出错怎么办 | 普通 Host 模块导入失败会保留失败条目，其他插件继续工作。客户端加载失败记录在该窗口的插件详情中，下次刷新会重试。Host 进程本身崩溃仍按应用级故障处理。                               |
| 谁可以安装插件     | Host 模块以当前用户身份运行；窗口模块与主界面同一个 document，可访问暴露给页面的桌面桥。独立的模块导出和 Fiber 都不是安全沙箱，只安装受信包。                                       |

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

**与 DeepSeek Harness 的取舍。** 复制的是共享配置解析、Host 生成模块图、按图协调 Fiber 和连接首帧全量同步。KEM 交付单个 Electron 应用，不复制 Web 首屏的 combo 分批、远程 Peer 身份模型或多应用 launcher。市场客户端通过浏览器原生 ESM 加载，一个默认导出入口可包含相对分块与二进制资源。宿主与插件共享 import map 映射的 Svelte 模块。整份客户端目录以内容哈希标识；开发者可显式重新导入同版本本地包，或在「设置 → 插件开发」填写目录（也可用 `KEM_DEV_PLUGIN` 环境变量）在开发时直连插件（只监听客户端根目录，Host 代码仍由「重载 Host」重启）。市场安装目录没有目录 watcher，也不把改写安装目录当作发布操作。

## 添加源码插件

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
    ctx.effect(() => ctx.configuration.onChange(({ key, value }) => {}));
    void ctx.configuration.update('local-player.volume', 60); // 校验并请求主进程持久化
  },
};
```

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
| 面向其他开发者独立发版 | 稳定 SDK 包、窗口模块 ABI 的版本契约、热重载与调试体验          | 旧版兼容插件可加载，不兼容版本给出可操作的错误说明       |
| 接收陌生来源的插件     | 客户端包执行隔离、可撤销授权、来源验证、崩溃诊断与恢复          | 单个插件崩溃时其余插件可继续运行，撤回目录后无法继续读取 |
| 跨平台交付             | macOS 和 Linux 的打包冒烟、托盘交互、多显示器歌词定位及媒体覆盖 | 在所声明支持的平台上跑通上述验收用例                     |
