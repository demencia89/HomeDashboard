import { acceptsUpload, deviceMonitors } from '../../services/deviceMonitors.js';
import type { FastifyPluginAsync } from 'fastify';
import { ContainerImageChecks } from '../../services/containerImageChecks.js';
import { controlDockerContainer, getDockerComposeFile, getDockerContainerLogs, isDockerContainerAction, updateDockerServiceImage, updateDockerComposeFile } from '../../services/dockerService.js';
import { MetricsStreamHub } from '../../services/metricsStreamService.js';
import { getNethogsSnapshot } from '../../services/networkService.js';
import { killProcess } from '../../services/processService.js';
import { getTemperatureSnapshot, summarizeTemperatures } from '../../services/temperatureService.js';
import { ServerNotFoundError } from '../../services/sshConnection.js';
import type { JsonStore } from '../../storage/json-store.js';
import type { KeyStore } from '../../storage/key-store.js';
import { acceptWebSocketConnection } from '../../security/rate-limit.js';
import { logRouteError, publicErrorMessage, redactedError } from '../../utils/api-errors.js';
import { parseStrictInteger } from '../../utils/strict-integer.js';

interface TelemetryRoutesOptions {
  store: JsonStore;
  keyStore: KeyStore;
  webSocketToken: string;
}

interface ContainerLogsQuery {
  tail?: string;
}

interface ContainerComposeBody {
  content?: string;
}

interface MetricsQuery {
  refresh?: string;
}

