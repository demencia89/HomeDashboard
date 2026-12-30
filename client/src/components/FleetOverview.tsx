import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronRight, Clock, ExternalLink, Gauge, HardDrive, List, Network, Power, RefreshCw, Thermometer, X, XCircle } from 'lucide-react';
import type { FleetMetricMode, RefreshRate, ServerProfile, SystemMetrics, TemperatureReading, TemperatureSnapshot } from '../types';
import { findDiskByMount } from '../lib/disks';
import { createDragPreview, type DragPreviewHandle } from '../lib/dragPreview';
import { startGlassDrag } from '../themes/glassDrag';
import { serverSubtitle } from '../lib/appState';
import { formatBytes, formatFilesystemSize, formatProcessMemory } from '../lib/format';
import { isValidTerminalDimensions } from '../lib/terminal';
import { buildWebSocketUrl } from '../lib/websocket';
import { RefreshRateSelect } from './RefreshRateSelect';
import { MetricTile } from './MetricTile';
import { ServerIconBadge } from './ServerIcon';
import { BatteryPill } from './BatteryIndicator';

type XTerm = import('@xterm/xterm').Terminal;
type FitAddon = import('@xterm/addon-fit').FitAddon;

export interface NethogsDialogState {
  server: ServerProfile;
}

export interface TemperatureDialogState {
  server: ServerProfile;
}

