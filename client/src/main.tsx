import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  ArrowLeft,
  BellRing,
  Container,
  Edit3,
  ExternalLink,
  Folder,
  HardDrive,
  Image,
  Monitor,
  Network,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Server,
  TerminalSquare,
  Thermometer,
  Trash2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import './styles.css';
import './themes/vitreus.css';
import './dashboard.css';
import './components/FleetList.css';
import { ShowMetricTrends } from './components/MetricTile';
import { navigateGlass } from './themes/glassNavigation';
import { VitreusBar } from './themes/VitreusBar';
import { emptyForm, METRICS_SESSION_KEY, SERVER_VIEW_SESSION_KEY } from './constants';
import type { ActiveView, AppPreferences, AppTheme, AppVersionInfo, AppWallpaperInfo, ContainerPreferences, ManagedServer, RefreshRate, ServerFormState, ServerProfile, SystemMetrics, TemperatureReading } from './types';
import { buildPayload, controlContainer, fetchAppVersion, fetchAppWallpaper, killProcess, saveAppWallpaper } from './lib/api';
import { serverSubtitle, isActiveView, mergeMetricsSnapshot, normalizeServerOrder, orderServers, parseMetricsStreamMessage, viewTransitionName, viewUsesMetrics } from './lib/appState';
import { removeRecordKey } from './lib/records';
import { reconcileWarnings, resumeContainerUpdates } from './lib/containerSession';
import { readSessionRecord, writeSessionRecord } from './lib/storage';
import {
  APP_THEME_LABELS,
  APP_THEMES_ORDER,
  buildPreferencesPatch,
  defaultAppPreferences,
  fetchPreferences,
  normalizeAppPreferences,
  savePreferencesPatch,
  updateContainerPreferences,
} from './lib/preferences';
import { runLayoutTransition } from './lib/viewTransition';
import { buildWebSocketUrl } from './lib/websocket';
import { ReleaseInstaller } from './components/ReleaseInstaller';
import { loadedDashboard, useDashboardBuild } from './lib/dashboardBuild';
import { registerServiceWorker } from './lib/pwa';
import { AllContainersPanel, ContainersPanel } from './components/ContainersPanel';
import { MoreHorizontal } from 'lucide-react';
import { FilesPanel } from './components/FilesPanel';
import { BatteryPill } from './components/BatteryIndicator';
import {
  CompactMetric,
  DiskRatePair,
  fetchTemperatureSnapshot,
  findTemperatureReading,
  FleetOverview,
  formatTemperature,
  NethogsDialog,
  NetworkRatePair,
  temperatureReadingKey,
  TemperatureDialog,
} from './components/FleetOverview';
import { Overview } from './components/Overview';
import { RefreshRateSelect } from './components/RefreshRateSelect';
import { ServerForm } from './components/ServerForm';
import { ServerIconBadge } from './components/ServerIcon';
import { ServicesPanel } from './components/ServicesPanel';
import { TerminalSessions } from './components/TerminalPanel';
import { VncPanel } from './components/VncPanel';

const DISMISSED_UPDATE_VERSION_KEY = 'homedashboard.dismissedUpdateVersion';
const METRICS_RECONNECT_BASE_MS = 2_000;
const METRICS_RECONNECT_MAX_MS = 60_000;
const METRICS_RECONNECT_POLICY_CLOSE_MS = 30_000;
const METRICS_RECONNECT_JITTER_MS = 1_000;

registerServiceWorker();

function connectionKey(server: ManagedServer) {
  return JSON.stringify([server.id, server.host, server.port, server.username]);
}

