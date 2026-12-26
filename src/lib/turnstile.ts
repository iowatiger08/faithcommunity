// Cloudflare Turnstile bot check, run on demand. The widget stays hidden
// unless Cloudflare needs the visitor to click a checkbox.
import { useCallback, useEffect, useRef } from "react";

export const TURNSTILE_SCRIPT =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface RenderOptions {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
  "timeout-callback"?: () => void;
  execution?: "render" | "execute";
  appearance?: "always" | "execute" | "interaction-only";
}

interface Turnstile {
  render: (el: HTMLElement, opts: RenderOptions) => string;
  execute: (widgetId: string) => void;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

/** How long to wait for the Turnstile script before giving up. */
export const LOAD_TIMEOUT_MS = 15_000;
/** How long one check may take, including a checkbox the visitor has to click. */
export const CHECK_TIMEOUT_MS = 60_000;

let loading: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<Turnstile>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT}"]`);
    if (!script) {
      script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT;
      script.async = true;
      document.head.appendChild(script);
    }
    const tag = script;
    // An existing tag may have failed before we got here, and its load/error
    // events won't fire again, so the timer is what ends the wait.
    const timer = setTimeout(() => fail(), LOAD_TIMEOUT_MS);
    function fail() {
      clearTimeout(timer);
      // Drop the tag so the next try loads the script again.
      tag.remove();
      loading = null;
      reject(new Error("turnstile_load_failed"));
    }
    tag.addEventListener("load", () => {
      clearTimeout(timer);
      if (!window.turnstile) return fail();
      // From here on window.turnstile answers directly.
      loading = null;
      resolve(window.turnstile);
    });
    tag.addEventListener("error", fail);
  });
  return loading;
}

interface Pending {
  resolve: (token: string) => void;
  reject: (err: Error) => void;
}

/**
 * Attach `ref` to an empty div. `getToken()` runs the check and resolves with a
 * fresh single-use token, or "" when no site key is configured.
 */
export function useTurnstile() {
  const ref = useRef<HTMLDivElement | null>(null);
  const widgetId = useRef<string | null>(null);
  // The element the widget was rendered into. If the container unmounts and a
  // new one mounts, the old widget is gone and a new one has to be rendered.
  const widgetEl = useRef<HTMLElement | null>(null);
  const pending = useRef<Pending | null>(null);
  // One check at a time, since every call shares the one widget.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // Read at render so tests can stub it; Vite inlines it at build.
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "";

  useEffect(
    () => () => {
      if (widgetId.current !== null) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
      widgetEl.current = null;
    },
    [],
  );

  const getToken = useCallback((): Promise<string> => {
    if (siteKey === "") return Promise.resolve("");
    const next = queue.current
      .catch(() => undefined)
      .then(async () => {
        const turnstile = await loadTurnstile();
        return new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => settle.reject(new Error("turnstile_timeout")), CHECK_TIMEOUT_MS);
          const settle: Pending = {
            resolve: (token) => {
              clearTimeout(timer);
              pending.current = null;
              resolve(token);
            },
            reject: (err) => {
              clearTimeout(timer);
              pending.current = null;
              reject(err);
            },
          };
          pending.current = settle;

          if (widgetId.current !== null && widgetEl.current !== ref.current) {
            turnstile.remove(widgetId.current);
            widgetId.current = null;
            widgetEl.current = null;
          }
          if (widgetId.current === null) {
            if (!ref.current) return settle.reject(new Error("turnstile_no_container"));
            widgetEl.current = ref.current;
            widgetId.current = turnstile.render(ref.current, {
              sitekey: siteKey,
              execution: "execute",
              appearance: "interaction-only",
              callback: (token) => pending.current?.resolve(token),
              "error-callback": () => pending.current?.reject(new Error("turnstile_error")),
              "timeout-callback": () => pending.current?.reject(new Error("turnstile_timeout")),
              "expired-callback": () => pending.current?.reject(new Error("turnstile_expired")),
            });
          } else {
            turnstile.reset(widgetId.current);
          }
          turnstile.execute(widgetId.current);
        });
      });
    queue.current = next;
    return next;
  }, [siteKey]);

  return { ref, getToken };
}
