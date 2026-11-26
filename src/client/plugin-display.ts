import type { ReleaseMetadata } from '../shared/market-index';
import type { PluginInfo } from '../shared/protocol';

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const unavailable = '暂无';

function formatSize(bytes: number | undefined) {
  if (bytes === undefined) return unavailable;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${number.format(bytes)} ${units[unit]}`;
}

export function metadataRows(version?: string, metadata?: ReleaseMetadata) {
  return [
    { label: '作者', value: metadata?.author ?? unavailable },
    { label: '版本', value: version ?? unavailable },
    { label: '大小', value: formatSize(metadata?.unpackedSize) },
    {
      label: '发布时间',
      value: metadata?.publishedAt
        ? date.format(new Date(metadata.publishedAt))
        : unavailable,
    },
    {
      label: '上次更新时间',
      value: metadata?.updatedAt
        ? date.format(new Date(metadata.updatedAt))
        : unavailable,
    },
  ];
}

export const labels: Record<PluginInfo['state'], string> = {
  active: '运行中',
  pending: '等待依赖',
  disabled: '已停用',
  loading: '加载中',
  unloading: '卸载中',
  failed: '失败',
  disposed: '已卸载',
};

export function stateLabel(plugin: PluginInfo) {
  return plugin.clientError ? '界面失败' : labels[plugin.state];
}

export function description(plugin: PluginInfo) {
  if (plugin.clientError) return `客户端插件加载失败 · ${plugin.clientError}`;
  if (plugin.description) return plugin.description;
  if (plugin.id === 'clock') return '为插件提供启动时间';
  if (plugin.id === 'diagnostics') return '读取时钟服务并提供主机诊断';
  return 'Profile 插件';
}
