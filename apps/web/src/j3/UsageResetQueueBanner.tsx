/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { j3Api } from "./j3Api";
import { useJ3Query } from "./useJ3Query";

interface UsageResetQueueBannerProps {
  readonly channelId?: string;
  readonly refreshToken?: number;
}

export function UsageResetQueueBanner({ channelId, refreshToken }: UsageResetQueueBannerProps) {
  const query = useJ3Query(
    `j3-usage-reset-queue:${channelId ?? "all"}:${refreshToken ?? 0}`,
    async () => {
      const all = await j3Api.listQueuedMessages(channelId ? { channelId } : undefined);
      return all.filter((item) => item.status === "waiting" || item.status === "paused_drift");
    },
    { visible: true },
  );
  const items = query.data ?? [];

  if (items.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs">
      <div className="flex items-center justify-between font-medium text-foreground">
        <span>Queued for Usage Reset ({items.length})</span>
      </div>
      {items.map((item) => {
        let preview = item.payloadJson;
        try {
          const parsed = JSON.parse(item.payloadJson) as { text?: string };
          if (typeof parsed.text === "string") preview = parsed.text;
        } catch {
          // Keep raw payload
        }
        return (
          <div
            key={item.id}
            className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background px-2 py-1"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-foreground">{preview}</div>
              <div className="text-2xs text-muted-foreground">
                {item.status === "paused_drift" ? (
                  <span className="text-warning">
                    Paused (repo drifted): {item.lastError ?? "git HEAD changed"}
                  </span>
                ) : item.sendAfter ? (
                  `Scheduled after ${new Date(item.sendAfter).toLocaleTimeString()}`
                ) : (
                  "Waiting for reset"
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                className="rounded border border-border px-1.5 py-0.5 text-2xs hover:bg-accent"
                onClick={() => {
                  void j3Api.sendQueuedNow(item.id).then(() => query.reload());
                }}
              >
                Send Now
              </button>
              <button
                type="button"
                className="rounded border border-border px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-accent"
                onClick={() => {
                  void j3Api.removeQueuedMessage(item.id).then(() => query.reload());
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
