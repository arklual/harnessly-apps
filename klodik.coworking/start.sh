#!/bin/sh
# Starts the coworking feeder with what the harnessly safe has for it: the Yandex Music token and its PIN.
# The values live only in the feeder's environment (harnessly secret run); without the token it shows the agents alone.
H="$HOME/.local/bin/harnessly"
APP="$(dirname "$(readlink -f "$0")")"
# Retry through systemd until the runtime and its safe are available.
# Do not silently start without music when the CLI is not ready during boot.
if ! NAMES="$("$H" secret list 2>/dev/null)"; then
  printf '%s\n' 'Harnessly safe is not ready; retrying startup' >&2
  exit 1
fi
NAMES="$(printf '%s\n' "$NAMES" | cut -f1)"
has() { printf '%s\n' "$NAMES" | grep -qx "$1"; }

set -- /usr/bin/python3 -I "$APP/feeder.py" --dir "$HOME/work"
if has yandex-music-token; then
  if has coworking-ym-pin; then
    exec "$H" secret run --env YM_TOKEN=yandex-music-token --env YM_PIN=coworking-ym-pin -- "$@"
  fi
  exec "$H" secret run --env YM_TOKEN=yandex-music-token -- "$@"
fi
exec "$@"
