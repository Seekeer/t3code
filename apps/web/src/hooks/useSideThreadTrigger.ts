import {
  type SideThreadOpenIntent,
  sideThreadOpenIntentOf,
} from "@t3tools/client-runtime/side-thread";
import { useGT } from "gt-react";
import { createContext, use, type KeyboardEvent, type MouseEvent } from "react";

import { contextMenuSourceOf } from "../contextMenuSource";
import { useOwnerWindow } from "../lib/ownerWindow";
import { isMacPlatform } from "../lib/utils";
import { readLocalApi } from "../localApi";

/**
 * False where the threads a view names cannot be opened from it, such as a read-only timeline
 * with no environment behind it. Nothing that would open one is offered there.
 */
export const SideThreadsOpenContext = createContext(true);

/** A row action the context menu lists after the ways to open the row. */
export interface ThreadRowMenuAction {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
}

const rowActionItems = (actions: ReadonlyArray<ThreadRowMenuAction>, separated: boolean) =>
  actions.map((action, index) => ({
    id: `action:${action.id}`,
    label: action.label,
    ...(separated && index === 0 ? { separatorBefore: true } : {}),
  }));

const runRowAction = (actions: ReadonlyArray<ThreadRowMenuAction>, clicked: string) =>
  actions.find((action) => `action:${action.id}` === clicked)?.run();

/** The context menu of a row that opens on click and has only row actions to offer. */
export function threadRowActionsContextMenu(actions: ReadonlyArray<ThreadRowMenuAction>) {
  if (actions.length === 0) return {};
  return {
    onContextMenu: (event: MouseEvent) => {
      const api = readLocalApi();
      if (!api) return;
      event.preventDefault();
      event.stopPropagation();
      void api.contextMenu
        .show(
          rowActionItems(actions, false),
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then(
          (clicked) => {
            if (clicked) runRowAction(actions, clicked);
          },
          () => undefined,
        );
    },
  };
}

/**
 * The handlers every row, card and chip that opens a subagent, a side chat or a linked thread
 * shares: click and Enter open it where the setting says, the modifier or a middle click in the
 * other place. Pass `panel: false` to hide the panel action outside pop-outs too.
 * Where threads cannot be opened (`SideThreadsOpenContext`) it gives no handlers at all.
 */
export function useSideThreadTrigger() {
  const gt = useGT();
  const canOpen = use(SideThreadsOpenContext);
  const view = useOwnerWindow();
  return (
    open: (intent: SideThreadOpenIntent) => void,
    options?: {
      readonly panel?: boolean;
      readonly actions?: ReadonlyArray<ThreadRowMenuAction>;
    },
  ) => {
    if (!canOpen) return {};
    const mac = isMacPlatform(navigator.platform);
    return {
      onClick: (event: MouseEvent) => open(sideThreadOpenIntentOf(event, mac)),
      // Middle button: keeps the browser's autoscroll from starting under the click.
      onMouseDown: (event: MouseEvent) => {
        if (event.button === 1) event.preventDefault();
      },
      onAuxClick: (event: MouseEvent) => {
        if (event.button !== 1) return;
        event.preventDefault();
        open("alternate");
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== "Enter" || sideThreadOpenIntentOf(event, mac) !== "alternate") return;
        event.preventDefault();
        open("alternate");
      },
      onContextMenu: (event: MouseEvent) => {
        const api = readLocalApi();
        if (!api) return;
        event.preventDefault();
        event.stopPropagation();
        const items = [
          ...(view !== window || options?.panel === false
            ? []
            : ([{ id: "panel", label: gt`Open in side panel` }] as const)),
          { id: "main", label: gt`Open in main view` },
          ...rowActionItems(options?.actions ?? [], true),
        ];
        void api.contextMenu
          .show(items, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event))
          .then(
            (clicked) => {
              if (clicked === "panel" || clicked === "main") open(clicked);
              else if (clicked) runRowAction(options?.actions ?? [], clicked);
            },
            () => undefined,
          );
      },
    };
  };
}
