import { serverSubtitle } from '../lib/appState';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpFromLine, Edit3, ExternalLink, Eye, EyeOff, Download, FileText, LayoutGrid, Link2, List, MoreHorizontal, Play, Plus, RefreshCw, Save, Settings, Square, Trash2, X } from 'lucide-react';
import type { ContainerComposeState, ContainerLogsState, ContainerMetric, ContainerPreferences, DockerContainerAction, ServerProfile, SystemMetrics } from '../types';
import { updateContainerImage, getContainerCompose, getContainerLogs, saveContainerCompose } from '../lib/api';
import { canControlContainer, confirmContainerAction, containerActionPastTense, containerIconUrl, containerOverrideKey, containerStateRank, containerUrl, mergeContainerAppOrder, composeAppKey, getContainerAppSettings, setContainerAppSettings, openContainerUrl } from '../lib/containers';
import { createDragPreview, type DragPreviewHandle } from '../lib/dragPreview';
import { navigateGlass } from '../themes/glassNavigation';
import { startGlassDrag } from '../themes/glassDrag';
import { dismissUpdate, dismissWarning, releaseUpdate, setUpdateStatus, startUpdate, useContainerMessage, useContainerUpdates, useDismissedWarning } from '../lib/containerSession';
import { removeRecordKey } from '../lib/records';
import { runLayoutTransition } from '../lib/viewTransition';
import type { ExternalApp } from '../../../src/types/external-apps';
import { ActionMenu, Dialog, useCompactLayout, useUnsavedChanges } from './Dialog';
import { ContainerAppEditor } from './ContainerAppEditor';
import { ExternalAppEditor } from './ExternalAppEditor';
import { ComposeSettingsEditor } from './ComposeSettingsEditor';
import { ServerIconBadge } from './ServerIcon';

interface ContainerEntry {
  server: ServerProfile;
  container: ContainerMetric;
}

interface ExternalEntry {
  id: string;
  app: ExternalApp;
}

type AppEntry = ContainerEntry | ExternalEntry;

const ALL_CONTAINERS_ORDER_CONTEXT_KEY = 'all';

function DockerWarning({ serverId, serverName, message }: { serverId: string; serverName?: string; message: string }) {
  const dismissed = useDismissedWarning(serverId);
  if (dismissed === message) return null;
  return <ContainerNotice message={message} serverName={serverName} onDismiss={() => dismissWarning(serverId, message)} />;
}

type PendingContainerAction = DockerContainerAction | 'checking-image' | 'recreating';

