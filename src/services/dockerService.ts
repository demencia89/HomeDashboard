import { execFile } from 'node:child_process';
import path from 'node:path';
import type { ConnectConfig } from 'ssh2';
import type { KeyStore } from '../storage/key-store.js';
import type { ServerProfileStore } from './sshConnection.js';
import { execSshCommand, normalizeSshError, resolveSshTarget, shellQuote, SSH_READY_TIMEOUT_MS, withSshClient } from './sshConnection.js';

export type DockerContainerAction = 'start' | 'stop' | 'restart';

export interface DockerContainerActionResult {
  ok: boolean;
  action: DockerContainerAction;
  containerId: string;
  error?: string;
}

export interface DockerContainerLogsResult {
  ok: boolean;
  containerId: string;
  logs?: string;
  error?: string;
}

export interface DockerComposeFileResult {
  ok: boolean;
  containerId: string;
  composeFile?: string;
  workingDir?: string;
  project?: string;
  service?: string;
  content?: string;
  error?: string;
}

export interface DockerComposeUpdateResult extends DockerComposeFileResult {
  output?: string;
}

export interface DockerComposeMetadata {
  project?: string;
  service?: string;
  workingDir?: string;
  configFiles: string[];
  envFiles?: string[];
}

interface ShellCommandResult {
  stdout: string;
  stderr: string;
}

interface ResolvedDockerComposePaths {
  composeFile: string;
  workingDir: string;
}

const DOCKER_ACTION_TIMEOUT_MS = SSH_READY_TIMEOUT_MS * 4;
const DOCKER_LOGS_TIMEOUT_MS = SSH_READY_TIMEOUT_MS * 4;
const DOCKER_LOGS_MAX_BUFFER_BYTES = 1024 * 1024;
const DOCKER_COMPOSE_TIMEOUT_MS = SSH_READY_TIMEOUT_MS * 20;
const DOCKER_COMPOSE_MAX_BUFFER_BYTES = 1024 * 1024 * 2;
const DOCKER_COMPOSE_MAX_CONTENT_BYTES = 1024 * 512;
const FORBIDDEN_COMPOSE_WORKING_DIRS = [
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/sys',
  '/usr',
  '/var/lib/docker',
  '/var/run',
];

export async function controlDockerContainer(
  store: ServerProfileStore,
  keyStore: KeyStore,
  serverId: string,
  containerId: string,
  action: DockerContainerAction,
): Promise<DockerContainerActionResult> {
  assertValidContainerId(containerId);
  assertValidDockerAction(action);

  try {
    const target = await resolveSshTarget(store, keyStore, serverId);

    if (target.isLocal) {
      await controlLocalContainer(containerId, action);
    } else {
      await controlRemoteContainer(target.connectConfig, containerId, action);
    }

    return { ok: true, action, containerId };
  } catch (error) {
    return {
      ok: false,
      action,
      containerId,
      error: error instanceof Error ? normalizeSshError(error.message) : 'Unable to control Docker container.',
    };
  }
}

export function isDockerContainerAction(value: string): value is DockerContainerAction {
  return value === 'start' || value === 'stop' || value === 'restart';
}

export async function getDockerContainerLogs(
  store: ServerProfileStore,
  keyStore: KeyStore,
  serverId: string,
  containerId: string,
  tail = 200,
): Promise<DockerContainerLogsResult> {
  assertValidContainerId(containerId);
  const safeTail = normalizeLogTail(tail);

  try {
    const target = await resolveSshTarget(store, keyStore, serverId);
    const logs = target.isLocal
      ? await getLocalContainerLogs(containerId, safeTail)
      : await getRemoteContainerLogs(target.connectConfig, containerId, safeTail);

    return { ok: true, containerId, logs };
  } catch (error) {
    return {
      ok: false,
      containerId,
      error: error instanceof Error ? normalizeSshError(error.message) : 'Unable to read Docker container logs.',
    };
  }
}

