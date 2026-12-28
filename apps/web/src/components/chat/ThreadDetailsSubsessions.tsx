import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ListTreeIcon } from "lucide-react";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { useQuietThreadProjection, useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./threadDetailsPanelStyles";

/** Whether threads this thread's agent launches nest under it in the sidebar. */
export function ThreadDetailsSubsessions({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const canEdit = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const override = useQuietThreadProjection(threadRef)?.projection.thread.childThreadsAsSubsessions;
  const fallback =
    useServerConfigs().get(threadRef.environmentId)?.settings.childThreadsAsSubsessions ?? true;
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata);
  const description = gt`Nest threads this agent launches under it`;

  // Matching the setting clears the override, so the thread follows later changes to it.
  const toggle = (enabled: boolean) =>
    void updateMetadata({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        childThreadsAsSubsessions: enabled === fallback ? null : enabled,
      },
    });

  return (
    <div className={cn("flex items-center", THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS)}>
      <ListTreeIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
      <SharedTooltipTrigger
        render={<span className="min-w-0 flex-1" />}
        label={description}
        side="left"
      >
        <span className={cn("block truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          {gt`Subsessions`}
        </span>
      </SharedTooltipTrigger>
      <Switch
        checked={override ?? fallback}
        disabled={!canEdit}
        aria-label={description}
        onCheckedChange={toggle}
      />
    </div>
  );
}
