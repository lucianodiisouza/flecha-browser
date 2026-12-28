/** Reader Mode's choices of text and background, and reading back the saved ones. */

export const SIZES = [15, 17, 19, 21, 24, 28];

export const WIDTHS = [
  { id: 'narrow', label: 'Narrow column', ch: 52 },
  { id: 'medium', label: 'Medium column', ch: 66 },
  { id: 'wide', label: 'Wide column', ch: 88 },
] as const;

export const FONTS = [
  { id: 'sans', label: 'Sans serif', text: 'Sans' },
  { id: 'serif', label: 'Serif', text: 'Serif' },
] as const;

export const THEMES = [
  { id: 'auto', label: 'Automatic background' },
  { id: 'light', label: 'Light background' },
  { id: 'sepia', label: 'Sepia background' },
  { id: 'dark', label: 'Dark background' },
] as const;

export interface ReaderOptions {
  size: number;
  width: (typeof WIDTHS)[number]['id'];
  font: (typeof FONTS)[number]['id'];
  theme: (typeof THEMES)[number]['id'];
}

/** The saved options, with the usual value for any that is missing or no longer offered. */
export function readerOptions(saved: unknown): ReaderOptions {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<ReaderOptions>;
  return {
    size: SIZES.includes(s.size!) ? s.size! : 19,
    width: WIDTHS.find((w) => w.id === s.width)?.id ?? 'medium',
    font: FONTS.find((f) => f.id === s.font)?.id ?? 'serif',
    theme: THEMES.find((t) => t.id === s.theme)?.id ?? 'auto',
  };
}