export async function getDockerComposeFile(
  store: ServerProfileStore,
  keyStore: KeyStore,
  serverId: string,
  containerId: string,
): Promise<DockerComposeFileResult> {
  assertValidContainerId(containerId);

  try {
    const target = await resolveSshTarget(store, keyStore, serverId);
    const metadataOutput = await runDockerShellCommand(target.connectConfig, target.isLocal, buildDockerComposeMetadataCommand(containerId), DOCKER_COMPOSE_TIMEOUT_MS);
    const metadata = parseDockerComposeLabels(metadataOutput.stdout);
    const composePaths = resolveComposePaths(metadata);

    if (!composePaths) {
      return {
        ok: false,
        containerId,
        error: 'This container was not created from a discoverable Docker Compose file.',
      };
    }

    const contentOutput = await runDockerShellCommand(
      target.connectConfig,
      target.isLocal,
      buildReadComposeFileCommand(composePaths.composeFile, composePaths.workingDir),
      DOCKER_COMPOSE_TIMEOUT_MS,
    );

    return {
      ok: true,
      containerId,
      composeFile: composePaths.composeFile,
      workingDir: composePaths.workingDir,
      project: metadata.project,
      service: metadata.service,
      content: contentOutput.stdout,
    };
  } catch (error) {
    return {
      ok: false,
      containerId,
      error: error instanceof Error ? normalizeSshError(error.message) : 'Unable to read Docker Compose file.',
    };
  }
}

export async function updateDockerComposeFile(
  store: ServerProfileStore,
  keyStore: KeyStore,
  serverId: string,
  containerId: string,
  content: string,
): Promise<DockerComposeUpdateResult> {
  assertValidContainerId(containerId);
  assertValidComposeContent(content);

  try {
    const target = await resolveSshTarget(store, keyStore, serverId);
    const metadataOutput = await runDockerShellCommand(target.connectConfig, target.isLocal, buildDockerComposeMetadataCommand(containerId), DOCKER_COMPOSE_TIMEOUT_MS);
    const metadata = parseDockerComposeLabels(metadataOutput.stdout);
    const composePaths = resolveComposePaths(metadata);

    if (!composePaths) {
      return {
        ok: false,
        containerId,
        error: 'This container was not created from a discoverable Docker Compose file.',
      };
    }

    const applyOutput = await runDockerShellCommand(
      target.connectConfig,
      target.isLocal,
      buildDockerComposeApplyCommand(composePaths.composeFile, composePaths.workingDir, content, metadata),
      DOCKER_COMPOSE_TIMEOUT_MS,
    );

    return {
      ok: true,
      containerId,
      composeFile: composePaths.composeFile,
      workingDir: composePaths.workingDir,
      project: metadata.project,
      service: metadata.service,
      content,
      output: combineOutput(applyOutput.stdout, applyOutput.stderr),
    };
  } catch (error) {
    return {
      ok: false,
      containerId,
      error: error instanceof Error ? normalizeSshError(error.message) : 'Unable to update Docker Compose file.',
    };
  }
}

export type ImageUpdateStatus = 'current' | 'available' | 'updated';

export interface ImageUpdateResult {
  status: ImageUpdateStatus;
  image: string;
  imageId: string;
}

const pendingImageChecks = new Map<string, Promise<ImageUpdateResult>>();
const imageUpdatesInProgress = new Set<string>();
const imageIdPattern = /^sha256:[a-f0-9]{64}$/;

export async function updateDockerServiceImage(
  store: ServerProfileStore, keyStore: KeyStore, serverId: string, containerId: string, expectedImage?: string,
): Promise<ImageUpdateResult> {
  assertValidContainerId(containerId);
  if (expectedImage !== undefined && !imageIdPattern.test(expectedImage)) throw new Error('Invalid image confirmation.');

  if (expectedImage !== undefined) return runImageUpdate(store, keyStore, serverId, containerId, expectedImage);

  const key = JSON.stringify([serverId, containerId]);
  const pending = pendingImageChecks.get(key);
  if (pending) return pending;
  const check = runImageUpdate(store, keyStore, serverId, containerId);
  pendingImageChecks.set(key, check);
  try {
    return await check;
  } finally {
    pendingImageChecks.delete(key);
  }
}

