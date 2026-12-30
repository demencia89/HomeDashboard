# HomeDashboard

HomeDashboard is a lightweight self-hosted server dashboard for monitoring and managing Linux hosts over SSH. It provides system telemetry, filesystem browsing over SFTP, interactive terminal sessions over WebSockets, and Docker container visibility/control.

## Screenshots

![Fleet overview with wallpaper and gauges](docs/screenshots/overview-desktop.png)

<p>
  <img src="docs/screenshots/containers-desktop.png" alt="All containers app view" width="49%">
  <img src="docs/screenshots/containers-list-desktop.png" alt="All containers list view" width="49%">
</p>

<p>
  <img src="docs/screenshots/server-overview-desktop.png" alt="Selected server overview" width="49%">
  <img src="docs/screenshots/vnc-desktop.png" alt="VNC viewer" width="49%">
</p>

## Quick Start

```bash
git clone https://github.com/demencia89/HomeDashboard.git
cd HomeDashboard
docker compose up --build
```

Open `http://localhost:3000`.

Default login:

- Username: `user`
- Password: `change-me`

The included `docker-compose.yml` is intentionally runnable as-is for a first local test, but those credentials are public defaults. Before using HomeDashboard for real, copy `.env.example` to `.env` and change at least `AUTH_USERNAME`, `AUTH_PASSWORD`, and preferably `ENCRYPTION_KEY`. The default Compose port binding is `127.0.0.1:3000`, so the dashboard is reachable from the host only unless you explicitly change `PORT_BIND_ADDRESS`.

For regular use, set `CONFIG_HOST_DIR` in `.env` to a durable private path outside the repository, such as `/home/your-user/.config/home-dashboard`, so SSH keys and saved server profiles do not live in the source tree.

To stop it:

```bash
docker compose down
```

HomeDashboard manages Linux hosts over SSH, so after logging in, add a server profile with an SSH host, username, and either a password or private key.

## Features

- Fastify + TypeScript backend with a Vite/React frontend.
- SSH-based telemetry collection for CPU, memory, disk, battery, temperature, disk/network I/O, processes, and Docker containers.
- Pooled SSH telemetry with stale-session retry and stdin-delivered collector scripts for hosts that reject very large inline commands.
- Fleet overview with draggable server ordering, List/Gauges metric modes, compact battery, temperature, disk I/O, network indicators, theme-aware gauges, and optional shared wallpaper.
- File browsing, upload/download, editing, mkdir, rename, and delete over SFTP.
- Web terminal sessions using `ssh2`, with the terminal surface resizing to the available browser space.
- Docker container list and app-icon views with draggable ordering, logs, custom app icons, guarded start/stop/restart actions, and optional Compose file editing for Compose-managed containers.
- All Servers and All Containers wallpaper support, stored on the server in `/config` so the same wallpaper appears across devices.
- App version display and optional update notifications backed by a configurable release endpoint.
- Temperature sensor and NetHogs network popups from the fleet cards.
- Offline server retry controls that force a fresh SSH metrics collection without returning to high-frequency SSH login churn.
- Multiple visual themes with configurable automatic refresh rate, including a neon-styled Neo theme and a light Minimal theme.
- VNC status, setup, service control, embedded viewer, fullscreen controls, and pop-out viewing.
- Persistent configuration through a mounted `/config` volume.

## Requirements

- Node.js 22+
- Docker and Docker Compose for containerized deployment
- SSH access from the HomeDashboard container to each managed server

## Local Development

```bash
npm ci
npm run dev
```

For the Vite dev server:

```bash
npm run dev:client
```

The Vite server runs on `5173` and proxies API requests to `127.0.0.1:3000`.

## Build

```bash
npm run build
npm start
```

`npm run build` type-checks the backend and frontend, then writes generated output to `dist/`. Do not edit or commit generated build output.

## Docker Compose

The repository includes a working generic Compose file:

