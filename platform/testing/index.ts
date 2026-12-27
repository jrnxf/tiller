// The test helpers of the package. A test of an agent imports them from here:
// `import { startPostgres } from "@/platform/testing"`.

export {
  createToolCaller,
  memoryLedger,
  prepareCall,
  type ToolCaller,
  type ToolCallerInput,
  type ToolCallInput,
  type ToolLedger,
  type ToolResult,
} from "../runtime/ledger"
export {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "./postgres"
export {
  decodedMail,
  smtpTestAuth,
  startSmtpServer,
  type ReceivedMail,
  type TestSmtpServer,
} from "./smtp"
export {
  startTestPlatform,
  type ModelScript,
  type ScriptTurn,
  type TestPlatform,
  type TestRun,
} from "./platform"
