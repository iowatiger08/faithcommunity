import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi, describe, it, expect, beforeEach } from "vitest";
import Contact from "./Contact";

// PageHead uses react-helmet-async which needs a HelmetProvider in tests;
// simpler to just silence it
vi.mock("~/components/PageHead", () => ({ default: () => null }));

const mockFetch = vi.fn();
global.fetch = mockFetch;

function renderContact() {
  return render(
    <MemoryRouter>
      <Contact />
    </MemoryRouter>
  );
}

function fillForm(
  email = "test@example.com",
  category = "Prayer Request",
  message = "Please hold my family in prayer."
) {
  fireEvent.change(screen.getByPlaceholderText("you@example.com"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: category },
  });
  fireEvent.change(screen.getByPlaceholderText("Your message…"), {
    target: { value: message },
  });
}

interface TurnstileOptions { sitekey: string; callback: (token: string) => void }
const turnstile = {
  render: vi.fn<(el: HTMLElement, opts: TurnstileOptions) => string>(() => "widget-1"),
  reset: vi.fn(),
  remove: vi.fn(),
};

describe("Contact page", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    turnstile.render.mockClear();
    turnstile.reset.mockClear();
    turnstile.remove.mockClear();
    vi.stubEnv("VITE_TURNSTILE_SITE_KEY", "site-key-123");
    (window as unknown as { turnstile: typeof turnstile }).turnstile = turnstile;
  });

  function solveChallenge(token = "tok-abc") {
    const opts = turnstile.render.mock.calls[0][1];
    act(() => opts.callback(token));
  }

  it("renders the verification widget with the site key", () => {
    renderContact();
    expect(turnstile.render).toHaveBeenCalledTimes(1);
    expect(turnstile.render.mock.calls[0][1].sitekey).toBe("site-key-123");
  });

  it("sends the verification token and how long the form was open", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    renderContact();
    solveChallenge("tok-xyz");
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await waitFor(() => expect(screen.getByText("Thank you.")).toBeTruthy());

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { token: string; elapsedMs: number };
    expect(body.token).toBe("tok-xyz");
    expect(typeof body.elapsedMs).toBe("number");
    expect(body.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("asks the visitor to wait when the check has not finished", async () => {
    renderContact();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await waitFor(() =>
      expect(screen.getByText(/verification check to finish/i)).toBeTruthy()
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("resets the widget after a failed submission so a new token is issued", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false });
    renderContact();
    solveChallenge();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await waitFor(() => expect(screen.getByText(/Something went wrong/)).toBeTruthy());
    expect(turnstile.reset).toHaveBeenCalledWith("widget-1");
  });

  it("says where a message goes and links to the privacy notice", () => {
    renderContact();
    expect(screen.getByText(/goes to Tony and no one else/i)).toBeTruthy();
    expect(screen.getByText(/never published/i)).toBeTruthy();
    const hrefs = Array.from(
      document.querySelectorAll("a")
    ).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/privacy");
    expect(hrefs).toContain("/care#crisis");
  });

  it("renders the required form fields", () => {
    renderContact();
    expect(screen.getByPlaceholderText("you@example.com")).toBeTruthy();
    expect(screen.getByRole("combobox")).toBeTruthy();
    expect(screen.getByPlaceholderText("Your message…")).toBeTruthy();
  });

  it("shows all four category options", () => {
    renderContact();
    const select = screen.getByRole("combobox");
    const options = Array.from((select as HTMLSelectElement).options).map(
      (o) => o.value
    );
    expect(options).toContain("Prayer Request");
    expect(options).toContain("General Question");
    expect(options).toContain("Feedback / Reflection");
    expect(options).toContain("Other");
  });

  it("renders the honeypot field hidden from assistive technology", () => {
    renderContact();
    const honeypot = document.querySelector('input[name="website"]');
    expect(honeypot).toBeTruthy();
    expect(honeypot?.closest('[aria-hidden="true"]')).toBeTruthy();
  });

  it("sends whatever a bot types into the honeypot", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    renderContact();
    solveChallenge();
    fillForm();
    fireEvent.change(document.querySelector('input[name="website"]')!, {
      target: { value: "http://spam.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await waitFor(() => expect(screen.getByText("Thank you.")).toBeTruthy());

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { website: string };
    expect(body.website).toBe("http://spam.example");
  });

  it("subscribe checkbox is disabled", () => {
    renderContact();
    const checkbox = document.querySelector(
      'input[type="checkbox"]'
    ) as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
  });

  it("shows success confirmation after a successful submission", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    renderContact();
    solveChallenge();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    await waitFor(() => {
      expect(screen.getByText("Thank you.")).toBeTruthy();
      expect(screen.getByText(/held in care/)).toBeTruthy();
    });
  });

  it("shows error message when fetch rejects", async () => {
    mockFetch.mockRejectedValueOnce(new Error("network error"));
    renderContact();
    solveChallenge();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    await waitFor(() => {
      expect(screen.getByText(/Something went wrong/)).toBeTruthy();
    });
  });

  it("shows error message when the server returns a non-ok response", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false });
    renderContact();
    solveChallenge();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    await waitFor(() => {
      expect(screen.getByText(/Something went wrong/)).toBeTruthy();
    });
  });

  it("sends email, category, message, and honeypot in the request body", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    renderContact();
    solveChallenge();
    fillForm("me@example.com", "General Question", "Hello.");
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    await waitFor(() => expect(screen.getByText("Thank you.")).toBeTruthy());

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    interface ContactBody { email: string; category: string; message: string; website?: string }
    const body = JSON.parse(init.body as string) as ContactBody;
    expect(body.email).toBe("me@example.com");
    expect(body.category).toBe("General Question");
    expect(body.message).toBe("Hello.");
    expect("website" in body).toBe(true);
  });

  it("disables the submit button while sending", async () => {
    let resolveFetch!: (v: unknown) => void;
    mockFetch.mockReturnValueOnce(
      new Promise((r) => { resolveFetch = r; })
    );
    renderContact();
    solveChallenge();
    fillForm();
    const btn = screen.getByRole("button", { name: /send message/i });
    fireEvent.click(btn);

    expect((btn as HTMLButtonElement).disabled).toBe(true);
    resolveFetch({ ok: true });

    await waitFor(() => expect(screen.getByText("Thank you.")).toBeTruthy());
  });
});