```yaml
name: home-dashboard
services:
  home-dashboard:
    image: home-dashboard
    build:
      context: .
    container_name: home-dashboard
    restart: unless-stopped
    environment:
      NODE_ENV: production
      HOST: ${HOST:-0.0.0.0}
      PORT: ${PORT:-3000}
      CONFIG_DIR: ${CONFIG_DIR:-/config}
      LOCAL_FILE_ROOT: ${LOCAL_FILE_ROOT:-/config/files}
      AUTH_DISABLED: ${AUTH_DISABLED:-false}
      AUTH_USERNAME: ${AUTH_USERNAME:-user}
      AUTH_PASSWORD: ${AUTH_PASSWORD:-change-me}
      ENCRYPTION_KEY: ${ENCRYPTION_KEY:-}
      APP_VERSION: ${APP_VERSION:-}
      APP_REVISION: ${APP_REVISION:-}
      APP_BUILD_DATE: ${APP_BUILD_DATE:-}
      APP_UPDATE_CHECK_DISABLED: ${APP_UPDATE_CHECK_DISABLED:-false}
      APP_UPDATE_CHECK_URL: ${APP_UPDATE_CHECK_URL:-https://api.github.com/repos/demencia89/HomeDashboard/releases/latest}
      APP_UPDATE_URL: ${APP_UPDATE_URL:-https://github.com/demencia89/HomeDashboard/releases/latest}
      APP_UPDATE_CHECK_INTERVAL_MS: ${APP_UPDATE_CHECK_INTERVAL_MS:-21600000}
    ports:
      - "${PORT_BIND_ADDRESS:-127.0.0.1}:${PORT:-3000}:${PORT:-3000}"
    volumes:
      - ${CONFIG_HOST_DIR:-./config}:/config
```

Run it directly for a local trial:

```bash
docker compose up --build
```

Open `http://localhost:3000`.

The Compose project, service, container, and built image are all named `home-dashboard`, which is also the CasaOS app id used by the bundled Compose metadata.

Recommended edits before regular use:

- Set a real `AUTH_USERNAME` and a long random `AUTH_PASSWORD`.
- Set a long random `ENCRYPTION_KEY` and keep it with encrypted backups.
- Keep `PORT_BIND_ADDRESS=127.0.0.1` for local/VPN/reverse-proxy access, or bind to a specific LAN IP with firewall rules.
- Set `CONFIG_HOST_DIR` to durable private storage that is backed up securely and not synced to untrusted cloud storage.
- Prefer dedicated SSH keys for managed servers instead of reusing a personal login key.

By default Compose publishes the dashboard on localhost only:

```env
PORT_BIND_ADDRESS=127.0.0.1
```

For VPN-only access, keep the localhost binding and put a local reverse proxy, Tailscale Serve/Funnel replacement, or WireGuard-facing proxy in front of it. For LAN-only access, set `PORT_BIND_ADDRESS` to the server's LAN IP and firewall the port to trusted subnets. Avoid `PORT_BIND_ADDRESS=0.0.0.0` unless host firewall rules already restrict who can connect.

## Configuration

Runtime configuration is provided by environment variables:

