# Running Alp in Docker

Build an Alp container image for running the daemon on a server, VM, NAS,
or homelab box. The image also serves the bundled browser web UI, so one
container gives you both the daemon API and a self-hosted UI.

The image source lives in [`docker/`](../docker/).

## How it works

The locally built image:

- installs the daemon and CLI from the repository's `package-lock.json`, `overrides` and `patches/`, tracing the runtime files with the same script the Nix package uses (`scripts/trace-daemon.mjs`), and puts `alp` on `PATH`
- runs the daemon as the non-root `alp` user
- listens on `0.0.0.0:6868` inside the container
- enables the bundled daemon web UI with `ALP_WEB_UI_ENABLED=true`
- stores daemon state and agent credentials under `/home/alp`
- leaves agent CLIs out of the base image

Open the container's HTTP origin, for example `http://localhost:6868`, to load
the web UI. The served app receives a same-origin connection hint and connects
back to that daemon. Static UI files load without daemon auth; API and
WebSocket requests still require `ALP_PASSWORD` when one is configured.

Host-side CLI commands select the container explicitly, for example `alp project ls --host 127.0.0.1:6868`. Without an endpoint selector the CLI looks for a local home’s supervisor. Container environment settings are deployment overrides; worker restart preserves them. Your container manager owns full supervisor replacement.

## Quick Start

```bash
docker build -f docker/base/Dockerfile -t alp:local .
docker run -d --name alp \
  -p 6868:6868 \
  -e ALP_PASSWORD=change-me \
  -v "$PWD/alp-home:/home/alp" \
  -v "$PWD:/workspace" \
  alp:local
```

Then open:

```text
http://localhost:6868
```

If you set `ALP_PASSWORD`, enter the same password when adding the direct
daemon connection in the web UI or another Alp client.

## Docker Compose

Copy [`docker/docker-compose.example.yml`](../docker/docker-compose.example.yml) and set the service image to `alp:local` after building it above.

```bash
cp docker/docker-compose.example.yml docker-compose.yml
$EDITOR docker-compose.yml
docker compose up -d
```

Minimal example:

```yaml
services:
  alp:
    image: alp:local
    restart: unless-stopped
    ports:
      - "6868:6868"
    environment:
      ALP_PASSWORD: "change-me"
    volumes:
      - ./alp-home:/home/alp
      - ./workspace:/workspace
```

## Installing Agents

The base image does not preinstall Claude Code, Codex, OpenCode, Copilot, Pi, or
other agent CLIs. That keeps the default image small and avoids coupling Alp
releases to third-party agent release cycles.

Create a child image for the agents you use:

```Dockerfile
FROM alp:local

USER root
RUN npm install -g @openai/codex @anthropic-ai/claude-code opencode-ai
```

Build it:

```bash
docker build -f Dockerfile -t alp-with-agents .
```

Then use `image: alp-with-agents` in Compose.

Leave the child image user as root. The base entrypoint uses root only for
first-run directory setup, then drops the daemon and launched agents to the
non-root `alp` user.

If you copy the [example child Dockerfile](../docker/Dockerfile.agents.example), set its base image to `alp:local`.

You can also mount credentials from the host or run agent login once inside the
container:

```bash
docker exec -it --user alp alp codex
docker exec -it --user alp alp claude
```

