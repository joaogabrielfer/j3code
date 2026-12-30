/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { scopeProjectRef } from "@t3tools/client-runtime/environment";

import { toastManager } from "../components/ui/toast";
import { useComposerHandleContext } from "../composerHandleContext";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { j3Api } from "./j3Api";
import { runJ3, useJ3Ui } from "./j3Store";

/** Opens an empty chat outside any project. A bot is the same chat, marked before it is sent. */
export function useStartChat() {
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();
  const openDraft = useNewThreadHandler();
  const composerRef = useComposerHandleContext();
  return async (kind: "chat" | "bot") => {
    const environmentId = scratchEnvironmentId(null);
    if (environmentId === null) {
      toastManager.add({
        type: "error",
        title: "Could not start a chat",
        description: "This server is offline or has no folder for chats without a project.",
      });
      return;
    }
    const project = await openScratchProject(environmentId);
    if (project === null) return;
    const draft = await openDraft(scopeProjectRef(project.environmentId, project.id));
    if (draft === null) return;
    composerRef?.current?.focusAtEnd();
    const { draftBotId, setDraftBot } = useJ3Ui.getState();
    if (kind === "bot") {
      const bot = await runJ3("Could not start a bot", () => j3Api.makeBot(draft.threadId));
      if (bot !== null) setDraftBot(draft.threadId);
    } else if (draftBotId === draft.threadId) {
      // The unsent chat is reused, so asking for a plain one takes the bot mark off again.
      await runJ3("Could not start a chat", () => j3Api.removeBot(draft.threadId));
      setDraftBot(null);
    }
  };
}
