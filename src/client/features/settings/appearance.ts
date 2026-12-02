import {
  appearanceDefaults,
  type Appearance,
} from '../../../shared/appearance';

// Local token files use their file stem as the [data-theme] selector.
const tokens = import.meta.glob('./themes/*.css', { eager: true });
const localThemes = Object.keys(tokens).map((path) =>
  path.slice('./themes/'.length, -'.css'.length),
);
export const themes = [
  ...new Set([appearanceDefaults['workbench.colorTheme'], ...localThemes]),
];

export function resolveTheme(theme: string) {
  return themes.includes(theme)
    ? theme
    : appearanceDefaults['workbench.colorTheme'];
}

export function applyAppearance(settings: Appearance) {
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(settings['workbench.colorTheme']);
  root.dataset.mode = settings['workbench.darkMode'] ? 'dark' : 'light';
  root.dataset.compact = String(settings['workbench.compactMode']);
  root.style.fontSize = `${settings['window.fontSize']}px`;
  // An empty value restores the application's font stack from the stylesheet.
  root.style.setProperty(
    '--typo-base--font-family',
    settings['window.fontFamily'],
  );
}
