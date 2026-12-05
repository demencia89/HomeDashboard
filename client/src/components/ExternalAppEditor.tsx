import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isWebLink, type ExternalApp } from '../../../src/types/external-apps';

export function ExternalAppEditor({ app, onSave, onClose }: {
  app?: ExternalApp;
  onSave: (app: ExternalApp) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(app?.title ?? '');
  const [url, setUrl] = useState(app?.url ?? '');
  const [iconUrl, setIconUrl] = useState(app?.iconUrl ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function save(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !isWebLink(url) || (iconUrl.trim() && !isWebLink(iconUrl))) {
      setError('Enter a title and use HTTP or HTTPS for each URL.');
      return;
    }
    onSave({ title: title.trim(), url: new URL(url).href, ...(iconUrl.trim() ? { iconUrl: new URL(iconUrl).href } : {}) });
  }

  return (
    <dialog ref={dialog} className="external-app-editor" aria-labelledby="external-app-heading" onCancel={onClose}>
      <form className="profile-form" onSubmit={save}>
        <h3 id="external-app-heading">{app ? 'Edit external app' : 'Add external app'}</h3>
        <label>Title<input autoFocus required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Link URL<input required type="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
        <label>Icon URL (optional)<input type="url" placeholder="https://…" value={iconUrl} onChange={(e) => setIconUrl(e.target.value)} /></label>
        {error && <p className="message" role="alert">{error}</p>}
        <div className="external-app-editor-actions">
          <button type="button" className="command" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary">{app ? 'Save changes' : 'Add app'}</button>
        </div>
      </form>
    </dialog>
  );
}
