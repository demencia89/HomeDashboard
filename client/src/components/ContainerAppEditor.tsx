import { useEffect, useRef, useState, type FormEvent } from 'react';
import { RotateCcw } from 'lucide-react';
import type { ContainerMetric, ServerProfile } from '../types';
import { containerUrl, normalizeContainerIconOverride, normalizeContainerUrlOverride, type ContainerAppSettings } from '../lib/containers';

export function ContainerAppEditor({ server, container, settings, onSave, onClose }: {
  server: ServerProfile;
  container: ContainerMetric;
  settings: ContainerAppSettings;
  onSave: (settings: ContainerAppSettings) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(settings.displayName ?? '');
  const [url, setUrl] = useState(settings.url ?? '');
  const [iconUrl, setIconUrl] = useState(settings.iconUrl ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function save(event: FormEvent) {
    event.preventDefault();
    const link = normalizeContainerUrlOverride(url);
    const icon = normalizeContainerIconOverride(iconUrl);
    if (url.trim() && !link) return setError('Enter an HTTP or HTTPS link for the app.');
    if (iconUrl.trim() && !icon) return setError('Enter an HTTP or HTTPS link for the icon.');
    onSave({ displayName: name.trim(), url: link, iconUrl: icon });
  }

  function reset() {
    setName('');
    setUrl('');
    setIconUrl('');
    setError('');
  }

  return (
    <dialog ref={dialog} className="external-app-editor container-app-editor" aria-labelledby="container-app-heading" onCancel={onClose}>
      <form className="profile-form" onSubmit={save}>
        <header>
          <h3 id="container-app-heading">Edit App</h3>
          <p><strong>{container.name}</strong> on {server.alias}</p>
        </header>
        <label>Display name
          <input autoFocus value={name} placeholder={container.name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>Link URL
          <input inputMode="url" spellCheck={false} placeholder={containerUrl(server, container) ?? 'Optional'} value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label>Icon URL
          <input inputMode="url" spellCheck={false} placeholder="Optional" value={iconUrl} onChange={(e) => setIconUrl(e.target.value)} />
        </label>
        <p>Leave a field blank to use its default. Changes apply only to HomeDashboard.</p>
        {error && <p className="message" role="alert">{error}</p>}
        <div className="external-app-editor-actions">
          <button type="button" className="app-reset" onClick={reset} disabled={!name && !url && !iconUrl}>
            <RotateCcw size={14} /> Reset to defaults
          </button>
          <button type="button" className="command" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary">Save changes</button>
        </div>
      </form>
    </dialog>
  );
}
