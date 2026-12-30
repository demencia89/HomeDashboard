import fs from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_DIR } from '../config.js';
import type { KeyStore } from '../storage/key-store.js';
import { buildPosixShellCommand, runLocalShellCommand } from './dockerService.js';
import { findNewerImage } from './imageReleases.js';
import { execSshText, resolveSshTarget, shellQuote, SshConnectionPool, type ServerProfileStore } from './sshConnection.js';

const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const CACHE_FILE = path.join(CONFIG_DIR, 'container-image-checks.json');
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const CONTAINER_ID = /^[0-9a-f]{12}$/;

interface Snapshot {
  checkedAt: number;
  available: string[];
  checkedReleases?: boolean;
}

interface InstalledImage {
  containerId: string;
  digests: string[];
}

type RunCommand = (script: string) => Promise<string>;

// Inspect the actual container, since a local tag may already point at a different image.
// Docker's containerd image store also exposes the selected platform's manifest.
const inventory = `
set -eu
command -v docker >/dev/null 2>&1 || exit 0
if docker ps -q >/dev/null 2>&1; then
  engine() { docker "$@"; }
  echo docker
else
  engine() { sudo -n docker "$@"; }
  echo sudo
fi
ids=$(engine ps -aq --no-trunc)
[ -n "$ids" ] || exit 0
if engine buildx version >/dev/null 2>&1; then echo buildx; else echo manifest; fi
format='{{.Id}} {{.Image}} {{.Config.Image}}'
if rows=$(engine inspect --type container --format "$format {{with .ImageManifestDescriptor}}{{.Digest}}{{end}}" $ids 2>/dev/null); then
  printf '%s\\n' "$rows"
else
  engine inspect --type container --format "$format" $ids
fi
`;

// The CLI's verbose manifest output contains per-platform manifests and image
// config IDs. This fallback is metadata-only even on hosts without Buildx.
function remoteDigests(output: string, buildx: boolean): Set<string> {
  if (buildx) {
    const digest = /^Digest:\s*(sha256:[a-f0-9]{64})\s*$/m.exec(output)?.[1];
    if (!digest) throw new Error('Invalid registry digest');
    const platforms = Array.from(output.matchAll(/^\s*Name:\s+\S+@(sha256:[a-f0-9]{64})\s*$/gm), match => match[1]);
    return new Set([digest, ...platforms]);
  }

  const manifest = JSON.parse(output);
  const entries = Array.isArray(manifest) ? manifest : [manifest];
  const digests = entries.flatMap(entry => [
    entry?.Descriptor?.digest, entry?.SchemaV2Manifest?.config?.digest, entry?.OCIManifest?.config?.digest,
  ]).filter(value => typeof value === 'string' && DIGEST.test(value));
  if (!digests.length) throw new Error('Invalid registry manifest');
  return new Set(digests);
}

export async function checkContainerImages(
  run: RunCommand, previous: ReadonlySet<string>, findRelease = findNewerImage,
): Promise<string[]> {
  const [access, tool, ...rows] = (await run(inventory)).trim().split('\n');
  if (!tool) return [];
  const engine = access === 'sudo' ? 'sudo -n docker' : 'docker';
  const byImage = new Map<string, InstalledImage[]>();
  for (const row of rows) {
    const [id, imageId, image, platform] = row.split(' ');
    if (!/^[0-9a-f]{64}$/.test(id) || !DIGEST.test(imageId) || !image ||
        image.startsWith('-') || image.includes('@') || DIGEST.test(image) || /^[0-9a-f]{64}$/.test(image)) continue;
    const group = byImage.get(image) ?? [];
    group.push({ containerId: id.slice(0, 12), digests: [imageId, platform].filter(value => DIGEST.test(value)) });
    byImage.set(image, group);
  }

  const available: string[] = [];
  for (const [image, containers] of byImage) {
    try {
      let lookupFailed = false;
      const release = await findRelease(image).catch(() => { lookupFailed = true; return undefined; });
      if (release) {
        available.push(...containers.map(container => container.containerId));
        continue;
      }
      // Classic Docker image IDs identify configs. Look up their registry digests as well.
      const legacy = containers.filter(container => container.digests.length === 1);
      if (legacy.length) {
        const ids = [...new Set(legacy.map(container => container.digests[0]))];
        const refs = await run(`${engine} image inspect --format '{{.Id}} {{join .RepoDigests " "}}' ${ids.join(' ')}`);
        for (const line of refs.trim().split('\n')) {
          const [id, ...tags] = line.split(' ');
          const digests = tags.map(tag => tag.split('@')[1]).filter(digest => DIGEST.test(digest));
          for (const container of legacy) {
            if (container.digests[0] === id) container.digests.push(...digests);
          }
        }
      }
      const comparable = containers.filter(container => container.digests.length > 1);
      if (!comparable.length) continue;
      const inspect = tool === 'buildx' ? 'buildx imagetools inspect' : 'manifest inspect --verbose';
      const remote = remoteDigests(await run(`${engine} ${inspect} ${shellQuote(image)}`), tool === 'buildx');
      for (const container of comparable) {
        if (!container.digests.some(digest => remote.has(digest)) || (lookupFailed && previous.has(container.containerId))) {
          available.push(container.containerId);
        }
      }
    } catch {
      // A private or temporarily unavailable registry cannot confirm a change.
      for (const { containerId } of containers) {
        if (previous.has(containerId)) available.push(containerId);
      }
    }
  }
  return available;
}

