# The hidden names and the host names

Status: done, in [PR 1125](https://github.com/jrnxf/tiller/pull/1125). Item 5 (the relay) landed before it. It lands after `v0.1.0-pre.37`. The host steps 11 and 12 of spec section 7 wait for the owner.

Spec: [the tiller identifiers](../spec.md), sections 5.6, 5.9, 5.10 and 5.11.

## What

1. Each `localStorage` key of spec section 5.6 takes the prefix `tiller` in place of `agents`. No code reads an old key.
2. The Podman names of spec section 5.9 become `tiller`: the image tag `tiller-sandbox:2`, the profile image `localhost/tiller-profile`, the name prefixes `tiller-run-`, `tiller-scratch-`, `tiller-egress-` and `tiller-ws-`, the labels `tiller.*` and the slice `tiller.slice`.
3. The Postgres `application_name` values become `tiller-queue`, `tiller-queue-lock`, `tiller-access-removals` and `tiller-ticket-changes`. The `LISTEN` channels become `tiller_access_removals` and `tiller_ticket_changes`.
4. The session cookie becomes `__Host-tiller_session` (`platform/http/guards.ts:123`). No code reads the old cookie.
5. The relay Worker and its queue become `tiller-relay` (`relay/wrangler.jsonc:5`), and the relay route becomes `/tiller/` (`relay/src/index.ts:29`).
6. The page layer names become `tiller-page-layer`, `tiller-app`, `tiller-note` and `tiller-note-pending`. The example packages become `tiller-starter` and `tiller-daily-digest`, and the Vite plugins become `tiller-precompress` and `tiller-preload-fonts`.
7. `docs/host.md` names the host names of spec section 5.10 with `tiller`. It adds the one-time removal of the old containers, volumes and images, and the move of the relay (spec section 7, steps 11 and 12).
8. Change the tests that name these values. Change each doc line that names an identifier of this issue, in the older specs, the closed issue files and the decisions too (spec section 5.11).

## Why

The owner picked to rename every hidden name, with no read of the old names (spec section 9, items 9 and 10). The owner is the only user, so each cost of spec section 5.9 falls on one person, once.

## Acceptance check

- A search of the repository for the old values of spec sections 5.6 and 5.9 finds hits only in the identifiers spec and its issues.
- After issues 02, 03 and 06 land, `git grep -n -P -f docs/specs/tiller-identifiers/sweep.pattern -- docs/specs docs/decisions ':(exclude)docs/specs/tiller-identifiers'` on `main` prints only these 7 record lines, which stay (spec section 5.11):
  - `docs/decisions/0014-thread-system-plan.md:19`: item 7, "The specs use the name "agents" for now", and the option '"agents" for good', name the old name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:7`: 'used the name "agents" for now' names the old name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:17`: "GitHub redirects `jrnxf/agents` to `jrnxf/tiller`" names the old repository name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:19`: "The owner may deprecate `@jrnxf/agents`" names the old npm package as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:28`: "the owner published `@jrnxf/agents` there" names the old npm package as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:37`: the option row '"agents" for good … `bunx agents`' names the old name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:45`: "The npm package `@jrnxf/agents` gets no new version" names the old npm package as the thing that was renamed.
- `bun run test:sandbox` passes on a machine with Podman.
- A paired device signs in once after the update and stays signed in.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None new. The current tests name these values and change with them.

## Dependencies

None. Lands after `v0.1.0-pre.37`. Issues 01, 02 and 03 landed before the tag `v0.1.0-pre.36`. The host steps 11 and 12 of spec section 7 come after the deploy.
