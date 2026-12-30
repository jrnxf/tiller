# 0011: The wire is plain events over HTTP and SSE, with a cursor

Status: the owner picked the option on 2026-12-19, in a review of four options. The owner approved the record for the repository on 2026-12-20.

## Question

Each app and each runner speaks one protocol. A phone app from a store updates on its own schedule, so the protocol needs a version and a check at run time. What crosses the network between two parts?

## The data

| Fact | Where |
|---|---|
| The chat protocol is 1,094 lines, the chat client 4,725 and the chat server 1,480. The UI runs on them | `chat/`, TypeScript without tests, counted on 2026-12-19 |
| The protocol has the shape of a log already: "One call gives history, then live frames, from a cursor" | `chat/protocol/session.ts` |
| The protocol is types only. Nothing checks a message at run time. zod 4 is a dependency of the repository | `chat/protocol`, `package.json` |
| The contracts of T3 Code are 37,322 lines and its client runtime is 113,392. It builds a replay cursor and a sequence for each row on top of its RPC | Its public repository at `v0.1.17` |
| The docs of Effect 4 mark its RPC modules as "unstable". A request stays open "unless ... the connection fails" | effect.website, read on 2026-12-19 |
| The TypeScript client of Durable Streams is at version 0.2 | Its announcement, read on 2026-12-19 |
| The most-reacted open bug of one phone remote tool is a stream that does not come back after a drop | Its public issue tracker, read on 2026-12-19 |

## Decision

**Grow the chat protocol of agents: plain JSON events, HTTP and SSE.**

- A thread is a list of events, each with a number. An app asks for all events after a number and then stays on the stream.
- An app reads a stream (SSE) and sends each command with an HTTP request. A runner holds one line to the hub, which the runner opens.
- A command carries an id, so a retry does not run two times.
- The events and the commands get one schema that checks each message at run time, and the protocol gets a version number.
- A stream continues from the last event after a drop. A thread stays readable when its machine is away.

The wire of this product is a log, not a set of calls. An RPC library is good at "ask and get an answer". This product needs "give me what I missed, then keep going".

## The options

| Option | Continues after a drop | A client in any language | Why it lost, or won |
|---|---|---|---|
| Plain events over HTTP and SSE | Yes, by the cursor | Yes | Picked. It exists, and it is small enough to read in one sitting. A person can watch a thread with `curl`. Each request carries its own sign-in, and a reader that stops starts again from its cursor |
| Effect RPC over one WebSocket, as T3 Code has | The app writes it | No. Each client must be an Effect program | One definition gives the client, the server and the errors at once. That fits a closed set of apps. The owner wants an open project. One long socket for everything also brings bugs of its own, such as a socket that died in sleep and gives no close event |
| A sync engine that copies rows to each app | No data | No data | A thread is a stream of small steps, not a set of rows. Nobody tested one |
| Durable Streams for the stream | Yes, by the offset | Yes | It is the cursor design of the pick as a public protocol. The protocol of tiller has a cursor already, so the gain is a standard, not a new ability. Its client is young |

## What this does not decide

How the code inside a part is written. A plain wire does not block Effect: the runner or the hub can use it behind the same JSON events, one part at a time. The reverse does not hold. A trial decides that question for the runner.

## Consequences

- The check of each message at run time is new work. It is the same work in each option.
- A client is any program that reads a stream and sends a request.

## What can reverse it

A decision that no other person will ever write a client. Effect RPC on the wire is then a fair choice.