export const telemetryRoutes: FastifyPluginAsync<TelemetryRoutesOptions> = async (fastify, { store, keyStore, webSocketToken }) => {
  const metricsHub = new MetricsStreamHub(store, keyStore);
  const imageChecks = new ContainerImageChecks(store, keyStore,
    (id, available) => metricsHub.setImageUpdates(id, available),
    message => fastify.log.warn(message));

  fastify.addHook('onListen', async () => imageChecks.start());
  fastify.addHook('onClose', (_instance, done) => {
    imageChecks.close();
    metricsHub.close();
    done();
  });

  if ([...deviceMonitors.values()].some(monitor => monitor.uploadTokenHash)) {
    fastify.post<{ Params: { id: string } }>('/api/device-monitors/:id/sample', { bodyLimit: 4096 }, async (request, reply) => {
      const { id } = request.params;
      if (!acceptsUpload(deviceMonitors.get(id), request.headers['x-device-token'])) {
        return reply.code(403).send({ message: 'Device upload denied.' });
      }
      if (typeof request.body !== 'string') return reply.code(400).send({ message: 'Expected a text sample.' });
      try {
        metricsHub.acceptDeviceSample(id, request.body);
        return reply.code(204).send();
      } catch {
        return reply.code(400).send({ message: 'Invalid device sample.' });
      }
    });
  }

  fastify.get('/api/metrics/stream', { websocket: true }, (socket, request) => {
    if (!acceptWebSocketConnection(request, socket, 'Metrics stream', webSocketToken, 'metrics')) {
      return;
    }

    metricsHub.handleSocket(socket);
  });

  fastify.get<{ Params: { id: string }; Querystring: MetricsQuery }>('/api/servers/:id/metrics', async (request, reply) => {
    try {
      const metrics = await metricsHub.getSnapshot(request.params.id, request.query.refresh === 'true');
      return reply.send(metrics);
    } catch (error) {
      if (error instanceof ServerNotFoundError) {
        return reply.code(404).send({
          error: 'Not Found',
          message: error.message,
        });
      }

      throw error;
    }
  });

  fastify.get<{ Params: { id: string } }>('/api/servers/:id/network/nethogs', async (request, reply) => {
    try {
      const result = await getNethogsSnapshot(store, keyStore, request.params.id);
      return reply.send(result.error ? { ...result, error: publicTelemetryError(result.error, 'Unable to read nethogs output.') } : result);
    } catch (error) {
      if (error instanceof ServerNotFoundError) {
        return reply.code(404).send({
          error: 'Not Found',
          message: error.message,
        });
      }

      throw error;
    }
  });

  fastify.get<{ Params: { id: string } }>('/api/servers/:id/temperature', async (request, reply) => {
    try {
      if (deviceMonitors.has(request.params.id)) {
        const metrics = await metricsHub.getSnapshot(request.params.id);
        const readings = metrics.sensorReadings ?? [];
        return reply.send({
          ok: metrics.online, collectedAt: metrics.sampledAt ?? new Date().toISOString(),
          readings, summary: summarizeTemperatures(readings), error: metrics.error,
        });
      }
      const result = await getTemperatureSnapshot(store, keyStore, request.params.id);
      return reply.send(result.error ? { ...result, error: publicTelemetryError(result.error, 'Unable to read temperature sensors.') } : result);
    } catch (error) {
      if (error instanceof ServerNotFoundError) {
        return reply.code(404).send({
          error: 'Not Found',
          message: error.message,
        });
      }

      throw error;
    }
  });

  fastify.post<{ Params: { id: string; pid: string } }>('/api/servers/:id/processes/:pid/kill', async (request, reply) => {
    let pid: number;

    try {
      pid = parseStrictInteger(request.params.pid, 'pid', { min: 2, max: 4_194_304 });
    } catch (error) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: error instanceof Error ? error.message : 'pid must be an integer.',
      });
    }

    const result = await killProcess(store, keyStore, request.params.id, pid);

    if (!result.ok) {
      logRouteError(request.log, 'Process kill failed', {
        serverId: request.params.id,
        pid,
        error: result.error,
      });
      return reply.code(400).send({
        error: 'Process Control Error',
        message: publicTelemetryError(result.error, 'Unable to kill process.'),
      });
    }

    return reply.send(result);
  });

  fastify.post<{ Params: { id: string; containerId: string; action: string } }>('/api/servers/:id/containers/:containerId/:action', async (request, reply) => {
    if (!isDockerContainerAction(request.params.action)) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'action must be start, stop, or restart.',
      });
    }

    try {
      const result = await controlDockerContainer(store, keyStore, request.params.id, request.params.containerId, request.params.action);

      if (!result.ok) {
        logRouteError(request.log, 'Docker container control failed', {
          serverId: request.params.id,
          containerId: request.params.containerId,
          action: request.params.action,
          error: result.error,
        });
        return reply.code(400).send({
          error: 'Docker Control Error',
          message: publicDockerError(result.error, 'Unable to control Docker container.'),
        });
      }

      return reply.send(result);
    } catch (error) {
      logRouteError(request.log, 'Docker container control failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        action: request.params.action,
        error: redactedError(error),
      });
      return reply.code(400).send({
        error: 'Docker Control Error',
        message: publicDockerError(error, 'Unable to control Docker container.'),
      });
    }
  });

  fastify.get<{ Params: { id: string; containerId: string }; Querystring: ContainerLogsQuery }>('/api/servers/:id/containers/:containerId/logs', async (request, reply) => {
    const tail = request.query.tail ? Number.parseInt(request.query.tail, 10) : 200;
    let result;

    try {
      result = await getDockerContainerLogs(store, keyStore, request.params.id, request.params.containerId, tail);
    } catch (error) {
      logRouteError(request.log, 'Docker logs failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        error: redactedError(error),
      });
      return reply.code(400).send({
        error: 'Docker Logs Error',
        message: publicDockerError(error, 'Unable to read Docker container logs.'),
      });
    }

    if (!result.ok) {
      logRouteError(request.log, 'Docker logs failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        error: result.error,
      });
      return reply.code(400).send({
        error: 'Docker Logs Error',
        message: publicDockerError(result.error, 'Unable to read Docker container logs.'),
      });
    }

    return reply.send({
      containerId: result.containerId,
      logs: result.logs ?? '',
    });
  });

  type UpdateOutcome = { result: Awaited<ReturnType<typeof updateDockerServiceImage>> } | { message: string };
  const receipts = new Map<string, { outcome: Promise<UpdateOutcome>; settled: boolean }>();
  const receiptKey = (server: string, container: string, request: string) => JSON.stringify([server, container, request]);

  fastify.post<{ Params: { id: string; containerId: string }; Body: { expectedImage?: string; requestId?: string; pin?: { from: string; to: string } } }>(
    '/api/servers/:id/containers/:containerId/image-update',
    { schema: { body: { type: 'object', properties: {
      expectedImage: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
      pin: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: {
        from: { type: 'string', maxLength: 512 }, to: { type: 'string', maxLength: 512 },
      } },
      requestId: { type: 'string', pattern: '^[a-f0-9]{32}-(check|apply)$' },
    }, additionalProperties: false } } },
    async (request, reply) => {
      const { id, containerId } = request.params;
      const { requestId, expectedImage } = request.body;
      const key = requestId && receiptKey(id, containerId, requestId);
      let receipt = key ? receipts.get(key) : undefined;
      if (!receipt) {
        if (key && receipts.size >= 512) {
          const completed = Array.from(receipts).find(([, record]) => record.settled);
          if (!completed) return reply.code(429).send({ message: 'Too many image updates are running. Try again later.' });
          receipts.delete(completed[0]);
        }
        const outcome: Promise<UpdateOutcome> = updateDockerServiceImage(store, keyStore, id, containerId, expectedImage, request.body.pin)
          .then((result) => {
            imageChecks.recordManualResult(id, containerId, result.status === 'available');
            return { result };
          })
          .catch((error) => {
            logRouteError(request.log, 'Container image update failed', { serverId: id, containerId, error: redactedError(error) });
            return { message: publicDockerError(error, 'Image update failed. Check registry access and Docker Compose on this host.') };
          });
        const record = { outcome, settled: false };
        if (key) {
          receipts.set(key, record);
          void outcome.then(() => { record.settled = true; });
        }
        receipt = record;
      }
      const outcome = await receipt.outcome;
      return 'result' in outcome ? outcome.result : reply.code(400).send(outcome);
    },
  );

  fastify.get<{ Params: { id: string; containerId: string; requestId: string } }>(
    '/api/servers/:id/containers/:containerId/image-update/:requestId',
    async (request, reply) => {
      const { id, containerId, requestId } = request.params;
      reply.header('Cache-Control', 'no-store');
      const receipt = receipts.get(receiptKey(id, containerId, requestId));
      if (!receipt) return reply.code(404).send({ message: 'The previous result is unavailable. Check the container again.' });
      const outcome = await receipt.outcome;
      return 'result' in outcome ? outcome.result : reply.code(400).send(outcome);
    },
  );

  fastify.get<{ Params: { id: string; containerId: string } }>('/api/servers/:id/containers/:containerId/compose', async (request, reply) => {
    let result;

    try {
      result = await getDockerComposeFile(store, keyStore, request.params.id, request.params.containerId);
    } catch (error) {
      logRouteError(request.log, 'Docker Compose read failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        error: redactedError(error),
      });
      return reply.code(400).send({
        error: 'Docker Compose Error',
        message: publicDockerError(error, 'Unable to read Docker Compose file.'),
      });
    }

    if (!result.ok) {
      logRouteError(request.log, 'Docker Compose read failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        error: result.error,
      });
      return reply.code(400).send({
        error: 'Docker Compose Error',
        message: publicDockerError(result.error, 'Unable to read Docker Compose file.'),
      });
    }

    return reply.send(result);
  });

  fastify.put<{ Params: { id: string; containerId: string }; Body: ContainerComposeBody }>('/api/servers/:id/containers/:containerId/compose', async (request, reply) => {
    if (typeof request.body?.content !== 'string') {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'content must be a string.',
      });
    }

    let result;

    try {
      result = await updateDockerComposeFile(store, keyStore, request.params.id, request.params.containerId, request.body.content);
    } catch (error) {
      logRouteError(request.log, 'Docker Compose update failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        error: redactedError(error),
      });
      return reply.code(400).send({
        error: 'Docker Compose Error',
        message: publicDockerError(error, 'Unable to update Docker Compose file.'),
      });
    }

    if (!result.ok) {
      logRouteError(request.log, 'Docker Compose update failed', {
        serverId: request.params.id,
        containerId: request.params.containerId,
        error: result.error,
      });
      return reply.code(400).send({
        error: 'Docker Compose Error',
        message: publicDockerError(result.error, 'Unable to update Docker Compose file.'),
      });
    }

    return reply.send(result);
  });
};

