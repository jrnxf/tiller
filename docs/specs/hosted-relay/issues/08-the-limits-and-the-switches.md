# The limits and the switches

Status: accepted. The alerts part is next. The connection part waits for Cloudflare (spec 11).

Wave 6. Spec: [the hosted relay](../spec.md).

## What

1. Add each limit of spec 5.9 to the relay, with the reason in the answer.
2. The app and the Mac app show the reason, such as "This machine sent too much today".
3. Add the list of blocked machines, the switch for new machines and the switch for the connection part.
4. Remove a machine after 90 days with no runner.
5. Add a health address with no data of a machine.
6. Write the steps for the owner: the budget alarm, a firewall rule, a new Apple key after a theft.

## Why

With no account the relay cannot block a person. Limits and switches are what it has.

## Acceptance check

- A machine past each limit gets the right refusal, and a normal machine is not slowed.
- Each switch works with no deploy.
- A machine at its limits costs what spec 5.9 says, with the measured numbers of task 1.

## Tests

- A machine over its limit of frames still passes frames.
- A blocked machine connects.
- A limit of one machine slows another machine.

## Dependencies

Task 2.
