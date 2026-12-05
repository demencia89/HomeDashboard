# HomeDashboard host updater

The optional updater runs on the Linux Docker Compose host. It handles only stable releases of `demencia89/HomeDashboard`. Every release includes native ARM64 and x86_64 Docker image archives. The dashboard connects through a dedicated Unix socket. Anyone with access to that dashboard can request installation of an eligible official release.

## Enable updates

Install the helper from the same trusted release as the dashboard. The host needs Python 3.9 or later, systemd, Docker, and the Docker Compose plugin. Run these commands from the release source on the host.

```sh
sudo install -Dm755 installer/updater.py /usr/local/lib/homedashboard/updater.py
sudo install -Dm644 installer/homedashboard-updater.service /etc/systemd/system/homedashboard-updater.service
sudo systemctl daemon-reload
sudo systemctl enable --now homedashboard-updater
```

Add the bind mount in [compose.updater.yml](compose.updater.yml) to the dashboard service in your existing Compose project and recreate that service once. Keep the existing image tag, project, environment, overrides, and configuration volume. The helper reads the running container's Compose labels on each update. The defaults are container `home-dashboard` and in-container group ID `1000`. Override these with `DASHBOARD_CONTAINER` and `DASHBOARD_GID` in `/etc/default/homedashboard-updater` and restart the helper if your installation differs.

## Install and recover

Choose **Install vX.Y.Z** in the sidebar, review the release notes, then choose **Confirm installation**. The helper downloads the architecture-specific asset, checks its published SHA-256 and image metadata, and recreates only HomeDashboard. Its data stays in the existing config mount. The application reports progress and reconnects after the service restarts. Choose **Reload dashboard** when ready.

The previous image is retained as `homedashboard-rollback:previous`. If the target fails its health or version check the helper restores the old image. It also resumes rollback after an interrupted replacement. Check `journalctl -u homedashboard-updater` if host recovery needs attention. Refresh the host script and unit from the release source when a release changes the updater protocol.
