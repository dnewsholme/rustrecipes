export interface AccentPreset {
  id: string;
  label: string;
  accent: string;
  hover: string;
  rgb: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'amber', label: 'Amber', accent: '#f59e0b', hover: '#d97706', rgb: '245, 158, 11' },
  { id: 'emerald', label: 'Emerald', accent: '#10b981', hover: '#059669', rgb: '16, 185, 129' },
  { id: 'teal', label: 'Teal', accent: '#14b8a6', hover: '#0d9488', rgb: '20, 184, 166' },
  { id: 'blue', label: 'Blue', accent: '#3b82f6', hover: '#2563eb', rgb: '59, 130, 246' },
  { id: 'violet', label: 'Violet', accent: '#8b5cf6', hover: '#7c3aed', rgb: '139, 92, 246' },
  { id: 'rose', label: 'Rose', accent: '#f43f5e', hover: '#e11d48', rgb: '244, 63, 94' },
  { id: 'orange', label: 'Orange', accent: '#f97316', hover: '#ea580c', rgb: '249, 115, 22' },
];

export function applyAccentColor(id?: string | null) {
  const preset = ACCENT_PRESETS.find((p) => p.id === id) || ACCENT_PRESETS[0];
  const root = document.documentElement;
  root.style.setProperty('--accent', preset.accent);
  root.style.setProperty('--accent-hover', preset.hover);
  root.style.setProperty('--accent-glow', `rgba(${preset.rgb}, 0.22)`);
  root.style.setProperty('--primary', preset.accent);
  root.style.setProperty('--primary-hover', preset.hover);
  root.style.setProperty('--border-focus', `rgba(${preset.rgb}, 0.55)`);
  root.style.setProperty('--accent-rgb', preset.rgb);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', preset.accent);
}