export function FleetOverview({
  servers,
  cachedMetrics,
  refreshRate,
  metricMode,
  preferredTemperatureByServer,
  defaultDiskMountByServer,
  onRefreshRateChange,
  onMetricModeChange,
  onPreferredTemperatureChange,
  onSelect,
  onRefreshMetrics,
  onReorder,
}: {
  servers: ServerProfile[];
  cachedMetrics: Record<string, SystemMetrics>;
  refreshRate: RefreshRate;
  metricMode: FleetMetricMode;
  preferredTemperatureByServer: Record<string, string>;
  defaultDiskMountByServer: Record<string, string>;
  onRefreshRateChange: (value: RefreshRate) => void;
  onMetricModeChange: (value: FleetMetricMode) => void;
  onPreferredTemperatureChange: (value: Record<string, string>) => void;
  onSelect: (server: ServerProfile) => void;
  onRefreshMetrics: (serverIds: string[]) => Promise<void>;
  onReorder: (serverIds: string[]) => void;
}) {
  const [manualLoading, setManualLoading] = useState(false);
  const [nethogsDialog, setNethogsDialog] = useState<NethogsDialogState | undefined>();
  const [temperatureDialog, setTemperatureDialog] = useState<TemperatureDialogState | undefined>();
  const [draggedServerId, setDraggedServerId] = useState('');
  const [dragOverServerId, setDragOverServerId] = useState('');
  const [temperatureOverrideByServer, setTemperatureOverrideByServer] = useState<Record<string, TemperatureReading>>({});
  const suppressCardClickRef = useRef(false);
  const lastDragTargetRef = useRef('');
  const dragPreviewRef = useRef<DragPreviewHandle | undefined>(undefined);

  const setTemperatureOverride = useCallback((serverId: string, reading: TemperatureReading | undefined) => {
    setTemperatureOverrideByServer((current) => {
      const next = { ...current };

      if (reading) {
        next[serverId] = reading;
      } else {
        delete next[serverId];
      }

      return next;
    });
  }, []);

  const preferredTemperatureByServerRef = useRef(preferredTemperatureByServer);

  useEffect(() => {
    preferredTemperatureByServerRef.current = preferredTemperatureByServer;
  });

  const preferredTemperatureSelectionKey = servers.map((server) => preferredTemperatureByServer[server.id] ?? '').join('|');

  const refreshTemperatureOverrides = useCallback(async () => {
    if (!servers.length) {
      return;
    }

    const selections = preferredTemperatureByServerRef.current;
    await Promise.all(servers.map(async (server) => {
      const selectedTemperatureKey = selections[server.id];

      if (server.monitorOnly || !selectedTemperatureKey) {
        setTemperatureOverride(server.id, undefined);
        return;
      }

      try {
        const snapshot = await fetchTemperatureSnapshot(server.id);
        setTemperatureOverride(server.id, findTemperatureReading(snapshot.readings, selectedTemperatureKey));
      } catch {
        setTemperatureOverride(server.id, undefined);
      }
    }));
  }, [preferredTemperatureSelectionKey, servers, setTemperatureOverride]);

  useEffect(() => {
    void refreshTemperatureOverrides();
  }, [refreshTemperatureOverrides]);

  const refreshFleetMetrics = useCallback(async () => {
    if (!servers.length) {
      return;
    }

    setManualLoading(true);

    try {
      await Promise.all([
        onRefreshMetrics(servers.map((server) => server.id)),
        refreshTemperatureOverrides(),
      ]);
    } finally {
      setManualLoading(false);
    }
  }, [onRefreshMetrics, refreshTemperatureOverrides, servers]);

  const closeNethogsDialog = useCallback(() => {
    setNethogsDialog(undefined);
  }, []);

  const closeTemperatureDialog = useCallback(() => {
    setTemperatureDialog(undefined);
  }, []);

  useEffect(() => {
    if (!nethogsDialog && !temperatureDialog) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeTemperatureDialog();
        closeNethogsDialog();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeNethogsDialog, closeTemperatureDialog, nethogsDialog, temperatureDialog]);

  const openNethogsDialog = useCallback((server: ServerProfile) => {
    setNethogsDialog({ server });
  }, []);

  const openTemperatureDialog = useCallback((server: ServerProfile) => {
    setTemperatureDialog({ server });
  }, []);

  const selectTemperatureReading = useCallback((server: ServerProfile, reading: TemperatureReading) => {
    const key = temperatureReadingKey(reading);

    if (preferredTemperatureByServer[server.id] !== key) {
      onPreferredTemperatureChange({ ...preferredTemperatureByServer, [server.id]: key });
    }

    setTemperatureOverride(server.id, reading);
  }, [onPreferredTemperatureChange, preferredTemperatureByServer, setTemperatureOverride]);

  const handleServerDragStart = useCallback((event: React.DragEvent<HTMLElement>, serverId: string) => {
    setDraggedServerId(serverId);
    suppressCardClickRef.current = true;
    lastDragTargetRef.current = '';
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', serverId);
    dragPreviewRef.current = createDragPreview(event);
  }, []);

  const handleServerDragOver = useCallback((event: React.DragEvent<HTMLElement>, serverId: string) => {
    const sourceId = draggedServerId || event.dataTransfer.getData('text/plain');

    if (!sourceId || sourceId === serverId) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    dragPreviewRef.current?.move(event);
    setDragOverServerId(serverId);

    if (lastDragTargetRef.current === serverId) {
      return;
    }

    lastDragTargetRef.current = serverId;
    const nextOrder = servers.map((server) => server.id);
    const sourceIndex = nextOrder.indexOf(sourceId);
    const targetIndex = nextOrder.indexOf(serverId);

    if (sourceIndex === -1 || targetIndex === -1) {
      return;
    }

    const [movedId] = nextOrder.splice(sourceIndex, 1);
    nextOrder.splice(targetIndex, 0, movedId);
    onReorder(nextOrder);
  }, [draggedServerId, onReorder, servers]);

  const handleServerDrop = useCallback((event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDraggedServerId('');
    setDragOverServerId('');
    lastDragTargetRef.current = '';
  }, []);

  const handleServerDrag = useCallback((event: React.DragEvent<HTMLElement>) => {
    dragPreviewRef.current?.move(event);
  }, []);

  const handleServerDragEnd = useCallback((event: React.DragEvent<HTMLElement>) => {
    dragPreviewRef.current?.finish(event.currentTarget);
    dragPreviewRef.current = undefined;
    setDraggedServerId('');
    setDragOverServerId('');
    lastDragTargetRef.current = '';
    window.setTimeout(() => {
      suppressCardClickRef.current = false;
    }, 0);
  }, []);

  if (!servers.length) {
    return (
      <div className="fleet-overview">
        <div className="empty-state">No servers saved.</div>
      </div>
    );
  }

  return (
    <div className="fleet-overview">
      <div className="fleet-header">
        <div>
          <h2>Server Fleet</h2>
          <span>{servers.length} configured endpoint{servers.length === 1 ? '' : 's'}</span>
        </div>
        <div className="refresh-controls">
          <button className="command refresh-command" onClick={() => void refreshFleetMetrics()} disabled={manualLoading}>
            <RefreshCw size={16} aria-hidden="true" className={manualLoading ? 'spin-icon' : undefined} /> Refresh
          </button>
          <RefreshRateSelect value={refreshRate} onChange={onRefreshRateChange} />
          <div className="segmented compact metric-mode-toggle" role="group" aria-label="Fleet metric display">
            <button type="button" className={metricMode === 'bars' ? 'active' : ''} aria-pressed={metricMode === 'bars'} onClick={() => onMetricModeChange('bars')}><List size={15} aria-hidden /> List</button>
            <button type="button" className={metricMode === 'gauges' ? 'active' : ''} aria-pressed={metricMode === 'gauges'} onClick={() => onMetricModeChange('gauges')}><Gauge size={15} aria-hidden /> Gauges</button>
          </div>
        </div>
      </div>
      <div className={metricMode === 'bars' ? 'fleet-list' : 'fleet-card-view'}>
        {metricMode === 'bars' && (
          <div className="fleet-list-heading" aria-hidden="true">
            <div className="fleet-list-columns">
              <span>Server</span><span>Uptime</span>
              <span>CPU</span><span>Memory</span><span>Disk</span>
              <span>Temp</span><span>Disk I/O</span><span>Network</span>
            </div>
          </div>
        )}
        <div className={metricMode === 'bars' ? 'fleet-list-body' : 'fleet-grid'} onPointerDown={(event) => startGlassDrag(event, servers.map(server => server.id), onReorder)}>
          {servers.map((server, index) => (
            <FleetCard
              key={server.id}
              server={server}
              index={index}
              metrics={cachedMetrics[server.id]}
              onRefreshMetrics={onRefreshMetrics}
              metricMode={metricMode}
              defaultDiskMount={defaultDiskMountByServer[server.id]}
              selectedTemperature={server.monitorOnly
                ? findTemperatureReading(cachedMetrics[server.id]?.sensorReadings ?? [], preferredTemperatureByServer[server.id])
                : temperatureOverrideByServer[server.id]}
              dragging={draggedServerId === server.id}
              dragOver={dragOverServerId === server.id}
              transitionName={viewTransitionName('fleet-server', server.id)}
              onDragStart={(event) => handleServerDragStart(event, server.id)}
              onDrag={handleServerDrag}
              onDragOver={(event) => handleServerDragOver(event, server.id)}
              onDrop={handleServerDrop}
              onDragEnd={handleServerDragEnd}
              onSelect={() => {
                if (!suppressCardClickRef.current) {
                  onSelect(server);
                }
              }}
              onOpenTemperatureInfo={() => void openTemperatureDialog(server)}
              onOpenNetworkInfo={() => void openNethogsDialog(server)}
            />
          ))}
        </div>
      </div>
      {nethogsDialog && (
        <NethogsDialog
          state={nethogsDialog}
          onClose={closeNethogsDialog}
        />
      )}
      {temperatureDialog && (
        <TemperatureDialog
          state={temperatureDialog}
          selectedKey={preferredTemperatureByServer[temperatureDialog.server.id]}
          onSelectReading={selectTemperatureReading}
          onClose={closeTemperatureDialog}
        />
      )}
    </div>
  );
}