- `AUTH_USERNAME` and `AUTH_PASSWORD`: HTTP basic-auth credentials.
- `AUTH_DISABLED`: set to `true` only for trusted private deployments.
- `CONFIG_HOST_DIR`: Docker Compose host path mounted into the container as `/config`; defaults to `./config`.
- `CONFIG_DIR`: persistent configuration directory, defaults to `/config`.
- `LOCAL_FILE_ROOT`: root for local file operations, defaults to `/config/files`.
- `ENCRYPTION_KEY`: optional master secret for stored server passwords. If omitted, HomeDashboard creates `/config/.secret_key`.
- `HOST`, `PORT`, `PORT_BIND_ADDRESS`, `CORS_ORIGIN`: server binding, Docker published-port binding, and CORS settings.
- The server uses `APP_VERSION` for release comparisons and accepts `APP_REVISION` and `APP_BUILD_DATE` as optional metadata. The frontend records the package version at build time, or `APP_VERSION` if set in the frontend build environment.
- `APP_UPDATE_CHECK_DISABLED`: set to `true` to disable the outbound update check.
- `APP_UPDATE_CHECK_URL`: JSON endpoint used to discover the latest version. It may return GitHub release JSON (`tag_name`, `html_url`) or generic JSON (`version`, `releaseUrl`).
- `APP_UPDATE_URL`: URL opened by the Release notes button when a newer version is available.
- `APP_UPDATE_CHECK_INTERVAL_MS`: server-side update check cache interval, defaults to `21600000` ms.
- `AUTH_FAILURE_RATE_LIMIT_MAX`, `AUTH_FAILURE_RATE_LIMIT_WINDOW_MS`: failed Basic auth attempts per client before `429`, defaults to `20` per `300000` ms.
- `EXPENSIVE_HTTP_RATE_LIMIT_MAX`, `EXPENSIVE_HTTP_RATE_LIMIT_WINDOW_MS`: SSH-backed HTTP API requests per client, defaults to `180` per `60000` ms.
- `WS_CONNECTION_RATE_LIMIT_MAX`, `WS_CONNECTION_RATE_LIMIT_WINDOW_MS`: WebSocket connection attempts per client, defaults to `60` per `60000` ms.
- `WS_HEARTBEAT_INTERVAL_MS`, `WS_HEARTBEAT_TIMEOUT_MS`, `WS_MAX_CONNECTION_AGE_MS`: WebSocket liveness and maximum connection lifetime controls, defaults to `30000`, `75000`, and `43200000` ms.
- `WS_MAX_CONNECTIONS_PER_IP`: total concurrent WebSocket connections per client, defaults to `16`.
- `WS_MAX_METRICS_CONNECTIONS_PER_IP`, `WS_MAX_TERMINAL_CONNECTIONS_PER_IP`, `WS_MAX_NETHOGS_CONNECTIONS_PER_IP`, `WS_MAX_VNC_CONNECTIONS_PER_IP`: scoped concurrent WebSocket limits per client, defaults to `4`, `4`, `2`, and `3`.
- `WS_MESSAGE_RATE_LIMIT_MAX`, `WS_MESSAGE_RATE_LIMIT_WINDOW_MS`: client WebSocket messages per socket, defaults to `2400` per `60000` ms.
- `VNC_ALLOWED_PORTS`: comma-separated VNC bridge ports or ranges, defaults to `5900-5999`.
- `VNC_ALLOWED_HOSTS`: optional comma-separated extra hosts the VNC bridge may connect to. By default the bridge only allows loopback, the selected server profile host, and hosts discovered by VNC status for that server.

Set a limit `*_MAX` value to `0` to disable that specific limiter. The defaults are intended for a trusted LAN dashboard: they should allow normal use while slowing repeated authentication failures, expensive SSH-backed polling, and runaway WebSocket clients.

Persistent data lives in `/config/servers.json`, `/config/keys/`, `/config/.secret_key`, and `/config/wallpaper.json`. Server profiles, keys, and secrets may contain private keys or encrypted credentials and must not be committed. The wallpaper file stores the uploaded shared wallpaper image data. The container entrypoint tightens `/config` directories to `0700` and files to `0600` when it starts as root, but app-readable secrets are still reachable if the container itself is compromised.

## Server Profiles

To remove a saved connection, choose **Delete profile** and type the displayed server name exactly, including capitalization. Cancel or enter a different name to keep the profile. Removing a profile leaves the remote server and its containers running.

Each server profile stores the SSH target, authentication method, optional icon, and optional icon color. Icon choices are cosmetic and can be left on Auto; HomeDashboard will infer common device types such as boards, phones, desktops, routers, storage hosts, and cloud instances from the profile name.

HomeDashboard reads common Linux temperature sources automatically, including `hwmon`, thermal zones, power supply temperatures, and Raspberry Pi `vcgencmd` when available.

For a VM that receives sensor readings from its host, create `/etc/home-dashboard/temperature.tsv` on the monitored VM or symlink it to the export. Write one label and Celsius value per line, separated by a tab. The collector reads samples under 8,193 bytes that were updated within the last two minutes.

HomeDashboard pins the SSH host key on the first connection to each host and port. If a key changes after a planned rotation or server reinstall, verify the new fingerprint on the server console using the public key for the negotiated algorithm, for example `ssh-keygen -l -E sha256 -f /etc/ssh/ssh_host_ed25519_key.pub`. Stop all HomeDashboard instances sharing that config directory. In `host_keys.json`, replace just the fingerprint for the affected `host:port` with the verified SHA256 value, preserving the private file permissions. Restart HomeDashboard and use **Test connection** on the server profile.