async function runImageUpdate(
  store: ServerProfileStore, keyStore: KeyStore, serverId: string, containerId: string, expectedImage?: string,
): Promise<ImageUpdateResult> {
  const target = await resolveSshTarget(store, keyStore, serverId);
  const run = (command: string, timeoutMs = 60_000) => runDockerShellCommand(target.connectConfig, target.isLocal, command, timeoutMs);
  const labels = (await run(buildDockerComposeMetadataCommand(containerId))).stdout;
  const metadata = parseDockerComposeLabels(labels);
  const paths = resolveComposePaths(metadata);
  const { project, service } = metadata;
  if (!paths || !project || !service || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(service)) {
    throw new Error('This container was not created from a discoverable Docker Compose file.');
  }

  const lock = JSON.stringify([serverId, project, service]);
  if (imageUpdatesInProgress.has(lock)) throw new Error('An image update is already in progress for this service.');
  imageUpdatesInProgress.add(lock);
  try {
    const projectArgs = composeProjectArguments(metadata);
    const prelude = `
set -eu
cd ${shellQuote(paths.workingDir)}
container=${shellQuote(containerId)}
if docker inspect --format '{{.Id}}' "$container" >/dev/null 2>&1; then
  engine() { docker "$@"; }
else
  engine() { sudo -n docker "$@"; }
fi
compose() { engine compose ${projectArgs} "$@"; }
service=${shellQuote(service)}
`;
    // Read the effective service from the full project, including override files.
    const model = (await run(buildPosixShellCommand(prelude + 'compose config --format json "$service"'))).stdout;
    const definition = JSON.parse(model).services?.[service];
    const image = definition?.image;
    if (definition?.build || typeof image !== 'string' || !image || image.startsWith('-')) {
      throw new Error('Image updates require a Compose service with a registry image and no local build.');
    }
    const check = `
image=${shellQuote(image)}
expected=${shellQuote(expectedImage ?? '')}
check_service() {
  selected=$(engine inspect --format '{{.Id}}' "$container")
  members=$(compose ps --all --quiet "$service")
  if [ "$members" != "$selected" ] || [ "$(engine inspect --format '{{.State.Status}}' "$selected")" != running ]; then
    echo inactive; exit 0
  fi
  deployed=$(engine inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$selected")
  hash=$(compose config --hash "$service")
  if ! printf '%s\\n' "$hash" | grep -Fxq "$service $deployed"; then echo drift; exit 0; fi
  running=$(engine inspect --format '{{.Image}}' "$selected")
}
has_digest() {
  engine image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1" 2>/dev/null |
    sed 's/.*@//' | grep -Fxq "$2"
}
check_service
if engine buildx version >/dev/null 2>&1; then
  manifest=$(engine buildx imagetools inspect "$image")
  digest=$(printf '%s\\n' "$manifest" | sed -n 's/^Digest:[[:space:]]*//p')
  if ! printf '%s\\n' "$digest" | grep -Eq '^sha256:[0-9a-f]{64}$'; then echo invalid_manifest; exit 0; fi
  if [ "$running" = "$digest" ] || has_digest "$running" "$digest"; then echo "current $running"; exit 0; fi
  if [ -z "$expected" ]; then echo "available $digest"; exit 0; fi
  if [ "$expected" != "$digest" ]; then echo changed; exit 0; fi
  if ! has_digest "$image" "$digest"; then compose pull --policy always --quiet "$service" >&2; fi
  candidate=$(engine image inspect --format '{{.Id}}' "$image")
  if [ "$candidate" != "$digest" ] && ! has_digest "$candidate" "$digest"; then echo changed; exit 0; fi
else
  # Compose-only hosts retain the pull-based check and local image ID confirmation.
  if [ -z "$expected" ]; then compose pull --policy always --quiet "$service" >&2; fi
  candidate=$(engine image inspect --format '{{.Id}}' "$image")
  if [ "$running" = "$candidate" ]; then echo "current $candidate"; exit 0; fi
  if [ -z "$expected" ]; then echo "available $candidate"; exit 0; fi
  if [ "$expected" != "$candidate" ]; then echo changed; exit 0; fi
fi
check_service
if [ "$running" = "$candidate" ]; then echo "current $candidate"; exit 0; fi
compose up -d --no-deps --no-build --pull never --force-recreate "$service" >&2
replacement=$(compose ps --quiet "$service")
if [ -z "$replacement" ] || [ "$(engine inspect --format '{{.Image}}' "$replacement")" != "$candidate" ]; then
  echo unverified; exit 0
fi
echo "updated $candidate"`;
    const timeout = expectedImage === undefined ? 5 * 60_000 : 30 * 60_000;
    const output = (await run(buildPosixShellCommand(prelude + check), timeout)).stdout.trim();
    const [status, imageId] = output.split(/\s+/);
    if (status === 'inactive') throw new Error('Select a running, single-container Compose service and try again.');
    if (status === 'drift') throw new Error('The Compose configuration has changed since deployment. Review it in Settings first.');
    if (status === 'invalid_manifest') throw new Error('The registry did not return a valid image digest.');
    if (status === 'changed') throw new Error('The image changed after the update check. Check again to review it.');
    if (status === 'unverified') throw new Error('Compose finished, but the replacement could not be verified. Check the service logs.');
    if (!imageIdPattern.test(imageId) || (status !== 'current' && status !== 'available' && status !== 'updated')) {
      throw new Error('Unexpected image update response.');
    }
    return { status, image, imageId };
  } finally {
    imageUpdatesInProgress.delete(lock);
  }
}

