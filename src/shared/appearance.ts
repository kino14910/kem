export const appearanceDefaults = {
  'workbench.compactMode': false,
  'workbench.darkMode': false,
  'workbench.colorTheme': 'cerberus',
  'window.fontSize': 16,
  'window.fontFamily': '',
};
export type Appearance = typeof appearanceDefaults;
export const minFontSize = 12;
export const maxFontSize = 24;

export function validateAppearance(value: unknown): Appearance {
  if (!value || typeof value !== 'object') throw new Error('外观设置格式无效');
  const data = value as Record<string, unknown>;
  const compact = data['workbench.compactMode'];
  const dark =
    data['workbench.darkMode'] ?? appearanceDefaults['workbench.darkMode'];
  const theme =
    data['workbench.colorTheme'] ?? appearanceDefaults['workbench.colorTheme'];
  if (typeof dark !== 'boolean') throw new Error('深色模式必须是布尔值');
  if (typeof theme !== 'string' || !theme.trim()) throw new Error('请选择主题');
  const size = data['window.fontSize'];
  const family = data['window.fontFamily'];
  if (typeof compact !== 'boolean') throw new Error('紧凑模式必须是布尔值');
  if (
    typeof size !== 'number' ||
    !Number.isInteger(size) ||
    size < minFontSize ||
    size > maxFontSize
  ) {
    throw new Error(
      `界面字号必须是 ${minFontSize} 到 ${maxFontSize} 之间的整数`,
    );
  }
  if (typeof family !== 'string' || family.length > 200)
    throw new Error('字体名称过长或格式无效');
  return {
    'workbench.compactMode': compact,
    'workbench.darkMode': dark,
    'workbench.colorTheme': theme,
    'window.fontSize': size,
    'window.fontFamily': family.trim(),
  };
}
