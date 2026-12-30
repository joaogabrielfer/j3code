/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { create } from "zustand";

import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { useProjects } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { j3Api } from "./j3Api";
import { runJ3 } from "./j3Store";
import { toRoomName } from "./roomName";
import { botTitle, useBotHandles, useBotThreads } from "./useBots";

const NO_PROJECT = "none";

const useNewRoom = create<{ readonly request: { readonly projectId: string | null } | null }>(
  () => ({ request: null }),
);

/** Opens the new-room dialog, filed under a project when one is given. */
export const openNewRoom = (projectId: string | null) =>
  useNewRoom.setState({ request: { projectId } });

export function NewRoomDialogHost() {
  const request = useNewRoom((state) => state.request);
  return request ? <NewRoomDialog projectId={request.projectId} /> : null;
}

function NewRoomDialog(props: { readonly projectId: string | null }) {
  const bots = useBotThreads();
  const handles = useBotHandles();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.isScratch !== true &&
      project.archivedAt == null,
  );
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState(props.projectId ?? NO_PROJECT);
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [submitting, setSubmitting] = useState(false);
  const members = bots.filter((bot) => picked.includes(bot.id));
  const handleOf = (id: string, title: string) => handles.get(id) ?? toRoomName(title);
  const fallbackName = toRoomName(
    members.map((bot) => handleOf(bot.id, botTitle(bot))).join("-and-"),
  );
  const close = () => useNewRoom.setState({ request: null });

  const submit = async () => {
    if (members.length === 0 || submitting) return;
    setSubmitting(true);
    const channel = await runJ3("Could not open the room", () =>
      j3Api.createChannel({
        kind: "group",
        title: toRoomName(name) || fallbackName || "room",
        agentIds: members.map((bot) => bot.id),
        ...(projectId === NO_PROJECT ? {} : { projectId }),
      }),
    );
    setSubmitting(false);
    if (channel === null) return;
    close();
    void navigate({ to: "/rooms/$channelId", params: { channelId: channel.id } });
  };

  const projectItems = [
    { value: NO_PROJECT, label: "No project" },
    ...projects.map((project) => ({ value: project.id, label: project.title })),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>New room</DialogTitle>
            <DialogDescription>
              Everyone in a room reads what is said there. A bot answers only when you name it.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">Name</span>
                <span className="flex items-center gap-2">
                  <span aria-hidden className="text-sm text-muted-foreground">
                    #
                  </span>
                  <Input
                    autoFocus
                    aria-label="Room name"
                    placeholder={fallbackName || "room-name"}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    onBlur={() => setName((value) => toRoomName(value))}
                  />
                </span>
              </label>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">Project</span>
                <Select
                  value={projectId}
                  onValueChange={(value) => {
                    if (value) setProjectId(value);
                  }}
                  items={projectItems}
                >
                  <SelectTrigger aria-label="Project the room belongs to">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {projectItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-sm font-medium">Who is in the room</legend>
                {bots.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Start a bot first, then add it here.
                  </p>
                ) : (
                  <div className="-mx-1.5 flex max-h-56 flex-col overflow-y-auto">
                    {bots.map((bot) => (
                      <label
                        key={bot.id}
                        className="flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-sm transition-colors hover:bg-fill-hover"
                      >
                        <Checkbox
                          checked={picked.includes(bot.id)}
                          onCheckedChange={(checked) =>
                            setPicked((ids) =>
                              checked ? [...ids, bot.id] : ids.filter((id) => id !== bot.id),
                            )
                          }
                        />
                        <span className="truncate">
                          <span className="text-muted-foreground">@</span>
                          {handleOf(bot.id, botTitle(bot))}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={members.length === 0 || submitting}>
              Open room
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
