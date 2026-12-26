import { act, renderHook } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { useTurnstile } from "./turnstile";

type Opts = { callback: (t: string) => void; "error-callback": () => void; execution: string };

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
});
