import { act, renderHook } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { useTurnstile, CHECK_TIMEOUT_MS, LOAD_TIMEOUT_MS, TURNSTILE_SCRIPT } from "./turnstile";

type Opts = {
  callback: (t: string) => void;
  "error-callback": () => void;
  "timeout-callback": () => void;
  "expired-callback": () => void;
  execution: string;
};

let opts: Opts;
const fake = {
  render: vi.fn((_el: HTMLElement, o: Opts) => {
    opts = o;
    return "w1";
  }),
  execute: vi.fn(),
  reset: vi.fn(),
  remove: vi.fn(),
};

/** Starts a check and lets the widget render. The token is wrapped so awaiting this doesn't wait for it. */
async function begin(result: { current: ReturnType<typeof useTurnstile> }) {
  let token: Promise<string> = Promise.resolve("");
  await act(async () => {
    token = result.current.getToken();
    await new Promise((r) => setTimeout(r, 0));
  });
  return { token };
}

function setup() {
  const hook = renderHook(() => useTurnstile());
  hook.result.current.ref.current = document.createElement("div");
  return hook;
}

beforeEach(() => {
  vi.stubEnv("VITE_TURNSTILE_SITE_KEY", "site-key");
  for (const fn of Object.values(fake)) fn.mockClear();
  window.turnstile = fake as unknown as typeof window.turnstile;
});

afterEach(() => {
  vi.useRealTimers();
  document.querySelectorAll(`script[src="${TURNSTILE_SCRIPT}"]`).forEach((el) => el.remove());
  delete window.turnstile;
  vi.unstubAllEnvs();
});

describe("useTurnstile", () => {
  it("renders on first use and resolves with the token", async () => {
    const { result } = setup();
    const { token } = await begin(result);
    expect(fake.render).toHaveBeenCalledTimes(1);
    expect(opts.execution).toBe("execute");
    expect(fake.execute).toHaveBeenCalledWith("w1");
    opts.callback("tok-1");
    await expect(token).resolves.toBe("tok-1");
  });

  it("resets the widget for each later token, since a token is single-use", async () => {
    const { result } = setup();
    const { token: first } = await begin(result);
    opts.callback("tok-1");
    await first;

    const { token: second } = await begin(result);
    expect(fake.render).toHaveBeenCalledTimes(1);
    expect(fake.reset).toHaveBeenCalledWith("w1");
    opts.callback("tok-2");
    await expect(second).resolves.toBe("tok-2");
  });

  it("rejects when the check errors", async () => {
    const { result } = setup();
    const { token } = await begin(result);
    opts["error-callback"]();
    await expect(token).rejects.toThrow();
  });

  it("returns an empty token when no site key is set", async () => {
    vi.stubEnv("VITE_TURNSTILE_SITE_KEY", "");
    const { result } = setup();
    await expect(result.current.getToken()).resolves.toBe("");
    expect(fake.render).not.toHaveBeenCalled();
  });

  it("removes the widget on unmount", async () => {
    const { result, unmount } = setup();
    await begin(result);
    unmount();
    expect(fake.remove).toHaveBeenCalledWith("w1");
  });

  it("rejects when an interactive challenge times out or the token expires", async () => {
    const { result } = setup();
    const { token: first } = await begin(result);
    opts["timeout-callback"]();
    await expect(first).rejects.toThrow("turnstile_timeout");
    const { token: second } = await begin(result);
    opts["expired-callback"]();
    await expect(second).rejects.toThrow("turnstile_expired");
  });

  it("gives up on a check that never answers, so later checks can run", async () => {
    vi.useFakeTimers();
    const { result } = setup();
    let first: Promise<string> = Promise.resolve("");
    await act(async () => {
      first = result.current.getToken();
      await vi.advanceTimersByTimeAsync(0);
    });
    const firstDone = expect(first).rejects.toThrow("turnstile_timeout");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    });
    await firstDone;

    let second: Promise<string> = Promise.resolve("");
    await act(async () => {
      second = result.current.getToken();
      await vi.advanceTimersByTimeAsync(0);
    });
    opts.callback("tok-2");
    await expect(second).resolves.toBe("tok-2");
  });

  it("rejects instead of waiting forever on a script tag that already failed", async () => {
    vi.useFakeTimers();
    delete window.turnstile;
    const dead = document.createElement("script");
    dead.src = TURNSTILE_SCRIPT;
    document.head.appendChild(dead);
    const { result } = setup();
    let token: Promise<string> = Promise.resolve("");
    await act(async () => {
      token = result.current.getToken();
      await Promise.resolve();
    });
    const done = expect(token).rejects.toThrow("turnstile_load_failed");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    });
    await done;
  });

  it("renders a new widget when the container is replaced", async () => {
    const { result } = setup();
    const { token: first } = await begin(result);
    opts.callback("tok-1");
    await first;

    // The container unmounted and a new one mounted in its place.
    result.current.ref.current = document.createElement("div");
    const { token: second } = await begin(result);
    expect(fake.remove).toHaveBeenCalledWith("w1");
    expect(fake.render).toHaveBeenCalledTimes(2);
    opts.callback("tok-2");
    await expect(second).resolves.toBe("tok-2");
  });

  it("rejects when there is no container to render into", async () => {
    const { result } = renderHook(() => useTurnstile());
    await expect(result.current.getToken()).rejects.toThrow("turnstile_no_container");
  });

  describe("loading the script", () => {
    const scriptTag = () => document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT}"]`);

    async function start() {
      delete window.turnstile;
      const { result } = setup();
      let token: Promise<string> = Promise.resolve("");
      await act(async () => {
        token = result.current.getToken();
        await Promise.resolve();
      });
      return { token };
    }

    it("adds the script once and runs the check after it loads", async () => {
      const { token } = await start();
      const tag = scriptTag();
      expect(tag).not.toBeNull();
      window.turnstile = fake as unknown as typeof window.turnstile;
      await act(async () => {
        tag!.dispatchEvent(new Event("load"));
        await new Promise((r) => setTimeout(r, 0));
      });
      opts.callback("tok-1");
      await expect(token).resolves.toBe("tok-1");
    });

    it("shares one load between checks that start while the script loads", async () => {
      delete window.turnstile;
      const a = setup();
      const b = setup();
      await act(async () => {
        void a.result.current.getToken().catch(() => undefined);
        void b.result.current.getToken().catch(() => undefined);
        await Promise.resolve();
      });
      expect(document.querySelectorAll(`script[src="${TURNSTILE_SCRIPT}"]`)).toHaveLength(1);
      await act(async () => {
        scriptTag()!.dispatchEvent(new Event("error"));
        await Promise.resolve();
      });
    });

    it("rejects and removes the tag when the script loads without Turnstile", async () => {
      const { token } = await start();
      const done = expect(token).rejects.toThrow("turnstile_load_failed");
      await act(async () => {
        scriptTag()!.dispatchEvent(new Event("load"));
        await Promise.resolve();
      });
      await done;
      expect(scriptTag()).toBeNull();
    });

    it("rejects and removes the tag when the script fails to load", async () => {
      const { token } = await start();
      const done = expect(token).rejects.toThrow("turnstile_load_failed");
      await act(async () => {
        scriptTag()!.dispatchEvent(new Event("error"));
        await Promise.resolve();
      });
      await done;
      expect(scriptTag()).toBeNull();
    });
  });
});