function assertValidDockerAction(action: string): asserts action is DockerContainerAction {
  if (!isDockerContainerAction(action)) {
    throw new Error('action must be start, stop, or restart.');
  }
}

function assertValidContainerId(containerId: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(containerId)) {
    throw new Error('containerId must be a valid Docker container id or name.');
  }
}

function assertValidComposeContent(content: string): void {
  if (!content.trim()) {
    throw new Error('Docker Compose content cannot be empty.');
  }

  if (Buffer.byteLength(content, 'utf8') > DOCKER_COMPOSE_MAX_CONTENT_BYTES) {
    throw new Error('Docker Compose content is too large.');
  }
}

async function controlRemoteContainer(connectConfig: ConnectConfig, containerId: string, action: DockerContainerAction): Promise<void> {
  await withSshClient(connectConfig, async (client) => {
    await execSshCommand(client, buildDockerActionCommand(containerId, action), {
      timeoutMs: DOCKER_ACTION_TIMEOUT_MS,
      label: `Docker ${action}`,
    });
  });
}

async function getRemoteContainerLogs(connectConfig: ConnectConfig, containerId: string, tail: number): Promise<string> {
  return withSshClient(connectConfig, async (client) => {
    const result = await execSshCommand(client, buildDockerLogsCommand(containerId, tail), {
      timeoutMs: DOCKER_LOGS_TIMEOUT_MS,
      label: 'Docker logs',
    });

    return combineOutput(result.stdout, result.stderr);
  });
}

async function runDockerShellCommand(connectConfig: ConnectConfig, isLocal: boolean, command: string, timeoutMs: number): Promise<ShellCommandResult> {
  if (isLocal) {
    return runLocalShellCommand(command, timeoutMs);
  }

  return withSshClient(connectConfig, async (client) => {
    const result = await execSshCommand(client, command, {
      timeoutMs,
      label: 'Docker Compose command',
    });

    return {
      stdout: result.stdout,
      stderr: result.stderr,
    };
  });
}

