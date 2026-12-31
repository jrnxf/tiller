import { useMachines } from "../machines/use-machines"
import { FirstRun } from "../screens/first-run"
import { Machines } from "../screens/machines"

/** Home comes here later. Until then a paired phone opens on Machines. */
export default function Index() {
  return useMachines().length === 0 ? <FirstRun /> : <Machines />
}
