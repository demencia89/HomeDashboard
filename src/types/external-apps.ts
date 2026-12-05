export interface ExternalApp {
  title: string;
  url: string;
  iconUrl?: string;
}

export function isWebLink(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeExternalApps(value: unknown): Record<string, ExternalApp> {
  const apps: Record<string, ExternalApp> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return apps;

  for (const [id, app] of Object.entries(value)) {
    if (!/^[a-f0-9]{32}$/.test(id) || !app || typeof app.title !== 'string' || !isWebLink(app.url)) continue;
    const title = app.title.trim();
    if (title) {
      apps[id] = { title, url: new URL(app.url).href, ...(isWebLink(app.iconUrl) ? { iconUrl: new URL(app.iconUrl).href } : {}) };
    }
  }
  return apps;
}
