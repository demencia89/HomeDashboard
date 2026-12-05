#!/usr/bin/env python3
"""Opt-in Linux host service for installing official HomeDashboard images."""
import argparse
import hashlib
import json
import os
import platform
import re
import socketserver
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

REPO = "demencia89/HomeDashboard"
LATEST = f"https://api.github.com/repos/{REPO}/releases/latest"
VERSION = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
ACTIVE = {"checking", "downloading", "loading", "restarting", "verifying", "restoring"}
PLATFORMS = {"aarch64": "arm64", "arm64": "arm64", "x86_64": "amd64", "amd64": "amd64"}


class UpdateError(Exception):
    pass


def run(*args, timeout=90):
    try:
        return subprocess.run(list(args), capture_output=True, text=True, check=True, timeout=timeout).stdout.strip()
    except (OSError, subprocess.SubprocessError) as exc:
        raise UpdateError(f"{args[0]} {args[1]} failed. Check the host updater journal.") from exc


def image_version(container):
    return run("docker", "exec", container, "node", "-p", "require('/app/package.json').version", timeout=12)


def version_parts(tag):
    match = VERSION.fullmatch(tag)
    if not match:
        raise UpdateError("A stable release tag is required.")
    return tuple(map(int, match.groups()))


def get_asset(tag, digest, arch):
    with urllib.request.urlopen(urllib.request.Request(LATEST, headers={"User-Agent": "HomeDashboard-updater"}), timeout=20) as response:
        release = json.load(response)
    if release.get("tag_name") != tag or release.get("draft") or release.get("prerelease"):
        raise UpdateError("The latest stable release changed. Check for updates again.")
    name = f"homedashboard-linux-{arch}.tar.gz"
    url = f"https://github.com/{REPO}/releases/download/{tag}/{name}"
    for asset in release.get("assets", []):
        if asset["name"] == name and asset.get("state") == "uploaded" and asset.get("digest") == digest and asset.get("browser_download_url") == url:
            return url, asset["size"]
    raise UpdateError("The confirmed image is unavailable for this host.")


