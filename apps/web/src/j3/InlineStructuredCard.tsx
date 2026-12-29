/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { CheckIcon, Code2Icon, CopyIcon, EyeIcon, GlobeIcon, LayersIcon } from "~/classicIcons";
import { Button } from "../components/ui/button";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useTheme } from "../hooks/useTheme";
import { cn } from "../lib/utils";

const FULL_HTML_DOC_REGEX = /^\s*(?:<!doctype\s+html|<html[\s>])/i;
const WIDGET_DEFAULT_HEIGHT = 180;
const WIDGET_MIN_HEIGHT = 80;
const WIDGET_MAX_HEIGHT = 520;

export const HOST_THEME_VARS = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--muted",
  "--muted-foreground",
  "--border",
  "--primary",
  "--primary-foreground",
  "--info",
  "--info-foreground",
  "--success",
  "--success-foreground",
  "--warning",
  "--warning-foreground",
  "--destructive",
] as const;

export function readHostThemeVars(): Record<string, string> {
  if (typeof window === "undefined" || typeof document === "undefined") return {};
  const computed = window.getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const name of HOST_THEME_VARS) {
    const value = computed.getPropertyValue(name).trim();
    if (value) vars[name] = value;
  }
  return vars;
}

export function detectHostColorScheme(): "dark" | "light" {
  if (typeof window === "undefined" || typeof document === "undefined") return "dark";
  const root = document.documentElement;
  if (root.classList.contains("light") || root.dataset.theme === "light") return "light";
  if (root.classList.contains("dark") || root.dataset.theme === "dark") return "dark";
  const declared = window.getComputedStyle(root).colorScheme;
  if (declared.includes("light") && !declared.includes("dark")) return "light";
  return "dark";
}

export interface WrapSandboxedHtmlOptions {
  readonly headInjection?: string | undefined;
  readonly variant?: "page" | "widget" | undefined;
  readonly themeVars?: Readonly<Record<string, string>> | undefined;
  readonly colorScheme?: "dark" | "light" | undefined;
}

function buildThemeStyleTag(
  vars: Readonly<Record<string, string>>,
  colorScheme: "dark" | "light",
  variant: "page" | "widget",
  fullDoc: boolean,
): string {
  const declarations = Object.entries(vars)
    .map(([name, value]) => `  ${name}: ${value.replace(/<\//gi, "<\\/")};`)
    .join("\n");
  const rootBlock = `:root {
  color-scheme: ${colorScheme};
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
${declarations}
}`;
  const responsiveBlock = `html, body { max-width: 100%; overflow-x: hidden; }
p, li, td, th, a, code { overflow-wrap: anywhere; word-break: break-word; }
pre, table { max-width: 100%; overflow-x: auto; }
pre code { overflow-wrap: normal; word-break: normal; }
img, svg, canvas, video { max-width: 100%; }`;
  if (fullDoc) {
    return `<style data-j3-theme>\n${rootBlock}\n${responsiveBlock}\n</style>`;
  }
  const bg = variant === "widget" ? "var(--card, Canvas)" : "var(--background, Canvas)";
  const fg =
    variant === "widget"
      ? "var(--card-foreground, var(--foreground, CanvasText))"
      : "var(--foreground, CanvasText)";
  const padding = variant === "widget" ? "12px" : "0";
  return `<style data-j3-theme>
${rootBlock}
*, *::before, *::after { box-sizing: border-box; }
${responsiveBlock}
html, body {
  margin: 0;
  padding: ${padding};
  line-height: 1.5;
  background: ${bg};
  color: ${fg};
}
</style>`;
}

