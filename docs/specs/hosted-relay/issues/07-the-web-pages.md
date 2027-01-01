# The web pages through the tunnel

Status: not planned. It belongs to the connection part, which is dropped for now.

Wave 6. Spec: [the hosted relay](../spec.md).

## What

1. Register a URL scheme of the app for a machine. A handler in Swift answers each request of a page through the tunnel, and adds the credential.
2. Open review, automations, usage and the board on that scheme, for a machine with the relay only.
3. Keep a link to another origin out of that view, as phone app issue 11 says.
4. Refuse a request that is not the page's own, by the rule of spec 5.6. WebKit sends no CORS preflight on this scheme.
5. End each request of a page when its view goes away. Give no word to a task after its stop, because WebKit throws.
6. Store `/assets/*` in the app, and decode Brotli there.
7. Add a lint rule to the web app: no Blob, File or FormData as a request body, because it arrives empty.

## Why

A page needs an origin, and the relay gives none that the phone can trust.

## Acceptance check

- Each of the four pages opens signed in, with a live update.
- The credential goes to no other origin.
- A sandboxed frame in a page reaches no `/v1/` path.
- A stream ends within 2s after the page closes.
- A second open of a page asks the runner for no asset file.

## Tests

- A link to another origin opens inside the view.
- A request with a foreign or `null` origin gets the credential.

## Dependencies

Task 6 (the phone end).