function FleetCard({
  server,
  index,
  metrics,
  onRefreshMetrics,
  metricMode,
  defaultDiskMount,
  selectedTemperature,
  dragging,
  dragOver,
  transitionName,
  onDragStart,
  onDrag,
  onDragOver,
  onDrop,
  onDragEnd,
  onSelect,
  onOpenTemperatureInfo,
  onOpenNetworkInfo,
}: {
  server: ServerProfile;
  index: number;
  metrics?: SystemMetrics;
  onRefreshMetrics: (serverIds: string[]) => Promise<void>;
  metricMode: FleetMetricMode;
  defaultDiskMount?: string;
  selectedTemperature?: TemperatureReading;
  dragging: boolean;
  dragOver: boolean;
  transitionName: string;
  onDragStart: (event: React.DragEvent<HTMLElement>) => void;
  onDrag: (event: React.DragEvent<HTMLElement>) => void;
  onDragOver: (event: React.DragEvent<HTMLElement>) => void;
  onDrop: (event: React.DragEvent<HTMLElement>) => void;
  onDragEnd: (event: React.DragEvent<HTMLElement>) => void;
  onSelect: () => void;
  onOpenTemperatureInfo: () => void;
  onOpenNetworkInfo: () => void;
}) {
  const onlineMetrics = metrics?.online === true ? metrics : undefined;
  const memoryPercentage = onlineMetrics && onlineMetrics.memory.total > 0 ? Math.round((onlineMetrics.memory.used / onlineMetrics.memory.total) * 100) : 0;
  const selectedDisk = findDiskByMount(onlineMetrics?.disk ?? [], defaultDiskMount) ?? onlineMetrics?.disk[0];
  const diskPercentage = selectedDisk?.percentage ?? 0;
  const onlineState = metrics?.online === true ? 'online' : metrics?.online === false ? 'offline' : 'unknown';
  const showWake = onlineState === 'offline' && metrics?.canWake === true;
  const [wakeError, setWakeError] = useState('');
  useEffect(() => {
    if (!showWake) setWakeError('');
  }, [showWake]);
  const diskIo = onlineMetrics?.diskIo;
  const network = onlineMetrics?.network;
  const displayedTemperature = onlineMetrics ? selectedTemperature ?? onlineMetrics.temperature : undefined;
  const battery = onlineMetrics?.battery;
  const subtitle = serverSubtitle(server);
  const uptime = showWake ? (
    <WakeButton server={server} onRefreshMetrics={onRefreshMetrics} onError={setWakeError} />
  ) : (
    <span className="fleet-uptime" title="Uptime">
      <Clock size={13} />
      <span>{formatUptime(onlineMetrics?.uptimeSeconds)}</span>
    </span>
  );
  const temperatureTitle = displayedTemperature?.label
    ? 'Show temperature sensors. Current: ' + displayedTemperature.label : 'Show temperature sensors';
  const networkRates = (
    <span className="fleet-list-rates">
      <span><ArrowDown size={13} aria-label="Download" />{formatRate(network?.receiveBytesPerSecond)}</span>
      <span><ArrowUp size={13} aria-label="Upload" />{formatRate(network?.transmitBytesPerSecond)}</span>
    </span>
  );

  return (
    <article
      data-glass-item={'server/' + server.id}
      className={`${metricMode === 'bars' ? 'fleet-list-item' : 'fleet-card'} ${dragging ? 'dragging' : ''} ${dragOver ? 'drag-over' : ''}`}
      role="button"
      tabIndex={0}
      draggable
      aria-label={`Open ${server.alias}`}
      onDragStart={onDragStart}
      onDrag={onDrag}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      style={{ '--card-delay': `${Math.min(index, 10) * 34}ms`, viewTransitionName: dragging ? 'none' : transitionName } as React.CSSProperties}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) {
          return;
        }

        event.preventDefault();
        onSelect();
      }}
    >
      {metricMode === 'bars' ? (
        <div className="fleet-list-columns">
          <div className="fleet-list-identity">
            <span className="fleet-list-icon">
              <ServerIconBadge server={server} className="fleet-server-icon" size={20} />
              <span className={`status-orb ${onlineState}`} title={onlineState} />
            </span>
            <div className="fleet-list-label">
              <strong title={server.alias}>{server.alias}</strong>
              <small title={subtitle}>{subtitle}</small>
            </div>
          </div>
          <div className="fleet-list-uptime">
            {!onlineMetrics && !showWake ? (metrics ? 'Offline' : 'Checking…') : uptime}
            <BatteryPill battery={battery} />
          </div>
          <UsageBar label="CPU" value={onlineMetrics?.cpuUsage} accent="teal" />
          <UsageBar label="Memory" value={onlineMetrics?.memory.total ? memoryPercentage : undefined} accent="blue"
            title={onlineMetrics && formatProcessMemory(onlineMetrics.memory.used) + ' / ' + formatProcessMemory(onlineMetrics.memory.total)} />
          <UsageBar label="Disk" value={selectedDisk?.percentage} accent="amber"
            title={selectedDisk && selectedDisk.mount + ' · ' + formatFilesystemSize(selectedDisk.used) + ' / ' + formatFilesystemSize(selectedDisk.total)} />
          <button type="button" className="fleet-list-temperature" title={temperatureTitle}
            onClick={event => { event.stopPropagation(); onOpenTemperatureInfo(); }}>
            <Thermometer size={16} />{formatTemperature(displayedTemperature?.celsius)}
          </button>
          <span className="fleet-list-rates fleet-list-io" title="Disk read and write">
            <DiskRateLine direction="read" bytesPerSecond={diskIo?.readBytesPerSecond} />
            <DiskRateLine direction="write" bytesPerSecond={diskIo?.writeBytesPerSecond} />
          </span>
          {server.monitorOnly ? networkRates : (
            <button type="button" className="fleet-list-network" title="Show nethogs network processes"
              onClick={event => { event.stopPropagation(); onOpenNetworkInfo(); }}>{networkRates}</button>
          )}
          <ChevronRight className="fleet-list-chevron" size={16} aria-hidden />
        </div>
      ) : (
        <>
          <div className="fleet-card-top">
            <span className={`status-orb ${onlineState}`} />
            <ServerIconBadge server={server} className="fleet-server-icon" />
            <div>
              <strong>{server.alias}</strong>
              <small>{subtitle}</small>
            </div>
            <span className="fleet-card-meta">
              {uptime}
              <BatteryPill battery={battery} className="fleet-battery-pill" />
              {!server.monitorOnly && <span className="server-auth">{server.authMethod === 'privateKey' ? 'key' : 'pwd'}</span>}
            </span>
          </div>
          <div className="fleet-card-gauges">
            <MetricTile sample={metrics} label="CPU" value={onlineMetrics ? `${Math.round(onlineMetrics.cpuUsage)}%` : '--'} progress={onlineMetrics?.cpuUsage ?? 0} accent="teal" />
            <MetricTile sample={metrics} label="MEM" value={onlineMetrics ? `${memoryPercentage}%` : '--'} progress={memoryPercentage} accent="blue" />
            <MetricTile key={selectedDisk?.mount} sample={selectedDisk ? metrics : undefined} label="DSK" value={selectedDisk ? `${diskPercentage}%` : '--'} progress={diskPercentage} accent="amber" />
          </div>
          <div className="fleet-card-details compact">
            <CompactMetric
              icon={<Thermometer size={15} />}
              iconClassName="temp"
              value={formatTemperature(displayedTemperature?.celsius)}
              actionIcon={<ExternalLink size={11} />}
              title={temperatureTitle}
              onClick={onOpenTemperatureInfo}
            />
            <CompactMetric
              icon={<HardDrive size={15} />}
              iconClassName="disk"
              value={[
                <DiskRateLine key="read" direction="read" bytesPerSecond={diskIo?.readBytesPerSecond} />,
                <DiskRateLine key="write" direction="write" bytesPerSecond={diskIo?.writeBytesPerSecond} />,
              ]}
              title="Disk I/O"
            />
            <CompactMetric
              icon={<Network size={15} />}
              iconClassName="network"
              value={[
                <NetworkRateLine key="download" direction="download" bytesPerSecond={network?.receiveBytesPerSecond} />,
                <NetworkRateLine key="upload" direction="upload" bytesPerSecond={network?.transmitBytesPerSecond} />,
              ]}
              actionIcon={server.monitorOnly ? undefined : <ExternalLink size={11} />}
              title={server.monitorOnly ? 'Network traffic' : 'Show nethogs network processes'}
              onClick={server.monitorOnly ? undefined : onOpenNetworkInfo}
            />
          </div>
        </>
      )}
      {metrics?.error && <span className="fleet-error">{metrics.error}</span>}
      {showWake && wakeError && <span role="status" className="fleet-error">{wakeError}</span>}
    </article>
  );
}

