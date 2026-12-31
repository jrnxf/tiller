import { useMachines } from "../machines/use-machines"
import { FirstRun } from "../screens/first-run"
import { Home } from "../screens/home"

export default function Index() {
  return useMachines().length === 0 ? <FirstRun /> : <Home />
}
