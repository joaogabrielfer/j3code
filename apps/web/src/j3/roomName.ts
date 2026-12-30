/** Room names are kebab-case, like bot handles, so `#name` reads the same everywhere. */
export const toRoomName = (raw: string) =>
  raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 40)
    .replace(/^-|-$/g, "");

/** Rooms made before names were kebab-case still show one. */
export const roomName = (title: string) => toRoomName(title) || title;
