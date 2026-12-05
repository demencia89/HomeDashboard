import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { InstallerStatus, ReleaseImage } from '../../../src/types/release-install';

const labels: Record<InstallerStatus['phase'], string> = {
  idle: '', checking: 'Checking release', downloading: 'Downloading image', loading: 'Loading image',
  restarting: 'Restarting HomeDashboard', verifying: 'Checking dashboard health', restoring: 'Restoring previous version',
  installed: 'Installed', rolled_back: 'Previous version restored', failed: 'Installation failed', recovery_failed: 'Recovery needs attention',
};

export function ReleaseInstaller({ image, onInstalled }: { image?: ReleaseImage; onInstalled: () => void }) {
  const [status, setStatus] = useState<InstallerStatus>();
  const [reviewTag, setReviewTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [disconnected, setDisconnected] = useState(false);
  const lastInstalled = useRef('');
  const generation = useRef(0);
  const active = !!status && ['checking', 'downloading', 'loading', 'restarting', 'verifying', 'restoring'].includes(status.phase);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const response = await fetch('/api/app/installer', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const next: InstallerStatus = await response.json();
      if (current !== generation.current) return;
      setStatus(next);
      setDisconnected(false);
      if (next.phase === 'installed' && next.tag && lastInstalled.current !== next.tag) {
        lastInstalled.current = next.tag;
        onInstalled();
      }
    } catch { if (current === generation.current) setDisconnected(true); }
  }, [onInstalled]);

  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { generation.current++; window.removeEventListener('focus', refresh); };
  }, [refresh]);
  useEffect(() => {
    if (!active && !disconnected && !image) return;
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, active || disconnected ? 3000 : 15000);
    return () => window.clearInterval(timer);
  }, [active, disconnected, image, refresh]);

  async function install(target: ReleaseImage) {
    setBusy(true);
    setError('');
    generation.current++;
    try {
      const response = await fetch('/api/app/installer', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HomeDashboard-Install': '1' },
        body: JSON.stringify({ tag: target.tag, digest: target.digest }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to start installation.');
      generation.current++;
      setStatus(result);
      setReviewTag('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to reach the host updater.');
      void refresh();
    } finally { setBusy(false); }
  }

  if (!status?.enabled) return null;
  const issue = ['failed', 'rolled_back', 'recovery_failed'].includes(status.phase);
  const offer = image && image.arch === status.arch && image.tag !== (status.phase === 'installed' ? status.tag : '');
  if (!active && !issue && !offer) return null;
  return (
    <section className="update-notice" aria-label="Release installation">
      {(active || issue) && <div role="status"><strong>{labels[status.phase]} {status.tag}</strong>
        {status.phase === 'downloading' && <progress aria-label="Image download" max={100} value={status.percent ?? 0} />}
        {status.message && <p>{status.message}</p>}
        {active && disconnected && <small> Reconnecting to HomeDashboard…</small>}
      </div>}
      {!active && offer && image && status.phase !== 'recovery_failed' && (reviewTag === image.digest ? (
        <>
          <strong>Install HomeDashboard {image.tag}?</strong>
          {image.notes && <details open><summary>Release notes</summary><div className="install-release-notes">{image.notes}</div></details>}
          <span>HomeDashboard will briefly restart. Your saved settings stay on the host.</span>
          <button type="button" className="update-action" disabled={busy} onClick={() => void install(image)}><Download size={15} /> Confirm installation</button>
          <button type="button" className="update-action" disabled={busy} onClick={() => { setReviewTag(''); setError(''); }}>Cancel</button>
        </>
      ) : <button type="button" className="update-action" onClick={() => setReviewTag(image.digest)}><Download size={15} /> Install {image.tag}</button>)}
      {error && <p role="alert">{error}</p>}
      {active && status.phase !== 'downloading' && <RefreshCw className="spin-icon" size={14} aria-hidden="true" />}
    </section>
  );
}
