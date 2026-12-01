#!/bin/sh
set -eu

role=${1:-}
if [ "$#" -gt 0 ]; then shift; fi
case "$role" in
  server)
    cd /opt/hypercloud/server
    exec node dist/HyperCloudServer.js "$@"
    ;;
  sync)
    cd /opt/hypercloud/sync
    exec ./appflowy_cloud "$@"
    ;;
  auth)
    cd /opt/hypercloud/auth
    ./auth migrate
    exec ./auth "$@"
    ;;
  admin)
    cd /opt/hypercloud/admin
    exec ./admin_frontend "$@"
    ;;
  gateway)
    node /opt/hypercloud/gateway/HyperCloudGateway.mjs
    exec nginx -e stderr -c /tmp/hypercloud-nginx/nginx.conf -g 'daemon off;' "$@"
    ;;
  *)
    printf '%s\n' 'Usage: hypercloud {server|sync|auth|admin|gateway}' >&2
    exit 64
    ;;
esac
