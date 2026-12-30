import { useLayoutEffect, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';

const presets = {
  Crystal: { transparency: 86, refraction: 85 },
  Frosted: { transparency: 60, refraction: 52 },
  Obsidian: { transparency: 26, refraction: 30 },
};
const defaults = { ...presets.Crystal, motion: 70, accent: '', aurora: false };
const storageKey = 'home-dashboard.vitreus';

function readSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    const settings = { ...defaults };
    for (const key of ['transparency', 'refraction', 'motion'] as const) {
      if (Number.isFinite(stored[key])) settings[key] = Math.max(0, Math.min(100, stored[key]));
    }
    if (/^#[0-9a-f]{6}$/i.test(stored.accent)) settings.accent = stored.accent;
    settings.aurora = stored.aurora === true;
    return settings;
  } catch {
    return defaults;
  }
}

export function GlassSettings() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState(readSettings);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const { transparency, refraction, motion, accent, aurora } = settings;
    root.style.setProperty('--glass-light', String(transparency / 100));
    root.style.setProperty('--glass-bend', String(refraction / 100));
    root.style.setProperty('--glass-motion', String(motion / 100));
    if (accent) root.style.setProperty('--glass-accent', accent);
    root.toggleAttribute('data-still', !motion);
    root.toggleAttribute('data-aurora', aurora);
    window.dispatchEvent(new Event('vitreus-settings'));
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings));
    } catch { /* Settings still apply for this visit. */ }
    return () => {
      for (const name of ['light', 'bend', 'motion', 'accent']) root.style.removeProperty('--glass-' + name);
      root.removeAttribute('data-still');
      root.removeAttribute('data-aurora');
    };
  }, [settings]);

  return (
    <>
      <button type="button" title="Customize Vitreus" aria-label="Customize Vitreus" onClick={() => dialog.current?.showModal()}>
        <SlidersHorizontal />
      </button>
      <dialog ref={dialog} className="glass-settings" aria-labelledby="glass-title"
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <form method="dialog">
          <header><h2 id="glass-title">Vitreus</h2><button aria-label="Close settings"><X /></button></header>
          <div className="glass-presets">
            {Object.entries(presets).map(([name, preset]) => (
              <button key={name} type="button" onClick={() => setSettings({ ...settings, ...preset })}
                aria-pressed={preset.transparency === settings.transparency && preset.refraction === settings.refraction}>
                {name}
              </button>
            ))}
          </div>
          {(['transparency', 'refraction', 'motion'] as const).map(key => (
            <label key={key}>
              <span>{key}<output>{settings[key]}%</output></span>
              <input type="range" min="0" max="100" value={settings[key]}
                onChange={event => setSettings({ ...settings, [key]: event.target.valueAsNumber })} />
            </label>
          ))}
          <div className="glass-colors" role="group" aria-label="Accent color">
            {['', '#79f2da', '#94dbff', '#c8b6ff', '#ffbaca', '#ffd796'].map((color, index) => (
              <button key={color} type="button" aria-pressed={settings.accent === color}
                aria-label={['Wallpaper accent', 'Mint', 'Sky', 'Lilac', 'Rose', 'Honey'][index]}
                style={{ backgroundColor: color }} onClick={() => setSettings({ ...settings, accent: color })}>
                {!color && 'Auto'}
              </button>
            ))}
          </div>
          <label className="glass-aurora">
            <input type="checkbox" checked={settings.aurora} onChange={event => setSettings({ ...settings, aurora: event.target.checked })} />
            Animate aurora lighting
          </label>
          <footer>
            <button type="button" onClick={() => setSettings(defaults)}>Reset</button>
            <button className="primary">Done</button>
          </footer>
        </form>
      </dialog>
    </>
  );
}
