// Where the new thread works: the machine, the project and the branch.
import {
  branchChipLabel,
  CHECKOUT,
  checkoutLine,
  NEW_WORKTREE,
  worktreeLine,
} from "@jrnxf/tiller/chat/client"
import {
  ChevronRight,
  ChevronsUpDown,
  GitBranch,
  Monitor,
  SquareDashed,
  WifiOff,
} from "lucide-react-native"
import { StyleSheet, View } from "react-native"

import { RepoMark } from "../home/meta"
import { PickMenu, type PickGroup } from "../thread/pick-menu"
import { cardRow, RowCard } from "../ui/card"
import { Icon } from "../ui/icon"
import { PressRow } from "../ui/press"
import { Text } from "../ui/text"
import { color } from "../ui/theme"
import { useNewThreadView, type NewThreadView } from "./use-new-thread"

import type { ReactNode } from "react"

/** A menu of iOS does not search, so a long list of branches stops here. */
const MOST_BRANCHES = 40

export function PlaceCard({ onProject }: { onProject: () => void }) {
  const view = useNewThreadView()
  const { machine, machines, item, isBusy, isCold } = view
  const isOnly = machines.length < 2
  return (
    <RowCard>
      <PickMenu
        id="pick-machine"
        title="Machine"
        label={`Machine, ${machine?.name ?? "none"}`}
        disabled={isOnly || isBusy}
        groups={[
          {
            choices: machines.map((one) => ({
              value: one.key,
              label: one.name,
              line: one.isOff
                ? one.offWords
                    .replace(`${one.name} does`, "Does")
                    .replace(/\.$/, "")
                : null,
              isOn: one.key === machine?.key,
            })),
            onPick: view.pickMachine,
          },
        ]}
        style={cardRow}
      >
        <Row label="Machine" end={isOnly ? null : ChevronsUpDown}>
          <Icon as={machine?.isOff === true ? WifiOff : Monitor} />
          <Value>{machine?.name ?? "None"}</Value>
        </Row>
      </PickMenu>
      <PressRow
        testID="pick-project"
        accessibilityLabel={`Project, ${item?.label ?? "not known yet"}`}
        disabled={isBusy || item === null}
        onPress={onProject}
        style={cardRow}
      >
        <Row label="Project" end={item === null ? null : ChevronRight}>
          {item === null ? (
            isCold ? (
              <Bone width={132} />
            ) : null
          ) : (
            <>
              {item.none === true ? (
                <Icon as={SquareDashed} />
              ) : (
                <RepoMark label={item.label} />
              )}
              <Value>{item.label}</Value>
            </>
          )}
        </Row>
      </PressRow>
      {item?.none === true ? null : <BranchRow view={view} />}
    </RowCard>
  )
}

function BranchRow({ view }: { view: NewThreadView }) {
  const { pick, isBusy, isBranchFailed, machine } = view
  // The two places stay when git gives no branch: a checkout needs none.
  const branch = isBranchFailed ? null : view.branch
  if (branch === undefined || (isBranchFailed && machine?.isOff === true)) {
    // A machine that is off does not say it. Then a bone would never end.
    return (
      <View style={cardRow}>
        <Row label="Branch" end={null}>
          {machine?.isOff === true ? (
            <Value>{branchChipLabel(null, pick)}</Value>
          ) : (
            <Bone width={148} />
          )}
        </Row>
      </View>
    )
  }
  const label = branchChipLabel(branch, pick)
  const canPick = branch !== null || isBranchFailed
  const hasWorktree = canPick && branch?.noWorktree === undefined
  const from = pick.worktree ? (pick.from?.ref ?? null) : null
  const groups: PickGroup[] = [
    {
      choices: [
        {
          value: "worktree",
          label: "New worktree",
          line: worktreeLine(branch, pick),
          isOn: pick.worktree,
          isOff: !hasWorktree,
        },
        {
          value: "checkout",
          label: "This checkout",
          line: checkoutLine(branch),
          isOn: !pick.worktree,
        },
      ],
      onPick: (value) =>
        view.pickBranch(value === "worktree" ? NEW_WORKTREE : CHECKOUT),
    },
  ]
  if (branch !== null && hasWorktree && branch.branches.length > 0) {
    const base = `refs/heads/${branch.base ?? ""}`
    groups.push({
      title: "Start from",
      choices: branch.branches.slice(0, MOST_BRANCHES).map(({ name, ref }) => ({
        value: ref,
        label: name,
        isOn: pick.worktree && (from ?? base) === ref,
      })),
      onPick: (value) => {
        const one = branch.branches.find(({ ref }) => ref === value)
        // The machine fetches the default branch when the pick names none.
        view.pickBranch(
          one === undefined || value === base
            ? NEW_WORKTREE
            : { worktree: true, from: { name: one.name, ref: one.ref } },
        )
      },
    })
  }
  return (
    <PickMenu
      id="pick-branch"
      title="Branch"
      label={`Branch, ${label}`}
      disabled={!canPick || isBusy}
      groups={groups}
      style={cardRow}
    >
      <Row label="Branch" end={canPick ? ChevronsUpDown : null}>
        <Icon as={GitBranch} />
        <Value>{label}</Value>
      </Row>
    </PickMenu>
  )
}

function Row({
  label,
  end,
  children,
}: {
  label: string
  end: typeof ChevronRight | null
  children: ReactNode
}) {
  return (
    <>
      <Text look="rowTitle">{label}</Text>
      <View style={styles.value}>{children}</View>
      {end === null ? null : (
        <Icon
          as={end}
          size={end === ChevronRight ? 18 : 14}
          tone={end === ChevronRight ? "fg" : "mutedFg"}
        />
      )}
    </>
  )
}

function Value({ children }: { children: string }) {
  return (
    <Text look="rowTitle" tone="mutedFg" numberOfLines={1} style={styles.text}>
      {children}
    </Text>
  )
}

function Bone({ width }: { width: number }) {
  return <View style={[styles.bone, { width }]} />
}

const styles = StyleSheet.create({
  value: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 7,
    minHeight: 22,
  },
  text: { flexShrink: 1 },
  bone: { height: 12, borderRadius: 6, backgroundColor: color.bone },
})
