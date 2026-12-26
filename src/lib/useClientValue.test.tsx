/**
 * Values that depend on the visitor's date must not appear in the first client
 * render, or hydrating the static HTML fails with a mismatch (React #418).
 */
import { act } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { vi, describe, it, expect } from "vitest";
import type { ReactNode } from "react";
import SeasonBadge from "~/components/SeasonBadge";
import Home from "~/pages/Home";
import { useClientValue } from "./useClientValue";

vi.mock("~/components/PageHead", () => ({ default: () => null }));

/** Server-renders with no window, then hydrates; returns the container and any recoverable errors. */
function hydrate(node: ReactNode) {
  vi.stubGlobal("window", undefined);
  const html = renderToString(node);
  vi.unstubAllGlobals();

  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const errors: unknown[] = [];
  act(() => {
    hydrateRoot(container, node, { onRecoverableError: (e) => errors.push(e) });
  });
  return { container, errors };
}

function Probe() {
  const value = useClientValue(() => "client");
  return <span>{value ?? "server"}</span>;
}

describe("useClientValue", () => {
  it("hydrates without a mismatch, then shows the client value", () => {
    const { container, errors } = hydrate(<Probe />);
    expect(errors).toEqual([]);
    expect(container.textContent).toBe("client");
  });
});

describe("date-dependent components hydrate cleanly", () => {
  it("SeasonBadge", () => {
    const { container, errors } = hydrate(<SeasonBadge />);
    expect(errors).toEqual([]);
    expect(container.textContent).toContain("Year");
  });

  it("Home", () => {
    const { errors } = hydrate(
      <MemoryRouter>
        <Home />
      </MemoryRouter>,
    );
    expect(errors).toEqual([]);
  });
});