## Telemetry And Battery

HomeDashboard collects telemetry through SSH using one combined shell collector per refresh. Metrics streams reuse pooled SSH connections to avoid repeated logins, while stale or closed pooled sessions are dropped and retried once on a fresh connection before the server is marked offline. Pooled SSH clients also rotate after a bounded lifetime so long-running dashboards keep the low-login behavior without keeping one SSH client forever. Manual metrics refreshes clear the pooled connection for that server first.

Metrics, terminal, NetHogs, and VNC WebSockets have scoped connection limits plus server-side heartbeat cleanup. A stale metrics stream can be terminated without consuming terminal or VNC capacity. The metrics client pauses streaming while the page is hidden or offline, then performs a fresh metrics refresh when it resumes.

The collector is sent to remote hosts over SSH stdin with `sh -s`. This keeps the remote command short, which helps embedded or appliance-style SSH servers that reject very large inline command strings.

Battery reporting is generic. HomeDashboard checks Linux power-supply sysfs data, `termux-battery-status` or compatible scripts, Android `cmd battery`/`dumpsys battery`, `upower`, and `acpi`. Devices that expose one of those interfaces can show battery percentage and status in the sidebar server row, selected-server header, and fleet card. Android or Terminal environments should adapt to one of those generic interfaces rather than requiring a HomeDashboard-specific collector patch.

## Fleet Overview

The fleet overview has two layouts. **List** lines up CPU, memory, and disk bars alongside uptime, temperature, disk I/O, and network traffic. On small screens the labels move inside each row. **Gauges** shows the same servers as cards with dial indicators. Both layouts support drag ordering and use your preferred disk and temperature sensor. Existing Bars preferences open List automatically.

To show a **Power on** button for an unreachable server, set `WAKE_SERVER_ID` to its saved profile ID and `WAKE_SWITCH_URL` to the control URL of a WeMo-compatible switch whose ON action sends a Wake-on-LAN packet. The dashboard checks the server’s SSH port again when you click and sends the ON request from the dashboard backend.

Temperature and network indicators are interactive. Temperature opens a sensor list where the card reading can be changed per server. Network opens a NetHogs terminal view for the selected host when the required command is available through SSH.

The All Servers and All Containers views can use a shared wallpaper. Use the image button in the lower-right corner (in the top bar for Vitreus) to upload a PNG, JPEG, WebP, or GIF image up to 5 MB. The wallpaper is saved under `/config/wallpaper.json`, rendered with cover sizing to avoid tiling, and shown on every device using that HomeDashboard instance.

When filtering filesystems to "Only user-mounted drives", HomeDashboard still keeps `/`, `/home`, and the selected default filesystem visible when those mounts are present.

### Optional Android monitor

For an Android host running a Linux guest, the dashboard can read a small aggregate metrics file over the guest’s existing SSH connection. The Android entry is read-only. Its status depends on the guest being reachable and the sample being fresh.

1. Review [the example collector](ops/android/homedashboard-android-metrics.sh) for a rooted device with Magisk. Check the block device, network interfaces and surface sensor against your hardware. Run it with `--test` before installing it as an executable in `/data/adb/service.d/`. It writes aggregate device stats into shared Downloads every ten seconds. Apps with access to that folder can read or change the sample.
2. In the guest, link `/etc/home-dashboard/monitor-android.json` to the shared `Download/monitor-android.json` file. Make sure the dashboard’s SSH account can read it.
3. Create `monitors.json` in the dashboard config directory, substituting the guest’s saved server ID from `GET /api/servers`. Restart HomeDashboard to load it.

```json
[{"id":"monitor-android","alias":"Phone","host":"Android","sourceId":"your-guest-id"}]
```

A monitor ID starts with `monitor-`, followed by lowercase letters, digits or hyphens. The filename must match the ID. The dashboard rejects samples older than 45 seconds and shows Android storage from `/data`.

### Standalone Android phones

The collector can also post directly to HomeDashboard every ten seconds. The dashboard keeps only the latest sample in memory. Each phone needs a separate random 32-byte token encoded as 64 lowercase hexadecimal characters. Use HTTPS or a trusted private network. On plain HTTP anyone who can observe the traffic can read the token and submit readings for that device.