export class ContainerImageChecks {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly ssh = new SshConnectionPool();
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private writes = Promise.resolve();
  private readonly manualResults = new Map<string, boolean>();
  private scanning?: string;

  constructor(
    private readonly store: ServerProfileStore,
    private readonly keys: KeyStore,
    private readonly publish: (serverId: string, available: ReadonlySet<string>) => void,
    private readonly warn: (message: string) => void,
  ) {}

  async start(): Promise<void> {
    try {
      const saved = JSON.parse(await fs.readFile(CACHE_FILE, 'utf8'));
      for (const [id, snapshot] of Object.entries<Snapshot>(saved)) {
        if (Number.isFinite(snapshot?.checkedAt) && snapshot.checkedAt <= Date.now() &&
            Array.isArray(snapshot.available) && snapshot.available.every(value => CONTAINER_ID.test(value))) {
          this.snapshots.set(id, snapshot.checkedReleases ? snapshot : { ...snapshot, checkedAt: 0 });
          this.publish(id, new Set(snapshot.available));
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warn('Rebuilding the container image check cache.');
    }
    void this.scanDueServers();
  }

  close(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.ssh.closeAll();
  }

  recordManualResult(serverId: string, id: string, available: boolean): void {
    const containerId = id.slice(0, 12);
    if (!CONTAINER_ID.test(containerId)) return;
    if (serverId === this.scanning) this.manualResults.set(containerId, available);
    const snapshot = this.snapshots.get(serverId) ?? { checkedAt: 0, available: [] };
    const ids = new Set(snapshot.available);
    if (available === ids.has(containerId)) return;
    if (available) ids.add(containerId);
    else ids.delete(containerId);
    this.save(serverId, snapshot.checkedAt, ids);
  }

  private async scanDueServers(): Promise<void> {
    try {
      const servers = await this.store.listServers();
      for (const id of this.snapshots.keys()) {
        if (!servers.some(server => server.id === id)) this.snapshots.delete(id);
      }
      for (const { id } of servers) {
        if (this.stopped) return;
        const previous = this.snapshots.get(id);
        if (previous && Date.now() - previous.checkedAt < DAY) continue;
        this.scanning = id;
        try {
          const target = await resolveSshTarget(this.store, this.keys, id);
          const run = async (script: string) => {
            if (this.stopped) throw new Error('Image checks stopped');
            const command = buildPosixShellCommand(script);
            if (target.isLocal) return (await runLocalShellCommand(command, 45_000)).stdout;
            return this.ssh.withClient(target.connectConfig, client =>
              execSshText(client, command, { timeoutMs: 45_000, label: 'Container image check' }));
          };
          const result = new Set(await checkContainerImages(run, new Set(previous?.available)));
          for (const [containerId, available] of this.manualResults) {
            if (available) result.add(containerId);
            else result.delete(containerId);
          }
          if (!this.stopped) this.save(id, Date.now(), result);
        } catch {
          if (!this.stopped) this.warn('Container host unavailable for the daily image check. Retrying in an hour.');
        } finally {
          this.manualResults.clear();
          this.scanning = undefined;
        }
      }
    } catch {
      this.warn('Unable to load servers for the daily image check.');
    } finally {
      if (!this.stopped) {
        // Wake for newly added or offline hosts, but only check each reachable host once a day.
        const due = [...this.snapshots.values()].map(s => s.checkedAt + DAY - Date.now()).filter(ms => ms > 0);
        this.timer = setTimeout(() => void this.scanDueServers(), Math.min(HOUR, ...due)).unref();
      }
    }
  }

  private save(id: string, checkedAt: number, available: Set<string>): void {
    this.snapshots.set(id, { checkedAt, available: [...available], checkedReleases: true });
    this.publish(id, available);
    this.writes = this.writes.then(async () => {
      const temp = `${CACHE_FILE}.${process.pid}.tmp`;
      await fs.writeFile(temp, JSON.stringify(Object.fromEntries(this.snapshots)), { mode: 0o600 });
      await fs.rename(temp, CACHE_FILE);
    }).catch(() => this.warn('Unable to persist container image check results.'));
  }
}
