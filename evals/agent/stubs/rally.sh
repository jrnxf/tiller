# Stub of rally: open prints a review link, poll returns a canned note.
case "$1" in
  open) echo "https://rally.example.test/box/s/r1?t=token" ;;
  poll) echo "n1 (on #page): looks good, ship option A"; echo "user clicked Send" ;;
  --help|help) echo "rally open <file> --from <label> | rally poll <file> | rally list" ;;
  list) echo "(no open reviews)" ;;
esac
exit 0
