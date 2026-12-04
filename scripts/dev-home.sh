#!/usr/bin/env bash

default_dev_paseo_root() {
  git rev-parse --show-toplevel 2>/dev/null || pwd
}

seed_worktree_paseo_home() {
  local script_dir
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  node "$script_dir/seed-dev-home.mjs" "${ALP_DEV_SEED_HOME:-$HOME/.alp}" "$1"
}

configure_dev_daemon_config() {
  if [ -z "${ALP_LISTEN:-}" ]; then
    return
  fi

  mkdir -p "$ALP_HOME"
  node -e '
const fs = require("fs");
const [path, listen] = [process.argv[1], process.argv[2]];
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path, "utf8")); } catch {}
cfg.version = cfg.version || 1;
cfg.daemon = cfg.daemon || {};
cfg.daemon.listen = listen;
cfg.daemon.cors = cfg.daemon.cors || {};
cfg.daemon.cors.allowedOrigins = ["*"];
fs.writeFileSync(path, JSON.stringify(cfg, null, 2));
' "$ALP_HOME/config.json" "$ALP_LISTEN"
}

resolve_dev_daemon_endpoint() {
  if [ -n "${ALP_DEV_DAEMON_ENDPOINT:-}" ]; then
    echo "$ALP_DEV_DAEMON_ENDPOINT"
    return
  fi

  case "${ALP_LISTEN:-127.0.0.1:6768}" in
    0.0.0.0:*) echo "localhost:${ALP_LISTEN#0.0.0.0:}" ;;
    127.0.0.1:*) echo "localhost:${ALP_LISTEN#127.0.0.1:}" ;;
    *) echo "$ALP_LISTEN" ;;
  esac
}

configure_dev_paseo_home() {
  if [ -n "${ALP_HOME:-}" ]; then
    export ALP_HOME
    if [ -n "${ALP_DEV_SEED_HOME:-}" ]; then
      seed_worktree_paseo_home "$ALP_HOME"
    fi
    mkdir -p "$ALP_HOME"
    if [ "${ALP_DEV_MANAGED_HOME:-0}" = "1" ] || [ -n "${ALP_DEV_SEED_HOME:-}" ]; then
      configure_dev_daemon_config
    fi
    return
  fi

  export ALP_HOME
  local dev_root
  dev_root="${ALP_DEV_ROOT:-$(default_dev_paseo_root)}"
  ALP_HOME="$dev_root/.dev/alp-home"
  export ALP_DEV_MANAGED_HOME=1

  if [ -n "${ALP_DEV_SEED_HOME:-}" ]; then
    seed_worktree_paseo_home "$ALP_HOME"
  fi

  mkdir -p "$ALP_HOME"
  configure_dev_daemon_config
}

configure_dev_command_env() {
  if [ -z "${ALP_LISTEN:-}" ]; then
    if [ -n "${ALP_SERVICE_DAEMON_PORT:-}" ]; then
      export ALP_LISTEN="0.0.0.0:${ALP_SERVICE_DAEMON_PORT}"
    else
      export ALP_LISTEN="127.0.0.1:6768"
    fi
  fi

  configure_dev_paseo_home
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  if [ "$#" -gt 0 ]; then
    configure_dev_command_env
    exec "$@"
  fi

  configure_dev_paseo_home
fi