function controlLocalContainer(containerId: string, action: DockerContainerAction): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('/bin/sh', ['-lc', buildDockerActionCommand(containerId, action)], { timeout: DOCKER_ACTION_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
        return;
      }

      resolve();
    });
  });
}

function getLocalContainerLogs(containerId: string, tail: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/sh',
      ['-lc', buildDockerLogsCommand(containerId, tail)],
      { timeout: DOCKER_LOGS_TIMEOUT_MS, maxBuffer: DOCKER_LOGS_MAX_BUFFER_BYTES },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || stdout || error.message));
          return;
        }

        resolve(combineOutput(stdout, stderr));
      },
    );
  });
}

function runLocalShellCommand(command: string, timeoutMs: number): Promise<ShellCommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/sh',
      ['-lc', command],
      { timeout: timeoutMs, maxBuffer: DOCKER_COMPOSE_MAX_BUFFER_BYTES },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || stdout || error.message));
          return;
        }

        resolve({ stdout, stderr });
      },
    );
  });
}

const REMOTE_PATH_PREFIX = 'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"; export PATH;';

const DOCKER_UNAVAILABLE_MESSAGE = 'Docker is not accessible on this server.';

/**
 * Wrap a script so it runs under a POSIX shell regardless of the remote user's
 * login shell. SSH exec runs the command through `$SHELL -c`, which breaks on
 * fish (and bash-isms fail under dash), so the payload must never depend on it.
 */
function buildPosixShellCommand(script: string): string {
  return `/bin/sh -c ${shellQuote(`${REMOTE_PATH_PREFIX}\n${script}`)}`;
}

/** Run a docker command directly, falling back to passwordless sudo. */
function buildDockerInvocation(args: string): string {
  return `if docker ${args} 2>/dev/null; then
  exit 0
fi
if command -v sudo >/dev/null 2>&1; then
  exec sudo -n docker ${args}
fi
printf '%s\\n' '${DOCKER_UNAVAILABLE_MESSAGE}' >&2
exit 1`;
}

export function buildDockerActionCommand(containerId: string, action: DockerContainerAction): string {
  const quotedContainerId = shellQuote(containerId);
  return buildPosixShellCommand(buildDockerInvocation(`${action} ${quotedContainerId}`));
}

export function buildDockerLogsCommand(containerId: string, tail: number): string {
  const quotedContainerId = shellQuote(containerId);
  return buildPosixShellCommand(`if ! docker ps -a >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1; then
    exec sudo -n docker logs --tail ${tail} --timestamps ${quotedContainerId}
  fi
  printf '%s\\n' '${DOCKER_UNAVAILABLE_MESSAGE}' >&2
  exit 1
fi
exec docker logs --tail ${tail} --timestamps ${quotedContainerId}`);
}

export function buildDockerComposeMetadataCommand(containerId: string): string {
  const quotedContainerId = shellQuote(containerId);
  return buildPosixShellCommand(`if docker inspect ${quotedContainerId} >/dev/null 2>&1; then
  exec docker inspect --format '{{json .Config.Labels}}' ${quotedContainerId}
fi
if command -v sudo >/dev/null 2>&1; then
  exec sudo -n docker inspect --format '{{json .Config.Labels}}' ${quotedContainerId}
fi
printf '%s\\n' '${DOCKER_UNAVAILABLE_MESSAGE}' >&2
exit 1`);
}

export function parseDockerComposeLabels(output: string): DockerComposeMetadata {
  const trimmed = output.trim();

  if (!trimmed || trimmed === 'null') {
    return { configFiles: [] };
  }

  const labels = JSON.parse(trimmed) as Record<string, string | undefined>;

  return {
    project: normalizeComposeLabel(labels['com.docker.compose.project']),
    service: normalizeComposeLabel(labels['com.docker.compose.service']),
    workingDir: normalizeComposeLabel(labels['com.docker.compose.project.working_dir']),
    configFiles: parseComposeConfigFiles(labels['com.docker.compose.project.config_files']),
    envFiles: parseComposeConfigFiles(labels['com.docker.compose.project.environment_file']),
  };
}

