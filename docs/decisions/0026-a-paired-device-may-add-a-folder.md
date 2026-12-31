# 0026: a paired device may add a folder, while the owner lets it

Status: built. The owner picked the switch on 2026-12-31, on a page with mocks. The other picks are in this record.

This record amends rule 9 and question 7.5 of the [runner spec](../specs/runner/spec.md), and the table in section 5.3 of the [no-server spec](../specs/no-server/spec.md).

## Question

Only the socket of the Mac added a folder and set its trust mark. So a browser or a phone could start a thread only in a folder that the owner had added on the Mac. A trust mark lets the hooks of a repository run on the Mac. How does a paired device add a folder, and what keeps that step with the owner?

## Decisions

| # | Decision | Options that lost | Why |
|---|---|---|---|
| 1 | **A switch in the Mac app, off at first, for each runner**: "Paired devices may add folders" | The Mac only, as before. A paired device may always add | The owner picked it. A lost device gets no new power unless the owner gave it |
| 2 | **Only the socket changes the switch.** It lives in the settings table of the store | `door.json`, the file of the door | The door has no path that writes a setting. A JSON file is easier to change for an agent that has only a tool to write files |
| 3 | **The runner reads the switch at each add**, before the body, after it and right before the write | A check in the page. One check at the start | A page can be old or changed. An add on its way must stop when the owner turns the switch off |
| 4 | **Only an add with its mark passes the door** | The whole list | To remove a folder, or to approve a setup script or a git command, is a second kind of trust |
| 5 | **No page of another origin can add**, also not the home page that may read this machine | Let the home page add with its credential | One page of one machine shows the form. A page that the owner only visits must not reach it |
| 6 | **A link is refused at the door** | Follow it, as the socket does | The owner reads a path and trusts it. The folder behind a link is another one |
| 7 | **Folders with keys and the data of apps are refused**, at the door and in the Mac app. At first only the door refused them. The owner picked one rule for each device on 2026-12-31 | No extra rule. Each dot folder. The door only | A mark there lets an agent work beside the keys. Some owners keep a repository in a dot folder. So there is one list of names, in `runner/repositories/private-folders.ts` |
| 8 | **A refusal names only the path that was sent.** While the switch is off, there is one answer for each path | The full cause, as on the socket | A device must not read the folders of the Mac from the refusals |

## Consequences

- A paired device could already send a message to an agent, and that agent runs commands as the owner (decision 0007). With the switch on, the device can also choose where.
- With the switch on, a device can test one path at a time and learn whether it is a folder. It never gets a list.
- An agent with no sandbox on the Mac can reach the socket. It could add a folder before, and it can turn the switch on now. The switch gives it nothing that it did not have.
- A folder that a device added stays trusted when the switch goes off. The owner removes it on the Mac.

## Limits of the private folders

- The list holds the usual tools. A tool that is not on it, or that keeps its keys in a place that the owner chose, is not covered.
- A private folder that is a link is refused at its target too, with each folder in it. **The folder above a target stays allowed**: with `~/.azure` linked to `~/dotfiles/ssh`, the owner or a device can add `~/dotfiles`, and a thread there can read `ssh`. The option that lost refuses it, and then a repository of dotfiles does not work.
- A project in a cloud drive on a Mac, or in the worktrees of the Codex app, Cursor or OpenCode, is allowed, although `~/Library`, `~/.codex`, `~/.cursor` and `~/.local/share/opencode` are private. The folder of another app in iCloud (`~/Library/Mobile Documents/<app>`) is refused.
- A folder that had its mark before the Mac app got this rule keeps it.
- Only links of folders count. A key file in `~/dotfiles` that a link in `~/.ssh` leads to does not make its folder private.

## Limits of the data

The app does not count how often the owner wanted a folder from a browser. The switch rests on the owner's own answer.
