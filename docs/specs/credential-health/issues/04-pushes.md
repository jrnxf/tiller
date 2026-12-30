# The pushes

Status: built in PR 363.

Wave 3. Spec: [credential health](../spec.md), section 4.6.

## What

1. The notifier handles the `credential` notice: one push at the pause, one at the resume, with the text of spec section 4.6.
2. The notifier sends no "Run failed" push for a failed run whose cause is a credential refusal while its pool is paused.
3. Update `SPEC.md` 5.12 with one line for each push.

## Why

On Dec 4 and 5 the owner got 10 failure pushes and none said "the token is dead". One push that names the fix is the alert. The resume push confirms the fix after a deploy.

## Acceptance check

- The tests below pass.
- A screenshot of each push on a phone, in the pull request. Check each first: no token, no LAN host, no personal data in frame.
- `bun preflight` passes.

## Tests

1. "a dead token sends one push for each run".
2. "a run with no session sends a Run failed push on top of the pause push".

## Dependencies

02 pause and hold. 03 the resume check, for the resume notice.

## Changes to the plan

- The pull request shows the exact title and body of each push in place of a phone screenshot. A real push needs the live push keys and a dead token on the live host, and this build touches neither. The test "a dead token sends one push for each run" asserts the same texts.
- The notifier reads the open pauses through `credentialHealth.paused`, as the executor does. It skips the "Run failed" push when `isCredentialRefusal(run.failureCause)` holds and the pool of the run is paused.
- The resume push says "1 run of 1 agent goes on." for one run. The stop time uses the short form of the UI (`14h`, `2d`), from a shared `shortDuration` that `tiller blocked` uses too.