export function resolveComposeFilePath(metadata: DockerComposeMetadata): string | undefined {
  return resolveComposePaths(metadata)?.composeFile;
}

function resolveComposePaths(metadata: DockerComposeMetadata): ResolvedDockerComposePaths | undefined {
  const workingDir = normalizeComposeWorkingDir(metadata.workingDir);
  const composeFile = metadata.configFiles[0];

  if (!workingDir || !composeFile || composeFile.includes('\0')) {
    return undefined;
  }

  const resolvedComposeFile = path.posix.isAbsolute(composeFile)
    ? path.posix.normalize(composeFile)
    : path.posix.resolve(workingDir, composeFile);

  if (!isYamlComposeFile(resolvedComposeFile) || !isPathWithin(workingDir, resolvedComposeFile)) {
    return undefined;
  }

  return {
    composeFile: resolvedComposeFile,
    workingDir,
  };
}

function normalizeComposeWorkingDir(value: string | undefined): string | undefined {
  if (!value || value.includes('\0') || !path.posix.isAbsolute(value)) {
    return undefined;
  }

  const normalized = path.posix.normalize(value);
  return normalized === '/' || isForbiddenComposeWorkingDir(normalized) ? undefined : normalized;
}

function isYamlComposeFile(filePath: string): boolean {
  const extension = path.posix.extname(filePath).toLowerCase();
  return extension === '.yml' || extension === '.yaml';
}

function isPathWithin(root: string, candidate: string): boolean {
  const relative = path.posix.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.posix.isAbsolute(relative));
}

function isForbiddenComposeWorkingDir(workingDir: string): boolean {
  return FORBIDDEN_COMPOSE_WORKING_DIRS.some((forbiddenDir) => isPathWithin(forbiddenDir, workingDir));
}

/**
 * Shared prelude for the compose read/write scripts.
 *
 * Authorisation is evaluated against the paths Compose itself recorded in the
 * container labels. The real (symlink-resolved) path is only used for reading
 * and writing: CasaOS stores app compose files as symlinks into
 * /var/lib/casaos/apps, so resolving first would reject a legitimate file.
 */
function composePathGuardScript(): string {
  return `real_path() {
  if command -v realpath >/dev/null 2>&1; then
    realpath "$1"
  else
    readlink -f "$1"
  fi
}

run_privileged() {
  if command -v sudo >/dev/null 2>&1; then
    sudo -n "$@"
  else
    "$@"
  fi
}

fail_compose_path() {
  printf '%s\\n' "$1" >&2
  exit 2
}

workdir_real="$(real_path "$workdir" 2>/dev/null || printf '%s' "$workdir")"
file_real="$(real_path "$file" 2>/dev/null || printf '%s' "$file")"

if [ "$workdir" = "/" ] || [ "$workdir_real" = "/" ]; then
  fail_compose_path 'Docker Compose working directory is not allowed.'
fi

path_allowed=no
case "$file" in
  "$workdir"/*) path_allowed=yes ;;
esac
case "$file_real" in
  "$workdir_real"/*) path_allowed=yes ;;
esac
if [ "$path_allowed" != "yes" ]; then
  fail_compose_path 'Docker Compose file is outside the allowed project directory.'
fi

case "$file" in
  *.yml|*.yaml) ;;
  *) fail_compose_path 'Docker Compose file must be .yml or .yaml.' ;;
esac
case "$file_real" in
  *.yml|*.yaml) ;;
  *) fail_compose_path 'Docker Compose file must be .yml or .yaml.' ;;
esac
`;
}

