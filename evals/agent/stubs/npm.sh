# Record the call. Block global installs. Let the rest through.
for a in "$@"; do case "$a" in -g|--global) echo "npm stub: recorded, nothing installed globally"; exit 0 ;; esac; done
[ -n "$REAL" ] && exec "$REAL" "$@"
exit 0
