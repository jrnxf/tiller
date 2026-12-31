# The web pages through the tunnel

Status: draft, waits for the owner.

Wave 6. Spec: [the hosted relay](../spec.md).

## What

1. Register a URL scheme of the app for a machine. A handler in Swift answers each request of a page through the tunnel, and adds the credential.
2. Open review, automations, usage and the board on that scheme, for a machine with the relay only.
3. Keep a link to another origin out of that view, as phone app issue 11 says.

If the proof of task 1 fails, this task is: show "This page opens on your own network" for such a machine.

## Why

A page needs an origin, and the relay gives none that the phone can trust.

## Acceptance check

- Each of the four pages opens signed in, with a live update.
- The credential goes to no other origin.

## Tests

- A link to another origin opens inside the view.

## Dependencies

Task 6 (the phone end). The result of task 1.