function injectIntoHead(html: string, themeStyle: string, headInjection: string): string {
  const combinedHeadEnd = headInjection ? `${headInjection}\n` : "";
  if (/<head[\s>]/i.test(html)) {
    let next = html.replace(/<head([^>]*)>/i, (match) => `${match}\n${themeStyle}`);
    if (combinedHeadEnd) {
      if (/<\/head>/i.test(next)) {
        next = next.replace(/<\/head>/i, () => `${combinedHeadEnd}</head>`);
      } else {
        next = next.replace(/<head([^>]*)>/i, (match) => `${match}\n${combinedHeadEnd}`);
      }
    }
    return next;
  }
  if (/<html[\s>]/i.test(html)) {
    return html.replace(
      /<html([^>]*)>/i,
      (match) => `${match}\n<head>\n${themeStyle}\n${combinedHeadEnd}</head>`,
    );
  }
  return `${themeStyle}\n${combinedHeadEnd}${html}`;
}

export function wrapSandboxedHtml(content: string, options?: WrapSandboxedHtmlOptions): string {
  const variant = options?.variant ?? "page";
  const themeVars = options?.themeVars ?? readHostThemeVars();
  const colorScheme = options?.colorScheme ?? detectHostColorScheme();
  const headInjection = options?.headInjection ?? "";
  const fullDoc = FULL_HTML_DOC_REGEX.test(content);
  const themeStyle = buildThemeStyleTag(themeVars, colorScheme, variant, fullDoc);
  if (fullDoc) {
    return injectIntoHead(content, themeStyle, headInjection);
  }
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${themeStyle}
${headInjection}
</head>
<body>
${content}
</body>
</html>`;
}

function buildWidgetAutoHeightScript(widgetId: string): string {
  const safeId = JSON.stringify(widgetId).replace(/</g, "\\u003c");
  return `<script>
(() => {
  const id = ${safeId};
  let last = 0;
  const report = () => {
    const body = document.body;
    const h = Math.ceil(Math.max(
      body ? body.scrollHeight : 0,
      body ? body.offsetHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0
    ));
    if (h > 0 && Math.abs(h - last) > 1) {
      last = h;
      try { window.parent.postMessage({ type: "j3:html:height", id, height: h }, "*"); } catch {}
    }
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", report, { once: true });
  }
  window.addEventListener("load", () => { report(); setTimeout(report, 60); });
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(report);
    if (document.documentElement) ro.observe(document.documentElement);
    document.addEventListener("DOMContentLoaded", () => {
      if (document.body) ro.observe(document.body);
      report();
    }, { once: true });
  }
  if (typeof MutationObserver !== "undefined") {
    const mo = new MutationObserver(report);
    const start = () => {
      if (document.body) mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    };
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
  }
  report();
})();
</script>`;
}

type StatusTone = "success" | "warning" | "error" | "info" | "neutral";

const STATUS_BADGE_CLASSES: Record<StatusTone, string> = {
  success: "border-success/30 bg-success/15 text-success-foreground",
  warning: "border-warning/30 bg-warning/15 text-warning-foreground",
  error: "border-destructive/30 bg-destructive/15 text-destructive",
  info: "border-info/30 bg-info/15 text-info-foreground",
  neutral: "border-border bg-muted text-muted-foreground",
};

const STATUS_DOT_CLASSES: Record<StatusTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-destructive",
  info: "bg-info",
  neutral: "bg-muted-foreground",
};

function resolveStatusTone(value: string): StatusTone {
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "ok" ||
    normalized === "success" ||
    normalized === "passed" ||
    normalized === "pass" ||
    normalized === "done" ||
    normalized === "completed" ||
    normalized === "healthy" ||
    normalized === "active" ||
    normalized === "approved"
  ) {
    return "success";
  }
  if (
    normalized === "warn" ||
    normalized === "warning" ||
    normalized === "pending" ||
    normalized === "degraded" ||
    normalized === "paused" ||
    normalized === "waiting" ||
    normalized === "review"
  ) {
    return "warning";
  }
  if (
    normalized === "error" ||
    normalized === "fail" ||
    normalized === "failed" ||
    normalized === "critical" ||
    normalized === "denied" ||
    normalized === "rejected" ||
    normalized === "cancelled" ||
    normalized === "canceled"
  ) {
    return "error";
  }
  if (
    normalized === "info" ||
    normalized === "running" ||
    normalized === "in_progress" ||
    normalized === "note" ||
    normalized === "draft"
  ) {
    return "info";
  }
  return "neutral";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function formatKeyLabel(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatScalarValue(value: string | number | boolean | null): string {
  if (value === null) return "none";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function pickString(record: Record<string, unknown>, keys: ReadonlyArray<string>): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function parseJsonPayload(raw: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainObject(parsed) && !Array.isArray(parsed)) return { ok: false };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

function withStableKeys<T>(
  items: ReadonlyArray<T>,
  baseKey: (item: T) => string,
): ReadonlyArray<{ readonly key: string; readonly item: T }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const raw = baseKey(item);
    const seen = (counts.get(raw) ?? 0) + 1;
    counts.set(raw, seen);
    return { key: seen === 1 ? raw : `${raw}#${seen}`, item };
  });
}

