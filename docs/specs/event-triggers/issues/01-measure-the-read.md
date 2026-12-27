# Measure the read

Status: planned.

Wave 1. Spec: [event triggers](../spec.md), sections 2.2, 2.5 and 5.3.

## What

1. On a private scratch repository, with the owner's `gh` sign-in, measure the four points that the spec could not confirm:
   - Add a label to an old issue. Read whether `updatedAt` of the issue changes, and whether the issue comes first in the list that is sorted by `UPDATED_AT`.
   - Open a pull request and push a commit with a check that fails. Read how many seconds pass until the read of spec section 5.3 shows the pull request, and until it shows the rollup `FAILURE`.
   - The CPU time and the wall time of one `gh api graphql` process, as a mean of 20 reads.
   - Whether an account with read access only can add a label. The GitHub page on repository roles gives the rule: cite it.
2. Run the read of spec section 5.3 in its final shape, with `viewer` and one branch alias, on three repositories. Record the cost and the time.
3. Write each result into spec section 2.2, with its date. Move each confirmed line out of spec section 2.5.
4. When a label does not change `updatedAt`, change spec section 5.3 in the same pull request: the labels then come from `GET /repos/{owner}/{repo}/issues/events`, and `gh api` answers a 304 with exit code 1 (measured on 2026-12-26), so the client must take that as "no change".

This task changes no product code.

## Why

The read sorts by `updatedAt`. If a label does not change it, a label on an old issue is never seen, and the plan of the read is wrong. The owner asked for a measurement of each new number.

## Acceptance check

- Spec section 2.2 holds each of the four results, with the command that gave it.
- Spec section 2.5 holds only what is still not confirmed.

## Tests

None. This task measures and writes facts.

## Dependencies

None.
