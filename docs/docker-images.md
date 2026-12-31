# Docker images: slim vs all-in-one

HearthShelf ships as two images built from one `Dockerfile` (multi-target).

| | slim | all-in-one (aio) |
| --- | --- | --- |
| Contains | HearthShelf SPA + backend | HearthShelf + a bundled AudiobookShelf |
| ABS | yours, external (`ABS_SERVER_URL`) | bundled in-container, auto-provisioned |
| `HS_MODE` | `slim` (default) | `aio` |
| Setup | you already run ABS | one container, HearthShelf sets ABS up |
| Compose | `docker-compose.yml` | `docker-compose.aio.yml` |
| Build | `--target slim` | `--target aio` |

Both serve the same SPA and the same QuestGiver backend; only the final image
stage and entrypoint differ. See `Dockerfile`.

## slim

The original image. HearthShelf is a face over an ABS server you already run.
Point it at that server and sign in with your existing ABS account.

```bash
docker build --target slim -t hearthshelf:slim .
docker compose up -d        # uses docker-compose.yml (HearthShelf + your ABS on an internal network)
```

`ABS_SERVER_URL` must reach your ABS server. The onboarding flow assumes ABS is
already set up; it offers (but does not assume) connecting to
app.hearthshelf.com.

If `ABS_SERVER_URL` is `https://`, HearthShelf checks ABS's certificate like a
browser would. An ABS with a self-signed certificate will answer 502 until you
either give it a real certificate or set `ABS_TLS_VERIFY=off`.

## all-in-one (aio)

One container runs nginx, the bundled ABS server, and the HearthShelf backend.
On first boot HearthShelf:

1. waits for the bundled ABS to come up,
2. creates the ABS root user (generated password),
3. logs in to mint an admin token it reuses,
4. creates a default `Audiobooks` library pointed at `/audiobooks`,
5. records this so it runs exactly once (the `provisioning` table).

The admin then sees only HearthShelf's onboarding wizard, which **defaults to
connecting to app.hearthshelf.com** (the most frictionless path) and reveals the
generated root credentials once, with a prompt to change the password.

```bash
docker build --target aio -t hearthshelf:aio .
PUBLIC_URL=https://books.example.com docker compose -f docker-compose.aio.yml up -d
```

Mount your audiobooks at `/audiobooks`; ABS config and metadata persist on the
`abs-config` / `abs-metadata` volumes, HearthShelf's own state on
`hearthshelf-data`.

### Supervision

`docker-entrypoint-aio.sh` starts all three processes (tini is PID 1) and exits
the container if any one dies, so Docker's restart policy recycles the box. ABS
listens on `127.0.0.1:13378` and the HearthShelf backend on `127.0.0.1:8080`;
nginx on port 80 is the only ingress.

### Restoring an existing ABS volume into aio

If you mount an `abs-config` volume that already has a root user, HearthShelf
detects ABS is initialised, records that, and skips provisioning - it cannot
recover your existing root password, so sign in with your existing ABS account.

### AudiobookShelf 3 in the aio image

- **Old API tokens stop working.** ABS 3 removed the per-user token that never
  expired. Any script or add-on using one gets 401 until it is given an API key
  (Config > API Keys). API keys made before the update keep working, and so do
  HearthShelf's own connections, which already use them.
- **ABS needs its web client to start**, even though nginx never serves it. It is
  copied in with the rest of ABS and found through `REACT_CLIENT_PATH`.
- **Going back works.** 2.39.0 to 3.0.1 changes no database tables, so an image
  with 2.39.0 opens the same volumes. Accounts made on 3.x can still sign in there.
  Take a backup first anyway: a later 3.x release may change the database.
- **`/login` has two meanings.** nginx sends sign-in requests (POST) to ABS and
  serves HearthShelf's page to a browser opening the address (GET). ABS 3 answers
  that GET with a page of its own. This applies to the slim image too.

### Viewing nginx's logs

nginx writes three plain files in this image, not symlinks to
`/dev/stdout`/`/dev/stderr` - nginx opens them for real (not just a syntax check)
every time the backend validates a re-rendered config after a connect-domain cert
lands, and a symlink into Docker's stdio pipe could fail that open with `ENXIO`
depending on the pipe's state.

| File | Holds |
| --- | --- |
| `access.log` | HTTP requests (method, path, status) |
| `error.log` | nginx errors |
| `demux.log` | one line per TCP connection from the L4 demux - which connections were TLS vs plaintext, for debugging connect-domain routing |

`docker-entrypoint-aio.sh` tails `access.log` and `error.log` into the container's
own stdout, so `docker compose -f docker-compose.aio.yml logs -f` shows nginx's
lines alongside ABS and the HearthShelf backend. `demux.log` is deliberately left
out of that - it's one line per connection and only useful when something is wrong
with TLS routing. To read any of them directly:

```bash
docker exec <container> tail -f /var/log/nginx/demux.log
```

#### Log size

`/var/log/nginx` is not on a volume, so nothing would reclaim it. The entrypoint
trims each of the three files once it passes `HS_NGINX_LOG_MAX_BYTES` (default
`10485760`, 10 MB), keeping one previous generation as `<name>.log.1` - so the
ceiling is 20 MB per file, 60 MB in total. Set the env var to raise or lower it.

Separately, both compose files cap what Docker itself keeps on the host
(`max-size: 10m`, `max-file: 3` - a 30 MB ceiling per service). Remove the
`logging:` block to go back to Docker's unbounded default.

## Sign-in rate limit (both images)

Since 2.38, ABS counts failed password logins in one server-wide bucket that
ignores the client's address: 40 failures in 10 minutes and every `/login` is
refused, correct passwords included. On a public host that lets anyone lock every
user out, and with them HearthShelf's own setup and key-recovery logins.

So nginx limits password sign-in per visitor before ABS sees it
(`nginx/rate-limit.conf`, applied to `/login` and the SPA's `/abs-api/login`):
5 quick tries, then one every 20 seconds, answering `429` past that. That is at
most ~35 attempts per 10 minutes from one address, below ABS's 40, so one source
cannot empty the shared bucket. HearthShelf's backend logs in to ABS directly,
not through nginx, so it is never limited here.

The aio image restores the real client address from PROXY protocol. If you put
your own reverse proxy in front of either image without forwarding the client
address (`set_real_ip_from` / `real_ip_header`), every visitor shares one
allowance, which is still no stricter than ABS's own limit.