function StructuredValue({ value }: { readonly value: unknown }) {
  if (isScalar(value)) {
    if (value === null) {
      return <span className="text-xs text-muted-foreground italic">none</span>;
    }
    if (typeof value === "boolean") {
      return (
        <span
          className={cn(
            "inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-2xs font-medium",
            value
              ? "border-success/30 bg-success/15 text-success-foreground"
              : "border-border bg-muted text-muted-foreground",
          )}
        >
          {value ? "true" : "false"}
        </span>
      );
    }
    if (typeof value === "number") {
      return <span className="font-mono text-xs text-foreground tabular-nums">{value}</span>;
    }
    return <span className="break-words text-xs text-foreground/90">{value}</span>;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-xs text-muted-foreground italic">empty</span>;
    }
    if (value.every(isScalar)) {
      const keyed = withStableKeys(value, (entry) => formatScalarValue(entry));
      return (
        <div className="flex flex-wrap gap-1">
          {keyed.map(({ key, item }) => (
            <span
              key={key}
              className="inline-flex max-w-full items-center rounded-md border border-border/80 bg-muted/70 px-1.5 py-0.5 text-2xs break-words text-foreground/90"
            >
              {formatScalarValue(item)}
            </span>
          ))}
        </div>
      );
    }
    const keyed = withStableKeys(value, (entry) => JSON.stringify(entry) ?? "item");
    return (
      <ul className="flex flex-col gap-1.5 border-s border-border ps-2.5">
        {keyed.map(({ key, item }) => (
          <li key={key} className="min-w-0">
            <StructuredValue value={item} />
          </li>
        ))}
      </ul>
    );
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return <span className="text-xs text-muted-foreground italic">empty</span>;
    }
    return (
      <dl className="flex flex-col gap-1.5 border-s border-border ps-2.5">
        {entries.map(([key, entry]) => (
          <div key={key} className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-2xs font-medium text-muted-foreground">{formatKeyLabel(key)}</dt>
            <dd className="min-w-0">
              <StructuredValue value={entry} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  return <span className="text-xs text-muted-foreground">{String(value)}</span>;
}

export function InlineStructuredCard(props: {
  readonly raw: string;
  readonly isStreaming?: boolean | undefined;
  readonly fallback?: ReactNode;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500 });
  const parsed = parseJsonPayload(props.raw);

  if (!parsed.ok) {
    return (
      <>
        {props.fallback ?? (
          <pre className="my-[0.65rem] overflow-x-auto rounded-xl border border-border/80 bg-card/80 p-3 font-mono text-xs leading-relaxed text-foreground">
            <code>{props.raw}</code>
          </pre>
        )}
      </>
    );
  }

  const formattedRaw = JSON.stringify(parsed.value, null, 2);
  const record = isPlainObject(parsed.value) ? parsed.value : null;

  const title = record
    ? (pickString(record, ["title", "name", "label"]) ?? "Structured card")
    : "Structured list";
  const status = record ? pickString(record, ["status", "state", "level", "severity"]) : null;
  const statusTone = status ? resolveStatusTone(status) : "neutral";
  const summary = record ? pickString(record, ["summary", "description", "message"]) : null;
  const metricsObj =
    record && isPlainObject(record.metrics)
      ? record.metrics
      : record && isPlainObject(record.stats)
        ? record.stats
        : null;
  const metricEntries = metricsObj
    ? Object.entries(metricsObj).filter(
        (entry): entry is [string, string | number | boolean | null] => isScalar(entry[1]),
      )
    : [];

  const consumedKeys = new Set<string>();
  if (record) {
    for (const key of ["title", "name", "label"]) {
      if (typeof record[key] === "string" && record[key].trim().length > 0) {
        consumedKeys.add(key);
        break;
      }
    }
    for (const key of ["status", "state", "level", "severity"]) {
      if (typeof record[key] === "string" && record[key].trim().length > 0) {
        consumedKeys.add(key);
        break;
      }
    }
    for (const key of ["summary", "description", "message"]) {
      if (typeof record[key] === "string" && record[key].trim().length > 0) {
        consumedKeys.add(key);
        break;
      }
    }
    if (metricEntries.length > 0) {
      if (isPlainObject(record.metrics)) consumedKeys.add("metrics");
      else if (isPlainObject(record.stats)) consumedKeys.add("stats");
    }
  }

  const fieldEntries = record
    ? Object.entries(record).filter(([key]) => !consumedKeys.has(key))
    : [];

  const hasStructuredBody =
    summary !== null ||
    metricEntries.length > 0 ||
    fieldEntries.length > 0 ||
    Array.isArray(parsed.value);

  return (
    <div
      dir="ltr"
      data-j3-structured-card
      className="my-[0.65rem] overflow-hidden rounded-xl border border-border/80 bg-card/85 text-start shadow-xs"
    >
      <div
        data-thread-find-ignore=""
        className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-muted/40 px-3 py-2"
      >
        <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {title}
        </span>
        {status ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-medium",
              STATUS_BADGE_CLASSES[statusTone],
            )}
          >
            <span
              aria-hidden
              className={cn("size-1.5 rounded-full", STATUS_DOT_CLASSES[statusTone])}
            />
            {status}
          </span>
        ) : null}
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant={showRaw ? "secondary" : "ghost-muted"}
            aria-pressed={showRaw}
            onClick={() => setShowRaw((prev) => !prev)}
          >
            <Code2Icon className="size-3" />
            {showRaw ? "Card" : "Raw JSON"}
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={isCopied ? "Copied JSON" : "Copy JSON"}
            onClick={() => copyToClipboard(formattedRaw)}
          >
            {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          </Button>
        </div>
      </div>

      {showRaw ? (
        <pre className="max-h-80 overflow-auto bg-background/70 p-3 font-mono text-xs leading-relaxed text-foreground/90">
          <code>{formattedRaw}</code>
        </pre>
      ) : !hasStructuredBody ? (
        <div className="px-3 py-2.5 text-xs text-muted-foreground">No additional fields.</div>
      ) : (
        <div className="flex flex-col gap-3 p-3">
          {summary ? (
            <p className="text-xs leading-relaxed break-words text-foreground/90">{summary}</p>
          ) : null}

          {metricEntries.length > 0 ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {metricEntries.map(([key, value]) => (
                <div
                  key={key}
                  className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/70 bg-background/75 px-2.5 py-2"
                >
                  <span className="truncate text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                    {formatKeyLabel(key)}
                  </span>
                  <span className="truncate text-sm font-semibold text-foreground tabular-nums">
                    {formatScalarValue(value)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {fieldEntries.length > 0 ? (
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
              {fieldEntries.map(([key, value]) => {
                const fullWidth = isPlainObject(value) || Array.isArray(value);
                return (
                  <div
                    key={key}
                    className={cn("flex min-w-0 flex-col gap-1", fullWidth && "sm:col-span-2")}
                  >
                    <dt className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      {formatKeyLabel(key)}
                    </dt>
                    <dd className="min-w-0">
                      <StructuredValue value={value} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          ) : null}

          {Array.isArray(parsed.value) ? <StructuredValue value={parsed.value} /> : null}
        </div>
      )}
    </div>
  );
}

export function InlineHtmlWidgetCard(props: {
  readonly html: string;
  readonly title?: string | null | undefined;
  readonly isStreaming?: boolean | undefined;
  readonly fallback?: ReactNode;
}) {
  const [showCode, setShowCode] = useState(false);
  const [frameHeight, setFrameHeight] = useState(WIDGET_DEFAULT_HEIGHT);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const widgetId = useId();
  const { resolvedTheme } = useTheme();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500 });
  const heading = props.title?.trim() || "Interactive view";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for height reports posted by the sandboxed widget iframe
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as {
        readonly type?: unknown;
        readonly id?: unknown;
        readonly height?: unknown;
      } | null;
      if (
        !data ||
        typeof data !== "object" ||
        data.type !== "j3:html:height" ||
        data.id !== widgetId ||
        typeof data.height !== "number" ||
        !Number.isFinite(data.height)
      ) {
        return;
      }
      const clamped = Math.max(
        WIDGET_MIN_HEIGHT,
        Math.min(WIDGET_MAX_HEIGHT, Math.ceil(data.height)),
      );
      setFrameHeight((prev) => (prev === clamped ? prev : clamped));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [widgetId]);

  if (props.isStreaming && !showCode) {
    return (
      <>
        {props.fallback ?? (
          <pre className="my-[0.65rem] overflow-x-auto rounded-xl border border-border/80 bg-card/80 p-3 font-mono text-xs leading-relaxed text-foreground">
            <code>{props.html}</code>
          </pre>
        )}
      </>
    );
  }

  const colorScheme = resolvedTheme === "light" ? "light" : "dark";
  const srcDoc = wrapSandboxedHtml(props.html, {
    variant: "widget",
    colorScheme,
    headInjection: buildWidgetAutoHeightScript(widgetId),
  });

  return (
    <div
      dir="ltr"
      data-j3-html-widget
      className="my-[0.65rem] overflow-hidden rounded-xl border border-border/80 bg-card text-start shadow-xs"
    >
      <div
        data-thread-find-ignore=""
        className="flex items-center gap-2 border-b border-border/70 bg-muted/40 px-3 py-1.5"
      >
        <GlobeIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {heading}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant={showCode ? "secondary" : "ghost-muted"}
            aria-pressed={showCode}
            onClick={() => setShowCode((prev) => !prev)}
          >
            {showCode ? <EyeIcon className="size-3" /> : <Code2Icon className="size-3" />}
            {showCode ? "Preview" : "Code"}
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={isCopied ? "Copied HTML" : "Copy HTML"}
            onClick={() => copyToClipboard(props.html)}
          >
            {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          </Button>
        </div>
      </div>

      {showCode ? (
        props.fallback ? (
          <div className="p-2">{props.fallback}</div>
        ) : (
          <pre className="max-h-80 overflow-auto bg-background/70 p-3 font-mono text-xs leading-relaxed text-foreground/90">
            <code>{props.html}</code>
          </pre>
        )
      ) : (
        <div className="w-full overflow-hidden bg-card" style={{ height: frameHeight }}>
          <iframe
            ref={iframeRef}
            sandbox="allow-scripts"
            title={heading}
            srcDoc={srcDoc}
            className="h-full w-full border-0 bg-card"
          />
        </div>
      )}
    </div>
  );
}
