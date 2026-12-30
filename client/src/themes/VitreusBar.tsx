import { useEffect, useRef, useState } from 'react';
import { Activity, Container, PanelLeftClose, PanelLeftOpen, Server } from 'lucide-react';
import type { AppWallpaperInfo, ServerProfile, SystemMetrics } from '../types';
import { GlassSettings } from './GlassSettings';
import aurora from './aurora.webp';

interface VitreusBarProps {
  wallpaper: AppWallpaperInfo;
  children: React.ReactNode;
  servers: ServerProfile[];
  metrics: Record<string, SystemMetrics>;
  selected?: ServerProfile;
  containersActive: boolean;
  collapsed: boolean;
  updateReady: boolean;
  monitoring: boolean;
  onToggle: () => void;
  onSelect: (server: ServerProfile) => void;
  onFleet: () => void;
  onContainers: () => void;
}

export function VitreusBar({
  wallpaper, children, servers, metrics, selected, containersActive, collapsed, updateReady, monitoring, onToggle, onSelect, onFleet, onContainers,
}: VitreusBarProps) {
  const toggleLabel = collapsed ? 'Show sidebar' : 'Hide sidebar';
  const online = servers.filter((server) => metrics[server.id]?.online).length;

  const [preview, setPreview] = useState('');
  const [pinned, setPinned] = useState(false);
  const [notice, setNotice] = useState('');
  const bar = useRef<HTMLElement>(null);
  const previous = useRef(metrics);
  const shown = pinned ? servers : servers.filter(server => server.id === preview);
  const expanded = Boolean(shown.length || notice);
  const close = () => { setPinned(false); setPreview(''); };

  useEffect(() => {
    const changed = servers.filter(({ id }) => previous.current[id] && metrics[id]
      && previous.current[id].online !== metrics[id].online);
    previous.current = metrics;
    if (changed.length === 1) {
      const server = changed[0];
      setNotice(server.alias + (metrics[server.id].online ? ' is back online' : ' went offline'));
    } else if (changed.length) setNotice(online + ' of ' + servers.length + ' online');
  }, [metrics, servers, online]);

  useEffect(() => {
    const announce = (event: Event) => setNotice((event as CustomEvent<string>).detail);
    const outside = (event: MouseEvent) => {
      if (!bar.current?.contains(event.target as Node)) close();
    };
    window.addEventListener('vitreus-notice', announce);
    window.addEventListener('click', outside);
    return () => {
      window.removeEventListener('vitreus-notice', announce);
      window.removeEventListener('click', outside);
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <>
      <VitreusWallpaper key={wallpaper.url} {...wallpaper} />
      <nav ref={bar} className="vitreus-bar" aria-label="Quick navigation"
        onClick={event => { if (!(event.target as Element).closest('.glass-summary')) close(); }}
        onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(); }}
        onKeyDown={event => { if (event.key === 'Escape') close(); }}>
        <button type="button" title={collapsed && updateReady ? 'Updates in sidebar' : toggleLabel} aria-label={toggleLabel} data-updates={collapsed && updateReady} aria-expanded={!collapsed} onClick={onToggle}>
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </button>
        <div className="vitreus-switcher" onPointerLeave={() => setPreview('')}>
          {servers.map((server) => (
            <button
              type="button"
              key={server.id}
              onPointerEnter={event => { if (event.pointerType === 'mouse') setPreview(server.id); }}
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setPreview(server.id); }}
              onBlur={() => setPreview('')}
              aria-label={server.alias}
              data-online={metrics[server.id]?.online}
              aria-current={selected?.id === server.id ? 'page' : undefined}
              onClick={() => onSelect(server)}
            />
          ))}
        </div>
        <button type="button" className="glass-summary" aria-expanded={pinned} aria-label="Server activity" title="Server activity"
          disabled={!servers.length} onClick={() => { setPreview(''); setPinned(!pinned); }}>
          <Activity /><strong>{selected?.alias ?? (servers.length ? `${online} of ${servers.length} online` : 'HomeDashboard')}</strong>
        </button>
        <button type="button" title="All Servers" aria-label="All Servers" aria-current={!selected && !containersActive ? 'page' : undefined} onClick={onFleet}>
          <Server />
        </button>
        <button type="button" title="All Containers" aria-label="All Containers" aria-current={containersActive ? 'page' : undefined} onClick={onContainers}>
          <Container />
        </button>
        {children}
        <GlassSettings />
        <VitreusClock />
        <div className="glass-activity" data-open={expanded}
          style={{ '--reading-count': shown.length + Number(Boolean(notice)) } as React.CSSProperties}>
          <div>
            <div className="glass-readings">
              <span role="status">{notice}</span>
              {shown.map(server => (
                <button key={server.id} type="button" tabIndex={pinned ? 0 : -1} onClick={() => onSelect(server)}>
                  <b>{server.alias}</b>
                  <ServerReadings sample={metrics[server.id]} cached={!monitoring || Boolean(selected && selected.id !== server.id)} />
                </button>
              ))}
            </div>
          </div>
        </div>
      </nav>
    </>
  );
}

