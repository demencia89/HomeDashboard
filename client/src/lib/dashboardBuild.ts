import { useCallback, useEffect, useRef, useState } from 'react';
import { readSessionRecord, writeSessionRecord } from './storage';

export function readDashboardBuild(page: Document) {
  if (!page.getElementById('root') || page.title !== 'HomeDashboard') return;
  const entry = page.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src');
  if (!entry) return;
  const styles = Array.from(page.querySelectorAll('link[rel="stylesheet"][href]'), (link) => link.getAttribute('href')).sort();
  const version = page.querySelector<HTMLMetaElement>('meta[name="dashboard-version"]')?.content;
  return { version, key: JSON.stringify([entry, styles, version]) };
}

// Capture the original HTML before lazy-loaded styles or a later server deployment can change it.
export const loadedDashboard = readDashboardBuild(document);
const dismissalKey = 'homedashboard.dismissedDashboardBuild';

export function useDashboardBuild() {
  const [deployed, setDeployed] = useState<typeof loadedDashboard>();
  const [dismissed, setDismissed] = useState<string | undefined>(() => readSessionRecord<string>(dismissalKey).key);
  const pending = useRef<Promise<void> | null>(null);
  const check = useCallback(() => {
    if (pending.current) return pending.current;
    pending.current = fetch('/index.html', { cache: 'no-store', headers: { Accept: 'text/html' } })
      .then(async (response) => {
        if (!response.ok) return;
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        const build = readDashboardBuild(page);
        if (build) setDeployed(build);
      })
      .catch(() => { /* Retain the last known build while the server is unreachable. */ })
      .finally(() => { pending.current = null; });
    return pending.current;
  }, []);

  useEffect(() => {
    const onReturn = () => { if (document.visibilityState === 'visible') void check(); };
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [check]);

  const changed = loadedDashboard && deployed && deployed.key !== loadedDashboard.key ? deployed : undefined;
  function dismiss() {
    if (!changed) return;
    writeSessionRecord(dismissalKey, { key: changed.key });
    setDismissed(changed.key);
  }
  function showDismissed() {
    writeSessionRecord(dismissalKey, {});
    setDismissed(undefined);
  }
  return { check, changed, ready: changed?.key === dismissed ? undefined : changed, dismiss, showDismissed };
}