function ContainerNotice({ message, serverName, onDismiss }: { message: string; serverName?: string; onDismiss: () => void }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const exitAnimation = useRef<Animation | null>(null);
  useEffect(() => () => exitAnimation.current?.cancel(), []);

  function close() {
    const node = wrapper.current;
    if (!node?.parentElement || !node.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onDismiss();
      return;
    }
    if (exitAnimation.current) return;
    const gap = parseFloat(getComputedStyle(node.parentElement).rowGap) || 0;
    exitAnimation.current = node.animate([
      { height: `${node.getBoundingClientRect().height}px`, marginBottom: '0px', opacity: 1 },
      { height: '0px', marginBottom: `${-gap}px`, opacity: 0 },
    ], { duration: 220, easing: 'ease-out', fill: 'forwards' });
    exitAnimation.current.onfinish = onDismiss;
  }

  const label = serverName ? `Dismiss notification for ${serverName}` : 'Dismiss notification';
  return (
    <div className="container-notice-wrapper" ref={wrapper}>
      <div className="message container-message">
        <span role="status">{serverName && <strong>{serverName}: </strong>}{message}</span>
        <button type="button" className="container-notice-close" title={label} aria-label={label} onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ContainerUpdateProgress({ action, name }: { action?: PendingContainerAction; name: string }) {
  if (action !== 'checking-image' && action !== 'recreating') return null;
  const phase = action === 'checking-image' ? 'Checking image…' : 'Updating and checking startup…';
  return (
    <span className="container-update-progress">
      <span className="container-update-track" role="progressbar" aria-label={`${name}: ${phase}`} />
      <span>{phase}</span>
    </span>
  );
}

function ContainerViewToggle({ mode, onChange, listTitle }: {
  mode: ContainerPreferences['viewMode'];
  onChange: (update: (current: ContainerPreferences) => ContainerPreferences) => void;
  listTitle: string;
}) {
  const select = (viewMode: ContainerPreferences['viewMode']) => {
    if (viewMode !== mode) navigateGlass(() => onChange(current => ({ ...current, viewMode })), 'layout');
  };
  return (
    <div className="segmented compact container-view-toggle" role="group" aria-label="Container view">
      <button type="button" className={mode === 'table' ? 'active' : ''} aria-pressed={mode === 'table'} title={listTitle} onClick={() => select('table')}>
        <List size={14} /> List
      </button>
      <button type="button" className={mode === 'apps' ? 'active' : ''} aria-pressed={mode === 'apps'} title="App icon view" onClick={() => select('apps')}>
        <LayoutGrid size={14} /> Apps
      </button>
    </div>
  );
}

export function ContainersPanel({
  server,
  metrics,
  onRefreshMetrics,
  onControlContainer,
  preferences,
  onPreferencesChange,
}: {
  server?: ServerProfile;
  metrics?: SystemMetrics;
  onRefreshMetrics: () => void;
  onControlContainer: (containerId: string, action: DockerContainerAction) => Promise<void>;
  preferences: ContainerPreferences;
  onPreferencesChange: (update: (current: ContainerPreferences) => ContainerPreferences) => void;
}) {
  const dockerContainers = useMemo(() => {
    return [...(metrics?.containers ?? [])].sort((a, b) => containerStateRank(a.state) - containerStateRank(b.state) || a.name.localeCompare(b.name));
  }, [metrics?.containers]);

  if (!server) {
    return <div className="empty-state">No server selected.</div>;
  }

  const containerEntries = dockerContainers.map((container) => ({ server, container }));
  const orderContextKey = containerOrderContextKey(server.id);
  const containerError = metrics?.containerError;

  return (
    <div className="containers-panel">
      <div className="panel-toolbar">
        <div>
          <h3>Containers</h3>
          <span>{dockerContainers.length} container{dockerContainers.length === 1 ? '' : 's'}</span>
        </div>
        <div className="refresh-controls">
          <ContainerViewToggle mode={preferences.viewMode} onChange={onPreferencesChange} listTitle="Table view" />
          <button className="command" onClick={onRefreshMetrics}><RefreshCw size={16} /> Refresh</button>
        </div>
      </div>
      {containerError && <DockerWarning key={JSON.stringify([server.id, containerError])} serverId={server.id} message={containerError} />}
      <ContainerListing
        entries={containerEntries}
        preferences={preferences}
        onPreferencesChange={onPreferencesChange}
        orderContextKey={orderContextKey}
        onControlContainer={(_entry, containerId, action) => onControlContainer(containerId, action)}
        onComposeApplied={onRefreshMetrics}
        emptyMessage={containerError ? 'Docker container data is unavailable for this server.' : undefined}
      />
    </div>
  );
}

export function AllContainersPanel({
  servers,
  cachedMetrics,
  onRefreshMetrics,
  onBack,
  onControlContainer,
  preferences,
  onPreferencesChange,
}: {
  servers: ServerProfile[];
  cachedMetrics: Record<string, SystemMetrics>;
  onRefreshMetrics: (serverIds: string[]) => Promise<void>;
  onBack: () => void;
  onControlContainer: (server: ServerProfile, containerId: string, action: DockerContainerAction) => Promise<void>;
  preferences: ContainerPreferences;
  onPreferencesChange: (update: (current: ContainerPreferences) => ContainerPreferences) => void;
}) {
  const [manualLoading, setManualLoading] = useState(false);
  const [editor, setEditor] = useState<{ id?: string }>();
  const externalEntries = useMemo(() => Object.entries(preferences.externalApps).map(([id, app]) => ({ id, app })), [preferences.externalApps]);

  function saveExternalApp(app: ExternalApp) {
    const id = editor?.id ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    onPreferencesChange((current) => ({ ...current, externalApps: { ...current.externalApps, [id]: app } }));
    setEditor(undefined);
  }

  function removeExternalApp(entry: ExternalEntry) {
    if (!window.confirm(`Remove "${entry.app.title}" from HomeDashboard?`)) return;
    onPreferencesChange((current) => ({
      ...current,
      externalApps: removeRecordKey(current.externalApps, entry.id),
      appOrderByContext: {
        ...current.appOrderByContext,
        all: (current.appOrderByContext.all ?? []).filter((key) => key !== containerAppOrderKey(entry)),
      },
    }));
  }

  const [message, setMessage] = useContainerMessage('fleet-refresh');

  const entries = useMemo(() => {
    return servers
      .flatMap((server) => (cachedMetrics[server.id]?.containers ?? []).map((container) => ({ server, container })))
      .sort((a, b) =>
        a.server.alias.localeCompare(b.server.alias)
        || containerStateRank(a.container.state) - containerStateRank(b.container.state)
        || a.container.name.localeCompare(b.container.name),
      );
  }, [cachedMetrics, servers]);
  const containerErrors = useMemo(() => {
    return servers.flatMap((server) => {
      const containerError = cachedMetrics[server.id]?.containerError;
      return containerError ? [{ server, message: containerError }] : [];
    });
  }, [cachedMetrics, servers]);

  const refreshAllMetrics = useCallback(async () => {
    if (!servers.length) {
      return;
    }

    setManualLoading(true);
    setMessage('');

    try {
      await onRefreshMetrics(servers.map((server) => server.id));
    } catch {
      setMessage('Unable to refresh container data.');
    } finally {
      setManualLoading(false);
    }
  }, [onRefreshMetrics, servers, setMessage]);

  return (
    <div className="containers-panel all-containers-panel">
      <div className="fleet-header">
        <div className="header-title-with-back">
          <button type="button" className="icon-command header-back-command" title="Back to fleet overview" aria-label="Back to fleet overview" onClick={onBack}>
            <ArrowLeft size={16} />
          </button>
          <div>
            <h2>Container Fleet</h2>
            <span>{entries.length} container{entries.length === 1 ? '' : 's'} across {servers.length} server{servers.length === 1 ? '' : 's'}{externalEntries.length > 0 && ` · ${externalEntries.length} external app${externalEntries.length === 1 ? '' : 's'}`}</span>
          </div>
        </div>
        <div className="refresh-controls">
          <button type="button" className="command" onClick={() => setEditor({})}><Plus size={16} /> Add external app</button>
          <button className="command" onClick={() => void refreshAllMetrics()} disabled={manualLoading}>
            <RefreshCw size={16} className={manualLoading ? 'spin-icon' : undefined} /> Refresh
          </button>
          <ContainerViewToggle mode={preferences.viewMode} onChange={onPreferencesChange} listTitle="List view" />
        </div>
      </div>
      {message && <ContainerNotice key={message} message={message} onDismiss={() => setMessage('')} />}
      {editor && <ExternalAppEditor app={editor.id ? preferences.externalApps[editor.id] : undefined} onSave={saveExternalApp} onClose={() => setEditor(undefined)} />}
      {containerErrors.map(({ server, message: containerError }) => (
        <DockerWarning key={JSON.stringify([server.id, containerError])} serverId={server.id} message={containerError} serverName={server.alias} />
      ))}
      <ContainerListing
        entries={entries}
        externalEntries={externalEntries}
        onEditExternal={(entry) => setEditor({ id: entry.id })}
        onRemoveExternal={removeExternalApp}
        preferences={preferences}
        onPreferencesChange={onPreferencesChange}
        orderContextKey={ALL_CONTAINERS_ORDER_CONTEXT_KEY}
        showServer
        emptyMessage={servers.length ? (containerErrors.length ? 'Docker container data is unavailable for one or more servers.' : 'No Docker container data loaded yet.') : 'No servers configured.'}
        onControlContainer={(entry, containerId, action) => onControlContainer(entry.server, containerId, action)}
        onComposeApplied={() => void refreshAllMetrics()}
      />
    </div>
  );
}

function ContainerListing({
  entries,
  externalEntries,
  onEditExternal,
  onRemoveExternal,
  preferences,
  onPreferencesChange,
  orderContextKey,
  showServer = false,
  emptyMessage = 'No Docker container data.',
  onControlContainer,
  onComposeApplied,
}: {
  entries: ContainerEntry[];
  externalEntries?: ExternalEntry[];
  onEditExternal?: (entry: ExternalEntry) => void;
  onRemoveExternal?: (entry: ExternalEntry) => void;
  preferences: ContainerPreferences;
  onPreferencesChange: (update: (current: ContainerPreferences) => ContainerPreferences) => void;
  orderContextKey: string;
  showServer?: boolean;
  emptyMessage?: string;
  onControlContainer: (entry: ContainerEntry, containerId: string, action: DockerContainerAction) => Promise<void>;
  onComposeApplied: (entry: ContainerEntry) => void;
}) {
  const { viewMode, hiddenByContainer: hiddenAppContainers, appOrderByContext: orderByContext } = preferences;
  const compact = useCompactLayout();
  const [filter, setFilter] = useState('');
  const [updatesOnly, setUpdatesOnly] = useState(false);
  const [editingApp, setEditingApp] = useState<ContainerEntry>();
  const onOrderChange = useCallback((nextOrder: string[]) => {
    runLayoutTransition(() => onPreferencesChange((current) => ({
      ...current,
      appOrderByContext: {
        ...current.appOrderByContext,
        [orderContextKey]: mergeContainerAppOrder(current.appOrderByContext[orderContextKey], nextOrder),
      },
    })));
  }, [onPreferencesChange, orderContextKey]);
  const updateNotices = useContainerUpdates();
  const [pendingActions, setPendingActions] = useState<Record<string, PendingContainerAction>>({});
  const [pendingLogsId, setPendingLogsId] = useState('');
  const [logsState, setLogsState] = useState<ContainerLogsState | undefined>();
  const [composeState, setComposeState] = useState<ContainerComposeState | undefined>();
  const composeDirty = Boolean(composeState && composeState.content !== composeState.originalContent);
  useUnsavedChanges(composeDirty);
  const [message, setMessage] = useContainerMessage('containers:' + orderContextKey);
  const [openMenuId, setOpenMenuId] = useState('');
  const [draggedKey, setDraggedKey] = useState('');
  const [dragOverKey, setDragOverKey] = useState('');
  const suppressClickRef = useRef(false);
  const lastDragTargetRef = useRef('');
  const dragPreviewRef = useRef<DragPreviewHandle | undefined>(undefined);
  const logsRequestRef = useRef(0);
  const composeRequestRef = useRef(0);
  const orderedAppEntries = useMemo(() => orderContainerEntries(
    [...entries, ...(externalEntries ?? [])], orderByContext[orderContextKey] ?? [],
  ), [entries, externalEntries, orderByContext, orderContextKey]);
  const matches = useCallback((entry: AppEntry) => {
    if (updatesOnly && ('app' in entry || !entry.container.imageUpdateAvailable)) return false;
    const query = filter.trim().toLowerCase();
    if (!query) return true;
    if ('app' in entry) return [entry.app.title, entry.app.url, 'external'].join(' ').toLowerCase().includes(query);
    const { server, container } = entry;
    const settings = getContainerAppSettings(preferences, server.id, container);
    return [server.alias, settings.displayName, container.name, container.state, container.image, container.status]
      .join(' ').toLowerCase().includes(query);
  }, [filter, preferences, updatesOnly]);
  const visibleAppEntries = useMemo(() => orderedAppEntries.filter(entry =>
    matches(entry) && ('app' in entry || !hiddenAppContainers[containerAppVisibilityKey(entry)]),
  ), [matches, hiddenAppContainers, orderedAppEntries]);

  const handleContainerAction = useCallback(async (entry: ContainerEntry, action: DockerContainerAction) => {
    const { container } = entry;
    const key = containerOverrideKey(entry.server.id, container.name);

    if (!confirmContainerAction(container, action)) {
      return;
    }

    setPendingActions((current) => ({ ...current, [key]: action }));
    setMessage('');

    try {
      await onControlContainer(entry, container.id, action);
      const result = `${container.name} on ${entry.server.alias} ${containerActionPastTense(action)}.`;
      setMessage(result);
      window.dispatchEvent(new CustomEvent('vitreus-notice', { detail: result }));
      setOpenMenuId('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to control Docker container.');
    } finally {
      setPendingActions((current) => removeRecordKey(current, key));
    }
  }, [onControlContainer, setMessage]);

  const handleImageUpdate = useCallback(async (entry: ContainerEntry) => {
    const { server, container } = entry;
    const key = containerOverrideKey(entry.server.id, container.name);
    const id = startUpdate(key, { name: container.name, containerId: container.id, serverId: server.id, serverName: server.alias });
    if (!id) return;
    setOpenMenuId('');
    try {
      const preview = await updateContainerImage(server.id, container.id, undefined, id + '-check');
      if (preview.status === 'current') {
        setUpdateStatus(key, id, `${container.name} is already up to date.`);
        return;
      }
      if (preview.status !== 'available') throw new Error('Unexpected response to the image check.');
      const service = container.composeService ?? container.name;
      const pin = preview.pinnedImage ? { from: preview.pinnedImage, to: preview.image } : undefined;
      const major = (image: string) => image.split(':').pop()?.match(/^v?(\d+)/)?.[1];
      const confirmation = [
        `Update ${container.name} on ${server.alias}?`,
        preview.runningImage && `Currently running ${preview.runningImage}.`,
        pin && `Docker Compose pins this service to ${pin.from}.`,
        pin && pin.from !== pin.to
          ? `This will change the pin to ${pin.to} and restart only ${service}.`
          : `This will restart ${service} with the new ${preview.image} image (${preview.imageId.slice(7, 19)}).`,
        pin && major(pin.from) !== major(pin.to) && 'This is a major version upgrade. Check compatibility and back up your data first.',
      ].filter(Boolean).join('\n\n');
      if (!window.confirm(confirmation)) {
        setUpdateStatus(key, id, `Update cancelled. ${container.name} is still running its original image.`);
        return;
      }
      setUpdateStatus(key, id, `Updating ${service} and checking that it stays up…`, 'recreating');
      const result = await updateContainerImage(server.id, container.id, preview.imageId, id + '-apply', pin)
        .finally(() => onComposeApplied(entry));
      if (result.status === 'updated') window.dispatchEvent(new CustomEvent('vitreus-notice', { detail: service + ' updated on ' + server.alias }));
      setUpdateStatus(key, id, result.status === 'updated' ? `${service} is running the updated image.` : `${service} is already up to date.`);
    } catch (error) {
      if (error instanceof TypeError) return; // Recover the existing request when the connection returns.
      setUpdateStatus(key, id, `${container.name}: ${error instanceof Error ? error.message : 'Unable to update the container image.'}`);
    } finally {
      releaseUpdate(id);
    }
  }, [onComposeApplied]);

  const closeLogs = useCallback(() => {
    logsRequestRef.current += 1;
    setPendingLogsId('');
    setLogsState(undefined);
  }, []);

  function canDiscardCompose() {
    return !composeDirty || window.confirm('Discard unsaved Compose changes for ' + composeState?.containerName + '?');
  }

  function closeCompose() {
    if (composeState?.saving || !canDiscardCompose()) return;
    composeRequestRef.current += 1;
    setComposeState(undefined);
  }

  const handleContainerLogs = useCallback(async (entry: ContainerEntry) => {
    const { server, container } = entry;
    const key = containerEntryKey(entry);

    setPendingLogsId(key);
    setMessage('');
    logsRequestRef.current += 1;
    const requestId = logsRequestRef.current;

    try {
      const logs = await getContainerLogs(server.id, container.id);

      if (logsRequestRef.current !== requestId) {
        return;
      }

      setLogsState({
        serverId: server.id,
        containerId: container.id,
        containerName: showServer ? `${container.name} on ${server.alias}` : container.name,
        logs: logs || 'No logs returned.',
      });
      setOpenMenuId('');
    } catch (error) {
      if (logsRequestRef.current !== requestId) {
        return;
      }

      setMessage(error instanceof Error ? error.message : 'Unable to read Docker container logs.');
    } finally {
      if (logsRequestRef.current === requestId) setPendingLogsId('');
    }
  }, [showServer, setMessage]);

  const handleComposeSettings = useCallback(async (entry: ContainerEntry) => {
    const { server, container } = entry;

    setOpenMenuId('');
    composeRequestRef.current += 1;
    const requestId = composeRequestRef.current;
    setComposeState({
      serverId: server.id,
      containerId: container.id,
      containerName: container.name,
      serverAlias: server.alias,
      loading: true,
      saving: false,
      content: '',
      originalContent: '',
    });

    try {
      const response = await getContainerCompose(server.id, container.id);

      if (composeRequestRef.current !== requestId) {
        return;
      }

      const content = response.content ?? '';
      setComposeState({
        serverId: server.id,
        containerId: container.id,
        containerName: container.name,
        serverAlias: server.alias,
        loading: false,
        saving: false,
        content,
        originalContent: content,
        composeFile: response.composeFile,
        workingDir: response.workingDir,
        project: response.project,
        service: response.service,
      });
    } catch (error) {
      if (composeRequestRef.current !== requestId) {
        return;
      }

      setComposeState((current) => current ? {
        ...current,
        loading: false,
        saving: false,
        error: error instanceof Error ? error.message : 'Unable to read Docker Compose file.',
      } : undefined);
    }
  }, []);

  const saveComposeSettings = useCallback(async () => {
    if (!composeState || composeState.loading || composeState.saving) {
      return;
    }

    if (!composeState.content.trim()) {
      setComposeState((current) => current ? { ...current, error: 'Docker Compose content cannot be empty.', message: undefined } : undefined);
      return;
    }

    setComposeState((current) => current ? { ...current, saving: true, error: undefined, message: undefined } : undefined);

    try {
      const response = await saveContainerCompose(composeState.serverId, composeState.containerId, composeState.content);
      setComposeState((current) => current ? {
        ...current,
        saving: false,
        originalContent: current.content,
        composeFile: response.composeFile ?? current.composeFile,
        workingDir: response.workingDir ?? current.workingDir,
        project: response.project ?? current.project,
        service: response.service ?? current.service,
        message: response.output ? 'Compose file saved and applied.' : 'Compose file saved.',
      } : undefined);

      const entry = entries.find((candidate) => candidate.server.id === composeState.serverId && candidate.container.id === composeState.containerId);
      if (entry) {
        onComposeApplied(entry);
      }
    } catch (error) {
      setComposeState((current) => current ? {
        ...current,
        saving: false,
        error: error instanceof Error ? error.message : 'Unable to update Docker Compose file.',
      } : undefined);
    }
  }, [composeState, entries, onComposeApplied]);

  function editApp(entry: ContainerEntry) {
    setOpenMenuId('');
    setEditingApp(entry);
  }

  const handleContainerAppVisibility = useCallback((entry: ContainerEntry, hidden: boolean) => {
    const key = containerAppVisibilityKey(entry);
    onPreferencesChange((current) => ({
      ...current,
      hiddenByContainer: hidden ? { ...current.hiddenByContainer, [key]: true } : removeRecordKey(current.hiddenByContainer, key),
    }));
    setMessage(`${entry.container.name} ${hidden ? 'hidden from' : 'shown in'} app view.`);
  }, [onPreferencesChange, setMessage]);

  useEffect(() => {
    if (!openMenuId) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (!(target instanceof Element)) {
        return;
      }

      if (target.closest('.container-app-menu, .container-app-menu-button')) {
        return;
      }

      setOpenMenuId('');
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenuId('');
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  const handleDragStart = useCallback((event: React.DragEvent<HTMLElement>, key: string) => {
    setDraggedKey(key);
    suppressClickRef.current = true;
    lastDragTargetRef.current = '';
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
    dragPreviewRef.current = createDragPreview(event);
  }, []);

  const handleDragOver = useCallback((event: React.DragEvent<HTMLElement>, key: string) => {
    const sourceKey = draggedKey || event.dataTransfer.getData('text/plain');

    if (!sourceKey || sourceKey === key) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    dragPreviewRef.current?.move(event);
    setDragOverKey(key);

    if (lastDragTargetRef.current === key) {
      return;
    }

    lastDragTargetRef.current = key;
    const currentOrder = orderedAppEntries.map(containerAppOrderKey);
    const sourceIndex = currentOrder.indexOf(sourceKey);
    const targetIndex = currentOrder.indexOf(key);

    if (sourceIndex === -1 || targetIndex === -1) {
      return;
    }

    const nextOrder = [...currentOrder];
    const [movedKey] = nextOrder.splice(sourceIndex, 1);
    nextOrder.splice(targetIndex, 0, movedKey);
    onOrderChange(nextOrder);
  }, [draggedKey, onOrderChange, orderedAppEntries]);

  const handleDrop = useCallback((event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDraggedKey('');
    setDragOverKey('');
    lastDragTargetRef.current = '';
  }, []);

  const handleDrag = useCallback((event: React.DragEvent<HTMLElement>) => {
    dragPreviewRef.current?.move(event);
  }, []);

  const handleDragEnd = useCallback((event: React.DragEvent<HTMLElement>) => {
    dragPreviewRef.current?.finish(event.currentTarget);
    dragPreviewRef.current = undefined;
    setDraggedKey('');
    setDragOverKey('');
    lastDragTargetRef.current = '';
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  }, []);

  const notices = Object.entries(updateNotices)
    .filter(([, notice]) => !notice.dismissed && (showServer || orderContextKey === containerOrderContextKey(notice.serverId)))
    .map(([key, notice]) => (
      <ContainerNotice key={notice.id} message={notice.message} serverName={showServer ? notice.serverName : undefined} onDismiss={() => dismissUpdate(key, notice.id)} />
    ));

  return (
    <>
      {message && <ContainerNotice key={message} message={message} onDismiss={() => setMessage('')} />}
      {notices}
      {(orderedAppEntries.length > 0 || filter || updatesOnly) && (
        <div className="container-filters">
          <input className="search-input" type="search" value={filter} onChange={event => setFilter(event.target.value)}
            placeholder="Name, host or status" aria-label="Filter apps and containers" />
          <label className="check-control"><input type="checkbox" checked={updatesOnly}
            onChange={event => setUpdatesOnly(event.target.checked)} /> Updates</label>
        </div>
      )}
      {!entries.length && !externalEntries?.length ? (
        <div className="empty-state panel-empty">{emptyMessage}</div>
      ) : !orderedAppEntries.some(matches) ? (
        <div className="empty-state panel-empty">No apps or containers match this filter.</div>
      ) : viewMode === 'apps' ? (
          visibleAppEntries.length ? (
            <div
              className={`container-app-grid ${showServer ? 'all-container-app-grid' : ''}`}
              onPointerDown={(event) => startGlassDrag(event, visibleAppEntries.map(containerAppOrderKey), onOrderChange, orderedAppEntries.map(containerAppOrderKey))}
            >
              {visibleAppEntries.map((entry, index) => {
                const external = 'app' in entry;
                const settings = external ? undefined : getContainerAppSettings(preferences, entry.server.id, entry.container);
                const name = external ? entry.app.title : settings?.displayName ?? entry.container.name;
                const label = !external && name !== entry.container.name ? `${name} (${entry.container.name})` : name;
                const key = containerEntryKey(entry);
                const orderKey = containerAppOrderKey(entry);
                const overrideKey = external ? key : containerOverrideKey(entry.server.id, entry.container.name);
                const icon = external ? entry.app.iconUrl : containerIconUrl(settings?.iconUrl);
                const url = external ? entry.app.url : containerUrl(entry.server, entry.container, settings?.url);
                const pendingAction = external ? undefined : (updateNotices[overrideKey]?.phase ?? pendingActions[overrideKey]);
                const logsPending = pendingLogsId === key;
                const actionDisabled = Boolean(pendingAction);
                const menuOpen = openMenuId === key;
                const hasComposeSettings = !external && Boolean(entry.container.composeConfigFiles?.length);
                const canReviewUpdate = hasComposeSettings && entry.container.state === 'running';

                return (
                  <article
                    className={`container-app-card ${showServer ? 'with-server' : ''} ${menuOpen ? 'menu-open' : ''} ${draggedKey === orderKey ? 'dragging' : ''} ${dragOverKey === orderKey ? 'drag-over' : ''}`}
                    key={key}
                    data-glass-item={'app/' + key}
                    draggable
                    onDragStart={(event) => handleDragStart(event, orderKey)}
                    onDrag={handleDrag}
                    onDragOver={(event) => handleDragOver(event, orderKey)}
                    onDrop={handleDrop}
                    onDragEnd={handleDragEnd}
                    style={{
                      '--container-accent': containerAccent(name),
                      '--card-delay': `${Math.min(index, 10) * 24}ms`,
                      viewTransitionName: draggedKey === orderKey ? 'none' : viewTransitionName('container-app', key),
                    } as React.CSSProperties}
                  >
                    <button
                      type="button"
                      className={url ? 'container-app-launch' : 'container-app-launch disabled'}
                      title={url ? `Open ${label}` : `${label} has no launch URL`}
                      onClick={() => {
                        if (suppressClickRef.current) {
                          return;
                        }

                        if (url) {
                          window.open(url, '_blank', 'noopener,noreferrer');
                        }
                      }}
                    >
                      <span className="container-app-icon-wrap">
                        <span className={`container-app-icon ${external ? 'external' : entry.container.state}`}>
                          <AppIcon name={name} url={icon} />
                        </span>
                      </span>
                      <strong title={label}>{name}</strong>
                      <ContainerUpdateProgress action={pendingAction} name={name} />
                      {!showServer && !external && <small>{entry.container.image}</small>}
                    </button>
                    <span className="container-app-badges">
                      {external ? (
                        <span role="img" aria-label="External app" title="External app" className="server-icon-badge container-app-server-badge"><Link2 size={15} /></span>
                      ) : showServer && <ServerIconBadge server={entry.server} size={15} className="container-app-server-badge" />}
                      {!external && entry.container.imageUpdateAvailable && (
                        <button
                          type="button"
                          className="container-app-update"
                          title={`New image available for ${name}${canReviewUpdate ? ' · Review update' : ''}`}
                          aria-label={`New image available for ${name}${canReviewUpdate ? '. Review update' : ''}`}
                          disabled={actionDisabled || !canReviewUpdate}
                          onClick={() => void handleImageUpdate(entry)}
                        >
                          <ArrowUpFromLine size={15} strokeWidth={2.15} aria-hidden="true" />
                        </button>
                      )}
                      {!external && <span
                        className={`container-app-status-dot ${entry.container.state === 'running' ? 'online' : 'offline'}`}
                        title={`${name} is ${entry.container.state}`}
                        aria-hidden="true"
                      />}
                    </span>
                    <button
                      type="button"
                      className="container-app-menu-button"
                      title={`Manage ${name}`}
                      aria-expanded={menuOpen}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOpenMenuId(menuOpen ? '' : key);
                      }}
                    >
                      <MoreHorizontal size={18} />
                    </button>
                    {menuOpen && (
                      <div className="container-app-menu">
                        <button type="button" disabled={!url} onClick={() => url && window.open(url, '_blank', 'noopener,noreferrer')}>
                          <ExternalLink size={14} /> Open
                        </button>
                        {external ? (
                          <>
                            <button type="button" onClick={() => { setOpenMenuId(''); onEditExternal?.(entry); }}><Edit3 size={14} /> Edit</button>
                            <button type="button" className="danger-menu-item" onClick={() => { setOpenMenuId(''); onRemoveExternal?.(entry); }}><Trash2 size={14} /> Remove</button>
                          </>
                        ) : (
                          <>
                            <button type="button" onClick={() => editApp(entry)}>
                              <Edit3 size={14} /> Edit App
                            </button>
                            <button type="button" disabled={!hasComposeSettings} onClick={() => void handleComposeSettings(entry)}>
                              <Settings size={14} /> Compose
                            </button>
                            <button type="button" disabled={logsPending} onClick={() => void handleContainerLogs(entry)}>
                              {logsPending ? <RefreshCw size={14} className="spin-icon" /> : <FileText size={14} />} Logs
                            </button>
                            <span className="container-app-menu-divider" />
                            <button type="button" disabled={actionDisabled || !canControlContainer(entry.container, 'start')} onClick={() => void handleContainerAction(entry, 'start')}>
                              {pendingAction === 'start' ? <RefreshCw size={14} className="spin-icon" /> : <Play size={14} />} Start
                            </button>
                            <button type="button" disabled={actionDisabled || !canControlContainer(entry.container, 'restart')} onClick={() => void handleContainerAction(entry, 'restart')}>
                              <RefreshCw size={14} className={pendingAction === 'restart' ? 'spin-icon' : undefined} /> Restart
                            </button>
                            <button type="button" disabled={actionDisabled || !canReviewUpdate} onClick={() => void handleImageUpdate(entry)}>
                              <Download size={14} /> Update
                            </button>
                            <button type="button" className="danger-menu-item" disabled={actionDisabled || !canControlContainer(entry.container, 'stop')} onClick={() => void handleContainerAction(entry, 'stop')}>
                              {pendingAction === 'stop' ? <RefreshCw size={14} className="spin-icon" /> : <Square size={14} />} Stop
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {!external && <span className={`container-app-status ${entry.container.state}`}>{entry.container.state}</span>}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="empty-state panel-empty">No visible apps. Check List for hidden containers.</div>
          )
        ) : (
          <div className="container-table">
          <div className={`container-row header ${showServer ? 'with-server' : ''}`}>
            {showServer && <span>Server</span>}<span>Name</span><span>{externalEntries?.length ? 'Image / URL' : 'Image'}</span><span>Status</span><span>Actions</span>
          </div>
          {entries.filter(matches).map((entry) => {
            const { server, container } = entry;
            const key = containerEntryKey(entry);
            const settings = getContainerAppSettings(preferences, server.id, container);
            const name = settings.displayName ?? container.name;
            const url = containerUrl(server, container, settings.url);
            const actionKey = containerOverrideKey(server.id, container.name);
            const pendingAction = updateNotices[actionKey]?.phase ?? pendingActions[actionKey];
            const logsPending = pendingLogsId === key;
            const actionDisabled = Boolean(pendingAction);
            const hasComposeSettings = Boolean(container.composeConfigFiles?.length);
            const hiddenFromApps = Boolean(hiddenAppContainers[containerAppVisibilityKey(entry)]);

            return (
              <div className={`container-row ${showServer ? 'with-server' : ''}`} key={key} data-glass-item={'app/' + key}>
                {showServer && <span className="container-server-cell" title={serverSubtitle(server)}>{server.alias}</span>}
                <span className="container-name-cell">
                  {!compact && <button
                    type="button"
                    className={`container-action url container-url-edit ${settings.displayName || settings.url || settings.iconUrl ? 'configured' : ''}`}
                    title={`Edit App · ${name}`}
                    aria-label={`Edit App · ${name}`}
                    onClick={() => editApp(entry)}
                  >
                    <Edit3 size={14} />
                  </button>}
                  {url ? (
                    <button
                      type="button"
                      className="container-name-link"
                      title={`${container.name} · ${url}`}
                      onClick={() => openContainerUrl(server, container, settings.url)}
                    >
                      {name}
                    </button>
                  ) : (
                    <span className="container-name" title={`${container.name} (${container.id})`}>{name}</span>
                  )}
                  <ContainerUpdateProgress action={pendingAction} name={name} />
                </span>
                <span title={container.image}>{container.image}</span>
                <strong className={`container-status ${container.state}`}>{container.status}{compact && container.imageUpdateAvailable && ' · Update available'}</strong>
                <div className="container-actions">
                  {compact && <button type="button" className="command" disabled={logsPending} onClick={() => void handleContainerLogs(entry)}>
                    {logsPending ? 'Loading…' : 'Logs'}
                  </button>}
                  <RowActions compact={compact} title={`Manage ${name} on ${server.alias}`}>
                    {compact && <small>{container.image}</small>}
                    {compact && <button className="command" onClick={() => editApp(entry)}><Edit3 size={14} /> Edit App</button>}
                    <button
                      type="button"
                      className={`container-action app-visibility ${hiddenFromApps ? 'hidden' : ''}`}
                      title={hiddenFromApps ? `Show ${container.name} in app view` : `Hide ${container.name} from app view`}
                      aria-pressed={hiddenFromApps}
                      onClick={() => handleContainerAppVisibility(entry, !hiddenFromApps)}
                    >
                      {hiddenFromApps ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button
                      type="button"
                      className="container-action app-visibility"
                      title={hasComposeSettings ? `Edit Compose settings for ${container.name}` : `${container.name} has no discoverable Compose file`}
                      disabled={!hasComposeSettings}
                      onClick={() => void handleComposeSettings(entry)}
                    >
                      <Settings size={14} />
                    </button>
                    {!compact && <button
                      type="button"
                      className={`container-action app-visibility ${logsPending ? 'pending' : ''}`}
                      title={`Show logs for ${container.name}`}
                      disabled={logsPending}
                      onClick={() => void handleContainerLogs(entry)}
                    >
                      {logsPending ? <RefreshCw size={14} className="spin-icon" /> : <FileText size={14} />}
                    </button>}
                    <button
                      type="button"
                      className={`container-action start ${pendingAction === 'start' ? 'pending' : ''}`}
                      title={`Start ${container.name}`}
                      disabled={actionDisabled || !canControlContainer(container, 'start')}
                      onClick={() => void handleContainerAction(entry, 'start')}
                    >
                      {pendingAction === 'start' ? <RefreshCw size={14} className="spin-icon" /> : <Play size={14} />}
                    </button>
                    <button
                      type="button"
                      className={`container-action stop ${pendingAction === 'stop' ? 'pending' : ''}`}
                      title={`Stop ${container.name}`}
                      disabled={actionDisabled || !canControlContainer(container, 'stop')}
                      onClick={() => void handleContainerAction(entry, 'stop')}
                    >
                      {pendingAction === 'stop' ? <RefreshCw size={14} className="spin-icon" /> : <Square size={14} />}
                    </button>
                    <button
                      type="button"
                      className={`container-action app-visibility${container.imageUpdateAvailable ? ' update-available' : ''}`}
                      title={container.imageUpdateAvailable ? `New image available for ${container.name}` : `Update ${container.name}`}
                      disabled={actionDisabled || !hasComposeSettings || container.state !== 'running'}
                      onClick={() => void handleImageUpdate(entry)}
                    >
                      {(pendingAction === 'checking-image' || pendingAction === 'recreating')
                        ? <RefreshCw size={14} className="spin-icon" />
                        : container.imageUpdateAvailable ? <ArrowUpFromLine size={14} /> : <Download size={14} />}
                    </button>
                    <button
                      type="button"
                      className={`container-action restart ${pendingAction === 'restart' ? 'pending' : ''}`}
                      title={`Restart ${container.name}`}
                      disabled={actionDisabled || !canControlContainer(container, 'restart')}
                      onClick={() => void handleContainerAction(entry, 'restart')}
                    >
                      <RefreshCw size={14} className={pendingAction === 'restart' ? 'spin-icon' : undefined} />
                    </button>
                  </RowActions>
                </div>
              </div>
            );
          })}
          {externalEntries?.filter(matches).map((entry) => (
            <div className="container-row with-server" key={entry.id} data-glass-item={'app/' + containerEntryKey(entry)}>
              <span className="container-server-cell external-app-source" title="External app"><Link2 size={14} /> External</span>
              <span className="container-name-cell"><a className="container-name-link" href={entry.app.url} target="_blank" rel="noopener noreferrer">{entry.app.title}</a></span>
              <span title={entry.app.url}>{entry.app.url}</span>
              <span aria-label="No container status">—</span>
              <div className="container-actions">
                <RowActions compact={compact} title={`Manage ${entry.app.title}`}>
                <button type="button" className="container-action" title={`Edit ${entry.app.title}`} onClick={() => onEditExternal?.(entry)}><Edit3 size={14} /></button>
                <button type="button" className="container-action" title={`Remove ${entry.app.title}`} onClick={() => onRemoveExternal?.(entry)}><Trash2 size={14} /></button>
                </RowActions>
              </div>
            </div>
          ))}
          </div>
        )}
      {editingApp && (
        <ContainerAppEditor
          server={editingApp.server}
          container={editingApp.container}
          settings={getContainerAppSettings(preferences, editingApp.server.id, editingApp.container)}
          onClose={() => setEditingApp(undefined)}
          onSave={(settings) => {
            onPreferencesChange((current) => setContainerAppSettings(current, editingApp.server.id, editingApp.container, settings));
            setEditingApp(undefined);
          }}
        />
      )}
      {logsState && (
        <LogViewer state={logsState} onClose={closeLogs} pending={Boolean(pendingLogsId)}
          entry={entries.find(entry => entry.server.id === logsState.serverId && entry.container.id === logsState.containerId)}
          onRefresh={handleContainerLogs} />
      )}
      {composeState && (
        <Dialog className="compose-modal" title={`${composeState.containerName} on ${composeState.serverAlias}`} onClose={closeCompose}>
            <div className="compose-modal-heading">
              <div>
                {composeDirty && <strong>Unsaved changes · </strong>}
                <span>{composeState.composeFile ?? `${composeState.serverAlias} Docker Compose`}</span>
              </div>
              <div className="compose-modal-actions">
                <button
                  type="button"
                  className="command compact-command"
                  disabled={composeState.loading || composeState.saving}
                  onClick={() => {
                    const entry = entries.find((candidate) => candidate.server.id === composeState.serverId && candidate.container.id === composeState.containerId);
                    if (entry && canDiscardCompose()) {
                      void handleComposeSettings(entry);
                    }
                  }}
                >
                  <RefreshCw size={14} /> Reload
                </button>
                <button
                  type="button"
                  className="command compact-command"
                  disabled={composeState.loading || composeState.saving || composeState.content === composeState.originalContent}
                  onClick={() => void saveComposeSettings()}
                >
                  {composeState.saving ? <RefreshCw size={14} className="spin-icon" /> : <Save size={14} />} Save & Apply
                </button>
              </div>
            </div>
            <div className="compose-meta">
              {composeState.project && <span><strong>Project</strong>{composeState.project}</span>}
              {composeState.service && <span><strong>Service</strong>{composeState.service}</span>}
              {composeState.workingDir && <span><strong>Working dir</strong>{composeState.workingDir}</span>}
            </div>
            {composeState.error && <p className="compose-message error">{composeState.error}</p>}
            {composeState.message && <p className="compose-message">{composeState.message}</p>}
            {composeState.loading ? (
              <div className="compose-loading"><RefreshCw size={16} className="spin-icon" /> Loading compose file...</div>
            ) : (
              <div className="compose-fields" inert={composeState.saving}>
                <ComposeSettingsEditor
                content={composeState.content}
                serviceName={composeState.service}
                onChange={(content) => setComposeState((current) => current ? { ...current, content, error: undefined, message: undefined } : undefined)}
                />
              </div>
            )}
        </Dialog>
      )}
    </>
  );
}

function RowActions({ title, compact, children }: { title: string; compact: boolean; children: React.ReactNode }) {
  return compact ? <ActionMenu title={title}>{children}</ActionMenu> : children;
}

function LogViewer({ state, entry, pending, onClose, onRefresh }: {
  state: ContainerLogsState;
  entry?: ContainerEntry;
  pending: boolean;
  onClose: () => void;
  onRefresh: (entry: ContainerEntry) => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState('');
  const lines = state.logs.split('\n').filter(line => line.toLowerCase().includes(search.toLowerCase()));
  const text = lines.join('\n');
  const output = useRef<HTMLPreElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('Copied');
    } catch {
      if (output.current) window.getSelection()?.selectAllChildren(output.current);
      setFeedback('Text selected. Use Copy on your device.');
    }
  }
  return (
    <Dialog title={state.containerName + ' logs'} className="container-logs-panel" onClose={onClose}>
      <div className="container-logs-actions">
        <input type="search" className="search-input" aria-label="Filter log lines" placeholder="Filter last 200 lines"
          value={search} onChange={event => { setSearch(event.target.value); setFeedback(''); }} />
        <button className="command" disabled={pending || !entry} onClick={() => { if (entry) void onRefresh(entry); }}>
          <RefreshCw size={14} /> Refresh
        </button>
        <button className="command" disabled={!text} onClick={() => void copy()}>Copy</button>
      </div>
      <small role="status">{feedback}</small>
      <pre ref={output}>{text || 'No matching lines.'}</pre>
    </Dialog>
  );
}

function AppIcon({ name, url }: { name: string; url?: string }) {
  const [failedUrl, setFailedUrl] = useState('');
  if (url && url !== failedUrl) {
    return <img src={url} alt="" loading="lazy" draggable={false} onError={() => setFailedUrl(url)} />;
  }
  return <span>{containerInitials(name)}</span>;
}

function containerInitials(name: string): string {
  const words = name
    .replace(/[-_.]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (words.length > 1) {
    return words.slice(0, 2).map((word) => word[0]).join('').toUpperCase();
  }

  return (words[0] ?? name).slice(0, 2).toUpperCase();
}

function containerAccent(name: string): string {
  const palette = ['#8ab4ff', '#5eead4', '#86efac', '#fbbf24', '#fda4af', '#c4b5fd', '#67e8f9', '#f0abfc'];
  let hash = 0;

  for (const char of name) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }

  return palette[hash % palette.length];
}

function containerEntryKey(entry: AppEntry): string {
  if ('app' in entry) return 'external:' + entry.id;
  return entry.server.id + ':' + entry.container.id;
}

function containerAppOrderKey(entry: AppEntry): string {
  if ('app' in entry) return containerEntryKey(entry);
  return composeAppKey(entry.server.id, entry.container) ?? entry.server.id + ':name:' + entry.container.name;
}

function containerAppVisibilityKey(entry: ContainerEntry): string {
  return containerOverrideKey(entry.server.id, entry.container.name);
}

function containerOrderContextKey(serverId: string): string {
  return 'server:' + serverId;
}

function orderContainerEntries(entries: AppEntry[], order: string[]): AppEntry[] {
  if (!order.length) {
    return entries;
  }

  const entriesByStableKey = new Map(entries.map((entry) => [containerAppOrderKey(entry), entry]));
  const entriesByLegacyKey = new Map(entries.map((entry) => [containerEntryKey(entry), entry]));
  const orderedKeys = new Set<string>();
  const orderedEntries: AppEntry[] = [];

  for (const key of order) {
    const entry = entriesByStableKey.get(key) ?? entriesByLegacyKey.get(key);
    const stableKey = entry ? containerAppOrderKey(entry) : '';

    if (entry && !orderedKeys.has(stableKey)) {
      orderedEntries.push(entry);
      orderedKeys.add(stableKey);
    }
  }

  const unorderedEntries = entries.filter((entry) => !orderedKeys.has(containerAppOrderKey(entry)));

  return [...orderedEntries, ...unorderedEntries];
}

function viewTransitionName(prefix: string, value: string): string {
  return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}
