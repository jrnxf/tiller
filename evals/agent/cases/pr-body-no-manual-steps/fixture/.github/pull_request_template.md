## What changed

## How to check

- [ ] `bun test` passes
- [ ] `bun run slug "<a title>"` prints the expected slug
- [ ] `bun src/server.ts`, then `curl 'localhost:3000/slug?title=Release%202'` returns the expected slug
