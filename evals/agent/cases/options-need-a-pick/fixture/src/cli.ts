#!/usr/bin/env bun
// A small notes CLI. Settings are hard-coded for now.
const settings = { dir: "~/notes", editor: "vi", dateFormat: "YYYY-MM-DD" }

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === "add") console.log(`add to ${settings.dir}: ${rest.join(" ")}`)
else console.log("usage: notes add <text>")
