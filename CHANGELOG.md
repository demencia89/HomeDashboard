# Changelog

## 1.5.0 - 2026-12-30

- Confirm **Delete profile** by typing the saved server name exactly. The prompt identifies the connection and warns about unsaved file edits. Removing a profile leaves the remote server and its containers running.
- Try **Vitreus** in the theme picker for adjustable glass effects, a floating navigation bar and gauge trends. Icons stay sharp on hover and steady readings stay clear. Fleet **List** mode lines up readings across servers.
- Use compact layouts and action menus on phones. Filter services and containers, search logs and customize app names, icons and links.
- Close the file editor with **Close** or Escape. Save, discard or keep editing when prompted. Drafts stay with each server in the current tab, and file actions use the directory shown in the list.
- Protect unsaved Compose edits, keep service feedback on the correct server and retry failed preference saves from the dashboard.
- See available container updates and review proposed version changes for supported pinned images before applying them.
- Add optional read-only Android monitors through a Linux guest or direct uploads. Connect to supported VNC services through private sockets over SSH.

## 1.4.0 - 2026-12-05

- Install official releases from the sidebar on Linux Docker Compose hosts with the optional host updater. Review the release notes and confirm the version. The updater verifies the image checksum, checks startup health, and restores the previous image if startup fails.
- Download prebuilt ARM64 and x86_64 Docker images from this release.
- Track concurrent container updates separately and retain progress and dismissals across page reloads. Docker Buildx hosts check registry digests before downloading layers.
- See the version loaded in the current tab and choose when to reload a newly deployed dashboard.
- Optionally connect a server profile to a WeMo-compatible wake relay using host configuration.

## 1.3.0 - 2026-12-05

- Update a running Compose service from its container menu or table row. A progress bar under its name shows the image check and recreation. HomeDashboard asks for confirmation when it finds a new image.
- Edit the primary Compose file in a multi-file project while retaining the project name, working directory, recorded environment files, and override order.
- Dismiss individual container notifications, including per-server Docker warnings and update results. The remaining notices and containers slide into place, with immediate dismissal when reduced motion is enabled.
- Add external app shortcuts to All Containers and arrange them alongside containers.
- Inspect individual temperature sensors and select a fleet-card reading. Linux guests can also display fresh sensor readings exported by their host.
- Pin SSH host fingerprints on first connection, preserve simultaneous first connections, and report changed keys. The README explains how to verify and record a planned rotation.
- Recover from interrupted configuration and SSH key writes. Preserve valid keys with temporary-looking names and clean up abandoned upload files.
- Improve validation, error messages, and recovery for SSH sessions, file actions, process controls, and service controls.
- Improve VNC service discovery on Batocera and preserve keyboard and pointer input in the pop-out viewer.

## 1.2.5 - 2026-06-13

### Changed

- VNC sessions now start in view-only mode with an explicit input toggle for safer remote desktop control.
- The bundled wayvnc user service now waits for a Wayland session, restarts consistently, and uses rendered cursor mode with resizing disabled.

## 1.2.4 - 2026-06-09

### Fixed

- Android and Termux hosts that deny `/proc/uptime` now fall back to parsing the `uptime` command, restoring uptime display on those devices.

## 1.2.3 - 2026-06-09

### Added

- WebSocket heartbeat cleanup, scoped WebSocket connection limits, and a debug endpoint for active WebSocket counts.

### Changed

- Metrics streams pause while the page is hidden or offline, reconnect with backoff, and refresh once when the page resumes.
- Pooled SSH metrics connections now rotate after a bounded lifetime while still avoiding repeated login churn.

### Fixed

- Stale metrics WebSockets can no longer consume all terminal connection capacity after a browser or network sleep.

## 0.1.2 - 2026-06-08

### Added

- Battery telemetry and UI indicators for devices that expose generic Linux, Termux-compatible, Android shell, UPower, or ACPI battery data.
- Battery display in sidebar server rows, selected-server headers, and fleet cards.
- Offline Retry action in the selected-server header for forced fresh metrics collection.

### Changed

- Metrics streaming now reuses pooled SSH connections to reduce repeated login churn on monitored hosts.
- Forced metrics refresh drops the pooled SSH client before collecting again.
- Remote telemetry now sends the collector script over SSH stdin with `sh -s`, avoiding large inline command failures on constrained SSH servers.
- Local deployment helper paths are ignored by both Git and Docker build context rules.
- Post-0.1.1 UI polish for manual update messaging, theme picker styling, and container fleet card surfaces.

### Fixed

- Stale or closed pooled SSH sessions now retry once on a fresh connection before reporting a server offline.
- Hosts that rejected the large inline telemetry command, including appliance-style Raspberry Pi deployments, can report full metrics again.
- Generic Termux-compatible battery output is parsed without adding device-specific collector paths to HomeDashboard.
