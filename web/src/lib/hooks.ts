import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

export type ResourceState<T> = {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: (silent?: boolean) => Promise<void>;
  setData: (value: T | null | ((prev: T | null) => T | null)) => void;
};

/** Loads data with race protection, manual reload, optional polling and no setState after unmount. */
export function useResource<T>(
  loader: () => Promise<T>,
  deps: DependencyList,
  opts: { pollMs?: number; enabled?: boolean } = {},
): ResourceState<T> {
  const { pollMs, enabled = true } = opts;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const seq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const run = useCallback(async (silent = false) => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const id = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const res = await loaderRef.current();
      if (mounted.current && id === seq.current) {
        setData(res);
        setError(null);
      }
    } catch (err) {
      if (mounted.current && id === seq.current) {
        setError(err instanceof Error ? err.message : "Unable to load data");
      }
    } finally {
      if (mounted.current && id === seq.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void run(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, ...deps]);

  useEffect(() => {
    if (!pollMs || !enabled) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void run(true);
    }, pollMs);
    return () => window.clearInterval(id);
  }, [pollMs, enabled, run]);

  return { data, loading, error, reload: run, setData: setData as ResourceState<T>["setData"] };
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      return res;
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Action failed");
      return undefined;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [busy]);
  const clearError = useCallback(() => setError(null), []);
  return { run, busy, error, clearError };
}

export type ThemeMode = "light" | "dark" | "system";

function resolvedTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "system") {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return mode;
}

/* Shared theme store: every useTheme() consumer (Shell, Settings, Landing)
   stays in sync, including cross-tab changes and OS scheme changes. */
let currentTheme: ThemeMode | null = null;
type ThemeListener = (mode: ThemeMode, resolved: "light" | "dark") => void;
const themeListeners = new Set<ThemeListener>();

function readStoredTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem("tf.theme");
    return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
  } catch {
    return "dark";
  }
}

function applyThemeToDocument(mode: ThemeMode, resolved: "light" | "dark") {
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = mode;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "dark" ? "#07110c" : "#f3f0e6");
}

function broadcastTheme(mode: ThemeMode) {
  const resolved = resolvedTheme(mode);
  applyThemeToDocument(mode, resolved);
  themeListeners.forEach((listener) => listener(mode, resolved));
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    if (currentTheme === null) currentTheme = readStoredTheme();
    return currentTheme;
  });
  const [resolved, setResolved] = useState<"light" | "dark">(() => resolvedTheme(currentTheme ?? "dark"));

  useEffect(() => {
    const listener: ThemeListener = (mode, nextResolved) => {
      setThemeState(mode);
      setResolved(nextResolved);
    };
    themeListeners.add(listener);
    const mode = currentTheme ?? readStoredTheme();
    currentTheme = mode;
    try { localStorage.setItem("tf.theme", mode); } catch { /* ignore */ }
    applyThemeToDocument(mode, resolvedTheme(mode));

    const onStorage = (event: StorageEvent) => {
      if (event.key !== "tf.theme") return;
      const next = readStoredTheme();
      currentTheme = next;
      broadcastTheme(next);
    };
    window.addEventListener("storage", onStorage);

    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSchemeChange = () => {
      if (currentTheme !== "system") return;
      const nextResolved = resolvedTheme("system");
      applyThemeToDocument("system", nextResolved);
      themeListeners.forEach((fn) => fn("system", nextResolved));
    };
    mq?.addEventListener?.("change", onSchemeChange);

    return () => {
      themeListeners.delete(listener);
      window.removeEventListener("storage", onStorage);
      mq?.removeEventListener?.("change", onSchemeChange);
    };
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    currentTheme = next;
    try { localStorage.setItem("tf.theme", next); } catch { /* ignore */ }
    broadcastTheme(next);
  }, []);
  return { theme, resolved, setTheme };
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const listener = () => setMatches(mq.matches);
    listener();
    mq.addEventListener?.("change", listener);
    return () => mq.removeEventListener?.("change", listener);
  }, [query]);
  return matches;
}

export function usePrefersReducedMotion(): boolean {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  useEffect(() => {
    document.documentElement.dataset.reducedMotion = reduced ? "true" : "false";
  }, [reduced]);
  return reduced;
}

export function useInterval(callback: () => void, ms: number | null) {
  const cb = useRef(callback);
  cb.current = callback;
  useEffect(() => {
    if (!ms) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") cb.current();
    }, ms);
    return () => window.clearInterval(id);
  }, [ms]);
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

/** Persists lightweight UI state (filters, selected tab) in sessionStorage. */
export function useSessionState<T>(key: string, initial: T): [T, (value: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const update = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      try { sessionStorage.setItem(key, JSON.stringify(resolved)); } catch { /* ignore */ }
      return resolved;
    });
  }, [key]);
  return [value, update];
}
