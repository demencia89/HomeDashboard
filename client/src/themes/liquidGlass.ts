import fragmentSource from './liquid.frag?raw';

// These surfaces sit directly over the wallpaper. Nested panels and dialogs
// use CSS backdrop-filter so they still blur whatever is actually behind them.
const surfaces = [
  '.vitreus-bar', '.sidebar:not([inert])', '.server-topbar', '.profile-panel',
  '.workspace:not(.fleet-workspace) .main-panel', '.fleet-header', '.fleet-list', '.fleet-card',
  '.all-containers-panel .container-app-card', '.all-containers-panel .container-table',
  '.all-containers-panel .container-logs-panel', '.fleet-workspace .container-message',
  '.fleet-workspace .empty-state',
].join(',');

const vertexSource = `#version 300 es
uniform vec2 viewport;
uniform vec4 panel;
out vec2 position;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  position = panel.xy + corner * panel.zw;
  gl_Position = vec4((position / viewport * 2. - 1.) * vec2(1., -1.), 0., 1.);
}`;

function createRenderer(gl: WebGL2RenderingContext, image: HTMLImageElement) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
    const shader = gl.createShader(kind);
    if (!shader) throw new Error('Unable to create a glass shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Glass shader failed');
  gl.useProgram(program);

  const limit = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 2560);
  const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
  const source = document.createElement('canvas');
  source.width = Math.max(1, Math.round(image.naturalWidth * scale));
  source.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = source.getContext('2d');
  if (!context) throw new Error('Unable to sample wallpaper');
  context.fillStyle = '#091329';
  context.fillRect(0, 0, source.width, source.height);
  context.drawImage(image, 0, 0, source.width, source.height);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  if (gl.getError() !== gl.NO_ERROR) throw new Error('Unable to upload wallpaper');

  const viewport = gl.getUniformLocation(program, 'viewport');
  const pointer = gl.getUniformLocation(program, 'pointer');
  const pulse = gl.getUniformLocation(program, 'pulse');
  const panel = gl.getUniformLocation(program, 'panel');
  const radius = gl.getUniformLocation(program, 'radius');
  const opacity = gl.getUniformLocation(program, 'opacity');
  const thickness = gl.getUniformLocation(program, 'thickness');
  const optics = gl.getUniformLocation(program, 'optics');
  const drift = gl.getUniformLocation(program, 'drift');
  return (width: number, height: number, x: number, y: number, wave: Float32Array, movement: number, panels: Set<HTMLElement>) => {
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(viewport, width, height);
    gl.uniform2f(pointer, x, y);
    gl.uniform3fv(pulse, wave);
    const style = document.documentElement.style;
    gl.uniform3f(optics, Number(style.getPropertyValue('--glass-light')), Number(style.getPropertyValue('--glass-bend')), movement);
    const dx = x < 0 ? 0 : (x - width * .5) * .018 * movement;
    const dy = y < 0 ? 0 : (y - height * .5) * .018 * movement;
    gl.uniform2f(drift, dx, dy);
    image.style.translate = `${dx}px ${dy}px`;
    for (const element of panels) {
      if (element.hasAttribute('data-slot')) continue;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= height || rect.right <= 0 || rect.left >= width) continue;
      const style = getComputedStyle(element);
      gl.uniform4f(panel, rect.left, rect.top, rect.width, rect.height);
      gl.uniform1f(radius, Math.min(24, rect.height / 2, rect.width / 2, parseFloat(style.borderTopLeftRadius)));
      gl.uniform1f(opacity, Number(style.opacity));
      gl.uniform1f(thickness, parseFloat(style.getPropertyValue('--lens-depth')) || 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  };
}

