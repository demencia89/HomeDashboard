import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const KEY_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const STAGING_FILE = /^~hd-key-[0-9a-f-]{36}\.tmp$/;
const STALE_STAGE_MS = 24 * 60 * 60 * 1000;
const MAX_KEY_BYTES = 1024 * 1024;
const MAX_KEY_NAME_LENGTH = 255;

export interface UploadedKey {
  name: string;
  path: string;
}

export class KeyStore {
  constructor(private readonly keysDir: string) {}

  async init(): Promise<void> {
    await fs.mkdir(this.keysDir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.keysDir, 0o700);
  }

  async list(): Promise<string[]> {
    await this.init();
    const entries = await fs.readdir(this.keysDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && !STAGING_FILE.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  }

  async exists(name: string): Promise<boolean> {
    const filePath = this.resolveKeyPath(name);

    try {
      const stat = await fs.stat(filePath);
      return stat.isFile();
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return false;
      }

      throw error;
    }
  }

  async delete(name: string): Promise<boolean> {
    let filePath: string;

    try {
      filePath = this.resolveKeyPath(name);
    } catch {
      return false;
    }

    try {
      await fs.rm(filePath, { force: false });
      return true;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return false;
      }

      throw error;
    }
  }

  async save(name: string, privateKey: string): Promise<UploadedKey> {
    const filePath = this.resolveKeyPath(name);
    const keyBytes = Buffer.byteLength(privateKey, 'utf8');

    if (keyBytes === 0 || keyBytes > MAX_KEY_BYTES) {
      throw new Error(`Private key must be between 1 byte and ${MAX_KEY_BYTES} bytes.`);
    }

    await this.init();
    const tempFile = path.join(this.keysDir, `~hd-key-${randomUUID()}.tmp`);

    try {
      await fs.writeFile(tempFile, normalizePrivateKey(privateKey), { mode: 0o600, flag: 'wx' });
      await fs.rename(tempFile, filePath);
    } catch (error) {
      await fs.rm(tempFile, { force: true }).catch(() => undefined);
      throw error;
    }

    return { name, path: filePath };
  }

  resolveKeyPath(name: string): string {
    if (!KEY_NAME_PATTERN.test(name)) {
      throw new Error('Key name may only contain letters, numbers, dots, underscores, and dashes.');
    }

    if (name.length > MAX_KEY_NAME_LENGTH) {
      throw new Error(`Key name must be at most ${MAX_KEY_NAME_LENGTH} characters.`);
    }

    const filePath = path.join(this.keysDir, name);
    const normalizedDir = path.resolve(this.keysDir);
    const normalizedFile = path.resolve(filePath);

    if (!normalizedFile.startsWith(`${normalizedDir}${path.sep}`)) {
      throw new Error('Invalid key path.');
    }

    return normalizedFile;
  }

  async removeStaleTempFiles(): Promise<void> {
    const cutoff = Date.now() - STALE_STAGE_MS;
    for (const entry of await fs.readdir(this.keysDir, { withFileTypes: true })) {
      if (!entry.isFile() || !STAGING_FILE.test(entry.name)) continue;
      const stagedPath = path.join(this.keysDir, entry.name);
      try {
        if ((await fs.stat(stagedPath)).mtimeMs < cutoff) await fs.unlink(stagedPath);
      } catch (error) {
        if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
      }
    }
  }
}

function normalizePrivateKey(privateKey: string): string {
  return privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}