function WakeButton({ server, onRefreshMetrics, onError }: {
  server: ServerProfile;
  onRefreshMetrics: (serverIds: string[]) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const label = state === 'sent' ? 'Wake sent' : state === 'sending' ? 'Sending wake request…' : `Power on ${server.alias}`;
  const Icon = state === 'sent' ? CheckCircle2 : state === 'sending' ? RefreshCw : Power;

  useEffect(() => {
    if (state !== 'sent') return;
    const timer = window.setTimeout(() => {
      void onRefreshMetrics([server.id]);
      setState('idle');
    }, 20000);
    return () => window.clearTimeout(timer);
  }, [state, server.id, onRefreshMetrics]);

  async function wake(event: React.MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    onError('');
    setState('sending');
    try {
      const response = await fetch(`/api/servers/${encodeURIComponent(server.id)}/wake`, { method: 'POST' });
      if (!response.ok) {
        if (response.status === 409) void onRefreshMetrics([server.id]);
        const body = await response.json().catch(() => undefined);
        throw new Error(body?.message ?? 'Unable to send the wake request.');
      }
      setState('sent');
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'Unable to send the wake request.');
      setState('idle');
    }
  }

  return (
    <>
      <button type="button" className="icon-command fleet-wake" disabled={state !== 'idle'} onClick={wake} aria-label={label} title={label}>
        <Icon size={16} aria-hidden="true" className={state === 'sending' ? 'spin-icon' : undefined} />
      </button>
      <span className="visually-hidden" role="status">{state === 'idle' ? '' : label}</span>
    </>
  );
}

