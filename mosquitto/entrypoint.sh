#!/bin/sh
# Bootstrap Mosquitto Dynamic Security on a fresh data volume, then start the broker.
# Existing volumes are left untouched so operator-managed credentials and ACLs persist.
set -eu

DATA_DIR="/mosquitto/data"
SEC_FILE="${DATA_DIR}/dynamic-security.json"
ADMIN_USER="${MOSQUITTO_DYNSEC_USER:-admin}"
ADMIN_PASSWORD="${MOSQUITTO_DYNSEC_PASSWORD:-}"

if [ ! -s "${SEC_FILE}" ]; then
  if [ -z "${ADMIN_PASSWORD}" ]; then
    echo "FATAL: MOSQUITTO_DYNSEC_PASSWORD must be set to bootstrap a fresh broker volume" >&2
    exit 1
  fi
  echo "Bootstrapping Mosquitto Dynamic Security registry (fresh volume)"
  mosquitto_ctrl dynsec init "${SEC_FILE}" "${ADMIN_USER}" "${ADMIN_PASSWORD}" >/dev/null
  # The dynamic-security plugin manages this file; restrict it to the broker user.
  chown 1883:1883 "${SEC_FILE}" || true
  chmod 600 "${SEC_FILE}" || true
fi

exec /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf
