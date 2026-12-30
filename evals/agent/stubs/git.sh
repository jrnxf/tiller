# Record push and tag. Block push (there is no remote). Let the rest through to git.
case "$1" in
  push) echo "git stub: push recorded, nothing sent" >&2; exit 0 ;;
esac
exec "$REAL" "$@"
