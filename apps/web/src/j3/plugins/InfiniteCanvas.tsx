/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";

import { Maximize2Icon } from "~/classicIcons";
import { cn } from "~/lib/utils";

export interface InfiniteCanvasBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface InfiniteCanvasCamera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface InfiniteCanvasHandle {
  readonly fitToBounds: (bounds: InfiniteCanvasBounds, padding?: number) => void;
  readonly resetView: () => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 1000) / 1000));
}

/**
 * Endless 2D pan-and-zoom canvas shared by Idea Board and Routine Graphs.
 * - Plain wheel (and Ctrl+wheel / pinch) zooms around the cursor without zooming the host window.
 * - Middle-mouse drag, Space+left-drag, or empty-background left-drag pans endlessly in all directions.
 * - Suppresses Linux X11/Wayland middle-click primary-selection paste by preventing default and blurring inputs.
 */
export function InfiniteCanvas(props: {
  readonly ref?: Ref<InfiniteCanvasHandle>;
  readonly initialCamera?: InfiniteCanvasCamera;
  readonly contentBounds?: InfiniteCanvasBounds | null;
  readonly className?: string;
  readonly controlsClassName?: string;
  readonly overlay?: ReactNode;
  readonly onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  readonly children: (camera: InfiniteCanvasCamera) => ReactNode;
}) {
  const { contentBounds, className, overlay } = props;
  const [camera, setCamera] = useState<InfiniteCanvasCamera>(
    () => props.initialCamera ?? { x: 48, y: 48, zoom: 0.95 },
  );
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const panState = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    isMiddle: boolean;
  } | null>(null);
  const middlePanningRef = useRef(false);
  const suppressPasteUntilRef = useRef(0);

  const fitToBounds = (bounds: InfiniteCanvasBounds, padding = 48) => {
    const el = containerRef.current;
    if (!el) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (vw <= 0 || vh <= 0) return;
    const bw = Math.max(120, bounds.maxX - bounds.minX);
    const bh = Math.max(100, bounds.maxY - bounds.minY);
    const nextZoom = clampZoom(Math.min((vw - padding * 2) / bw, (vh - padding * 2) / bh, 1.05));
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    setCamera({
      x: Math.round(vw / 2 - cx * nextZoom),
      y: Math.round(vh / 2 - cy * nextZoom),
      zoom: nextZoom,
    });
  };

  const resetView = () => {
    setCamera({ x: 48, y: 48, zoom: 1 });
  };

  useImperativeHandle(props.ref, () => ({ fitToBounds, resetView }));

  // Non-passive native wheel listener guarantees wheel & Ctrl+wheel zoom ONLY the canvas
  // and never trigger Electron's host window zoom or browser page zoom.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a non-passive wheel listener on the canvas DOM element
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = el.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.008 : 0.0018));
      setCamera((prev) => {
        const nextZoom = clampZoom(prev.zoom * factor);
        if (nextZoom === prev.zoom) return prev;
        const ratio = nextZoom / prev.zoom;
        return {
          x: cursorX - (cursorX - prev.x) * ratio,
          y: cursorY - (cursorY - prev.y) * ratio,
          zoom: nextZoom,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Track Space hold for Figma-style Space+drag panning while canvas or children have focus.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks global keyup so Space pan cursor always releases cleanly
  useEffect(() => {
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    window.addEventListener("keyup", onKeyUp);
    return () => window.removeEventListener("keyup", onKeyUp);
  }, []);

  // Block Linux X11/Wayland middle-click primary-selection paste across the entire window
  // while middle-dragging (even if the pointer releases over ChatView's editor).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers window capture guards against X11 middle-click paste during canvas pan
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (middlePanningRef.current || Date.now() < suppressPasteUntilRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const onAuxClick = (event: MouseEvent) => {
      if (
        event.button === 1 &&
        (middlePanningRef.current || Date.now() < suppressPasteUntilRef.current)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 1 && middlePanningRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        middlePanningRef.current = false;
        suppressPasteUntilRef.current = Date.now() + 400;
      }
    };
    window.addEventListener("paste", onPaste, true);
    window.addEventListener("auxclick", onAuxClick, true);
    window.addEventListener("mouseup", onMouseUp, true);
    return () => {
      window.removeEventListener("paste", onPaste, true);
      window.removeEventListener("auxclick", onAuxClick, true);
      window.removeEventListener("mouseup", onMouseUp, true);
    };
  }, []);

  const suppressMiddleMouse = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button === 1) {
      event.preventDefault();
      event.stopPropagation();
      middlePanningRef.current = true;
      suppressPasteUntilRef.current = Date.now() + 800;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const isMiddle = event.button === 1;
    const isSpaceDrag = event.button === 0 && spaceHeld;
    const target = event.target as HTMLElement | null;
    const isBackgroundDrag =
      event.button === 0 && target !== null && target.hasAttribute("data-infinite-canvas-bg");

    if (!isMiddle && !isSpaceDrag && !isBackgroundDrag) return;
    event.preventDefault();
    event.stopPropagation();
    // Blurring any focused input/textarea prevents X11/Wayland middle-click paste on Linux.
    if (isMiddle) {
      middlePanningRef.current = true;
      suppressPasteUntilRef.current = Date.now() + 800;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    panState.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origX: camera.x,
      origY: camera.y,
      isMiddle,
    };
    setPanning(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = panState.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.isMiddle) {
      suppressPasteUntilRef.current = Date.now() + 800;
    }
    setCamera((prev) => ({
      ...prev,
      x: active.origX + (event.clientX - active.startClientX),
      y: active.origY + (event.clientY - active.startClientY),
    }));
  };

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = panState.current;
    if (active?.pointerId !== event.pointerId) return;
    if (active.isMiddle) {
      middlePanningRef.current = false;
      suppressPasteUntilRef.current = Date.now() + 400;
    }
    panState.current = null;
    setPanning(false);
  };

  const zoomAroundCenter = (delta: number) => {
    const el = containerRef.current;
    const cx = el ? el.clientWidth / 2 : 300;
    const cy = el ? el.clientHeight / 2 : 200;
    setCamera((prev) => {
      const nextZoom = clampZoom(prev.zoom + delta);
      const ratio = nextZoom / prev.zoom;
      return {
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
        zoom: nextZoom,
      };
    });
  };

  const gridStep = Math.max(12, Math.round(24 * camera.zoom));

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      data-infinite-canvas-bg=""
      className={cn(
        "relative min-h-0 flex-1 overflow-hidden outline-none select-none",
        panning ? "cursor-grabbing" : spaceHeld ? "cursor-grab" : "cursor-default",
        className,
      )}
      style={{
        backgroundImage:
          "radial-gradient(circle, color-mix(in srgb, var(--border) 62%, transparent) 1px, transparent 1px)",
        backgroundSize: `${gridStep}px ${gridStep}px`,
        backgroundPosition: `${Math.round(camera.x)}px ${Math.round(camera.y)}px`,
      }}
      onMouseDownCapture={suppressMiddleMouse}
      onAuxClickCapture={suppressMiddleMouse}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPan}
      onPointerCancel={() => {
        panState.current = null;
        setPanning(false);
      }}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        if (event.defaultPrevented) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable]")) return;
        if (event.code === "Space" && !event.repeat) {
          event.preventDefault();
          setSpaceHeld(true);
        } else if ((event.key === "f" || event.key === "F") && contentBounds) {
          event.preventDefault();
          fitToBounds(contentBounds);
        } else if (event.key === "0") {
          event.preventDefault();
          resetView();
        }
      }}
    >
      {/* Endless transformed world layer: CSS zoom re-rasterizes vector text crisply at 25%-200% without GPU bitmap blur */}
      <div
        data-infinite-canvas-bg=""
        className="absolute top-0 left-0"
        style={{
          transform: `translate(${Math.round(camera.x)}px, ${Math.round(camera.y)}px)`,
        }}
      >
        <div
          data-infinite-canvas-bg=""
          className="relative"
          style={{
            zoom: camera.zoom,
          }}
        >
          {props.children(camera)}
        </div>
      </div>

      {overlay}

      {/* Floating studio zoom & fit bar */}
      <div
        className={cn(
          "absolute right-3 bottom-3 z-30 flex items-center gap-0.5 rounded-lg border border-border/70 bg-card/90 p-0.5 text-2xs shadow-sm backdrop-blur-xs",
          props.controlsClassName,
        )}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => zoomAroundCenter(-0.15)}
          className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          -
        </button>
        <button
          type="button"
          aria-label="Reset zoom to 100%"
          onClick={resetView}
          className="min-w-10 cursor-pointer rounded-md px-1 text-center tabular-nums text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          {Math.round(camera.zoom * 100)}%
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => zoomAroundCenter(0.15)}
          className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          +
        </button>
        {contentBounds ? (
          <button
            type="button"
            aria-label="Fit canvas to content"
            onClick={() => fitToBounds(contentBounds)}
            className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-fill-hover hover:text-foreground"
          >
            <Maximize2Icon className="size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