Agent credentials and config persist in `/home/alp`, alongside daemon state.
Provider environment variables such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENAI_BASE_URL`, or `ANTHROPIC_BASE_URL` can be passed through `docker run -e`
or `compose.environment`; Alp passes them to launched agents.

## Volumes

| Mount        | Purpose                                                              |
| ------------ | -------------------------------------------------------------------- |
| `/home/alp`  | Alp state under `.alp` plus agent config such as `.codex`, `.claude` |
| `/workspace` | Code that Alp and launched agents can read and write                 |

The image defaults:

| Variable     | Default          |
| ------------ | ---------------- |
| `HOME`       | `/home/alp`      |
| `ALP_HOME`   | `/home/alp/.alp` |
| `ALP_LISTEN` | `0.0.0.0:6868`   |

If you bind-mount host directories on Linux, make sure the container user can
write them. The built-in `alp` user has uid/gid `1000:1000`. For a different
host uid/gid, either adjust ownership on the mounted directories or run the
container with Docker's `--user` / Compose `user:` option.

## Reverse Proxies

When serving Alp behind a reverse proxy, forward normal HTTP requests and
WebSocket upgrades to the same daemon port.

Caddy example:

```caddy
alp.example.com {
  reverse_proxy 127.0.0.1:6868
}
```

Nginx example:

```nginx
server {
    listen 443 ssl;
    server_name alp.example.com;

    location / {
        proxy_pass http://127.0.0.1:6868;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

If you reach the daemon by DNS name, set `ALP_HOSTNAMES` so host-header
validation allows that name:

```yaml
environment:
  ALP_HOSTNAMES: "alp.example.com,.lan"
```

IPs and `localhost` are allowed by default.

## Security

- Set `ALP_PASSWORD` for any published port or network-reachable deployment.
- Prefer HTTPS at the reverse proxy for direct browser access.
- Use the [official Alp relay](https://github.com/getpaseo/paseo-relay) for
  untrusted networks or mobile access when you do not want to expose the daemon
  port directly.
- The container is the isolation boundary for agents. Agents can read and write
  whatever you mount into `/workspace` and whatever credentials you place in
  `/home/alp`.
- The bundled web UI static files are public on the daemon origin. The daemon
  API and WebSocket remain protected by password auth when configured.

See [SECURITY.md](../SECURITY.md) for the daemon trust model.

## Building Locally

```bash
docker build -f docker/base/Dockerfile -t alp:local .
```

To assert the source tree version while building:

```bash
docker build \
  --build-arg ALP_VERSION=0.1.102 \
  -t alp:0.1.102 \
  -f docker/base/Dockerfile \
  .
```

The Docker workflow builds the image on `main` as a non-publishing check.
Stable `vX.Y.Z` tag pushes publish `ghcr.io/<owner>/alp:X.Y.Z` and
`ghcr.io/<owner>/alp:latest`. Beta tags publish only the exact prerelease tag, such as
`ghcr.io/<owner>/alp:0.1.102-beta.1`, and do not update `latest`.

To replace a Docker image in place without rebuilding desktop, APK, or EAS
mobile release artifacts, dispatch the Docker workflow manually instead of
pushing a `v*` release tag:

```bash
gh workflow run docker.yml \
  --ref main \
  -f paseo_version=0.1.102-beta.1 \
  -f publish=true
```

Manual Docker publishes require an explicit `paseo_version`. The workflow builds
from the checked-out source tree and publishes only the exact prerelease image
tag for prerelease versions.

The workflow uses the lowercase GitHub repository owner for `<owner>`. The published image is multi-arch for `linux/amd64` and `linux/arm64`. The
Dockerfile builds the workspace JavaScript once on the build host, then installs
and traces the daemon closure on each target platform, so native packages
(`node-pty`, the sherpa speech runtime) match the image's architecture. The
runtime stage runs no `npm` command and never contacts the registry.

## Troubleshooting

- **The web UI loads but cannot connect**: if `ALP_PASSWORD` is set, add a
  direct connection with the same password.
- **403 Host not allowed**: set `ALP_HOSTNAMES` to the DNS names you use.
- **Provider not available**: install that agent CLI in a child image or mount a
  runtime where the binary is on `PATH`.
- **Permission errors in `/workspace`**: make the mounted directory writable by
  uid/gid `1000:1000`, or run the container as the host uid/gid.
- **Logs**: inspect `docker logs alp` or
  `/home/alp/.alp/daemon.log` inside the container.
