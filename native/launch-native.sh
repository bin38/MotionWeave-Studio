#!/bin/sh
set -eu
if [ "$#" -ne 2 ]; then
  echo '用法：EditroomRender /完整路径/Timeline.room /完整路径/成片.mp4' >&2
  exit 2
fi
runtime=$(CDPATH= cd -- "$(/usr/bin/dirname "$0")" && pwd)
job=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/mw-native.XXXXXXXX")
trap '/bin/rm -r -- "$job"' EXIT
worker=''
trap '[ -z "$worker" ] || kill -TERM "$worker" 2>/dev/null; exit 130' INT
trap '[ -z "$worker" ] || kill -TERM "$worker" 2>/dev/null; exit 143' TERM
/bin/mkdir -p "$job/home/Library/Caches" "$job/tmp"
# Keep the media process separate from preferences, caches, and agent settings
# of interactive apps. Only these fixed variables reach the child process.
/usr/bin/env -i PATH=/usr/bin:/bin HOME="$job/home" CFFIXED_USER_HOME="$job/home" \
  TMPDIR="$job/tmp" XDG_CONFIG_HOME="$job/home/config" XDG_CACHE_HOME="$job/home/Library/Caches" \
  "$runtime/EditroomRenderCore" "$1" "$2" &
worker=$!
wait "$worker"
