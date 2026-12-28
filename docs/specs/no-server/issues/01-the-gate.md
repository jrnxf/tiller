# The gate

Status: built in PR 1158. The results are in [section 2.5 of the spec](../spec.md#25-results-of-the-gate). The spike is on the branch `spike/no-server-gate`, not merged. Changed from the plan: WebKit did not run, because its system libraries need a password to install. Two local reverse proxies with the certificate of a test authority were the HTTPS front, because the test machine cannot reach a front with a public certificate.

Wave 0. Spec: [tiller with no server](../spec.md), section 4.

## What

1. On a branch that never merges, build the spike of spec section 4.1: a loopback TCP listener in the runner with one fixed bearer and one cookie, the built web UI from that listener, a VAPID key pair in the data folder with a send through `web-push`, and a service worker that reports each push.
2. Run each check of section 4.2 in Chromium. Run checks 1, 2, 3 and 5 in WebKit too, when its system libraries install. Firefox is a second browser for check 4.
3. Write each result into section 2 of the spec, with the numbers. Move each proven guess out of section 2.4. That docs change is the pull request.

## Why

It settles the guesses before the door is designed.

## Acceptance check

- Each of the five checks has a recorded result: pass, fail, or not run with the reason.
- The spike branch is pushed and named in the results, and it is not merged.

## Tests

- None. The spike is thrown away.

## Dependencies

None.