- In `monitors.json`, replace `sourceId` for the standalone phone with `uploadTokenHash`. Set it to the lowercase SHA-256 digest of the 64-character token string without a trailing newline. Restart the dashboard after editing the file.
- Before starting the collector, create `/data/adb/home-dashboard-metrics.curl` on the phone, owned by root with mode 0600. Supply the matching monitor ID and private token as shown below. If dashboard authentication is enabled, the configured curl client also needs to authenticate with the dashboard.

```text
url = "https://dashboard.example.org/api/device-monitors/monitor-phone/sample"
header = "X-Device-Token: replace-with-the-device-token"
```

## Container Management

The Containers tab supports List and Apps views. Drag app tiles to arrange them separately for each server and for the full fleet.

Choose **⋯ → Edit App** on a tile or select the pencil beside a name in List view. Set a display name, launch URL or icon URL. These preferences are shared across devices and scoped to the server. Saving leaves Docker and Compose untouched. Hover over the name to see the Docker name. Clear a field to use its default, or choose **Reset to defaults** and **Save changes** to clear all three.

Saved app settings follow a Compose service and its replica across container updates and renames. Standalone containers use their Docker name. Existing name-based links and icons move to the Compose service when you save the app.

In **All Containers**, choose **Add external app** to save a dashboard-wide shortcut with a title, link URL, and optional icon URL. External apps appear in both views with a chain-link badge. In the app grid, drag them alongside containers or use their menu to edit or remove them.

Compose-managed containers expose a **Compose** action when Docker labels include a discoverable Compose file. HomeDashboard reads that Compose file, lets you edit it, validates it with `docker compose config`, writes a timestamped backup, and applies it with `docker compose up -d`. Containers without Compose metadata still support runtime actions and logs, but do not show Compose settings.

For projects with multiple Compose files, the Compose editor edits the primary file and uses the original project name, working directory, environment files recorded by Compose, and ordered overrides for validation and apply.

HomeDashboard checks container images every 24 hours, even with the browser closed. An arrow on the app icon or the Update action in list view indicates an available update. The daily check reads registry metadata only. It skips digest pins and keeps the last confirmed result if a registry is unavailable.

Floating tags such as `latest` track changes to that tag. For numbered tags on public Docker Hub, GHCR and Quay repositories, HomeDashboard also compares numeric releases with the same prefix, number of version components and variant. For example, `v1.9.0-alpine` can move to `v1.10.0-alpine`. Other registries still get same-tag checks.

Choose the arrow or **Update** on a running Compose container to review the image. Hosts with Docker Buildx compare digests before downloading layers. Compose-only hosts pull the image to check it. For pinned images the prompt shows the current pin, proposed version and any major version change. Confirming a new version updates the literal image tag in the primary Compose file, keeps a backup and recreates only the selected service. Shared or indirect pins, such as environment variables, may require editing Compose settings. A Compose backup does not include application data. Check upgrade requirements before accepting a major database update.

After recreating a service, HomeDashboard watches the replacement for at least 20 seconds. It reports an error if the container stops, restarts or fails its Docker health check. If a health check is configured, HomeDashboard waits up to three minutes for it to pass. For containers without a health check, the dashboard can verify only that the process stayed up. A startup failure after replacement leaves the new image in place for investigation.

Each update has its own notification. Progress, results, and dismissals follow the browser tab across views and reloads. Dismissing a notification leaves the operation running. A fresh update or a Docker warning that clears and recurs can appear again.

The all-container app and list views share the same wallpaper surface as the fleet overview. Cards, tables, headers, and status messages use translucent themed surfaces so wallpaper remains visible without losing readability.

## File Editing

In **Files**, double-click a text file, press Enter on its row, or tap it on a phone. Choose **Close** or press Escape to return to the file list. If you have edits, choose **Save**, **Discard**, or **Cancel**. Switching tabs or servers in the dashboard keeps drafts in the current browser tab. Save changes before reloading or leaving the page.

## Terminals And VNC

Terminal sessions run through SSH-backed WebSockets and resize with the active browser viewport while keeping safe minimum dimensions. VNC support discovers common VNC services, exposes setup guidance for supported Linux desktops, tunnels through the selected SSH profile, and uses red disconnect controls to distinguish destructive session-ending actions from normal primary actions.

