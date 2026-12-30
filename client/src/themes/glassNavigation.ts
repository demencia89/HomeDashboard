import { flushSync } from 'react-dom';

function visibleItems(selector: string) {
  const items = new Map<string, { element: HTMLElement; rect: DOMRect }>();
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    const rect = element.getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) continue;
    items.set(element.dataset.glassItem ?? '', { element, rect });
  }
  return items;
}

// Animate the live elements so the wallpaper renderer follows their bounds.
// Limit matching to the current view and visible items, even in a long list.
export function navigateGlass(update: () => void, mode: 'server' | 'layout' | 'tab' = 'server') {
  const root = document.documentElement;
  if (root.dataset.theme !== 'vitreus' || root.hasAttribute('data-still') || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  const selector = mode === 'server' ? '[data-glass-item^="server/"]' : '[data-glass-item^="app/"], article[data-glass-item]';
  const before = mode === 'tab' ? new Map() : visibleItems(selector);
  const group = document.querySelector(mode === 'tab' ? '.tabs' : '.view-pane:not(.hidden) .segmented');
  const from = group?.querySelector('.active')?.getBoundingClientRect();
  flushSync(update);
  const motion = Number(root.style.getPropertyValue('--glass-motion') || .7);
  const timing = { duration: 240 + 210 * motion, easing: 'cubic-bezier(.2,.85,.22,1)' };
  const active = group?.querySelector<HTMLElement>('.active');
  if (from && active && mode !== 'server') {
    const to = active.getBoundingClientRect();
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    active.style.setProperty('--pill-from', `translate(${dx}px,${dy}px) scaleX(${from.width / to.width})`);
    active.style.setProperty('--pill-mid', `translate(${dx * .35}px,${dy * .35}px) scaleX(${1 + .22 * motion})`);
  }
  if (mode === 'tab') return;

  const after = visibleItems(selector);
  if (mode === 'server' && ![...after.keys()].some(key => before.has(key))) {
    document.querySelector('.workspace')?.animate([{ opacity: .52, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], timing);
  }
  for (const [key, { element, rect }] of after) {
    const previous = before.get(key)?.rect;
    if (!previous || !rect.height) continue;
    const dx = previous.left - rect.left + (previous.width - rect.width) / 2;
    const dy = previous.top - rect.top + (previous.height - rect.height) / 2;
    if (!dx && !dy && previous.width === rect.width && previous.height === rect.height) continue;
    for (const animation of element.getAnimations()) {
      if (animation instanceof CSSAnimation && animation.animationName === 'vitreus-rise') animation.cancel();
    }
    element.animate([
      { transform: `translate(${dx}px,${dy}px) scale(${previous.width / rect.width},${previous.height / rect.height})`, opacity: .12 },
      { transform: 'none', opacity: 1 },
    ], timing);
  }
  document.querySelector('.app-shell')?.dispatchEvent(new Event('vitreus-navigate'));
}
