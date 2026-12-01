import type { ReleaseMetadata } from '../shared/market-index';
import type { PluginCategory } from '../shared/plugin-metadata';
import type {
  PluginSearchFilter,
  PluginStatusFilterId,
} from '../shared/plugin-search';
import { parsePluginQuery } from '../shared/plugin-search.ts';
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

/** One authoritative set of category display names for the UI. */
export const categoryLabels: Record<PluginCategory, string> = {
  media: '媒体',
  productivity: '效率',
  development: '开发',
  system: '系统',
  network: '网络',
  customization: '主题与外观',
  integration: '集成',
  game: '游戏',
  other: '其他',
};

export function categoryLabel(category: PluginCategory) {
  return categoryLabels[category];
}

export const statusFilterLabels: Record<PluginStatusFilterId, string> = {
  installed: '已安装',
  updates: '有更新',
  builtin: '内置',
  enabled: '已启用',
  disabled: '已禁用',
};

export function pluginFilterLabel(filter: PluginSearchFilter) {
  return filter.id === 'category'
    ? `类别：${categoryLabel(filter.category ?? 'other')}`
    : statusFilterLabels[filter.id];
}

export function pluginFilterKey(filter: PluginSearchFilter) {
  return filter.id === 'category' ? `category:${filter.category}` : filter.id;
}

export interface PluginFilterChip {
  filter: PluginSearchFilter;
  label: string;
}

/** Chips are derived entirely from the query string, never a second state. */
export function pluginFilterChips(input: string): PluginFilterChip[] {
  return parsePluginQuery(input).filters.map((filter) => ({
    filter,
    label: pluginFilterLabel(filter),
  }));
}

export function stateLabel(plugin: PluginInfo) {
  if (plugin.clientPending) return '界面等待依赖';
  return plugin.clientError ? '界面失败' : labels[plugin.state];
}

export function description(plugin: PluginInfo) {
  if (plugin.clientError) return `客户端插件加载失败 · ${plugin.clientError}`;
  if (plugin.description) return plugin.description;
  if (plugin.id === 'clock') return '为插件提供启动时间';
  if (plugin.id === 'diagnostics') return '读取时钟服务并提供主机诊断';
  return 'Profile 插件';
}
