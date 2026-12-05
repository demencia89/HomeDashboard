import { useCallback, useSyncExternalStore } from 'react';
import { readSessionRecord, writeSessionRecord } from './storage';
import { readImageUpdateResult } from './api';
import type { SystemMetrics } from '../types';

export type UpdatePhase = 'checking-image' | 'recreating';
export interface UpdateNotice {
  id: string;
  containerId: string;
  name: string;
  serverId: string;
  serverName: string;
  message: string;
  dismissed: boolean;
  phase?: UpdatePhase;
}

const updatesKey = 'homedashboard.containerUpdates.v1';
const messagesKey = 'homedashboard.containerMessages.v1';
const warningsKey = 'homedashboard.dismissedDockerWarnings.v1';
const saved = readSessionRecord<UpdateNotice>(updatesKey);
let updates = Object.fromEntries(Object.entries(saved).filter(([, notice]) =>
  notice && typeof notice === 'object' && /^[0-9a-f]{32}$/.test(notice.id)
  && typeof notice.message === 'string' && typeof notice.serverId === 'string'
  && typeof notice.name === 'string' && typeof notice.containerId === 'string'
  && (!notice.phase || notice.phase === 'checking-image' || notice.phase === 'recreating'),
));
let messages = readSessionRecord<string>(messagesKey);
let warnings = readSessionRecord<string>(warningsKey);
const listeners = new Set<() => void>();
const liveRequests = new Set<string>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function changed() {
  for (const listener of listeners) listener();
}

export function useContainerUpdates() {
  return useSyncExternalStore(subscribe, () => updates);
}

export function useContainerMessage(key: string): [string, (message: string) => void] {
  const message = useSyncExternalStore(subscribe, () => messages[key] ?? '');
  const setMessage = useCallback((value: string) => {
    messages = { ...messages };
    if (value) messages[key] = value;
    else delete messages[key];
    writeSessionRecord(messagesKey, messages);
    changed();
  }, [key]);
  return [message, setMessage];
}

export function useDismissedWarning(serverId: string) {
  return useSyncExternalStore(subscribe, () => warnings[serverId]);
}

export function dismissWarning(serverId: string, message: string) {
  warnings = { ...warnings, [serverId]: message };
  writeSessionRecord(warningsKey, warnings);
  changed();
}

export function reconcileWarnings(metrics: Record<string, SystemMetrics>) {
  const cleared = Object.keys(warnings).filter((id) => metrics[id] && metrics[id].online !== false && metrics[id].containerError !== warnings[id]);
  if (!cleared.length) return;
  warnings = { ...warnings };
  for (const id of cleared) delete warnings[id];
  writeSessionRecord(warningsKey, warnings);
  changed();
}

function save(key: string, notice: UpdateNotice) {
  updates = { ...updates, [key]: notice };
  writeSessionRecord(updatesKey, updates);
  changed();
}

export function startUpdate(key: string, entry: Pick<UpdateNotice, 'name' | 'containerId' | 'serverId' | 'serverName'>) {
  if (updates[key]?.phase) return;
  // getRandomValues also works for dashboards served over plain HTTP on a LAN.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  liveRequests.add(id);
  save(key, { ...entry, id, message: `Checking the image for ${entry.name}…`, phase: 'checking-image', dismissed: false });
  return id;
}

export function setUpdateStatus(key: string, id: string, message: string, phase?: UpdatePhase) {
  const notice = updates[key];
  if (!notice || notice.id !== id) return;
  save(key, { ...notice, message, phase });
}

export function dismissUpdate(key: string, id: string) {
  const notice = updates[key];
  if (notice?.id === id) save(key, { ...notice, dismissed: true });
}

export function releaseUpdate(id: string) {
  liveRequests.delete(id);
}

// Only read existing requests after a reload. Recovery must never start a pull or recreate a service.
export function resumeContainerUpdates() {
  for (const [key, notice] of Object.entries(updates)) {
    if (!notice?.phase || liveRequests.has(notice.id)) continue;
    liveRequests.add(notice.id);
    const requestId = notice.id + (notice.phase === 'recreating' ? '-apply' : '-check');
    void readImageUpdateResult(notice.serverId, notice.containerId, requestId).then((result) => {
      let message = `${notice.name} is already up to date.`;
      if (result.status === 'available') message = `An update is available for ${notice.name}. Choose Update to review it.`;
      if (result.status === 'updated') message = `${notice.name} is running the updated image.`;
      setUpdateStatus(key, notice.id, message);
    }).catch((error: unknown) => {
      if (!(error instanceof TypeError)) setUpdateStatus(key, notice.id, `${notice.name}: ${error instanceof Error ? error.message : 'Unable to retrieve the update result.'}`);
    }).finally(() => releaseUpdate(notice.id));
  }
}