The authenticated `/api/debug/websockets` endpoint reports active WebSocket counts by scope for troubleshooting connection-limit or stale-socket issues.

## Themes And Refresh

Choose a theme in the sidebar to change the appearance of the dashboard. Neo is the default, with bright neon accents. Minimal keeps the fleet and individual server views light.

Choose **Vitreus** for translucent panels and circular gauges inspired by the [Vitreus desktop shell](https://github.com/natepayn3/Vitreus). The floating bar shows local time and lets you switch servers using the dots, even with the sidebar closed. Vitreus uses your shared wallpaper across the dashboard and samples its colors for an accent. If you haven't uploaded a wallpaper, it shows a built-in aurora landscape. Switching themes leaves your wallpaper and List/Gauges preference intact.

Drag a server card or container app to preview a new order. Release to save or press **Escape** to cancel. On a touchscreen, start the drag on the card's icon and swipe elsewhere to scroll.

On supported devices, Vitreus uses WebGL 2 to refract the wallpaper around panel edges and vary the blur across each surface. Moving the pointer changes the reflections, and tapping a control or dropping a card sends a ripple across the glass. Animated wallpapers, lower-powered devices and browsers without WebGL 2 use CSS blur. Vitreus respects your system's reduced motion and reduced transparency preferences.

The refresh-rate picker controls automatic telemetry refreshes. Choose **Manual refresh** to rely on the refresh buttons. When a selected server is offline, the header refresh action changes to Retry and forces a fresh SSH metrics attempt.

## Version And Updates

The sidebar shows the frontend version loaded in the current tab. Returning to the tab or choosing **Check for updates** also compares its assets with the deployment. When another build is ready, choose **Reload dashboard** when you are ready to leave the current session. Rebuilds of the same version are detected too.

The release checker separately compares the running server with the configured release channel. A newer published version offers **Release notes**. The manual check refreshes the release information immediately. Set `APP_UPDATE_CHECK_DISABLED=true` to disable outbound release checks, or override `APP_UPDATE_CHECK_URL` and `APP_UPDATE_URL` for another release channel.

Linux Docker Compose installations can enable one-click updates with the [host updater](installer/README.md). The sidebar offers **Install** when the official release includes a verified image for the host architecture. Review the notes and confirm to replace the dashboard container. Choose **Reload dashboard** after installation.

For source-based installs, update from the host running the project:

```bash
cd /path/to/HomeDashboard
git pull --ff-only
docker compose up -d --build
```

If you build on another machine and copy the image to an ARM64 host, use the same release source and reload the image on the target:

```bash
docker buildx build --platform linux/arm64 --tag home-dashboard:latest --output type=docker,dest=/tmp/home-dashboard-arm64.tar .
scp /tmp/home-dashboard-arm64.tar user@host:/tmp/home-dashboard-arm64.tar
ssh user@host "cd '/path/to/HomeDashboard' && docker load -i '/tmp/home-dashboard-arm64.tar' && rm -f '/tmp/home-dashboard-arm64.tar' && docker compose up -d --no-build --force-recreate home-dashboard"
```

## Security Notes

HomeDashboard can open terminals, browse files, and control containers on configured servers. Run it only on trusted networks, use strong authentication, and keep `/config` private. Prefer dedicated SSH keys with limited access for managed hosts.

Recommended deployment baseline:

- Keep `PORT_BIND_ADDRESS=127.0.0.1` and access the dashboard through VPN or a local reverse proxy.
- If LAN access is needed, bind to the specific LAN address and restrict port `3000` with host firewall rules.
- Never expose the dashboard directly to the public internet.
- Back up `config/` only into encrypted storage.
- Do not sync `config/` through untrusted cloud folders or commit it to Git.
- Set a long random `ENCRYPTION_KEY` and keep it with your encrypted backups; without it, stored SSH passwords cannot be decrypted after migration.

## Repository Hygiene

This repository intentionally ignores `node_modules/`, `dist/`, `.env*`, and `config/`. Use `.env.example` and documentation for shareable configuration, never real credentials or keys.

## License

MIT
