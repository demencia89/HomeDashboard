import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import type { ConnectConfig, HostVerifier } from 'ssh2';
import { CONFIG_DIR } from '../config.js';

export const SSH_HOST_KEYS_FILE = path.join(CONFIG_DIR, 'host_keys.json');

export class SshHostKeyMismatchError extends Error {
  readonly host: string;
  readonly port: number;
  readonly actualFingerprint: string;
  readonly expectedFingerprint?: string;

  constructor(host: string, port: number, actualFingerprint: string, expectedFingerprint?: string) {
    super(
      expectedFingerprint
        ? `SSH host key for ${host}:${port} does not match the trusted fingerprint (expected ${expectedFingerprint}, received ${actualFingerprint}).`
        : `SSH host key for ${host}:${port} could not be verified (received ${actualFingerprint}).`,
    );
    this.name = 'SshHostKeyMismatchError';
    this.host = host;
    this.port = port;
    this.actualFingerprint = actualFingerprint;
    this.expectedFingerprint = expectedFingerprint;
  }
}

export interface HostKeyVerificationState {
  verified: boolean;
  mismatched: boolean;
  firstTrust: boolean;
  fingerprint?: string;
  expectedFingerprint?: string;
  storageError?: string;
}

export function initialHostKeyVerificationState(): HostKeyVerificationState {
  return { verified: false, mismatched: false, firstTrust: false };
}

export function fingerprintSshHostKey(rawKey: Buffer): string {
  return `SHA256:${createHash('sha256').update(rawKey).digest('base64').replace(/=+$/, '')}`;
}

export interface HostKeyVerificationResult {
  trusted: boolean;
  fingerprint: string;
  firstTrust: boolean;
  expectedFingerprint?: string;
}

export class SshHostKeyStore {
  constructor(private readonly filePath: string = SSH_HOST_KEYS_FILE) {}

  static hostKeyId(host: string, port: number): string {
    return `${host}:${port}`;
  }

  async getFingerprint(host: string, port: number): Promise<string | undefined> {
    const keys = await this.readKeys();
    return keys[SshHostKeyStore.hostKeyId(host, port)];
  }

  async verifyHostKey(host: string, port: number, rawKey: Buffer): Promise<HostKeyVerificationResult> {
    const fingerprint = fingerprintSshHostKey(rawKey);
    const expected = await this.getFingerprint(host, port);
    const existingResult = (pinned: string) => ({
      trusted: pinned === fingerprint, fingerprint, firstTrust: false,
      ...(pinned === fingerprint ? {} : { expectedFingerprint: pinned }),
    });
    if (expected !== undefined) return existingResult(expected);

    // The file may not exist yet. Lock across processes and re-read after acquiring it.
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(this.filePath, {
      realpath: false, retries: { retries: 40, minTimeout: 10, maxTimeout: 200, randomize: true },
    });
    try {
      const keys = await this.readKeys();
      const id = SshHostKeyStore.hostKeyId(host, port);
      if (Object.hasOwn(keys, id)) return existingResult(keys[id]);
      keys[id] = fingerprint;
      await this.writeKeys(keys);
      return { trusted: true, fingerprint, firstTrust: true };
    } finally {
      await release();
    }
  }

  private async readKeys(): Promise<Record<string, string>> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          Object.values(parsed).some((value) => typeof value !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(value))) {
        throw new Error('Invalid SSH host key store. Restore or repair host_keys.json before reconnecting.');
      }
      return parsed as Record<string, string>;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return {};
      }

      throw error;
    }
  }

  private async writeKeys(keys: Record<string, string>): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const stamp = `${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const tempFile = `${this.filePath}.${stamp}.tmp`;
    await fs.writeFile(tempFile, JSON.stringify(keys, null, 2), { mode: 0o600 });
    await fs.chmod(tempFile, 0o600);
    await fs.rename(tempFile, this.filePath);
  }
}

let activeHostKeyStore: SshHostKeyStore | null = null;

export function configureSshHostKeys(filePath: string = SSH_HOST_KEYS_FILE): SshHostKeyStore {
  activeHostKeyStore = new SshHostKeyStore(filePath);
  return activeHostKeyStore;
}

export function getSshHostKeyStore(): SshHostKeyStore {
  if (!activeHostKeyStore) {
    activeHostKeyStore = new SshHostKeyStore();
  }

  return activeHostKeyStore;
}

export function createSshHostVerifier(
  store: SshHostKeyStore,
  host: string,
  port: number,
  state: HostKeyVerificationState,
  delegate?: ConnectConfig['hostVerifier'],
): HostVerifier {
  return (key, verify) => {
    void store.verifyHostKey(host, port, key).then(
      (result) => {
        state.verified = result.trusted;
        state.mismatched = !result.trusted;
        state.firstTrust = result.firstTrust;
        state.fingerprint = result.fingerprint;
        state.expectedFingerprint = result.expectedFingerprint;

        if (!result.trusted) {
          verify(false);
          return;
        }

        if (typeof delegate !== 'function') {
          verify(true);
          return;
        }

        try {
          const nested = (delegate as (key: Buffer, verify: (trusted: boolean) => void) => boolean | undefined)(key, verify);

          if (nested !== undefined) {
            verify(nested);
          }
        } catch {
          verify(false);
        }
      },
      (error) => {
        state.verified = false;
        state.mismatched = false;
        state.storageError = error instanceof Error ? error.message : 'Unknown storage error';
        verify(false);
      },
    );
  };
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}
