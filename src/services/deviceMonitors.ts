import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR } from '../config.js';
import type { SystemMetrics } from './telemetryService.js';
import type { TemperatureReading } from './temperatureService.js';

interface DeviceMonitor {
  id: string;
  sourceId?: string;
  uploadTokenHash?: string;
  alias: string;
  host: string;
}

// Only a fixed snapshot from a configured guest or a device-specific upload is accepted.
// They never become SSH targets or acquire credentials or server management routes.
export function parseMonitors(config: unknown): Map<string, DeviceMonitor> {
  const result = new Map<string, DeviceMonitor>();
  if (!Array.isArray(config)) throw new Error('Expected an array of device monitors');
  for (const entry of config) {
    if (!entry || typeof entry.id !== 'string' || !/^monitor-[a-z0-9-]{1,48}$/.test(entry.id)
      || result.has(entry.id) || ![entry.alias, entry.host].every(value =>
        typeof value === 'string' && value.trim() && value.length <= 128)) {
      throw new Error('Invalid device monitor');
    }
    const { id, sourceId, alias, host, uploadTokenHash } = entry;
    if (typeof sourceId === 'string' && sourceId.trim() && sourceId.length <= 128 && uploadTokenHash === undefined) {
      result.set(id, { id, sourceId, alias, host });
    } else if (typeof uploadTokenHash === 'string' && /^[0-9a-f]{64}$/.test(uploadTokenHash) && sourceId === undefined) {
      result.set(id, { id, uploadTokenHash, alias, host });
    } else {
      throw new Error('Expected one device monitor source');
    }
  }
  return result;
}

function loadMonitors() {
  const file = join(CONFIG_DIR, 'monitors.json');
  try {
    if (existsSync(file)) return parseMonitors(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    console.warn('Unable to load monitors.json. Device monitoring is disabled.');
  }
  return new Map<string, DeviceMonitor>();
}

export const deviceMonitors = loadMonitors();

export function monitorProfile({ id, alias, host, sourceId }: DeviceMonitor) {
  return { id, alias, host, monitorOnly: true, serverIcon: 'smartphone', serverIconColor: sourceId ? 'teal' : 'violet' };
}

export function acceptsUpload(monitor: DeviceMonitor | undefined, token: unknown): boolean {
  if (!monitor?.uploadTokenHash || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
  return timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(monitor.uploadTokenHash, 'hex'));
}

export function parseDeviceSample(raw: string, now = Date.now()): SystemMetrics {
  const invalid = new Error('Invalid Android metrics sample.');
  if (!raw || raw.length > 4096) throw invalid;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw);
  } catch {
    throw invalid;
  }
  if (!data || typeof data !== 'object') throw invalid;
  function number(key: string, max = Number.MAX_SAFE_INTEGER, min = 0) {
    const value = data[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw invalid;
    return value;
  }

  const sampled = number('time') * 1000;
  if (now - sampled > 45000 || sampled - now > 15000) throw new Error('Android metrics are out of date.');
  const total = number('ramKiB', 2 ** 40, 1);
  const free = number('availableKiB', total);
  const storage = number('dataKiB', 2 ** 44, 1);
  const used = number('usedKiB', storage);
  const status = data.status;
  if (typeof status !== 'string' || !/^[A-Za-z ]{1,32}$/.test(status)) throw invalid;
  const sensorReadings: TemperatureReading[] = [];
  if (data.skin !== undefined) {
    sensorReadings.push({ source: 'Android', label: 'Phone surface', celsius: number('skin', 150, -50),
      description: 'Estimated exterior temperature reported by Android.' });
  }
  if (data.backC !== undefined) {
    sensorReadings.push({ source: 'Android', label: 'Back panel', celsius: number('backC', 150, -50),
      description: 'Temperature at the back of the phone.' });
  }
  sensorReadings.push({ source: 'Android', label: 'Battery', celsius: number('batteryC', 150, -50),
    description: 'Temperature of the battery pack.' });

  return {
    online: true,
    sampledAt: new Date(sampled).toISOString(),
    uptimeSeconds: number('uptime', 1e10),
    cpuUsage: number('cpu', 100),
    memory: { total: Math.round(total / 1024), used: Math.round((total - free) / 1024), free: Math.round(free / 1024) },
    disk: [{ mount: '/data', total: storage + 'K', used: used + 'K', available: number('freeKiB', storage) + 'K',
      percentage: Math.round(100 * used / storage) }],
    battery: { label: 'Battery', percentage: number('battery', 100), status },
    sensorReadings,
    temperature: sensorReadings[0],
    diskIo: { readBytesPerSecond: number('read'), writeBytesPerSecond: number('write') },
    network: { receiveBytesPerSecond: number('rx'), transmitBytesPerSecond: number('tx') },
    processes: [],
    containers: [],
  };
}