class Updater:
    def __init__(self, directory, container, arch):
        self.directory = directory
        self.container = container
        self.arch = arch
        self.lock = threading.RLock()
        self.file = directory / "state.json"
        self.state = json.loads(self.file.read_text()) if self.file.exists() else {"phase": "idle"}

    def store(self, phase, **changes):
        with self.lock:
            state = dict(self.state, phase=phase, **changes)
            temp = self.file.with_suffix(".tmp")
            with temp.open("w") as out:
                json.dump(state, out)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, self.file)
            self.state = state

    def status(self):
        with self.lock:
            return {"enabled": True, "arch": self.arch, **{k: self.state[k] for k in ("phase", "tag", "message", "percent") if k in self.state}}

    def start(self, tag, digest):
        version_parts(tag)
        if not DIGEST.fullmatch(digest):
            raise UpdateError("The release image checksum is invalid.")
        with self.lock:
            if self.state["phase"] in ACTIVE or self.state["phase"] == "recovery_failed":
                raise UpdateError("Another installation or recovery is in progress.")
            if self.state["phase"] == "installed" and self.state.get("tag") == tag and image_version(self.container) == tag[1:]:
                return self.status()
            self.store("checking", tag=tag, message="", percent=0, rollback=None)
            threading.Thread(target=self.install, args=(tag, digest), daemon=True).start()
            return self.status()

    def context(self):
        c = json.loads(run("docker", "inspect", self.container))[0]
        labels = c["Config"]["Labels"]
        project = labels["com.docker.compose.project"]
        service = labels["com.docker.compose.service"]
        root = labels["com.docker.compose.project.working_dir"]
        compose = ["docker", "compose", "-p", project, "--project-directory", root]
        for f in filter(None, labels.get("com.docker.compose.project.environment_file", "").split(",")):
            compose.extend(["--env-file", str(Path(root) / f.strip())])
        for f in labels["com.docker.compose.project.config_files"].split(","):
            compose.extend(["-f", str(Path(root) / f.strip())])
        if run(*compose, "ps", "--all", "--quiet", service) != c["Id"]:
            raise UpdateError("Select a running, single-container Compose installation.")
        if run(*compose, "config", "--hash", service).split() != [service, labels["com.docker.compose.config-hash"]]:
            raise UpdateError("The Compose configuration changed since deployment. Apply it before installing a release.")
        image = c["Config"]["Image"]
        if "@" in image or image.startswith("sha256:"):
            raise UpdateError("The updater requires a mutable local Compose image tag.")
        return {"compose": compose, "service": service, "alias": image, "old": c["Image"], "containerId": c["Id"]}

    def recreate(self, ctx, image):
        run("docker", "tag", image, ctx["alias"])
        run(*ctx["compose"], "up", "-d", "--no-deps", "--no-build", "--pull", "never", ctx["service"])

    def healthy(self, image, version=None):
        script = "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health',{signal:AbortSignal.timeout(2500)}).then(async r=>{if(!r.ok||!(await r.json()).ok)process.exit(1)}).catch(()=>process.exit(1))"
        for _ in range(30):
            try:
                if run("docker", "inspect", "-f", "{{.Image}}", self.container, timeout=6) == image:
                    run("docker", "exec", self.container, "node", "-e", script, timeout=8)
                    if not version or image_version(self.container) == version:
                        return
            except UpdateError:
                pass
            time.sleep(2)
        raise UpdateError("HomeDashboard did not pass its startup health check.")

    def recover(self, message):
        ctx = self.state.get("rollback")
        if not ctx:
            self.store("failed", message=message)
            return
        try:
            self.store("restoring", message=message)
            self.recreate(ctx, ctx["old"])
            self.healthy(ctx["old"])
            self.store("rolled_back", message=message + " The previous image was restored.", rollback=None)
        except Exception as exc:
            print(f"Rollback failed: {exc}", flush=True)
            self.store("recovery_failed", message="Automatic rollback failed. Check the host updater journal.")

    def install(self, tag, digest):
        try:
            if version_parts(tag) <= version_parts("v" + image_version(self.container)):
                raise UpdateError("This release is already installed or older than the running version.")
            url, size = get_asset(tag, digest, self.arch)
            original = self.context()
            self.store("downloading")
            with tempfile.NamedTemporaryFile(dir=self.directory, prefix="image-", suffix=".tar.gz") as archive:
                checksum = hashlib.sha256()
                received = 0
                with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "HomeDashboard-updater"}), timeout=60) as source:
                    while chunk := source.read(1024 * 1024):
                        archive.write(chunk)
                        checksum.update(chunk)
                        received += len(chunk)
                        if received > size:
                            raise UpdateError("The downloaded image exceeds the published size.")
                        percent = received * 100 // max(size, 1)
                        if percent != self.state["percent"]:
                            self.store("downloading", percent=percent)
                if received != size or "sha256:" + checksum.hexdigest() != digest:
                    raise UpdateError("The downloaded image failed checksum verification.")
                archive.flush()
                self.store("loading")
                run("docker", "load", "-i", archive.name, timeout=600)
            ref = "homedashboard-release:" + tag
            info = json.loads(run("docker", "image", "inspect", ref))[0]
            labels = info["Config"].get("Labels") or {}
            if info["Architecture"] != self.arch or labels.get("org.opencontainers.image.version") != tag[1:] or labels.get("org.opencontainers.image.source") != "https://github.com/" + REPO:
                raise UpdateError("The image architecture or release metadata does not match.")
            if self.context() != original:
                raise UpdateError("The deployment changed during download. Check for updates again.")
            run("docker", "tag", original["old"], "homedashboard-rollback:previous")
            self.store("restarting", rollback=original)
            self.recreate(original, info["Id"])
            self.store("verifying")
            self.healthy(info["Id"], tag[1:])
            self.store("installed", rollback=None, message="")
        except Exception as exc:
            print(f"Installation of {tag} failed: {exc}", flush=True)
            self.recover(str(exc) if isinstance(exc, UpdateError) else "Unable to finish the download or installation.")


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(5)
        try:
            data = json.loads(self.rfile.readline(1025))
            if data == {"action": "status"}:
                result = self.server.updater.status()
            elif isinstance(data, dict) and set(data) == {"action", "tag", "digest"} and data["action"] == "install":
                result = self.server.updater.start(data["tag"], data["digest"])
            else:
                raise UpdateError("Unknown updater request.")
        except (TypeError, ValueError, OSError, UpdateError) as exc:
            result = {"error": str(exc) if isinstance(exc, UpdateError) else "Invalid updater request."}
        self.wfile.write((json.dumps(result) + "\n").encode())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--socket", type=Path, default=Path("/run/homedashboard-updater/control.sock"))
    parser.add_argument("--state-dir", type=Path, default=Path("/var/lib/homedashboard-updater"))
    parser.add_argument("--container", default=os.environ.get("DASHBOARD_CONTAINER", "home-dashboard"))
    args = parser.parse_args()
    arch = PLATFORMS[platform.machine().lower()]
    args.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    updater = Updater(args.state_dir, args.container, arch)
    if updater.state["phase"] in ACTIVE or updater.state["phase"] == "recovery_failed":
        updater.recover("The host updater restarted during installation.")
    for orphan in args.state_dir.glob("image-*.tar.gz"):
        orphan.unlink(missing_ok=True)
    args.socket.unlink(missing_ok=True)
    with socketserver.ThreadingUnixStreamServer(str(args.socket), Handler) as server:
        os.chown(args.socket, -1, int(os.environ.get("DASHBOARD_GID", "1000")))
        os.chmod(args.socket, 0o660)
        server.updater = updater
        server.serve_forever()


if __name__ == "__main__":
    main()
