import { describe, expect, it } from "vite-plus/test";
import { isCursorInsideCodeFence, resolveSilentTabComplete } from "./silentTabComplete";

describe("silentTabComplete", () => {
  it("expands unambiguous /rs snippet silently and places cursor inside the rust codeblock", () => {
    const result = resolveSilentTabComplete({
      text: "Check this:\n/rs",
      cursor: "Check this:\n/rs".length,
    });
    expect(result?.kind).toBe("expand");
    if (result?.kind === "expand") {
      expect(result.nextText).toBe("Check this:\n```rust\n\n```");
      expect(result.nextCursor).toBe("Check this:\n```rust\n".length);
    }
  });

  it("returns ambiguous list when multiple / candidates share a prefix", () => {
    const result = resolveSilentTabComplete({
      text: "/t",
      cursor: 2,
    });
    expect(result?.kind).toBe("ambiguous");
    if (result?.kind === "ambiguous") {
      expect(result.candidates.map((c) => c.trigger)).toEqual(["/task:", "/ts", "/tsx"]);
    }
  });

  it("expands exact match even when another trigger has it as a prefix (/ts vs /tsx)", () => {
    const result = resolveSilentTabComplete({
      text: "/ts",
      cursor: 3,
    });
    expect(result?.kind).toBe("expand");
    if (result?.kind === "expand") {
      expect(result.nextText).toBe("```ts\n\n```");
    }
  });

  it("completes @ agent pings and preserves @! whisper prefix", () => {
    const agents = [
      { handle: "architect", displayName: "Architect" },
      { handle: "autolith", displayName: "Autolith" },
      { handle: "coder", displayName: "Coder" },
    ];

    const single = resolveSilentTabComplete({
      text: "Hey @!cod",
      cursor: "Hey @!cod".length,
      agents,
    });
    expect(single?.kind).toBe("expand");
    if (single?.kind === "expand") {
      expect(single.nextText).toBe("Hey @!coder ");
    }

    const multi = resolveSilentTabComplete({
      text: "@a",
      cursor: 2,
      agents,
    });
    expect(multi?.kind).toBe("ambiguous");
    if (multi?.kind === "ambiguous") {
      expect(multi.candidates.map((c) => c.trigger)).toEqual(["@architect", "@autolith"]);
    }
  });

  it("never triggers inside an open fenced codeblock", () => {
    const text = "```rust\n/rs";
    expect(isCursorInsideCodeFence(text, text.length)).toBe(true);
    expect(resolveSilentTabComplete({ text, cursor: text.length })).toBeNull();
  });

  it("does not trigger on bare / or @ so there is zero popup spam", () => {
    expect(resolveSilentTabComplete({ text: "/", cursor: 1 })).toBeNull();
    expect(
      resolveSilentTabComplete({ text: "@", cursor: 1, agents: [{ handle: "coder" }] }),
    ).toBeNull();
  });
});