function ServerReadings({ sample, cached }: { sample?: SystemMetrics; cached: boolean }) {
  if (!sample) return <>Waiting for metrics</>;
  if (!sample.online) return <>{cached ? 'Last seen offline' : 'Offline'}</>;
  const { used, total } = sample.memory;
  return (
    <>
      {cached && <small>Cached</small>}
      <span>CPU <b>{Math.round(sample.cpuUsage)}%</b></span>
      <span>RAM <b>{total ? Math.round(100 * used / total) + '%' : '—'}</b></span>
    </>
  );
}

function VitreusWallpaper({ url, animated }: AppWallpaperInfo) {
  const [failed, setFailed] = useState(false);
  const [image, setImage] = useState<HTMLImageElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const custom = url && !failed;

  useEffect(() => {
    if (!image || !canvas.current) return;
    const layer = canvas.current;
    const accent = custom && wallpaperAccent(image);
    const style = document.documentElement.style;
    if (accent) style.setProperty('--vitreus-accent', accent);

    let disposed = false;
    let stop: (() => void) | undefined;
    if (!custom || !animated) {
      void import('./liquidGlass').then(({ mountGlass }) => {
        if (!disposed) stop = mountGlass(layer, image);
      }).catch(() => { /* The CSS glass also works without the renderer. */ });
    }

    return () => {
      disposed = true;
      stop?.();
      style.removeProperty('--vitreus-accent');
    };
  }, [image, custom, animated]);

  return (
    <div className="vitreus-wallpaper">
      <img src={custom ? url : aurora} alt="" className={custom ? 'custom' : undefined}
        onLoad={(event) => setImage(event.currentTarget)} onError={() => setFailed(true)} />
      <canvas ref={canvas} aria-hidden="true" />
    </div>
  );
}

// Sample the already-loaded wallpaper once. Favor colorful pixels over gray shadows.
function wallpaperAccent(image: HTMLImageElement): string | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 24;
  const context = canvas.getContext('2d');
  if (!context) return;

  try {
    context.drawImage(image, 0, 0, 24, 24);
    const pixels = context.getImageData(0, 0, 24, 24).data;
    const sums = [0, 0, 0];
    let weight = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b, alpha] = pixels.subarray(i, i + 4);
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const score = chroma * alpha;
      sums[0] += r * score;
      sums[1] += g * score;
      sums[2] += b * score;
      weight += score;
    }
    const min = Math.min(...sums);
    const range = Math.max(...sums) - min;
    if (range <= 12 * weight) return;
    // Keep the accent light enough for text on dark glass.
    return `rgb(${sums.map((value) => Math.round(154 + 101 * (value - min) / range)).join(' ')})`;
  } catch {
    // Browsers that restrict canvas reads can still display the image.
    return undefined;
  }
}

function VitreusClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setTimeout(() => setNow(new Date()), 60_000 - Date.now() % 60_000);
    return () => window.clearTimeout(timer);
  }, [now]);

  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');

  return (
    <time dateTime={now.toISOString()} title={now.toLocaleString()}>
      {hours}<span>:{minutes}</span>
      <small>{now.toLocaleDateString(undefined, { weekday: 'short' })}<br />{now.getDate()}</small>
    </time>
  );
}
