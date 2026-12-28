/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { j3Api } from "./j3Api";
import { runJ3, useJ3Workspace } from "./j3Store";

/** Settings control for the user's @handle (e.g. "joão") used by agents to ping the user. */
export function UserHandleSettingControl() {
  const savedHandle = useJ3Workspace((state) => state.workspace.userHandle ?? "user");
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const value = draft ?? savedHandle;
  const dirty = draft !== null && draft.trim().replace(/^@+/, "") !== savedHandle;

  const save = async () => {
    const cleaned = value.trim().replace(/^@+/, "");
    if (!cleaned || saving) return;
    setSaving(true);
    try {
      await runJ3("Could not update handle", () => j3Api.setUserHandle(cleaned));
      setDraft(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center gap-1">
        <span className="text-xs font-medium text-muted-foreground">@</span>
        <Input
          size="compact"
          value={value}
          onChange={(event) => setDraft(event.currentTarget.value.replace(/^@+/, ""))}
          aria-label="Your handle"
          placeholder="joão"
          className="w-36"
        />
      </div>
      {dirty ? (
        <Button type="submit" size="xs" disabled={saving}>
          {saving ? "Saving..." : "Save"}
        </Button>
      ) : null}
    </form>
  );
}
