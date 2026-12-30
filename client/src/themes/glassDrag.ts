import type { PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { cloneDragCard } from '../lib/dragPreview';

// Preview in CSS order, keeping React's keyed elements (and saved preferences)
// untouched until the pointer is released. Hidden apps keep their order keys.
export function startGlassDrag(
  event: ReactPointerEvent<HTMLElement>,
  visible: string[],
  commit: (keys: string[]) => void,
  order = visible,
) {
  if (document.documentElement.dataset.theme !== 'vitreus' || !event.isPrimary || event.button !== 0 || visible.length < 2) return;
  const grid = event.currentTarget;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('a, input, button:not(.container-app-launch), .container-app-menu')) return;
  if (event.pointerType === 'touch' && !target.closest('.fleet-server-icon, .container-app-icon-wrap')) return;
  const source = target.closest<HTMLElement>('article');
  if (!source || source.parentElement !== grid) return;

  const cards = Array.from(grid.querySelectorAll<HTMLElement>(':scope > article'));
  const from = cards.indexOf(source);
  if (from < 0 || cards.length !== visible.length) return;

  const { clientX: startX, clientY: startY, pointerId } = event;
  const motion = Number(document.documentElement.style.getPropertyValue('--glass-motion'));
  const reduced = !motion || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const events = new AbortController();
  const { signal } = events;
  const shifts = new Map<HTMLElement, Animation>();
  const origin = source.getBoundingClientRect();
  let ghost: HTMLElement | undefined;
  let slots: DOMRect[];
  let scrollStart = 0;
  let to = from;
  let frame = 0;
  let x = startX;
  let y = startY;
  let followX = x;
  let followY = y;
  let previous = performance.now();

  // Measure both sides of the layout change so interrupted moves continue
  // from their current positions, even when a card wraps to another row.
  function preview(index: number) {
    const before = cards.map(card => card.getBoundingClientRect());
    shifts.forEach(animation => animation.cancel());
    shifts.clear();
    to = index;
    const next = [...cards];
    next.splice(to, 0, ...next.splice(from, 1));
    next.forEach((card, i) => { card.style.order = String(i); });
    if (reduced) return;
    const after = cards.map(card => card.getBoundingClientRect());
    cards.forEach((card, i) => {
      const dx = before[i].x - after[i].x;
      const dy = before[i].y - after[i].y;
      if (!dx && !dy) return;
      shifts.set(card, card.animate([
        { translate: `${dx}px ${dy}px` }, { translate: '0 0' },
      ], { duration: 360, easing: 'cubic-bezier(.22, 1.18, .32, 1)' }));
    });
    grid.dispatchEvent(new Event('vitreus-reorder', { bubbles: true }));
  }

  function trackSlot() {
    const sy = y + window.scrollY - scrollStart;
    const index = slots.findIndex(rect => x >= rect.left && x <= rect.right && sy >= rect.top && sy <= rect.bottom);
    if (index !== -1 && index !== to) preview(index);
  }

  const tick = (now: number) => {
    if (!ghost) return;
    if (!grid.isConnected || grid.children.length !== cards.length || !source.isConnected) return finish(false);
    const dt = Math.max(1, Math.min(50, now - previous));
    previous = now;
    const edge = Math.min(76, innerHeight * .12);
    const speed = Math.max(0, y - innerHeight + edge) - Math.max(0, edge - y);
    if (speed) window.scrollBy(0, Math.sign(speed) * Math.min(1, Math.abs(speed) / edge) * dt * .9);
    trackSlot();

    // A short damped follow gives the lifted surface mass. The lag vector
    // controls both perspective and the position of the reflection.
    const follow = reduced ? 1 : 1 - Math.exp(-dt / 32);
    followX += (x - followX) * follow;
    followY += (y - followY) * follow;
    const dx = Math.tanh((x - followX) / 52) * motion;
    const dy = Math.tanh((y - followY) / 52) * motion;
    const left = origin.left + followX - startX;
    const top = origin.top + followY - startY;
    ghost.style.setProperty('--shine-x', `${34 - dx * 36}%`);
    ghost.style.setProperty('--shine-y', `${12 - dy * 45}%`);
    ghost.style.transform = `translate3d(${left}px,${top}px,0) perspective(850px) rotateX(${-dy * 12}deg) rotateY(${dx * 14}deg) rotateZ(${dx * 4}deg)`;
    frame = requestAnimationFrame(tick);
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    x = e.clientX;
    y = e.clientY;
    if (ghost || Math.hypot(x - startX, y - startY) < 6) return;
    grid.setPointerCapture(pointerId);
    slots = cards.map(card => card.getBoundingClientRect());
    scrollStart = window.scrollY;
    ghost = cloneDragCard(source, origin);
    grid.dataset.sorting = '';
    source.dataset.slot = '';
    tick(performance.now());
  };

  const finish = (save: boolean) => {
    events.abort();
    cancelAnimationFrame(frame);
    if (!ghost) return;
    if (grid.hasPointerCapture(pointerId)) grid.releasePointerCapture(pointerId);
    // A drop must never open the app or server under the pointer.
    const blockClick = (e: MouseEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
    window.addEventListener('click', blockClick, { once: true, capture: true });
    window.setTimeout(() => window.removeEventListener('click', blockClick, true), 0);

    if (save && from !== to) {
      const next = [...order];
      const i = next.indexOf(visible[from]);
      const j = next.indexOf(visible[to]);
      next.splice(j, 0, ...next.splice(i, 1));
      flushSync(() => commit(next));
    } else if (from !== to) {
      preview(from);
    }
    cards.forEach(card => card.style.removeProperty('order'));
    delete grid.dataset.sorting;
    shifts.get(source)?.cancel();
    delete source.dataset.slot;
    if (reduced || !source.isConnected) {
      ghost.remove();
      return;
    }
    const landing = source.getBoundingClientRect();
    const destination = `translate3d(${landing.left}px,${landing.top}px,0)`;
    const clone = ghost;
    const settle = clone.animate([
      { transform: clone.style.transform, scale: 1.055, opacity: 1 },
      { transform: destination, scale: .975, opacity: .92, offset: .64 },
      { transform: destination, scale: 1.01, opacity: .55, offset: .82 },
      { transform: destination, scale: 1, opacity: 0 },
    ], { duration: 380, easing: 'cubic-bezier(.25,.7,.32,1)', fill: 'forwards' });
    settle.onfinish = settle.oncancel = () => clone.remove();
    source.animate([
      { boxShadow: '0 0 0 0 #a5ffed88, inset 0 0 28px #a5ffed55' },
      { boxShadow: '0 0 0 15px #a5ffed00, inset 0 0 0 #a5ffed00' },
    ], { delay: 100, duration: 520, easing: 'ease-out' });
  };

  window.addEventListener('dragstart', e => {
    e.preventDefault();
    e.stopPropagation();
  }, { signal, capture: true });
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', e => {
    if (e.pointerId !== pointerId) return;
    x = e.clientX;
    y = e.clientY;
    if (ghost) trackSlot();
    finish(true);
  }, { signal });
  window.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) finish(false); }, { signal });
  window.addEventListener('keydown', e => { if (e.key === 'Escape') finish(false); }, { signal });
  window.addEventListener('blur', () => finish(false), { signal });
  window.addEventListener('resize', () => finish(false), { signal });
  grid.addEventListener('lostpointercapture', e => { if (e.target === grid) finish(false); }, { signal });
}
