import { createConnection } from 'node:net';
import { WAKE_SERVER_ID, WAKE_SWITCH_URL } from '../config.js';
import type { ServerProfile } from '../types/server-profile.js';

export function hasWakeSwitch(serverId: string): boolean {
  return Boolean(WAKE_SWITCH_URL && serverId === WAKE_SERVER_ID);
}

// Telemetry can also fail because of authentication or a slow remote command.
// Offer power-on only if the profile's SSH listener itself is unreachable.
export function isWakeTargetUnreachable(profile: ServerProfile): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: profile.host, port: profile.port });
    const finish = (unreachable: boolean) => {
      socket.destroy();
      resolve(unreachable);
    };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => {
      finish(['EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ETIMEDOUT'].includes(error.code ?? ''));
    });
    socket.setTimeout(2500, () => finish(true));
  });
}

export async function sendWakeRequest(): Promise<void> {
  const service = 'urn:Belkin:service:basicevent:1';
  const response = await fetch(WAKE_SWITCH_URL, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${service}#SetBinaryState"` },
    body: `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:SetBinaryState xmlns:u="${service}"><BinaryState>1</BinaryState></u:SetBinaryState></s:Body></s:Envelope>`,
  });
  if (!response.ok || !(await response.text()).includes('SetBinaryStateResponse')) {
    throw new Error('Wake switch did not acknowledge the request.');
  }
}