function viewTransitionName(prefix: string, value: string): string {
  return `${prefix}-${value.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function UsageBar({ label, value, accent, title }: {
  label: string;
  value?: number;
  accent: 'teal' | 'blue' | 'amber';
  title?: string;
}) {
  const percent = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : undefined;
  return (
    <span className="fleet-list-usage" title={title}>
      <span className="fleet-list-key">{label}</span>
      <strong aria-label={label + (percent === undefined ? ' unavailable' : ' ' + percent + '%')}>{percent === undefined ? '—' : percent + '%'}</strong>
      <span className="fleet-list-track" aria-hidden>
        <span style={{ width: (percent ?? 0) + '%', background: 'var(--' + accent + ')' }} />
      </span>
    </span>
  );
}

export function CompactMetric({
  icon,
  iconClassName,
  value,
  actionIcon,
  title,
  onClick,
}: {
  icon: React.ReactNode;
  iconClassName: string;
  value: React.ReactNode | React.ReactNode[];
  actionIcon?: React.ReactNode;
  title: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className={`compact-metric-icon ${iconClassName}`}>{icon}</span>
      <span className="compact-metric-value">
        {Array.isArray(value) ? value.map((line, index) => <span key={index}>{line}</span>) : value}
      </span>
      {actionIcon && <span className="compact-metric-action">{actionIcon}</span>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={`compact-metric compact-metric-${iconClassName} compact-metric-button`}
        title={title}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        {content}
      </button>
    );
  }

  return (
    <span className={`compact-metric compact-metric-${iconClassName}`} title={title}>
      {content}
    </span>
  );
}

export function TemperatureDialog({
  state,
  selectedKey,
  onSelectReading,
  onClose,
}: {
  state: TemperatureDialogState;
  selectedKey?: string;
  onSelectReading: (server: ServerProfile, reading: TemperatureReading) => void;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<TemperatureSnapshot | undefined>();
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onSelectReadingRef = useRef(onSelectReading);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    onSelectReadingRef.current = onSelectReading;
  });

  const loadTemperatures = useCallback(async () => {
    setLoading(true);
    setMessage('');

    try {
      const nextSnapshot = await fetchTemperatureSnapshot(state.server.id);
      setSnapshot(nextSnapshot);

      if (selectedKey) {
        const selectedReading = findTemperatureReading(nextSnapshot.readings, selectedKey);
        if (selectedReading) {
          onSelectReadingRef.current(state.server, selectedReading);
        }
      }

      if (!nextSnapshot.ok && nextSnapshot.error) {
        setMessage(nextSnapshot.error);
      }
    } catch (error) {
      setSnapshot(undefined);
      setMessage(error instanceof Error ? error.message : 'Unable to read temperature sensors.');
    } finally {
      setLoading(false);
    }
  }, [selectedKey, state.server]);

  useEffect(() => {
    void loadTemperatures();
  }, [loadTemperatures]);

  const readings = snapshot?.readings ?? [];
  const selectedReading = selectedKey ? findTemperatureReading(readings, selectedKey) : undefined;

  return (
    <dialog
      ref={dialogRef}
      className="temperature-modal-backdrop"
      aria-labelledby="temperature-title"
      onCancel={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section className="temperature-modal">
        <div className="temperature-modal-heading">
          <div>
            <h3 id="temperature-title">{state.server.alias} Temperatures</h3>
            <span>{temperatureSummaryText(snapshot)}</span>
          </div>
          <div className="temperature-modal-actions">
            <label className="check-control temperature-details-toggle">
              <input type="checkbox" checked={showDetails} onChange={(event) => setShowDetails(event.target.checked)} />
              Technical details
            </label>
            <span className={selectedReading ? 'badge good' : 'badge neutral'}>{selectedReading ? 'Card sensor set' : 'Default sensor'}</span>
            <button type="button" className="icon-command temperature-close-command" title="Close temperatures" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        {snapshot?.summary.hottest && (
          <div className="temperature-summary">
            <span>
              <strong>Hottest</strong>
              {snapshot.summary.hottest.label} · {formatTemperature(snapshot.summary.hottest.celsius)}
            </span>
            <span>
              <strong>Average</strong>
              {formatTemperature(snapshot.summary.averageCelsius)}
            </span>
            <span>
              <strong>Readings</strong>
              {snapshot.summary.count}
            </span>
          </div>
        )}

        {message && <p className="temperature-message">{message}</p>}

        {loading && !snapshot ? (
          <div className="temperature-loading">
            <RefreshCw size={15} className="spin-icon" /> Loading temperature sensors...
          </div>
        ) : readings.length ? (
          <div className="temperature-table">
            <div className="temperature-row header" aria-hidden="true">
              <span>Sensor</span>
              <span>Description</span>
              <span>Current</span>
            </div>
            <ul className="temperature-readings" aria-label="Temperature sensors">
              {readings.map((reading) => {
                const key = temperatureReadingKey(reading);
                const selected = selectedKey === key;

                return (
                  <li key={key}>
                    <button
                      type="button"
                      className={selected ? 'temperature-row selected' : 'temperature-row'}
                      aria-pressed={selected}
                      title={`Show ${reading.label} on this server card`}
                      onClick={() => onSelectReading(state.server, reading)}
                    >
                      <span className="temperature-label">
                        {selected && <CheckCircle2 className="temperature-choice" size={15} aria-hidden="true" />}
                        <strong>{reading.label}</strong>
                      </span>
                      {reading.description && <span className="sensor-description">{reading.description}</span>}
                      <strong className="temperature-current">{formatTemperature(reading.celsius)}</strong>
                      {showDetails && (
                        <span className="temperature-details">
                          {reading.maxCelsius !== undefined && <span><b>Max</b> {formatTemperature(reading.maxCelsius)}</span>}
                          {reading.criticalCelsius !== undefined && <span><b>Critical</b> {formatTemperature(reading.criticalCelsius)}</span>}
                          {reading.status && <span><b>Status</b> {reading.status}</span>}
                          <span><b>Source</b> {reading.source}</span>
                          {reading.path && <span><b>Path</b> <code>{reading.path}</code></span>}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <div className="temperature-empty">
            No temperature sensors were reported by this server.
          </div>
        )}
      </section>
    </dialog>
  );
}

export function NethogsDialog({ state, onClose }: { state: NethogsDialogState; onClose: () => void }) {
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const terminal = useRef<XTerm | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);
  const resizeObserver = useRef<ResizeObserver | null>(null);
  const [connected, setConnected] = useState(false);

  const disconnect = useCallback(() => {
    resizeObserver.current?.disconnect();
    resizeObserver.current = null;
    socket.current?.close();
    socket.current = null;
    terminal.current?.dispose();
    terminal.current = null;
    fitAddon.current = null;
    setConnected(false);
  }, []);

  const sendResize = useCallback(() => {
    const dimensions = fitAddon.current?.proposeDimensions();

    if (isValidTerminalDimensions(dimensions) && socket.current?.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify({ type: 'resize', cols: dimensions.cols, rows: dimensions.rows }));
    }
  }, []);

  const fitTerminal = useCallback(() => {
    if (!terminal.current || !fitAddon.current) {
      return;
    }

    requestAnimationFrame(() => {
      fitAddon.current?.fit();
      sendResize();
      terminal.current?.focus();
    });
  }, [sendResize]);

  const connect = useCallback(() => {
    if (!terminalRef.current) {
      return;
    }

    void (async () => {
      disconnect();
      const [{ Terminal, FitAddon }] = await Promise.all([import('../lib/xterm')]);

      if (!terminalRef.current) {
        return;
      }

      const term = new Terminal({
        cursorBlink: false,
        convertEol: false,
        fontFamily: 'JetBrains Mono, SFMono-Regular, Consolas, monospace',
        fontSize: 13,
        scrollback: 1000,
        theme: {
          background: '#211818',
          foreground: '#f3eeee',
          cursor: '#f4f4f5',
          selectionBackground: '#6f4b3d',
        },
      });
      const fit = new FitAddon();
      const url = await buildWebSocketUrl(`/api/servers/${state.server.id}/nethogs-shell`);
      const ws = new WebSocket(url);
      const target = terminalRef.current;
      const observer = new ResizeObserver(() => {
        if (target.offsetParent === null) {
          return;
        }

        fit.fit();
        const dimensions = fit.proposeDimensions();
        if (isValidTerminalDimensions(dimensions) && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: dimensions.cols, rows: dimensions.rows }));
        }
      });

      terminal.current = term;
      fitAddon.current = fit;
      socket.current = ws;
      resizeObserver.current = observer;
      term.loadAddon(fit);
      term.open(target);
      term.writeln('Connecting to NetHogs...');
      observer.observe(target);
      fitTerminal();

      ws.addEventListener('open', () => {
        setConnected(true);
        fitTerminal();
      });
      ws.addEventListener('message', async (event) => writeNethogsTerminalMessage(term, typeof event.data === 'string' ? event.data : await event.data.text()));
      ws.addEventListener('close', () => {
        observer.disconnect();
        if (socket.current === ws) {
          socket.current = null;
        }
        setConnected(false);
      });
      ws.addEventListener('error', () => {
        term.writeln('\r\nNetHogs connection failed.');
        setConnected(false);
      });
      term.onData((data) => ws.readyState === WebSocket.OPEN && ws.send(data));
    })();
  }, [disconnect, fitTerminal, state.server.id]);

  useEffect(() => {
    connect();
    return disconnect;
  }, [connect, disconnect]);

  return (
    <div className="nethogs-modal-backdrop" onClick={onClose}>
      <section
        className="nethogs-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="nethogs-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="nethogs-modal-heading">
          <div>
            <h3 id="nethogs-title">{state.server.alias} Network</h3>
            <span>Interactive NetHogs session</span>
          </div>
          <div className="nethogs-modal-actions">
            <span className={connected ? 'badge good' : 'badge neutral'}>{connected ? 'Connected' : 'Disconnected'}</span>
            <button type="button" className="command compact-command" onClick={connect}>
              <RefreshCw size={14} /> Reconnect
            </button>
            <button type="button" className="icon-command" title="Close nethogs" onClick={onClose}>
              <XCircle size={15} />
            </button>
          </div>
        </div>
        <div className="nethogs-terminal-surface" ref={terminalRef} />
      </section>
    </div>
  );
}

export function formatTemperature(celsius: number | undefined): string {
  if (typeof celsius !== 'number' || !Number.isFinite(celsius)) {
    return '--';
  }

  return `${Math.round(celsius)} °C`;
}

export function formatUptime(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return '--';
  }

  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return `${days}d ${hours}h`;
  }

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  return `${Math.max(1, minutes)}m`;
}

export function formatRate(bytesPerSecond: number | undefined): string {
  if (typeof bytesPerSecond !== 'number' || !Number.isFinite(bytesPerSecond)) {
    return '--';
  }

  return `${formatBytes(Math.max(0, bytesPerSecond))}/s`;
}

export function DiskRateLine({
  direction,
  bytesPerSecond,
}: {
  direction: 'read' | 'write';
  bytesPerSecond: number | undefined;
}) {
  return (
    <span className="disk-rate-line" title={direction === 'read' ? 'Disk read' : 'Disk write'}>
      <span>{direction === 'read' ? 'R' : 'W'}</span>
      <span>{formatRate(bytesPerSecond)}</span>
    </span>
  );
}

export function DiskRatePair({
  readBytesPerSecond,
  writeBytesPerSecond,
}: {
  readBytesPerSecond: number | undefined;
  writeBytesPerSecond: number | undefined;
}) {
  return (
    <span className="disk-rate-pair">
      <DiskRateLine direction="read" bytesPerSecond={readBytesPerSecond} />
      <DiskRateLine direction="write" bytesPerSecond={writeBytesPerSecond} />
    </span>
  );
}

export function NetworkRateLine({
  direction,
  bytesPerSecond,
}: {
  direction: 'download' | 'upload';
  bytesPerSecond: number | undefined;
}) {
  const Icon = direction === 'download' ? ArrowDown : ArrowUp;

  return (
    <span className="network-rate-line" title={direction === 'download' ? 'Download' : 'Upload'}>
      <Icon size={12} />
      <span>{formatMegabytesRate(bytesPerSecond)}</span>
    </span>
  );
}

export function NetworkRatePair({
  receiveBytesPerSecond,
  transmitBytesPerSecond,
}: {
  receiveBytesPerSecond: number | undefined;
  transmitBytesPerSecond: number | undefined;
}) {
  return (
    <span className="network-rate-pair">
      <NetworkRateLine direction="download" bytesPerSecond={receiveBytesPerSecond} />
      <NetworkRateLine direction="upload" bytesPerSecond={transmitBytesPerSecond} />
    </span>
  );
}

function formatMegabytesRate(bytesPerSecond: number | undefined): string {
  if (typeof bytesPerSecond !== 'number' || !Number.isFinite(bytesPerSecond)) {
    return '--MB/s';
  }

  return `${(Math.max(0, bytesPerSecond) / 1024 / 1024).toFixed(2)}MB/s`;
}

function writeNethogsTerminalMessage(term: XTerm, message: string): void {
  const cleanedMessage = cleanNethogsTerminalMessage(message);

  if (!cleanedMessage) {
    return;
  }

  if (!cleanedMessage.startsWith('{')) {
    term.write(cleanedMessage);
    return;
  }

  try {
    const parsed = JSON.parse(cleanedMessage) as { type?: string; message?: string };

    if (parsed.type === 'error' && parsed.message) {
      term.writeln(`\r\n${parsed.message}`);
      return;
    }
  } catch {
    // Fall through and write the raw payload.
  }

  term.write(cleanedMessage);
}

function cleanNethogsTerminalMessage(message: string): string {
  return message
    .split(/\r?\n/)
    .filter((line) => !(line.includes('/etc/profile.d/activate_display.sh') && line.includes('[[: not found')))
    .join('\r\n');
}

export async function fetchTemperatureSnapshot(serverId: string): Promise<TemperatureSnapshot> {
  const response = await fetch(`/api/servers/${serverId}/temperature`);
  const body = (await response.json()) as TemperatureSnapshot | { message?: string };

  if (!response.ok) {
    throw new Error('message' in body && body.message ? body.message : 'Unable to read temperature sensors.');
  }

  return body as TemperatureSnapshot;
}

export function temperatureReadingKey(reading: TemperatureReading): string {
  return JSON.stringify([reading.source, reading.label, reading.path ?? '']);
}

export function findTemperatureReading(readings: TemperatureReading[], key: string | undefined): TemperatureReading | undefined {
  if (!key) {
    return undefined;
  }

  return readings.find((reading) => temperatureReadingKey(reading) === key);
}

function temperatureSummaryText(snapshot: TemperatureSnapshot | undefined): string {
  if (!snapshot) {
    return 'Collecting every available sensor reading';
  }

  if (!snapshot.summary.count) {
    return 'No sensors reported';
  }

  return `Collected ${snapshot.summary.count} sensor reading${snapshot.summary.count === 1 ? '' : 's'} at ${formatTime(snapshot.collectedAt)}`;
}

function formatTime(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
