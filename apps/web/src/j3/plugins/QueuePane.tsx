/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3QueueTask, J3QueueTaskStatus } from "@t3tools/contracts";
import { useState } from "react";

import {
  BookmarkIcon,
  RobotIcon,
  CheckCircle2Icon,
  CircleDotDashedIcon,
  CircleIcon,
  CircleSlashIcon,
  ArrowUpCircleIcon,
  LinkIcon,
  ListTodoIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Trash2Icon,
} from "~/classicIcons";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3, useJ3Workspace } from "../j3Store";
import { useBotName } from "../useBots";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { RowActions, PANE_ROW_CLASS, PaneBody, PaneEmpty, PaneHeader } from "./PaneParts";

const STATUSES = [
  { id: "claimed", label: "In progress", icon: CircleDotDashedIcon, tone: "text-info-foreground" },
  { id: "blocked", label: "Blocked", icon: CircleSlashIcon, tone: "text-warning-foreground" },
  { id: "todo", label: "To do", icon: CircleIcon, tone: "text-muted-foreground" },
  { id: "done", label: "Done", icon: CheckCircle2Icon, tone: "text-success-foreground" },
] as const satisfies ReadonlyArray<{ readonly id: J3QueueTaskStatus } & Record<string, unknown>>;

const HIGH_PRIORITY = 5;

export function QueuePane(props: J3PaneProps) {
  const { channelId, refUri, visible } = props;
  const [title, setTitle] = useState("");
  const { data, error, loading, reload } = useJ3Query(
    `queue:${channelId}`,
    () => j3Api.listQueueTasks({ channelId }),
    { visible },
  );
  const tasks = data ?? [];
  const change = async (action: () => Promise<unknown>) => {
    await runJ3("Could not change the task", action);
    await reload();
  };
  const add = () => {
    const next = title.trim();
    if (!next) return;
    setTitle("");
    void change(() => j3Api.addQueueTask({ channelId, title: next }));
  };
  const open = tasks.filter((task) => task.status !== "done").length;

  return (
    <>
      <PaneHeader>
        <span className="text-muted-foreground tabular-nums">
          {tasks.length === 0 ? null : `${open} open, ${tasks.length - open} done`}
        </span>
      </PaneHeader>
      <PaneBody error={error}>
        <form
          className="mb-3"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <InputGroup>
            <InputGroupAddon>
              <PlusIcon />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Add a task"
              placeholder="Add a task"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </InputGroup>
        </form>
        {tasks.length === 0 && !loading ? (
          <PaneEmpty
            icon={<ListTodoIcon />}
            title="Nothing queued"
            description="Line up work for this chat and hand tasks to your bots."
          />
        ) : null}
        {STATUSES.map((status) => {
          const group = tasks
            .filter((task) => task.status === status.id)
            .sort((left, right) => right.priority - left.priority || left.id - right.id);
          if (group.length === 0) return null;
          return (
            <section key={status.id} className="mb-3">
              <h3 className="flex h-7 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                {status.label}
                <span className="font-normal tabular-nums opacity-80">{group.length}</span>
              </h3>
              <ul className="flex flex-col gap-px">
                {group.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    highlighted={refUri === `task:${task.id}`}
                    onChange={(action) => void change(action)}
                    onOpenRef={props.onOpenRef}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </PaneBody>
    </>
  );
}

function TaskRow(props: {
  readonly task: J3QueueTask;
  readonly highlighted: boolean;
  readonly onChange: (action: () => Promise<unknown>) => void;
  readonly onOpenRef: (refUri: string) => void;
}) {
  const { task, onChange } = props;
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const botName = useBotName();
  const status = STATUSES.find((entry) => entry.id === task.status) ?? STATUSES[2];
  const StatusIcon = status.icon;
  const setStatus = (next: J3QueueTaskStatus) =>
    onChange(() => j3Api.updateQueueTask({ id: task.id, status: next }));
  const linked = task.refUri;
  return (
    <li className={cn(PANE_ROW_CLASS, props.highlighted && "bg-fill-active")}>
      <Button
        size="icon-micro"
        variant="ghost-muted"
        aria-label={task.status === "done" ? `Reopen ${task.title}` : `Mark ${task.title} done`}
        onClick={() => setStatus(task.status === "done" ? "todo" : "done")}
      >
        <StatusIcon className={cn("size-4", status.tone)} />
      </Button>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block text-sm break-words transition-colors",
            task.status === "done" && "text-muted-foreground line-through",
          )}
        >
          {task.title}
        </span>
        {task.details || task.assigneeAgentId ? (
          <span className="block text-2xs break-words text-muted-foreground">
            {task.assigneeAgentId ? `${botName(task.assigneeAgentId)} ` : null}
            {task.details}
          </span>
        ) : null}
      </span>
      {task.priority >= HIGH_PRIORITY ? (
        <ArrowUpCircleIcon
          aria-label="High priority"
          className="size-3.5 shrink-0 text-warning-foreground"
        />
      ) : null}
      <RowActions>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Actions for ${task.title}`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {STATUSES.filter((entry) => entry.id !== task.status && entry.id !== "claimed").map(
              (entry) => (
                <MenuItem key={entry.id} onClick={() => setStatus(entry.id)}>
                  <entry.icon />
                  {entry.label}
                </MenuItem>
              ),
            )}
            <MenuItem
              onClick={() =>
                onChange(() =>
                  j3Api.updateQueueTask({
                    id: task.id,
                    priority: task.priority >= HIGH_PRIORITY ? 0 : HIGH_PRIORITY,
                  }),
                )
              }
            >
              <ArrowUpCircleIcon />
              {task.priority >= HIGH_PRIORITY ? "Normal priority" : "High priority"}
            </MenuItem>
            <MenuItem
              onClick={() =>
                onChange(() =>
                  j3Api.pinWorkingSet({ channelId: task.channelId, refUri: `task:${task.id}` }),
                )
              }
            >
              <BookmarkIcon />
              Park on the shelf
            </MenuItem>
            {linked ? (
              <MenuItem onClick={() => props.onOpenRef(linked)}>
                <LinkIcon />
                Open {linked}
              </MenuItem>
            ) : null}
            {bots.length > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>Hand to</MenuGroupLabel>
                {bots.map((bot) => (
                  <MenuItem
                    key={bot.id}
                    onClick={() => onChange(() => j3Api.claimQueueTask(task.id, bot.id))}
                  >
                    <RobotIcon />
                    {botName(bot.id)}
                  </MenuItem>
                ))}
              </MenuGroup>
            ) : null}
            <MenuSeparator />
            <MenuItem
              variant="destructive"
              onClick={() => onChange(() => j3Api.removeQueueTask(task.id))}
            >
              <Trash2Icon />
              Delete
            </MenuItem>
          </MenuPopup>
        </Menu>
      </RowActions>
    </li>
  );
}