function App() {
  const [servers, setServers] = useState<ServerProfile[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [metricsByServer, setMetricsByServer] = useState<Record<string, SystemMetrics>>(() => readSessionRecord<SystemMetrics>(METRICS_SESSION_KEY));
  const [refreshingMetricsByServer, setRefreshingMetricsByServer] = useState<Record<string, boolean>>({});
  const [serverViewByServer, setServerViewByServer] = useState<Record<string, ActiveView>>(() => readSessionServerViews());
  const [form, setForm] = useState<ServerFormState>(emptyForm);
  const [editing, setEditing] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>('overview');
  const [preferences, setPreferences] = useState<AppPreferences>(() => defaultAppPreferences());
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [appVersion, setAppVersion] = useState<AppVersionInfo | undefined>();
  const { check: checkDashboardBuild, changed: changedBuild, ready: readyBuild, dismiss: dismissBuild, showDismissed } = useDashboardBuild();
  const [checkingForUpdates, setCheckingForUpdates] = useState(false);
  const [appWallpaper, setAppWallpaper] = useState<AppWallpaperInfo>({ exists: false });
  const [wallpaperUploading, setWallpaperUploading] = useState(false);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState(() => readDismissedUpdateVersion());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const [profileMessage, setProfileMessage] = useState('');
  const dirtyFileServers = useRef(new Set<string>());
  const trackFileDraft = useCallback((id: string, dirty: boolean) => {
    if (dirty) dirtyFileServers.current.add(id);
    else dirtyFileServers.current.delete(id);
  }, []);
  const preferenceWrites = useRef(Promise.resolve());
  const lastSavedPreferencesRef = useRef('');
  const preferencesLoadSucceededRef = useRef(false);
  const preferencesRef = useRef(preferences);
  const metricsSocketRef = useRef<WebSocket | null>(null);

  const orderedServers = useMemo(() => orderServers(servers, preferences.serverOrder), [preferences.serverOrder, servers]);
  const managedServers = useMemo(() => orderedServers.filter(server => !server.monitorOnly), [orderedServers]);
  const selectedServer = useMemo(() => orderedServers.find((server) => server.id === selectedId), [orderedServers, selectedId]);
  const managedServer = selectedServer?.monitorOnly ? undefined : selectedServer;
  const selectedMetrics = selectedId ? metricsByServer[selectedId] : undefined;
  const vitreus = preferences.theme === 'vitreus';
  const fleetView = !selectedServer && (activeView === 'overview' || activeView === 'containers');
  const fleetWallpaperActive = !vitreus && fleetView && Boolean(appWallpaper.url);
  const mainPanelClassName = fleetWallpaperActive ? 'main-panel wallpaper-board has-wallpaper' : 'main-panel';
  const mainPanelStyle = fleetWallpaperActive ? ({ backgroundImage: `url("${appWallpaper.url}")` } as React.CSSProperties) : undefined;
  const allContainerCount = useMemo(() => {
    return orderedServers.reduce((total, server) => total + (metricsByServer[server.id]?.containers.length ?? 0), 0);
  }, [metricsByServer, orderedServers]);
  const fleetOnlineState = useMemo((): 'online' | 'offline' | 'warning' | 'unknown' => {
    if (!orderedServers.length) {
      return 'unknown';
    }

    const serverStates = orderedServers.map((server) => metricsByServer[server.id]?.online);

    if (serverStates.every((online) => online === false)) {
      return 'offline';
    }

    if (serverStates.some((online) => online === false)) {
      return 'warning';
    }

    if (serverStates.some((online) => online === true)) {
      return 'online';
    }

    return 'unknown';
  }, [metricsByServer, orderedServers]);

  const loadServers = useCallback(async () => {
    const response = await fetch('/api/servers');
    if (!response.ok) throw new Error('Unable to load servers.');
    const data = (await response.json()) as ServerProfile[];
    setServers(data);
    setPreferences((current) => ({
      ...current,
      serverOrder: normalizeServerOrder(data, current.serverOrder),
    }));
    setSelectedId((current) => (data.some((server) => server.id === current) ? current : ''));
  }, []);

  const loadMetrics = useCallback(async (serverId: string) => {
    setRefreshingMetricsByServer((current) => ({ ...current, [serverId]: true }));

    try {
      const response = await fetch(`/api/servers/${serverId}/metrics?refresh=true`);
      const body = (await response.json()) as SystemMetrics & { message?: string };

      if (!response.ok) {
        throw new Error(body.message ?? 'Unable to load metrics.');
      }

      setMetricsByServer((current) => ({ ...current, [serverId]: mergeMetricsSnapshot(current[serverId], body) }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load metrics.');
    } finally {
      setRefreshingMetricsByServer((current) => removeRecordKey(current, serverId));
    }
  }, []);

  const loadMetricsForServers = useCallback(async (serverIds: string[]) => {
    const uniqueServerIds = serverIds.filter((serverId, index) => Boolean(serverId) && serverIds.indexOf(serverId) === index);

    if (!uniqueServerIds.length) {
      return;
    }

    await Promise.all(uniqueServerIds.map((serverId) => loadMetrics(serverId)));
  }, [loadMetrics]);

  const updatePreferences = useCallback((update: (current: AppPreferences) => AppPreferences) => {
    setPreferences((current) => normalizeAppPreferences(update(current)));
  }, []);

  const updateContainerPreferencesState = useCallback((update: (current: ContainerPreferences) => ContainerPreferences) => {
    updatePreferences((current) => updateContainerPreferences(current, update));
  }, [updatePreferences]);

  const setPreferenceField = useCallback(function <Key extends keyof AppPreferences>(key: Key, value: AppPreferences[Key]) {
    updatePreferences((current) => ({ ...current, [key]: value }));
  }, [updatePreferences]);

  const handlePreferredTemperatureChange = useCallback((value: Record<string, string>) => {
    setPreferenceField('defaultTemperatureReadingByServer', value);
  }, [setPreferenceField]);

  const saveSnapshot = useCallback(async (snapshot: AppPreferences, options: { keepalive?: boolean } = {}) => {
    const previousSerialized = lastSavedPreferencesRef.current;

    if (!previousSerialized) {
      return;
    }

    let previous: AppPreferences;

    try {
      previous = normalizeAppPreferences(JSON.parse(previousSerialized) as unknown);
    } catch {
      previous = defaultAppPreferences();
    }

    const patch = buildPreferencesPatch(previous, snapshot);

    if (Object.keys(patch).length === 0) {
      setSaveError('');
      lastSavedPreferencesRef.current = JSON.stringify(snapshot);
      return;
    }

    try {
      await savePreferencesPatch(patch, { keepalive: options.keepalive === true });
      setSaveError('');
      lastSavedPreferencesRef.current = JSON.stringify(snapshot);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Unable to save preferences.');
    }
  }, []);

  // Diff each queued snapshot against the last acknowledged write.
  const flushPreferencesSnapshot = useCallback((snapshot: AppPreferences, options?: { keepalive?: boolean }) => {
    preferenceWrites.current = preferenceWrites.current.then(() => saveSnapshot(snapshot, options));
    return preferenceWrites.current;
  }, [saveSnapshot]);

  useEffect(() => {
    resumeContainerUpdates();
    const timer = window.setInterval(resumeContainerUpdates, 15_000);
    window.addEventListener('online', resumeContainerUpdates);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', resumeContainerUpdates);
    };
  }, []);

  const checkForUpdates = useCallback(async (refresh = true) => {
    setCheckingForUpdates(true);
    void checkDashboardBuild();

    try {
      setAppVersion(await fetchAppVersion({ refresh }));
    } catch (error) {
      setAppVersion(undefined);
      setMessage(error instanceof Error ? error.message : 'Unable to check for updates.');
    } finally {
      setCheckingForUpdates(false);
    }
  }, [checkDashboardBuild]);

  const onReleaseInstalled = useCallback(() => { void checkForUpdates(false); }, [checkForUpdates]);

  useEffect(() => {
    void checkForUpdates(false);
  }, [checkForUpdates]);

  useEffect(() => {
    let cancelled = false;

    void fetchAppWallpaper()
      .then((wallpaper) => {
        if (!cancelled) {
          setAppWallpaper(wallpaper);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAppWallpaper({ exists: false });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const uploadWallpaper = useCallback(async (file: File) => {
    if (!file.type.startsWith('image/')) {
      window.alert('Choose an image file.');
      return;
    }

    setWallpaperUploading(true);

    try {
      const dataUrl = await readFileAsDataUrl(file);
      const wallpaper = await saveAppWallpaper(dataUrl);
      setAppWallpaper(wallpaper);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to upload wallpaper.');
    } finally {
      setWallpaperUploading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    void fetchPreferences()
      .then((serverPreferences) => {
        if (cancelled) {
          return;
        }

        lastSavedPreferencesRef.current = JSON.stringify(serverPreferences);
        preferencesLoadSucceededRef.current = true;
        setPreferences(serverPreferences);
        setPreferencesLoaded(true);
      })
      .catch((error) => {
        if (!cancelled) {
          setPreferencesLoaded(true);
          setMessage(error instanceof Error ? error.message : 'Unable to load preferences.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void loadServers().catch((error) => setMessage(error.message));
  }, [loadServers]);

  useEffect(() => {
    reconcileWarnings(metricsByServer);
    writeSessionRecord(METRICS_SESSION_KEY, metricsByServer);
  }, [metricsByServer]);

  useEffect(() => {
    writeSessionRecord(SERVER_VIEW_SESSION_KEY, serverViewByServer);
  }, [serverViewByServer]);

  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
  }, [preferences.theme]);

  useEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);

  useEffect(() => {
    if (!preferencesLoaded || !preferencesLoadSucceededRef.current) {
      return;
    }

    const snapshot = preferences;
    const timeout = window.setTimeout(() => {
      void flushPreferencesSnapshot(snapshot);
    }, 500);

    return () => window.clearTimeout(timeout);
  }, [flushPreferencesSnapshot, preferences, preferencesLoaded]);

  useEffect(() => {
    const handlePageHide = () => {
      if (!preferencesLoadSucceededRef.current) {
        return;
      }

      const snapshot = preferencesRef.current;

      void flushPreferencesSnapshot(snapshot, { keepalive: true });
    };

    window.addEventListener('pagehide', handlePageHide);

    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [flushPreferencesSnapshot]);

  const activeMetricServerIds = useMemo(() => {
    if (selectedId) {
      return viewUsesMetrics(activeView) ? [selectedId] : [];
    }

    if (viewUsesMetrics(activeView)) {
      return orderedServers.map((server) => server.id);
    }

    return [];
  }, [activeView, orderedServers, selectedId]);
  const metricsStreamRefreshRate = selectedId ? preferences.serverRefreshRate : preferences.fleetRefreshRate;

  useEffect(() => {
    const serverIds = activeMetricServerIds;

    if (!serverIds.length) {
      metricsSocketRef.current?.close();
      metricsSocketRef.current = null;
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | undefined;
    let reconnectAttempt = 0;
    let activeSocket: WebSocket | null = null;

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
    };

    const canConnect = () => !document.hidden && window.navigator.onLine !== false;

    const closeActiveSocket = () => {
      const socket = activeSocket;
      activeSocket = null;

      if (metricsSocketRef.current === socket) {
        metricsSocketRef.current = null;
      }

      if (socket && socket.readyState < WebSocket.CLOSING) {
        socket.close(1000, 'Metrics stream paused.');
      }
    };

    const scheduleReconnect = (code?: number) => {
      if (cancelled || !canConnect()) {
        return;
      }

      clearReconnectTimer();
      const backoffMs = code === 1008
        ? METRICS_RECONNECT_POLICY_CLOSE_MS
        : Math.min(METRICS_RECONNECT_MAX_MS, METRICS_RECONNECT_BASE_MS * 2 ** reconnectAttempt);
      const jitterMs = Math.floor(Math.random() * METRICS_RECONNECT_JITTER_MS);
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(connect, backoffMs + jitterMs);
    };

    const connect = () => {
      if (cancelled || !canConnect() || activeSocket) {
        return;
      }

      clearReconnectTimer();

      void buildWebSocketUrl('/api/metrics/stream')
        .then((url) => {
          if (cancelled || !canConnect() || activeSocket) {
            return;
          }

          const socket = new WebSocket(url);
          activeSocket = socket;
          metricsSocketRef.current = socket;

          socket.addEventListener('open', () => {
            reconnectAttempt = 0;
            socket.send(JSON.stringify({ type: 'subscribe', serverIds, intervalMs: metricsStreamRefreshRate }));
          });

          socket.addEventListener('message', (event) => {
            const message = parseMetricsStreamMessage(event.data);

            if (message?.type === 'metrics:update') {
              setMetricsByServer((current) => ({ ...current, [message.serverId]: mergeMetricsSnapshot(current[message.serverId], message.metrics) }));
              return;
            }

            const errorMessage = parseMetricsStreamError(event.data);

            if (errorMessage) {
              setMessage(errorMessage);
            }
          });

          socket.addEventListener('close', (event) => {
            if (activeSocket === socket) {
              activeSocket = null;
            }

            if (metricsSocketRef.current === socket) {
              metricsSocketRef.current = null;
            }

            if (!cancelled) {
              scheduleReconnect(event.code);
            }
          });

          socket.addEventListener('error', () => {
            socket.close();
          });
        })
        .catch(() => {
          scheduleReconnect();
        });
    };

    const pauseOrResume = () => {
      if (!canConnect()) {
        clearReconnectTimer();
        closeActiveSocket();
        return;
      }

      reconnectAttempt = 0;
      void loadMetricsForServers(serverIds);
      connect();
    };

    document.addEventListener('visibilitychange', pauseOrResume);
    window.addEventListener('online', pauseOrResume);
    window.addEventListener('offline', pauseOrResume);
    connect();

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', pauseOrResume);
      window.removeEventListener('online', pauseOrResume);
      window.removeEventListener('offline', pauseOrResume);
      clearReconnectTimer();
      closeActiveSocket();
    };
  }, [activeMetricServerIds, loadMetricsForServers, metricsStreamRefreshRate]);

  useEffect(() => {
    if (profileOpen && window.matchMedia('(max-width: 1120px)').matches) {
      document.querySelector('.profile-panel')?.scrollIntoView({ block: 'start' });
    }
  }, [profileOpen]);

  const startCreate = () => {
    setEditing(false);
    setSelectedId('');
    setForm(emptyForm);
    setProfileOpen(true);
    setProfileMessage('');
  };

  const loadIntoForm = (server: ServerProfile) => {
    setProfileMessage('');
    setSelectedId(server.id);
    if (server.monitorOnly) {
      setEditing(false);
      setProfileOpen(false);
      setForm(emptyForm);
      return;
    }
    setEditing(true);
    setForm({
      alias: server.alias,
      host: server.host,
      port: String(server.port),
      username: server.username,
      authMethod: server.authMethod,
      password: '',
      privateKeyName: server.privateKeyName ?? '',
      privateKey: '',
      serverIcon: server.serverIcon ?? '',
      serverIconColor: server.serverIconColor ?? '',
    });
  };

  const startEdit = () => {
    if (selectedServer) {
      if (profileOpen && editing) {
        setProfileOpen(false);
        return;
      }

      loadIntoForm(selectedServer);
      setProfileOpen(true);
    }
  };

  const showFleet = () => navigateGlass(() => {
    setSelectedId('');
    setEditing(false);
    setForm(emptyForm);
    setProfileOpen(false);
    setActiveView('overview');
  }, 'server');

  const showAllContainers = () => navigateGlass(() => {
    setSelectedId('');
    setEditing(false);
    setForm(emptyForm);
    setProfileOpen(false);
    setActiveView('containers');
  }, 'server');

  const selectServer = (server: ServerProfile) => navigateGlass(() => {
    loadIntoForm(server);
    setActiveView(server.monitorOnly ? 'overview' : serverViewByServer[server.id] ?? 'overview');
  }, 'server');

  const selectServerView = (view: ActiveView) => navigateGlass(() => {
    setActiveView(view);
    if (selectedId) {
      setServerViewByServer((current) => ({ ...current, [selectedId]: view }));
    }
  }, 'tab');

  const reorderServers = useCallback((nextOrder: string[]) => {
    runLayoutTransition(() => setPreferenceField('serverOrder', normalizeServerOrder(servers, nextOrder)));
  }, [servers, setPreferenceField]);

  const saveServer = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProfileMessage('');

    try {
      const payload = buildPayload(form);
      if (editing && managedServer && dirtyFileServers.current.has(managedServer.id) &&
          (payload.host !== managedServer.host || Number(payload.port) !== managedServer.port || payload.username !== managedServer.username)) {
        setProfileMessage('Save or close the unsaved file in Files before changing the connection.');
        return;
      }
      const url = editing && selectedServer ? `/api/servers/${selectedServer.id}` : '/api/servers';
      const response = await fetch(url, {
        method: editing ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => undefined);

      if (!response.ok) {
        throw new Error(body?.message ?? 'Unable to save server.');
      }

      const saved = body as ServerProfile;
      await loadServers();
      setSelectedId(saved.id);
      setEditing(true);
      setForm((current) => ({ ...current, password: '', privateKey: '' }));
      setProfileMessage('Server saved.');
    } catch (error) {
      setProfileMessage(error instanceof Error ? error.message : 'Unable to save server.');
    } finally {
      setBusy(false);
    }
  };

  const deleteServer = async () => {
    if (!selectedServer) {
      return;
    }

    const warning = dirtyFileServers.current.has(selectedServer.id) ? ' Unsaved file changes will be lost.' : '';
    const typed = window.prompt(
      `This removes the saved profile for ${serverSubtitle(selectedServer)} from HomeDashboard.${warning}\n\n` +
      `Type "${selectedServer.alias}" to delete this profile.`,
    );
    if (typed === null) return;
    if (!typed || typed !== selectedServer.alias) {
      window.alert('Deletion cancelled. Server name did not match.');
      return;
    }

    setBusy(true);
    setMessage('');

    try {
      const response = await fetch(`/api/servers/${selectedServer.id}`, { method: 'DELETE' });

      if (!response.ok) {
        throw new Error('Unable to delete server.');
      }

      setMetricsByServer((current) => removeRecordKey(current, selectedServer.id));
      setServerViewByServer((current) => removeRecordKey(current, selectedServer.id));
      const deletedServerPrefix = selectedServer.id + ':';
      const deletedOrderContext = 'server:' + selectedServer.id;
      const stripContainerKeys = <Value,>(record: Record<string, Value>): Record<string, Value> => (
        Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith(deletedServerPrefix)))
      );
      updatePreferences((current) => ({
        ...current,
        userMountsOnlyByServer: removeRecordKey(current.userMountsOnlyByServer, selectedServer.id),
        defaultDiskMountByServer: removeRecordKey(current.defaultDiskMountByServer, selectedServer.id),
        overviewSectionsByServer: removeRecordKey(current.overviewSectionsByServer, selectedServer.id),
        defaultTemperatureReadingByServer: removeRecordKey(current.defaultTemperatureReadingByServer, selectedServer.id),
        containers: {
          ...current.containers,
          nameOverrides: stripContainerKeys(current.containers.nameOverrides),
          urlOverrides: stripContainerKeys(current.containers.urlOverrides),
          iconOverrides: stripContainerKeys(current.containers.iconOverrides),
          hiddenByContainer: stripContainerKeys(current.containers.hiddenByContainer),
          appOrderByContext: removeRecordKey(current.containers.appOrderByContext, deletedOrderContext),
        },
      }));
      await loadServers();
      startCreate();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to delete server.');
    } finally {
      setBusy(false);
    }
  };

  const wallpaperControl = fleetView && (
    <WallpaperUploadControl uploading={wallpaperUploading} onUpload={(file) => void uploadWallpaper(file)} />
  );

  return (
    <main className={preferences.sidebarCollapsed ? 'app-shell sidebar-collapsed' : 'app-shell'}>
      {vitreus && (
        <VitreusBar
          wallpaper={appWallpaper}
          servers={orderedServers}
          metrics={metricsByServer}
          updateReady={Boolean(readyBuild || (appVersion?.update.available && dismissedUpdateVersion !== appVersion.update.latestVersion))}
          monitoring={viewUsesMetrics(activeView)}
          selected={selectedServer}
          containersActive={!selectedServer && activeView === 'containers'}
          collapsed={preferences.sidebarCollapsed}
          onToggle={() => setPreferenceField('sidebarCollapsed', !preferences.sidebarCollapsed)}
          onSelect={selectServer}
          onFleet={showFleet}
          onContainers={showAllContainers}
        >
          {wallpaperControl}
        </VitreusBar>
      )}
      <button
        type="button"
        className="sidebar-restore-tab"
        title="Show sidebar"
        aria-label="Show sidebar"
        aria-hidden={!preferences.sidebarCollapsed}
        tabIndex={preferences.sidebarCollapsed ? 0 : -1}
        onClick={() => setPreferenceField('sidebarCollapsed', false)}
      >
        <PanelLeftOpen size={17} />
      </button>
      <aside className="sidebar" inert={vitreus && preferences.sidebarCollapsed}>
        <button type="button" className="sidebar-collapse-tab" title="Hide sidebar" aria-label="Hide sidebar" onClick={() => setPreferenceField('sidebarCollapsed', true)}>
          <PanelLeftClose size={16} />
        </button>
        <div className="brand">
          <div className="brand-identity">
            <span className="brand-mark"><Server size={22} /></span>
            <div>
              <strong>HomeDashboard</strong>
              <span>Infrastructure Control</span>
            </div>
          </div>
        </div>
        <label className="theme-picker" title="Theme">
          <Palette size={16} />
          <select value={preferences.theme} onChange={(event) => setPreferenceField('theme', event.target.value as AppTheme)} aria-label="Theme">
            {APP_THEMES_ORDER.map((appTheme) => (
              <option key={appTheme} value={appTheme}>{APP_THEME_LABELS[appTheme]}</option>
            ))}
          </select>
        </label>
        <button className="command full" onClick={startCreate}>
          <Plus size={16} /> New Server
        </button>
        <button className={!selectedId && activeView === 'overview' ? 'fleet-row active' : 'fleet-row'} onClick={showFleet}>
          <span className={`server-dot ${fleetOnlineState}`} />
          <span>
            <strong>All Servers</strong>
            <small>Fleet overview</small>
          </span>
          <span className="server-auth">{orderedServers.length}</span>
        </button>
        <button className={!selectedId && activeView === 'containers' ? 'fleet-row active' : 'fleet-row'} onClick={showAllContainers}>
          <span className={`server-dot ${fleetOnlineState}`} />
          <span>
            <strong>All Containers</strong>
            <small>Container fleet</small>
          </span>
          <span className="server-auth">{allContainerCount}</span>
        </button>
        <div className="server-list-header">
          <span>Servers</span>
          <strong>{orderedServers.length}</strong>
        </div>
        <nav className="server-list">
          {orderedServers.map((server) => {
            const serverMetrics = metricsByServer[server.id];
            const serverOnlineState = serverMetrics?.online === true ? 'online' : serverMetrics?.online === false ? 'offline' : 'unknown';

            return (
              <button
                key={server.id}
                className={server.id === selectedId ? 'server-row active' : 'server-row'}
                style={{ viewTransitionName: viewTransitionName('sidebar-server', server.id) } as React.CSSProperties}
                onClick={() => selectServer(server)}
              >
                <span className={`server-dot ${serverOnlineState}`} />
                <ServerIconBadge server={server} className="sidebar-server-icon" />
                <span className="server-info">
                  <strong>{server.alias}</strong>
                  <small>{serverSubtitle(server)}</small>
                </span>
                <span className="server-row-badges">
                  <BatteryPill battery={serverMetrics?.battery} className="sidebar-battery-pill" />
                  {!server.monitorOnly && <span className="server-auth">{server.authMethod === 'privateKey' ? 'key' : 'pwd'}</span>}
                </span>
              </button>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          {readyBuild && (
            <section className="update-notice" aria-live="polite" aria-label="Dashboard ready to reload">
              <div className="update-notice-heading">
                <span className="update-notice-icon"><RefreshCw size={15} /></span>
                <div><strong>{readyBuild.version && readyBuild.version !== loadedDashboard?.version ? `Version ${readyBuild.version} is ready` : 'Updated dashboard is ready'}</strong></div>
                <button type="button" className="update-dismiss" title="Dismiss reload notice" aria-label="Dismiss reload notice" onClick={dismissBuild}><X size={14} /></button>
              </div>
              <button type="button" className="update-action" onClick={() => window.location.reload()}><RefreshCw size={15} /> Reload dashboard</button>
            </section>
          )}
          <UpdateNotice
            versionInfo={appVersion}
            dismissedVersion={dismissedUpdateVersion}
            onDismiss={(version) => {
              writeDismissedUpdateVersion(version);
              setDismissedUpdateVersion(version);
            }}
          />
          <ReleaseInstaller image={dismissedUpdateVersion === appVersion?.update.latestVersion ? undefined : appVersion?.update.image} onInstalled={onReleaseInstalled} />
          <AppVersionFooter revision={changedBuild ? undefined : appVersion?.revision} checking={checkingForUpdates} onCheckUpdates={() => { showDismissed(); void checkForUpdates(); }} />
        </div>
      </aside>

      {(message || saveError) && (
        <div className="dashboard-notices" aria-label="Dashboard notices">
          {saveError && <div role="alert">
            <span>Preferences could not be saved. {saveError}</span>
            <button className="command" onClick={() => void flushPreferencesSnapshot(preferencesRef.current)}>Retry save</button>
          </div>}
          {message && <div role="alert">
            <span>{message}</span>
            <button className="icon-command" aria-label="Dismiss notification" onClick={() => setMessage('')}><X size={16} /></button>
          </div>}
        </div>
      )}
      <section data-glass-item={selectedServer ? 'server/' + selectedServer.id : undefined} className={selectedServer ? 'workspace' : 'workspace fleet-workspace'}>
        {selectedServer && (
        <SelectedServerHeader
          key={selectedServer.id}
          server={selectedServer}
          metrics={selectedMetrics}
          refreshRate={preferences.serverRefreshRate}
          showMetricControls={viewUsesMetrics(activeView)}
          onRefreshRateChange={(value) => setPreferenceField('serverRefreshRate', value)}
          preferredTemperatureByServer={preferences.defaultTemperatureReadingByServer}
          onPreferredTemperatureChange={handlePreferredTemperatureChange}
          onRefreshMetrics={() => void loadMetrics(selectedServer.id)}
          metricsRefreshing={Boolean(refreshingMetricsByServer[selectedServer.id])}
          onBack={showFleet}
          onEdit={startEdit}
          onDelete={() => void deleteServer()}
          busy={busy}
        />
        )}

        <div className={profileOpen ? 'content-grid with-profile' : 'content-grid'}>
          <section className={mainPanelClassName} style={mainPanelStyle}>
            {managedServer && (
            <div className="tabs">
              <button className={activeView === 'overview' ? 'active' : ''} onClick={() => selectServerView('overview')}>
                <Activity size={16} /> Overview
              </button>
              <button className={activeView === 'files' ? 'active' : ''} onClick={() => selectServerView('files')} disabled={!selectedServer}>
                <Folder size={16} /> Files
              </button>
              <button className={activeView === 'terminal' ? 'active' : ''} onClick={() => selectServerView('terminal')} disabled={!selectedServer}>
                <TerminalSquare size={16} /> Terminal
              </button>
              <button className={activeView === 'vnc' ? 'active' : ''} onClick={() => selectServerView('vnc')} disabled={!selectedServer}>
                <Monitor size={16} /> VNC
              </button>
              <button className={activeView === 'services' ? 'active' : ''} onClick={() => selectServerView('services')} disabled={!selectedServer}>
                <Wrench size={16} /> Services
              </button>
              <button className={activeView === 'containers' ? 'active' : ''} onClick={() => selectServerView('containers')} disabled={!selectedServer}>
                <Container size={16} /> Containers
              </button>
            </div>
            )}

            <div className={activeView === 'overview' ? 'view-pane' : 'view-pane hidden'}>
              <ShowMetricTrends value={vitreus}>
                {selectedServer ? (
                  <Overview key={selectedServer.id}
                    server={selectedServer}
                    metrics={selectedMetrics}
                    onKillProcess={async (pid) => {
                      if (!selectedServer) {
                        return;
                      }

                      await killProcess(selectedServer.id, pid);
                      await loadMetrics(selectedServer.id);
                    }}
                    userMountsOnlyByServer={preferences.userMountsOnlyByServer}
                    defaultDiskMountByServer={preferences.defaultDiskMountByServer}
                    sectionPreferencesByServer={preferences.overviewSectionsByServer}
                    onUserMountsOnlyByServerChange={(value) => setPreferenceField('userMountsOnlyByServer', value)}
                    onDefaultDiskMountByServerChange={(value) => setPreferenceField('defaultDiskMountByServer', value)}
                    onSectionPreferencesByServerChange={(value) => setPreferenceField('overviewSectionsByServer', value)}
                  />
                ) : (
                  <FleetOverview
                    servers={orderedServers}
                    cachedMetrics={metricsByServer}
                    refreshRate={preferences.fleetRefreshRate}
                    metricMode={preferences.fleetMetricMode}
                    preferredTemperatureByServer={preferences.defaultTemperatureReadingByServer}
                    defaultDiskMountByServer={preferences.defaultDiskMountByServer}
                    onRefreshRateChange={(value) => setPreferenceField('fleetRefreshRate', value)}
                    onMetricModeChange={(value) => navigateGlass(() => setPreferenceField('fleetMetricMode', value), 'layout')}
                    onPreferredTemperatureChange={handlePreferredTemperatureChange}
                    onSelect={selectServer}
                    onRefreshMetrics={loadMetricsForServers}
                    onReorder={reorderServers}
                  />
                )}
              </ShowMetricTrends>
            </div>
            <div className={activeView === 'files' ? 'view-pane' : 'view-pane hidden'}>
              {managedServers.map(server => (
                <FilesPanel key={connectionKey(server)} server={server} onDirtyChange={trackFileDraft} visible={activeView === 'files' && server.id === selectedId} />
              ))}
            </div>
            <TerminalSessions servers={managedServers} activeServerId={managedServer?.id ?? ''} visible={activeView === 'terminal'} />
            <div className={activeView === 'vnc' ? 'view-pane' : 'view-pane hidden'}>
              <VncPanel key={selectedServer?.id} server={managedServer} visible={activeView === 'vnc'} />
            </div>
            <div className={activeView === 'services' ? 'view-pane' : 'view-pane hidden'}>
              {managedServers.map(server => (
                <ServicesPanel key={connectionKey(server)} server={server} visible={activeView === 'services' && server.id === selectedId} />
              ))}
            </div>
            <div className={activeView === 'containers' ? 'view-pane' : 'view-pane hidden'}>
              {activeView === 'containers' && (managedServer ? (
                <ContainersPanel
                  key={managedServer.id}
                  server={managedServer}
                  metrics={selectedMetrics}
                  onRefreshMetrics={() => selectedServer && void loadMetrics(selectedServer.id)}
                  onControlContainer={async (containerId, action) => {
                    if (!selectedServer) {
                      return;
                    }

                    await controlContainer(selectedServer.id, containerId, action);
                    await loadMetrics(selectedServer.id);
                  }}
                  preferences={preferences.containers}
                  onPreferencesChange={updateContainerPreferencesState}
                />
              ) : (
                <AllContainersPanel
                  servers={managedServers}
                  cachedMetrics={metricsByServer}
                  onRefreshMetrics={loadMetricsForServers}
                  onBack={showFleet}
                  onControlContainer={async (server, containerId, action) => {
                    await controlContainer(server.id, containerId, action);
                    await loadMetrics(server.id);
                  }}
                  preferences={preferences.containers}
                  onPreferencesChange={updateContainerPreferencesState}
                />
              ))}
            </div>
          </section>

          {profileOpen && (
            <section className="profile-panel">
              <div className="panel-heading">
                <h2>{editing ? 'Server Profile' : 'New Server'}</h2>
                <button className="icon-command" type="button" onClick={() => setProfileOpen(false)} title="Close profile">
                  <XCircle size={16} />
                </button>
              </div>
              <ServerForm form={form} setForm={setForm} busy={busy} editing={editing} onSubmit={saveServer} />
              {profileMessage && <p className="message" role="status">{profileMessage}</p>}
            </section>
          )}
        </div>
        {!vitreus && wallpaperControl}
      </section>
    </main>
  );
}

function WallpaperUploadControl({ uploading, onUpload }: { uploading: boolean; onUpload: (file: File) => void }) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        className="wallpaper-upload-input"
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';

          if (file) {
            onUpload(file);
          }
        }}
      />
      <button
        type="button"
        className="wallpaper-upload-fab"
        title="Upload wallpaper"
        aria-label="Upload wallpaper"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? <RefreshCw size={20} className="spin-icon" /> : <Image size={21} />}
      </button>
    </>
  );
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Unable to read image file.'));
      }
    });
    reader.addEventListener('error', () => reject(new Error('Unable to read image file.')));
    reader.readAsDataURL(file);
  });
}

function UpdateNotice({
  versionInfo,
  dismissedVersion,
  onDismiss,
}: {
  versionInfo?: AppVersionInfo;
  dismissedVersion: string;
  onDismiss: (version: string) => void;
}) {
  const update = versionInfo?.update;
  const latestVersion = update?.latestVersion ?? '';
  const currentVersion = versionInfo?.currentVersion ?? '';

  if (!update?.available || !latestVersion || dismissedVersion === latestVersion) {
    return null;
  }

  const openUpdate = () => {
    if (update.releaseUrl && update.releaseUrl !== '#') {
      window.open(update.releaseUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <section className="update-notice" aria-live="polite" aria-label="Update available">
      <div className="update-notice-heading">
        <span className="update-notice-icon"><BellRing size={15} /></span>
        <div>
          <strong>Release available</strong>
          <span>{currentVersion} to {latestVersion}</span>
        </div>
        <button type="button" className="update-dismiss" title="Dismiss update" aria-label="Dismiss update" onClick={() => onDismiss(latestVersion)}>
          <X size={14} />
        </button>
      </div>
      <button type="button" className="update-action" onClick={openUpdate}>
        <ExternalLink size={15} /> Release notes
      </button>
    </section>
  );
}

function AppVersionFooter({
  revision,
  checking,
  onCheckUpdates,
}: {
  revision?: string;
  checking: boolean;
  onCheckUpdates: () => void;
}) {
  return (
    <div className="app-version">
      <span>Version</span>
      <strong>{loadedDashboard?.version ?? '…'}</strong>
      <button
        type="button"
        className="app-version-check"
        title="Check for updates"
        aria-label="Check for updates"
        onClick={onCheckUpdates}
        disabled={checking}
      >
        <RefreshCw size={12} className={checking ? 'spin-icon' : undefined} />
      </button>
      {revision && <code>{revision.slice(0, 7)}</code>}
    </div>
  );
}

function readDismissedUpdateVersion(): string {
  if (typeof window === 'undefined') {
    return '';
  }

  try {
    return window.localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeDismissedUpdateVersion(version: string): void {
  try {
    window.localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, version);
  } catch {
    // Update dismissal is best-effort; the notice can still be dismissed in memory.
  }
}

function parseMetricsStreamError(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<{ type: string; message: unknown }>;

    if (parsed.type === 'metrics:error' && typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {parseVncPopoutServerId() ? <VncPopoutApp serverId={parseVncPopoutServerId()!} /> : <App />}
  </React.StrictMode>,
);

function readSessionServerViews(): Record<string, ActiveView> {
  return Object.fromEntries(
    Object.entries(readSessionRecord<unknown>(SERVER_VIEW_SESSION_KEY))
      .filter((entry): entry is [string, ActiveView] => Boolean(entry[0].trim()) && isActiveView(entry[1])),
  );
}

function VncPopoutApp({ serverId }: { serverId: string }) {
  const [server, setServer] = useState<ServerProfile | undefined>();
  const params = new URLSearchParams(window.location.search);
  const initialHost = params.get('host') ?? undefined;
  const initialPort = params.get('port') ?? undefined;
  const initialMagnified = params.get('follow') !== 'fit';
  const initialViewOnly = params.get('input') !== 'on';

  useEffect(() => {
    let cancelled = false;

    void fetchPreferences()
      .then((preferences) => {
        if (!cancelled) {
          document.documentElement.dataset.theme = preferences.theme;
        }
      })
      .catch(() => {
        if (!cancelled) {
          document.documentElement.dataset.theme = defaultAppPreferences().theme;
        }
      });

    void fetch('/api/servers')
      .then(async (response) => {
        const body = (await response.json()) as ServerProfile[];

        if (!response.ok) {
          throw new Error('Unable to load servers.');
        }

        const selectedServer = body.find((candidate) => !candidate.monitorOnly && candidate.id === serverId);

        if (!selectedServer) {
          throw new Error('Server was not found.');
        }

        if (!cancelled) {
          document.title = `${selectedServer.alias} VNC`;
          setServer(selectedServer);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setServer(undefined);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [serverId]);

  return (
    <main className="vnc-popout-shell">
      {server ? (
        <VncPanel
          server={server}
          visible
          popout
          initialHost={initialHost}
          initialPort={initialPort}
          initialService={params.get('service') || undefined}
          initialMagnified={initialMagnified}
          initialViewOnly={initialViewOnly}
        />
      ) : null}
    </main>
  );
}

function parseVncPopoutServerId(): string | undefined {
  const match = /^\/vnc-popout\/([^/?#]+)\/?$/.exec(window.location.pathname);
  return match ? decodeURIComponent(match[1]) : undefined;
}

function SelectedServerHeader({
  server,
  metrics,
  refreshRate,
  showMetricControls,
  preferredTemperatureByServer,
  onRefreshRateChange,
  onPreferredTemperatureChange,
  onRefreshMetrics,
  metricsRefreshing,
  onBack,
  onEdit,
  onDelete,
  busy,
}: {
  server: ServerProfile;
  metrics?: SystemMetrics;
  refreshRate: RefreshRate;
  showMetricControls: boolean;
  preferredTemperatureByServer: Record<string, string>;
  onRefreshRateChange: (value: RefreshRate) => void;
  onPreferredTemperatureChange: (value: Record<string, string>) => void;
  onRefreshMetrics: () => void;
  metricsRefreshing: boolean;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [temperatureOverride, setTemperatureOverride] = useState<TemperatureReading | undefined>();
  const [temperatureDialogOpen, setTemperatureDialogOpen] = useState(false);
  const [nethogsDialogOpen, setNethogsDialogOpen] = useState(false);
  const selectedTemperatureKey = preferredTemperatureByServer[server.id];
  const displayedTemperature = (server.monitorOnly
    ? findTemperatureReading(metrics?.sensorReadings ?? [], selectedTemperatureKey)
    : temperatureOverride) ?? metrics?.temperature;
  const onlineState = metrics?.online === true ? 'online' : metrics?.online === false ? 'offline' : 'unknown';
  const metricRefreshLabel = onlineState === 'offline' ? 'Retry' : 'Metrics';
  const metricRefreshTitle = onlineState === 'offline' ? 'Retry metrics using a fresh SSH connection' : 'Refresh metrics';

  useEffect(() => {
    if (server.monitorOnly || !selectedTemperatureKey) {
      setTemperatureOverride(undefined);
      return;
    }

    let cancelled = false;

    void fetchTemperatureSnapshot(server.id)
      .then((snapshot) => {
        if (!cancelled) {
          setTemperatureOverride(findTemperatureReading(snapshot.readings, selectedTemperatureKey));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTemperatureOverride(undefined);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTemperatureKey, server.id, server.monitorOnly]);

  useEffect(() => {
    if (!temperatureDialogOpen && !nethogsDialogOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTemperatureDialogOpen(false);
        setNethogsDialogOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [nethogsDialogOpen, temperatureDialogOpen]);

  const selectTemperatureReading = useCallback((targetServer: ServerProfile, reading: TemperatureReading) => {
    const key = temperatureReadingKey(reading);

    onPreferredTemperatureChange({ ...preferredTemperatureByServer, [targetServer.id]: key });
    setTemperatureOverride(reading);
  }, [onPreferredTemperatureChange, preferredTemperatureByServer]);

  return (
    <>
      <header className={`topbar server-topbar ${onlineState}`} data-expanded={detailsOpen}>
        <div className="server-topbar-primary">
          <button type="button" className="icon-command header-back-command" title="Back to fleet overview" aria-label="Back to fleet overview" onClick={onBack}>
            <ArrowLeft size={16} />
          </button>
          <span className="server-identity-visual">
            <ServerIconBadge server={server} className="hero-server-icon" size={22} />
            <span className={`status-orb ${onlineState}`} />
          </span>
          <div className="server-topbar-title">
            <small>{server.monitorOnly ? 'Device monitor' : 'Active server'}</small>
            <h1>{server.alias}</h1>
            <p>{serverSubtitle(server)}</p>
          </div>
        </div>
        <button className="command server-details-toggle" aria-expanded={detailsOpen} aria-label="Server details and actions"
          onClick={() => setDetailsOpen(!detailsOpen)}><MoreHorizontal size={18} /></button>
        <div className="server-topbar-metrics" aria-label="Active server quick metrics">
          <div className="server-topbar-metric-row">
            <CompactMetric
              icon={<Thermometer size={15} />}
              iconClassName="temp"
              value={formatTemperature(displayedTemperature?.celsius)}
              actionIcon={<ExternalLink size={11} />}
              title={displayedTemperature?.label ? `Show temperature sensors. Current: ${displayedTemperature.label}` : 'Show temperature sensors'}
              onClick={() => setTemperatureDialogOpen(true)}
            />
            <BatteryPill battery={metrics?.battery} className="server-topbar-battery-pill" />
          </div>
          <CompactMetric
            icon={<HardDrive size={15} />}
            iconClassName="disk"
            value={<DiskRatePair readBytesPerSecond={metrics?.diskIo?.readBytesPerSecond} writeBytesPerSecond={metrics?.diskIo?.writeBytesPerSecond} />}
            title="Disk I/O"
          />
          <CompactMetric
            icon={<Network size={15} />}
            iconClassName="network"
            value={<NetworkRatePair receiveBytesPerSecond={metrics?.network?.receiveBytesPerSecond} transmitBytesPerSecond={metrics?.network?.transmitBytesPerSecond} />}
            actionIcon={server.monitorOnly ? undefined : <ExternalLink size={11} />}
            title={server.monitorOnly ? 'Network traffic' : 'Show nethogs network processes'}
            onClick={server.monitorOnly ? undefined : () => setNethogsDialogOpen(true)}
          />
        </div>
        <div className="server-topbar-controls">
          {showMetricControls && (
            <div className="refresh-controls">
              <button
                className={`command refresh-command ${onlineState === 'offline' ? 'offline-retry-command' : ''}`}
                onClick={onRefreshMetrics}
                disabled={metricsRefreshing}
                title={metricRefreshTitle}
              >
                <RefreshCw size={16} aria-hidden="true" className={metricsRefreshing ? 'spin-icon' : undefined} /> {metricRefreshLabel}
              </button>
              <RefreshRateSelect value={refreshRate} onChange={onRefreshRateChange} />
            </div>
          )}
          {!server.monitorOnly && <div className="actions server-topbar-actions">
            <button className="command" onClick={onEdit}>
              <Edit3 size={16} /> Edit
            </button>
            <button className="danger" onClick={onDelete} disabled={busy}>
              <Trash2 size={16} /> Delete profile
            </button>
          </div>}
        </div>
      </header>
      {temperatureDialogOpen && (
        <TemperatureDialog
          state={{ server }}
          selectedKey={selectedTemperatureKey}
          onSelectReading={selectTemperatureReading}
          onClose={() => setTemperatureDialogOpen(false)}
        />
      )}
      {nethogsDialogOpen && (
        <NethogsDialog
          state={{ server }}
          onClose={() => setNethogsDialogOpen(false)}
        />
      )}
    </>
  );
}
