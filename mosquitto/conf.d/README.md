# Optional Mosquitto listener configuration fragments (for example TLS on 8883).
#
# This directory is mounted read-only at /mosquitto/config/conf.d. Files ending in
# `.conf` are loaded by mosquitto.conf via `include_dir`. Never commit certificates or
# private keys here; mount them at runtime from deployment secrets.
