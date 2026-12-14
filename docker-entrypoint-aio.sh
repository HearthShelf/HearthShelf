#!/bin/sh
# All-in-one entrypoint: run nginx, the bundled AudiobookShelf server, and the
# HearthShelf backend in one container. nginx is the only ingress (port 80); ABS
# listens on 127.0.0.1:13378 and HearthShelf's backend on 127.0.0.1:8080, both
# reached only through nginx. tini (PID 1) reaps children; this script supervises
# them and exits if any one dies, so Docker's restart policy recycles the box.
set -e

# --- hs.direct: pick up a previously provisioned cert + public URL ------------
# hs.direct cert ACQUISITION lives in the HearthShelf backend now (it runs at the
# pairing moment and on boot, because the control-plane credentials only exist
# after pairing - see server/lib/hsdirect.js). Here we just consume what the
# backend persisted on a prior run: if a cert + stable host already exist, use the
# synthesized PUBLIC_URL and enable the :443 block below. A freshly-paired box
# gets its cert from the backend within seconds and serves :443 after the backend
# reloads nginx (or on the next restart). No env var required - it just works once
# paired, unless the admin set HSDIRECT_DISABLED.
if [ -f /config/hsdirect/stable_host ]; then
  HSDIRECT_STABLE_HOST="$(cat /config/hsdirect/stable_host)"
  export HSDIRECT_STABLE_HOST
fi
# Only let hs.direct drive PUBLIC_URL when the admin hasn't set their own. Their
# own domain is preferred; hs.direct stays the monitored fallback (see the
# control-plane fallback logic). If PUBLIC_URL is unset, use the hs.direct one.
if [ -z "${PUBLIC_URL:-}" ] && [ -f /config/hsdirect/public_url ]; then
  PUBLIC_URL="$(cat /config/hsdirect/public_url)"
  export PUBLIC_URL
fi

# Shared bits both the HTTP and HTTPS server blocks include.
export HS_APP_ORIGIN="${HS_APP_ORIGIN:-https://app.hearthshelf.com}"

# Normalize ABS_SERVER_URL (strip trailing slashes) - see docker-entrypoint.sh.
# A trailing slash makes proxy_pass illegal inside the regex location and nginx
# refuses to start.
while [ "${ABS_SERVER_URL}" != "${ABS_SERVER_URL%/}" ]; do
  ABS_SERVER_URL="${ABS_SERVER_URL%/}"
done
export ABS_SERVER_URL

# SNI name for upstream TLS - see docker-entrypoint.sh. AIO's ABS is local http,
# so proxy_ssl_* is inert here, but the shared abs_proxy.conf references the var
# and envsubst would otherwise blank it out.
ABS_SERVER_HOST="$(printf '%s' "${ABS_SERVER_URL}" | sed -e 's#^[a-z]*://##' -e 's#/.*$##' -e 's#:[0-9]*$##')"
export ABS_SERVER_HOST

# Upstream certificate check for an https ABS_SERVER_URL (abs_proxy.conf).
# Defaults to on; ABS_TLS_VERIFY=off is the escape hatch for a self-signed ABS.
case "${ABS_TLS_VERIFY:-on}" in
  off|OFF|false|0|no) ABS_TLS_VERIFY=off ;;
  *) ABS_TLS_VERIFY=on ;;
esac
export ABS_TLS_VERIFY


# Browser-facing scheme from PUBLIC_URL - see docker-entrypoint.sh.
PUBLIC_SCHEME="$(printf '%s' "${PUBLIC_URL}" | sed -n 's#^\([a-z][a-z0-9+.-]*\)://.*#\1#p')"
[ -n "${PUBLIC_SCHEME}" ] || PUBLIC_SCHEME='$scheme'
export PUBLIC_SCHEME

envsubst '${ABS_SERVER_URL} ${PUBLIC_URL} ${ABS_SERVER_HOST} ${PUBLIC_SCHEME} ${ABS_TLS_VERIFY}' \
  < /etc/nginx/templates/abs_proxy.conf.template \
  > /etc/nginx/abs_proxy.conf
cp /etc/nginx/templates/upgrade-map.conf /etc/nginx/conf.d/upgrade-map.conf
envsubst '${HS_APP_ORIGIN}' \
  < /etc/nginx/templates/cors-map.conf.template \
  > /etc/nginx/conf.d/cors-map.conf

# SINGLE-PORT model (Plex-style): the container listens on ONE port (:80, mapped
# to the host's WebUI port, e.g. 9277). Before a cert exists we serve plain HTTP
# there for LAN access. Once hs.direct has provisioned a cert, a stream TLS-detect
# demux serves BOTH plain-HTTP LAN access AND connect-domain HTTPS on that same
# port. The render decision lives in render-hsdirect.sh so the backend can re-run
# the SAME logic when a cert lands at pairing time and reload nginx.
/usr/local/bin/render-hsdirect.sh
# Safety net: if the rendered config is somehow invalid, fall back to plain HTTP so
# the box ALWAYS comes up with LAN access rather than nginx refusing to start. The
# cert-present render is validated at build time, so this should never trigger.
if ! nginx -t >/dev/null 2>&1; then
  echo "[aio] WARNING: rendered nginx config failed validation - falling back to plain HTTP for LAN access"
  cp /etc/nginx/nginx.conf.stock /etc/nginx/nginx.conf
  envsubst '${ABS_SERVER_URL} ${PUBLIC_URL} ${HS_APP_ORIGIN}' \
    < /etc/nginx/templates/default.conf.template \
    > /etc/nginx/conf.d/default.conf
  rm -f /etc/nginx/conf.d/hsdirect-ssl.conf /etc/nginx/hsdirect-http.conf /etc/nginx/hsdirect-ssl.conf
fi

# --- bundled AudiobookShelf ---
# ABS reads PORT/CONFIG_PATH/METADATA_PATH from the environment. We keep these
# in ABS_*-prefixed vars in the image so they never collide with HearthShelf's
# own config, then map them in just for the ABS process.
#
# ROUTER_BASE_PATH="" runs ABS at the origin ROOT instead of its /audiobookshelf
# default. nginx already proxies ABS at root (/api, /auth, /socket.io ... with no
# /audiobookshelf prefix), so this aligns ABS's router mount with how we proxy it.
# It also makes ABS's OIDC web-callback validator (isValidWebCallbackUrl) accept a
# relative callback like /hs/hosted/connect-return: that check requires the
# callback path to start with RouterBasePath, and /audiobookshelf would reject our
# HearthShelf-served relay path. Empty base path -> the check is just startsWith('/').
start_abs() {
  echo "[aio] starting AudiobookShelf on :${ABS_PORT} (root base path)"
  (
    cd /abs
    PORT="${ABS_PORT}" \
    CONFIG_PATH="${ABS_CONFIG_PATH}" \
    METADATA_PATH="${ABS_METADATA_PATH}" \
    ROUTER_BASE_PATH="" \
    SOURCE=docker \
    NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--require /usr/local/lib/hearthshelf/abs-sqlite-busy-timeout.cjs --require /usr/local/lib/hearthshelf/abs-no-duplicate-items.cjs" \
    exec node index.js
  ) &
  ABS_PID=$!
}
start_abs

# --- HearthShelf backend ---
echo "[aio] starting HearthShelf backend on :8080"
QG_PORT=8080 node /app/server/index.js &
HS_PID=$!

# --- nginx ---
# nginx's logs are plain files in this image (not symlinks to /dev/stdout|stderr -
# see the Dockerfile comment for why), so its lines no longer reach `docker logs`
# on their own. Tail the two that are worth having there; demux.log (one line per
# TCP connection, only useful when debugging connect-domain TLS routing) stays on
# disk. See docs/docker-images.md for viewing any of them directly.
tail -F /var/log/nginx/access.log /var/log/nginx/error.log 2>/dev/null &
TAIL_PID=$!

# Nothing rotates these files - /var/log/nginx is not on a volume, so left alone
# they grow in the container's writable layer forever. Trim each one past the cap,
# keeping a single previous generation as .1 (so the ceiling is 2x the cap per
# file). This is logrotate's copytruncate strategy, chosen over `nginx -s reopen`
# on purpose: reopen re-parses the config and re-opens the log files, which is the
# exact operation whose ENXIO failure mode the Dockerfile comment documents.
# Truncation needs no signal at all - nginx opens its logs O_APPEND, so writes
# resume at offset 0 with no sparse gap, and `tail -F` picks the file back up.
HS_NGINX_LOG_MAX_BYTES="${HS_NGINX_LOG_MAX_BYTES:-10485760}"
(
  while sleep 300; do
    for f in /var/log/nginx/access.log /var/log/nginx/error.log /var/log/nginx/demux.log; do
      sz=$(stat -c %s "$f" 2>/dev/null || echo 0)
      [ "$sz" -gt "$HS_NGINX_LOG_MAX_BYTES" ] || continue
      cp "$f" "$f.1" 2>/dev/null && : > "$f"
    done
  done
) &
TRIM_PID=$!
echo "[aio] starting nginx on :80"
nginx -g 'daemon off;' &
NGINX_PID=$!

# Supervise: if any process exits, stop the others and exit non-zero so Docker
# restarts the whole container (simplest correct behavior for a single-box app).
# `wait -n` isn't reliable in busybox ash, so poll each PID with `kill -0`.
# TAIL_PID and TRIM_PID are housekeeping (a log forwarder and the log trimmer),
# not supervised services - they're cleaned up on exit but never themselves
# trigger a restart of the other three.
term() {
  kill "$ABS_PID" "$HS_PID" "$NGINX_PID" "$TAIL_PID" "$TRIM_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap 'term; exit 0' TERM INT

#
# ABS is the exception: it is a third-party Node process that can die on its own
# (an unhandled error mid-request), and nginx + the HearthShelf backend are fine
# without it. Restart it in place rather than dropping the whole box. If it keeps
# dying (more than 5 exits inside 2 minutes) something is genuinely wrong, so fall
# through and let the container exit.
ABS_RESTARTS=0
ABS_WINDOW_START=$(date +%s)
while kill -0 "$HS_PID" 2>/dev/null \
   && kill -0 "$NGINX_PID" 2>/dev/null; do
  if ! kill -0 "$ABS_PID" 2>/dev/null; then
    wait "$ABS_PID" 2>/dev/null || true
    now=$(date +%s)
    if [ $((now - ABS_WINDOW_START)) -gt 120 ]; then
      ABS_RESTARTS=0
      ABS_WINDOW_START=$now
    fi
    ABS_RESTARTS=$((ABS_RESTARTS + 1))
    if [ "$ABS_RESTARTS" -gt 5 ]; then
      echo "[aio] AudiobookShelf keeps crashing; giving up"
      break
    fi
    echo "[aio] AudiobookShelf exited unexpectedly; restarting (${ABS_RESTARTS}/5)"
    sleep 2
    start_abs
  fi
  sleep 2
done

echo "[aio] a supervised process exited; shutting down container"
term
exit 1
