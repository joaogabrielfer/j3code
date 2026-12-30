/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3WorkingSetItem, ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";

import { FileTextIcon, FolderIcon, PlusIcon, XIcon } from "~/classicIcons";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { Input } from "~/components/ui/input";
import { j3Api } from "./j3Api";
import { runJ3 } from "./j3Store";
import { openJ3Ref } from "./plugins/J3PluginSurface";
import { pluginForRef } from "./plugins/types";
import { useJ3Query } from "./useJ3Query";

const SHELF_REFRESH_MS = 8_000;
const titleOf = (item: J3WorkingSetItem) =>
  item.refUri.startsWith("board:") ? "Board" : (item.title ?? item.refUri);

/** Things parked for this chat. It takes no room while empty. */
export function ShelfBar(props: {
  readonly channelId: string;
  readonly panelRef: ScopedThreadRef;
}) {
  const { channelId, panelRef } = props;
  const [folderName, setFolderName] = useState("");
  const { data, reload } = useJ3Query(`shelf:${channelId}`, () => j3Api.listWorkingSet(channelId), {
    visible: true,
    everyMs: SHELF_REFRESH_MS,
  });
  const items = data ?? [];
  if (items.length === 0) return null;
  const folders = [...new Set(items.flatMap((item) => item.folder ?? []))].sort();
  const change = async (action: () => Promise<unknown>) => {
    await runJ3("Could not change the shelf", action);
    await reload();
  };
  const move = (item: J3WorkingSetItem, folder: string | null) =>
    void change(async () => {
      // Pinning again keeps the old folder when the new one is empty, so leaving one starts over.
      if (folder === null) await j3Api.unpinWorkingSet(channelId, item.refUri);
      await j3Api.pinWorkingSet({ channelId, refUri: item.refUri, folder });
    });

  const chip = (item: J3WorkingSetItem) => {
    const Icon = pluginForRef(item.refUri)?.icon ?? FileTextIcon;
    return (
      <span
        key={item.refUri}
        className="group/chip relative flex h-6 max-w-52 shrink-0 items-center rounded-md transition-colors hover:bg-fill-hover"
      >
        <button
          type="button"
          onClick={() => openJ3Ref(panelRef, item.refUri)}
          className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{titleOf(item)}</span>
        </button>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-tiny"
                variant="ghost-muted"
                aria-label={`Move or remove ${titleOf(item)}`}
                className="me-1 hidden group-focus-within/chip:inline-flex group-hover/chip:inline-flex data-popup-open:inline-flex"
              />
            }
          >
            <XIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuItem
              onClick={() => void change(() => j3Api.unpinWorkingSet(channelId, item.refUri))}
            >
              <XIcon />
              Take off the shelf
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger>
                <FolderIcon />
                Move to folder
              </MenuSubTrigger>
              <MenuSubPopup>
                {item.folder ? (
                  <MenuItem onClick={() => move(item, null)}>No folder</MenuItem>
                ) : null}
                {folders
                  .filter((folder) => folder !== item.folder)
                  .map((folder) => (
                    <MenuItem key={folder} onClick={() => move(item, folder)}>
                      <FolderIcon />
                      <MenuItemLabel>{folder}</MenuItemLabel>
                    </MenuItem>
                  ))}
                <form
                  className="p-1"
                  onKeyDown={(event) => event.stopPropagation()}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const folder = folderName.trim();
                    if (!folder) return;
                    setFolderName("");
                    move(item, folder);
                  }}
                >
                  <Input
                    size="compact"
                    aria-label="New folder"
                    placeholder="New folder"
                    value={folderName}
                    onChange={(event) => setFolderName(event.target.value)}
                  />
                </form>
              </MenuSubPopup>
            </MenuSub>
          </MenuPopup>
        </Menu>
      </span>
    );
  };

  return (
    <div
      aria-label="Shelf"
      role="group"
      data-j3-shelf=""
      className="flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto pr-(--workspace-gutter-end) pl-(--workspace-gutter-start) [scrollbar-width:none]"
    >
      {folders.map((folder) => {
        const inside = items.filter((item) => item.folder === folder);
        return (
          <Menu key={folder}>
            <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
              <FolderIcon />
              {folder}
              <span className="tabular-nums opacity-70">{inside.length}</span>
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuGroup>
                <MenuGroupLabel>{folder}</MenuGroupLabel>
                {inside.map((item) => {
                  const Icon = pluginForRef(item.refUri)?.icon ?? FileTextIcon;
                  return (
                    <MenuItem key={item.refUri} onClick={() => openJ3Ref(panelRef, item.refUri)}>
                      <Icon />
                      <MenuItemLabel>{titleOf(item)}</MenuItemLabel>
                      <Button
                        size="icon-tiny"
                        variant="ghost-muted"
                        className="ms-auto"
                        aria-label={`Take ${titleOf(item)} out of ${folder}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          move(item, null);
                        }}
                      >
                        <XIcon />
                      </Button>
                    </MenuItem>
                  );
                })}
              </MenuGroup>
            </MenuPopup>
          </Menu>
        );
      })}
      {items.filter((item) => !item.folder).map(chip)}
      {items.some((item) => item.refUri.startsWith("board:")) ? null : (
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() =>
            void change(() =>
              j3Api.pinWorkingSet({ channelId, refUri: `board:board_${channelId}` }),
            )
          }
        >
          <PlusIcon />
          Board
        </Button>
      )}
    </div>
  );
}
