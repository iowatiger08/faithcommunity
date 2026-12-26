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

function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT}"]`);
    if (!script) {
      script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener("load", () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile_missing")),
    );
    script.addEventListener("error", () => reject(new Error("turnstile_load_failed")));
  });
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
  const pending = useRef<Pending | null>(null);
  // One check at a time, since every call shares the one widget.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // Read at render so tests can stub it; Vite inlines it at build.
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "";

  useEffect(
    () => () => {
      if (widgetId.current !== null) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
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
          pending.current = { resolve, reject };
          if (widgetId.current === null) {
            if (!ref.current) return reject(new Error("turnstile_no_container"));
            widgetId.current = turnstile.render(ref.current, {
              sitekey: siteKey,
              execution: "execute",
              appearance: "interaction-only",
              callback: (token) => pending.current?.resolve(token),
              "error-callback": () => pending.current?.reject(new Error("turnstile_error")),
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
