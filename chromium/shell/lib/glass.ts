/**
 * Settings › Appearance › Glass, for the pages that draw it (ui/glass.css). The stylesheet makes every
 * colour out of the Space's; what CSS can't tell by itself is here: how strong, and which ink reads on it.
 */
import type { GlassStrength } from '../../shared/types';

export const GLASS_STRENGTHS: GlassStrength[] = ['subtle', 'normal', 'strong'];

export interface GlassPreference {
  glass?: boolean;
  glassStrength?: GlassStrength;
}

/** How strong the glass is, or undefined when there is none: switched off, or macOS reduces transparency. */
export const glassOf = (s: GlassPreference, reduceTransparency: boolean): GlassStrength | undefined =>
  s.glass && !reduceTransparency ? (s.glassStrength ?? 'normal') : undefined;

/** A Space's colour; one that has none gets the colour the pages' own stylesheets fall back to. */
export const spaceColour = (color: string | undefined) => (/^#[0-9a-f]{6}$/i.test(color ?? '') ? color! : '#cdd9f7');
/** The lightest a dark ground and the darkest a light one may be (WCAG luminance): in between, no ink reads well. */
const DARK_MOST = 0.043;
const LIGHT_LEAST = 0.67;

const channels = (hex: string) => [1, 3, 5].map((i) => ((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))(parseInt(hex.slice(i, i + 2), 16) / 255));
const toHex = (linear: number[]) =>
  '#' + linear.map((c) => Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255).toString(16).padStart(2, '0')).join('');
const luminance = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * A window's Space colour (spaceTint's) as glass wears it. The palette's own pass through; a custom colour
 * of middling lightness goes lighter or darker, at the same hue, until text can be read on it.
 */
export function glassTint(color: string): string {
  const c = channels(color);
  const y = luminance(c);
  if (y <= DARK_MOST || y >= LIGHT_LEAST) return color;
  if (y < 0.22) return toHex(c.map((v) => (v * DARK_MOST) / y));
  const white = (LIGHT_LEAST - y) / (1 - y);
  return toHex(c.map((v) => v + (1 - v) * white));
}

/** Whether a window of this colour is a light ground, for dark ink, or a dark one. */
export const groundOf = (tint: string): 'light' | 'dark' => (luminance(channels(tint)) < 0.3 ? 'dark' : 'light');
