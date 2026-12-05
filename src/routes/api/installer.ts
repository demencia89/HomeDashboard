import type { FastifyPluginAsync } from 'fastify';
import { createConnection } from 'node:net';
import { getAppVersionInfo } from '../../services/appVersionService.js';
import type { InstallerStatus } from '../../types/release-install.js';

const socketPath = '/run/homedashboard-updater/control.sock';
const disabled: InstallerStatus = { enabled: false, phase: 'idle' };

function hostRequest(command: { action: 'status' } | { action: 'install'; tag: string; digest: string }): Promise<InstallerStatus> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy(new Error('Updater timeout')));
    socket.on('connect', () => socket.write(JSON.stringify(command) + '\n'));
    socket.on('data', (chunk) => {
      data += chunk;
      if (data.length > 8192) socket.destroy(new Error('Invalid updater response'));
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (command.action === 'status' && error.code === 'ENOENT') resolve(disabled);
      else reject(error);
    });
    socket.on('end', () => {
      try {
        const result = JSON.parse(data);
        if (result.error || result.enabled !== true || typeof result.phase !== 'string') throw new Error('Updater unavailable or busy');
        resolve(result as InstallerStatus);
      } catch (error) { reject(error); }
    });
  });
}

export const installerRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/app/installer', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { return await hostRequest({ action: 'status' }); }
    catch { return reply.code(503).send({ message: 'The host updater is unavailable.' }); }
  });

  app.post<{ Body: { tag: string; digest: string } }>('/api/app/installer', {
    schema: { body: { type: 'object', required: ['tag', 'digest'], additionalProperties: false, properties: {
      tag: { type: 'string', maxLength: 64, pattern: '^v[0-9]+[.][0-9]+[.][0-9]+$' },
      digest: { type: 'string', pattern: '^sha256:[0-9a-f]{64}$' },
    } } },
  }, async (request, reply) => {
    const origin = request.headers.origin;
    if (request.headers['x-homedashboard-install'] !== '1' || !origin ||
        !['http://', 'https://'].some((scheme) => origin === scheme + request.headers.host)) {
      return reply.code(403).send({ message: 'Confirm the update from the dashboard.' });
    }
    const { update } = await getAppVersionInfo(true);
    const { tag, digest } = request.body;
    if (!update.available || update.image?.tag !== tag || update.image.digest !== digest) {
      return reply.code(409).send({ message: 'This release has changed or is unavailable. Check for updates again.' });
    }
    try { return reply.code(202).send(await hostRequest({ action: 'install', tag, digest })); }
    catch { return reply.code(409).send({ message: 'The host updater is busy or unavailable. Check the installation status.' }); }
  });
};
