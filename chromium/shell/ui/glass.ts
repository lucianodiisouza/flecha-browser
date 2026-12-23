import { glassOf, glassTint, groundOf, spaceColour, type GlassPreference } from '../lib/glass';
import { spaceTint } from '../lib/spaceTint';

/** macOS › Accessibility › Display › Reduce transparency (Increase contrast turns it on too): no glass then. */
export const reducedTransparency = matchMedia('(prefers-reduced-transparency: reduce)');

/** The Space colour this page's window wears, in light or dark mode: with glass off, exactly spaceTint's. */
export const shownTint = (s: GlassPreference & { tint: string }, dark: boolean) =>
  glassOf(s, reducedTransparency.matches) ? glassTint(spaceTint(spaceColour(s.tint), dark)) : spaceTint(s.tint, dark);

/** Tells glass.css, through <html>, how strong the glass is and which ink its ground takes. */
export function wearGlass(s: GlassPreference, shown: string, el: HTMLElement = document.documentElement) {
  const strength = glassOf(s, reducedTransparency.matches);
  if (!strength) {
    delete el.dataset.glass;
    delete el.dataset.ground;
    return;
  }
  el.dataset.glass = strength;
  el.dataset.ground = groundOf(shown);
}
