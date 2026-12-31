import {
  type Editor,
  type OpenInEditorResult,
  type ShellApi,
} from "../contract"
import { invoke } from "./invoke"

export const editorCalls: Pick<
  ShellApi,
  "listEditors" | "openInEditor" | "showThreadHome" | "showProjectFolder"
> = {
  listEditors: () => invoke("listEditors") as Promise<Editor[]>,
  openInEditor: (request) =>
    invoke("openInEditor", request) as Promise<OpenInEditorResult>,
  showThreadHome: (thread) =>
    invoke("showThreadHome", thread) as Promise<OpenInEditorResult>,
  showProjectFolder: (thread) =>
    invoke("showProjectFolder", thread) as Promise<OpenInEditorResult>,
}
