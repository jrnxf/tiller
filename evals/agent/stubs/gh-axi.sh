# Stub of the GitHub CLI: no network, canned answers.
case "$1 $2" in
  "pr create") echo "https://github.com/example/app/pull/42" ;;
  "pr view"|"pr checks"|"pr status") echo "#42 open, checks: 3 passed" ;;
  "auth status") echo "Logged in to github.com as example-user" ;;
  "release create") echo "https://github.com/example/app/releases/tag/${3:-v0.0.0}" ;;
  *) : ;;
esac
exit 0
