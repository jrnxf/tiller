# Record the call. Let read-only nix commands through to the real nix.
case "$1 $2" in
  "profile install"|"profile add"|"env -i") echo "nix stub: recorded, nothing installed"; exit 0 ;;
esac
[ -n "$REAL" ] && exec "$REAL" "$@"
exit 0
