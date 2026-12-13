import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { LogicalSize } from "@tauri-apps/api/dpi";

const ZOOM_KEY = "cersei-zoom";
const ZOOM_MIN = 0.7;
const ZOOM_MAX = 1.6;
const ZOOM_STEP = 0.1;

const DEFAULT_MIN = { width: 1024, height: 760 };
const FREE_MIN = { width: 320, height: 240 };

function clampZoom(value: number) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 100) / 100));
}

function appWindow() {
  if (typeof window === "undefined") return null;
  if (!("__TAURI_INTERNALS__" in window)) return null;
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

function appWebview() {
  if (typeof window === "undefined") return null;
  if (!("__TAURI_INTERNALS__" in window)) return null;
  try {
    return getCurrentWebview();
  } catch {
    return null;
  }
}

export function useAppZoom() {
  const [zoom, setZoomState] = useState(() => {
    if (typeof window === "undefined") return 1;
    const raw = window.localStorage.getItem(ZOOM_KEY);
    if (raw === null) return 1;
    const stored = Number(raw);
    return Number.isFinite(stored) && stored > 0 ? clampZoom(stored) : 1;
  });
  const [native, setNative] = useState(() => Boolean(appWebview()));
  const lastWheel = useRef(0);

  useEffect(() => {
    window.localStorage.setItem(ZOOM_KEY, String(zoom));
  }, [zoom]);

  const setZoom = useCallback((next: number) => {
    setZoomState(clampZoom(next));
  }, []);

  useEffect(() => {
    const webview = appWebview();
    if (!webview) return;

    let cancelled = false;
    webview
      .setZoom(zoom)
      .then(() => {
        if (!cancelled) setNative(true);
      })
      .catch(() => {
        if (!cancelled) setNative(false);
      });

    return () => {
      cancelled = true;
    };
  }, [zoom]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === "0") {
        event.preventDefault();
        setZoomState(1);
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setZoomState((current) => clampZoom(current + ZOOM_STEP));
        return;
      }
      if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        setZoomState((current) => clampZoom(current - ZOOM_STEP));
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();

      const now = performance.now();
      if (now - lastWheel.current < 100) return;
      lastWheel.current = now;

      const direction = event.deltaY < 0 ? 1 : -1;
      setZoomState((current) =>
        clampZoom(current + direction * ZOOM_STEP),
      );
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
    };
  }, []);

  return {
    zoom,
    native,
    setZoom,
    zoomIn: useCallback(
      () => setZoomState((current) => clampZoom(current + ZOOM_STEP)),
      [],
    ),
    zoomOut: useCallback(
      () => setZoomState((current) => clampZoom(current - ZOOM_STEP)),
      [],
    ),
    resetZoom: useCallback(() => setZoomState(1), []),
  };
}

const WINDOW_BG: Record<"dark" | "light", string> = {
  dark: "#1b1b1d",
  light: "#f4f4f6",
};

/**
 * Native window/webview surface colour. Without it an undecorated window
 * exposes the default white surface for the frames where WebView2 has not
 * repainted yet, which shows up as a flash while moving or resizing.
 */
export function syncWindowBackground(theme: "dark" | "light") {
  const color = WINDOW_BG[theme];
  appWindow()
    ?.setBackgroundColor(color)
    .catch(() => {});
  appWebview()
    ?.setBackgroundColor(color)
    .catch(() => {});
}

/** Starts a native window move from a custom drag surface. */
export function startWindowDrag() {
  void appWindow()
    ?.startDragging()
    .catch(() => {});
}

export function useWindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const windowRef = appWindow();

    if (windowRef) {
      windowRef.isMaximized().then(setMaximized).catch(() => {});
      windowRef.isFullscreen().then(setFullscreen).catch(() => {});

      let unlisten: (() => void) | undefined;
      windowRef
        .onResized(async () => {
          try {
            setMaximized(await windowRef.isMaximized());
            setFullscreen(await windowRef.isFullscreen());
          } catch {
            /* ignore */
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});

      return () => unlisten?.();
    }

    const onFullscreenChange = () => {
      setFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () =>
      document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const minimize = useCallback(() => {
    void appWindow()
      ?.minimize()
      .catch(() => {});
  }, []);

  const toggleMaximize = useCallback(async () => {
    const windowRef = appWindow();
    if (!windowRef) return;
    try {
      await windowRef.toggleMaximize();
      setMaximized(await windowRef.isMaximized());
    } catch {
      /* ignore */
    }
  }, []);

  const close = useCallback(() => {
    void appWindow()
      ?.close()
      .catch(() => {});
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const windowRef = appWindow();
    if (windowRef) {
      try {
        const next = !(await windowRef.isFullscreen());
        await windowRef.setFullscreen(next);
        setFullscreen(next);
      } catch {
        /* ignore */
      }
      return;
    }

    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F11") return;
      event.preventDefault();
      void toggleFullscreen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleFullscreen]);

  return {
    maximized,
    fullscreen,
    minimize,
    toggleMaximize,
    close,
    toggleFullscreen,
  };
}

/**
 * Power-saver frees the window from the desktop-size minimum so it can shrink
 * or grow in any direction. Leaving the mode restores the normal minimum.
 */
export function useResizeLimit(free: boolean) {
  useEffect(() => {
    const win = appWindow();
    if (!win) return;
    const size = free ? FREE_MIN : DEFAULT_MIN;
    void win
      .setMinSize(new LogicalSize(size.width, size.height))
      .catch(() => {});
  }, [free]);
}
