/**
 * Keeps `--visible-height` at the height above the on-screen keyboard. iOS does not shrink the
 * page for the keyboard, so a dialog could not be scrolled to its end otherwise.
 */
export function trackVisibleHeight(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const update = () => document.documentElement.style.setProperty('--visible-height', `${Math.round(viewport.height)}px`);
  viewport.addEventListener('resize', update);
  update();
}