function publicTelemetryError(error: unknown, fallback: string): string {
  return publicErrorMessage(error, { fallback });
}

function publicDockerError(error: unknown, fallback: string): string {
  return publicErrorMessage(error, {
    fallback,
    allowedMessages: [
      'This container was not created from a discoverable Docker Compose file.',
      'action must be start, stop, or restart.',
      'containerId must be a valid Docker container id or name.',
      'Docker Compose content cannot be empty.',
      'Docker Compose content is too large.',
      'Docker Compose working directory is not allowed.',
      'Docker Compose file is outside the allowed project directory.',
      'Docker Compose file must be .yml or .yaml.',
      'Docker is not accessible on this server.',
      'Unable to read the Docker Compose file.',
      'Docker Compose command timed out.',
      'The registry did not return a valid image digest.',
      'Unable to check numbered releases. Try again later.',
      'This pin is shared or defined indirectly. Edit the image in Compose Settings.',
      'An image update is already in progress for this service.',
      'Image updates require a Compose service with a registry image and no local build.',
      'The Compose configuration has changed since deployment. Review it in Settings first.',
      'The image changed after the update check. Check again to review it.',
      'Select a running, single-container Compose service and try again.',
      'Compose finished, but the replacement could not be verified. Check the service logs.',
      'The updated container stopped or restarted during startup. Check its logs.',
      'The updated container failed its Docker health check. Check its logs.',
      'The updated container is still starting after three minutes. Check its health and logs.',
    ],
  });
}