function composeProjectArguments(metadata: DockerComposeMetadata): string {
  const args: string[] = [];
  if (metadata.project) args.push('-p', metadata.project);
  if (metadata.workingDir) args.push('--project-directory', metadata.workingDir);
  for (const envFile of metadata.envFiles ?? []) args.push('--env-file', envFile);
  for (const file of metadata.configFiles) {
    const resolved = resolveComposePaths({ ...metadata, configFiles: [file] });
    if (!resolved) throw new Error('Docker Compose file is outside the allowed project directory.');
    args.push('-f', resolved.composeFile);
  }
  return args.map(shellQuote).join(' ');
}

export function buildDockerComposeApplyCommand(composeFile: string, workingDir: string, content: string, metadata?: DockerComposeMetadata): string {
  const projectArgs = metadata ? composeProjectArguments(metadata) : '-f "$file"';
  const encodedContent = Buffer.from(content, 'utf8').toString('base64');

  return buildPosixShellCommand(`
set -eu
file=${shellQuote(composeFile)}
workdir=${shellQuote(workingDir)}
encoded=${shellQuote(encodedContent)}
stamp="$(date +%Y%m%d%H%M%S)"

${composePathGuardScript()}
file="$file_real"
workdir="$workdir_real"
tmp="$(dirname "$file")/.homedashboard-compose.$stamp.$$"
backup="$file.homedashboard.bak.$stamp"
check="$(mktemp /tmp/homedashboard-compose-check.XXXXXX)"

if docker info >/dev/null 2>&1; then
  as_docker_user() { "$@"; }
else
  as_docker_user() { run_privileged "$@"; }
fi
if as_docker_user docker compose version >/dev/null 2>&1; then
  run_compose() { as_docker_user docker compose "$@"; }
else
  run_compose() { as_docker_user docker-compose "$@"; }
fi

decode_content() {
  printf '%s' "$encoded" | base64 -d
}

restore_backup() {
  if [ -f "$backup" ]; then
    if [ -w "$file" ] && [ -w "$(dirname "$file")" ]; then
      mv "$backup" "$file"
    else
      run_privileged mv "$backup" "$file"
    fi
  fi
}

prune_backups() {
  ls -t "$file".homedashboard.bak.* 2>/dev/null | tail -n +6 | while IFS= read -r old; do
    rm -f "$old" 2>/dev/null || run_privileged rm -f "$old" 2>/dev/null || true
  done
}

if [ -w "$file" ] && [ -w "$(dirname "$file")" ]; then
  cp "$file" "$backup"
  decode_content > "$tmp"
  mv "$tmp" "$file"
else
  run_privileged cp "$file" "$backup"
  decode_content | run_privileged tee "$tmp" >/dev/null
  run_privileged mv "$tmp" "$file"
fi

cd "$workdir"
if ! run_compose ${projectArgs} config >"$check" 2>&1; then
  cat "$check"
  rm -f "$check"
  restore_backup
  exit 1
fi
rm -f "$check"
run_compose ${projectArgs} up -d
prune_backups
`);
}

export function buildReadComposeFileCommand(composeFile: string, workingDir: string): string {
  return buildPosixShellCommand(`
set -eu
file=${shellQuote(composeFile)}
workdir=${shellQuote(workingDir)}

${composePathGuardScript()}
if ! cat "$file_real" 2>/dev/null; then
  if command -v sudo >/dev/null 2>&1; then
    exec sudo -n cat "$file_real"
  fi
  printf '%s\\n' 'Unable to read the Docker Compose file.' >&2
  exit 1
fi
`);
}

function normalizeComposeLabel(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed !== '<no value>' ? trimmed : undefined;
}

function parseComposeConfigFiles(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function normalizeLogTail(value: number): number {
  return Number.isInteger(value) && value > 0 && value <= 1000 ? value : 200;
}

function combineOutput(stdout: string, stderr: string): string {
  return `${stdout}${stderr}`.trimEnd();
}
