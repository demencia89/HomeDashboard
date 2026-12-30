// Keep a tag's naming convention (including v and image variants) when looking
// for a newer release. Floating tags and digest pins have no version ordering.
export function numberedImage(image: string) {
  const match = /^([a-z0-9][a-z0-9._:/-]*):(v?)(\d+(?:\.\d+){0,3})(-[a-z][a-z0-9._-]*)?$/.exec(image);
  if (!match || image.includes('@') || /^-(?:alpha|beta|rc|dev|nightly|preview)/.test(match[4] ?? '')) return;
  const version = match[3].split('.').map(Number);
  if (!version.every(Number.isSafeInteger)) return;
  return { repository: match[1], prefix: match[2], version, suffix: match[4] ?? '' };
}

export function newerImage(image: string, tags: readonly string[]): string | undefined {
  const pin = numberedImage(image);
  if (!pin) return;
  let best = pin.version;
  let selected: string | undefined;
  for (const tag of tags) {
    const target = pin.repository + ':' + tag;
    const other = numberedImage(target);
    if (!other || other.repository !== pin.repository || other.prefix !== pin.prefix ||
        other.suffix !== pin.suffix || other.version.length !== best.length) continue;
    const index = best.findIndex((value, i) => value !== other.version[i]);
    if (index === -1 || other.version[index] <= best[index]) continue;
    best = other.version;
    selected = target;
  }
  return selected;
}

// Only use known public registry endpoints. Never forward host credentials or
// follow a registry-provided URL from a container's image name.
export async function findNewerImage(image: string): Promise<string | undefined> {
  const pin = numberedImage(image);
  if (!pin) return;
  const parts = pin.repository.split('/');
  const explicit = parts.length > 1 && (/[.:]/.test(parts[0]) || parts[0] === 'localhost');
  const registry = explicit ? parts.shift()! : 'docker.io';
  const hub = ['docker.io', 'registry-1.docker.io', 'index.docker.io'].includes(registry);
  if (!hub && registry !== 'ghcr.io' && registry !== 'quay.io') return;
  if (hub && parts.length === 1) parts.unshift('library');
  if (parts.some(part => !/^[a-z0-9][a-z0-9_.-]*$/.test(part))) return;
  const repo = parts.join('/');
  const endpoint = hub ? 'registry-1.docker.io' : registry;
  const signal = AbortSignal.timeout(15_000);
  const headers: Record<string, string> = {};
  if (hub || registry === 'ghcr.io') {
    const auth = hub ? 'https://auth.docker.io/token?service=registry.docker.io' : 'https://ghcr.io/token?service=ghcr.io';
    const response = await fetch(auth + '&scope=repository:' + repo + ':pull', { redirect: 'error', signal });
    if (!response.ok) throw new Error('Registry authorization unavailable');
    const data = await response.json() as { token?: string; access_token?: string };
    const token = data.token ?? data.access_token;
    if (!token) throw new Error('Registry authorization unavailable');
    headers.Authorization = 'Bearer ' + token;
  }
  let last = '';
  let candidate = image;
  for (let page = 0; page < 10; page++) {
    const url = 'https://' + endpoint + '/v2/' + repo + '/tags/list?n=10000' + (last ? '&last=' + encodeURIComponent(last) : '');
    const response = await fetch(url, { redirect: 'error', signal, headers });
    if (!response.ok) throw new Error('Registry tags unavailable');
    const { tags } = await response.json() as { tags?: string[] };
    if (!Array.isArray(tags)) throw new Error('Registry tags unavailable');
    candidate = newerImage(candidate, tags) ?? candidate;
    if (!response.headers.get('link') || !tags.length || last === tags.at(-1)) break;
    last = tags.at(-1)!;
  }
  return candidate === image ? undefined : candidate;
}
