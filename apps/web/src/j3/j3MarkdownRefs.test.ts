import { describe, expect, it } from "vite-plus/test";
import { createMarkdownRenderer } from "~/components/chat/markdownRenderer";
import { isJ3InlineHref, parseJ3InlineHref, preprocessJ3MarkdownRefs } from "./j3MarkdownRefs";

describe("j3MarkdownRefs", () => {
  it("preserves explicit markdown links to art: and converts bare + backticked URIs", () => {
    const specwatch =
      "@j3-code-tester Spawned 3 read-only audit subagents; findings are in [Spec vs Code Audit — 2026-12-28](art:spec-vs-code-audit-2026-12-28) (parked in this room).";
    const pre1 = preprocessJ3MarkdownRefs(specwatch);
    expect(pre1).toContain("[@j3-code-tester](j3-ping:j3-code-tester)");
    expect(pre1).toContain("[Spec vs Code Audit — 2026-12-28](art:spec-vs-code-audit-2026-12-28)");

    const tester =
      "art:j3-code-things-to-fix-later, `art:j3-code-things-to-fix-later`, agent:j3-code-tester, project:j3-code-testing:j3-code-tester, project:j3-code-testing, @j3-code-tester, and @not-a-bot.";
    const pre2 = preprocessJ3MarkdownRefs(tester);
    expect(pre2).toContain("[art:j3-code-things-to-fix-later](art:j3-code-things-to-fix-later)");
    expect(pre2).toContain("[agent:j3-code-tester](agent:j3-code-tester)");
    expect(pre2).toContain(
      "[project:j3-code-testing:j3-code-tester](project:j3-code-testing:j3-code-tester)",
    );
    expect(pre2).toContain("[project:j3-code-testing](project:j3-code-testing)");
    expect(pre2).toContain("[@j3-code-tester](j3-ping:j3-code-tester)");

    // Also verify wordsHast + createMarkdownRenderer keeps all custom J3 hrefs intact!
    const renderer = createMarkdownRenderer({
      markdown: { math: false, breaks: false, escapeHtml: true, insights: false, extensions: {} },
      components: {},
      urlTransform: (href) => (isJ3InlineHref(href) ? href : ""),
    });
    const parsed1 = renderer.parse(pre1);
    const parsed2 = renderer.parse(pre2);
    const collectHrefs = (node: unknown, out: string[] = []): string[] => {
      if (!node || typeof node !== "object") return out;
      const rec = node as {
        tagName?: string;
        properties?: { href?: string };
        children?: unknown[];
      };
      if (rec.tagName === "a" && typeof rec.properties?.href === "string") {
        out.push(rec.properties.href);
      }
      if (Array.isArray(rec.children)) {
        for (const child of rec.children) collectHrefs(child, out);
      }
      return out;
    };
    expect(collectHrefs(parsed1.tree)).toEqual([
      "j3-ping:j3-code-tester",
      "art:spec-vs-code-audit-2026-12-28",
    ]);
    expect(collectHrefs(parsed2.tree)).toEqual([
      "art:j3-code-things-to-fix-later",
      "art:j3-code-things-to-fix-later",
      "agent:j3-code-tester",
      "project:j3-code-testing:j3-code-tester",
      "project:j3-code-testing",
      "j3-ping:j3-code-tester",
      "j3-ping:not-a-bot",
    ]);
    expect(parseJ3InlineHref("art:spec-vs-code-audit-2026-12-28")).toEqual({
      kind: "plugin",
      refUri: "art:spec-vs-code-audit-2026-12-28",
    });
  });
});