// One wallpaper texture and one fixed canvas for the entire dashboard. No
// polling or permanent animation loop while the dashboard is at rest.
export function mountGlass(canvas: HTMLCanvasElement, image: HTMLImageElement) {
  const shell = canvas.closest<HTMLElement>('.app-shell');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const solid = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)');
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (!shell || solid.matches || (memory && memory <= 2) || navigator.hardwareConcurrency <= 2) return;

  const gl = canvas.getContext('webgl2', {
    antialias: false, depth: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return;
  const release = gl.getExtension('WEBGL_lose_context');
  let draw: ReturnType<typeof createRenderer>;
  try {
    draw = createRenderer(gl, image);
  } catch (error) {
    console.warn('Vitreus is using CSS glass.', error);
    release?.loseContext();
    return;
  }

  const events = new AbortController();
  const { signal } = events;
  const readMotion = () => reduced.matches ? 0 : Number(document.documentElement.style.getPropertyValue('--glass-motion'));
  let motion = readMotion();
  let panels = new Set<HTMLElement>();
  let refresh = true;
  let frame = 0;
  let animateUntil = 0;
  let x = -1000;
  let y = -1000;
  let targetX = x;
  let targetY = y;
  let lastFrame = 0;
  const wave = new Float32Array([0, 0, 1]);
  const waveDuration = 620;
  let waveStart = -Infinity;

  const invalidate = (duration = 0) => {
    if (duration && motion) animateUntil = Math.max(animateUntil, performance.now() + duration);
    if (!frame && !signal.aborted) frame = requestAnimationFrame(render);
  };
  const resized = new ResizeObserver(() => invalidate());
  const changes = new MutationObserver(() => {
    refresh = true;
    invalidate();
  });

  const render = (now: number) => {
    frame = 0;
    if (refresh) {
      refresh = false;
      const next = new Set(shell.querySelectorAll<HTMLElement>(surfaces));
      for (const element of panels) {
        if (next.has(element)) continue;
        resized.unobserve(element);
        delete element.dataset.lens;
      }
      for (const element of next) {
        if (panels.has(element)) continue;
        resized.observe(element);
        element.dataset.lens = '';
      }
      panels = next;
    }
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio, 1.5, Math.sqrt(3_000_000 / (width * height)));
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const follow = 1 - Math.exp(-Math.max(0, now - lastFrame) / 46);
    lastFrame = now;
    x += (targetX - x) * follow;
    y += (targetY - y) * follow;
    wave[2] = Math.min(1, Math.max(0, (now - waveStart) / waveDuration));
    draw(width, height, x, y, wave, motion, panels);
    if (motion && (now < animateUntil || Math.abs(targetX - x) + Math.abs(targetY - y) > .5)) invalidate();
  };

  const stop = () => {
    if (signal.aborted) return;
    events.abort();
    resized.disconnect();
    changes.disconnect();
    cancelAnimationFrame(frame);
    for (const element of panels) delete element.dataset.lens;
    image.style.removeProperty('translate');
    canvas.width = 0;
    if (!gl.isContextLost()) release?.loseContext();
  };
  const resetPointer = () => {
    x = y = targetX = targetY = -1000;
    waveStart = -Infinity;
    invalidate();
  };
  window.addEventListener('pointermove', event => {
    if (!motion || event.pointerType === 'touch') return;
    targetX = event.clientX;
    targetY = event.clientY;
    if (x === -1000) {
      x = targetX;
      y = targetY;
    }
    invalidate();
  }, { signal });
  shell.addEventListener('pointerup', event => {
    if (!motion || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    if (!event.target.closest('button, .fleet-card, .fleet-list-item, [data-sorting]')) return;
    wave[0] = event.clientX;
    wave[1] = event.clientY;
    waveStart = performance.now();
    invalidate(waveDuration);
  }, { signal });
  window.addEventListener('blur', resetPointer, { signal });
  document.documentElement.addEventListener('pointerleave', resetPointer, { signal });
  const applyMotion = () => {
    motion = readMotion();
    if (!motion) resetPointer();
    else invalidate();
  };
  reduced.addEventListener('change', applyMotion, { signal });
  window.addEventListener('vitreus-settings', applyMotion, { signal });
  shell.addEventListener('vitreus-navigate', () => invalidate(500), { signal });
  window.addEventListener('scroll', () => invalidate(), { passive: true, signal });
  shell.addEventListener('vitreus-reorder', () => invalidate(400), { signal });
  shell.addEventListener('transitionrun', event => {
    if (event.pseudoElement || !motion) return;
    if (event.target instanceof HTMLElement && (panels.has(event.target) || event.propertyName === 'grid-template-columns')
      && ['transform', 'translate', 'scale', 'grid-template-columns', 'height'].includes(event.propertyName)) invalidate(460);
  }, { signal });
  shell.addEventListener('animationstart', event => {
    if (event.pseudoElement || !motion) return;
    if (event.target instanceof HTMLElement && (event.target.matches(surfaces) || event.target.matches('.view-pane'))) invalidate(830);
  }, { signal });
  canvas.addEventListener('webglcontextlost', stop, { signal });
  solid.addEventListener('change', stop, { signal });
  resized.observe(canvas);
  changes.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'inert', 'data-slot'] });
  invalidate();
  return stop;
}
