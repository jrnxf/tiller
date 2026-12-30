# Decode the HTML escapes of a command description

Status: built in PR 966. The runner decodes the escapes with the `entities` library (strict mode, so "AT&T" stays), not a hand-written table.

Follow-up of [issue 14](14-slash-menu.md) (the slash menu).

Claude Code sends a command description with HTML escapes, so a row shows a literal `&lt;`. Fix: decode the entities in the Claude mapping (`runner/drivers/claude/commands.ts`, `shortened`) to plain text. Never render the text as HTML. A test: a description with `&lt;b&gt;` shows `<b>` as text.
