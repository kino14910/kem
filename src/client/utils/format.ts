import type { MarketRelease, ReleaseMetadata } from '../../shared/market-index';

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

/** Release facts shared by the installed list and the marketplace card. */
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
