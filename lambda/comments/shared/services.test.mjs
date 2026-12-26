import { vi, describe, it, expect, beforeEach } from "vitest";

const sends = vi.hoisted(() => ({ comprehend: vi.fn(), ses: vi.fn(), cognito: vi.fn(), secrets: vi.fn() }));

const command = vi.hoisted(
  () => (name) =>
    class {
      constructor(input) {
        this.name = name;
        this.input = input;
      }
    },
);

vi.mock("@aws-sdk/client-comprehend", () => ({
  ComprehendClient: class {
    send = sends.comprehend;
  },
  DetectToxicContentCommand: command("DetectToxicContent"),
}));
vi.mock("@aws-sdk/client-ses", () => ({
  SESClient: class {
    send = sends.ses;
  },
  SendEmailCommand: command("SendEmail"),
}));
vi.mock("@aws-sdk/client-cognito-identity-provider", () => ({
  CognitoIdentityProviderClient: class {
    send = sends.cognito;
  },
  AdminDeleteUserCommand: command("AdminDeleteUser"),
}));
vi.mock("@aws-sdk/client-secrets-manager", () => ({
  SecretsManagerClient: class {
    send = sends.secrets;
  },
  GetSecretValueCommand: command("GetSecretValue"),
}));

import {
  screen,
  notifyReview,
  deleteAccount,
  postExists,
  verifyHuman,
  resetTurnstileSecret,
} from "./services.mjs";

beforeEach(() => {
  for (const s of Object.values(sends)) s.mockReset().mockResolvedValue({});
  process.env.SITE_ORIGIN = "https://hopeandtruthministry.com";
  process.env.RECIPIENT_EMAIL = "owner@example.com";
  process.env.SENDER_EMAIL = "noreply@example.com";
  process.env.USER_POOL_ID = "pool-1";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("screen", () => {
  it("flags a screened label at or above the threshold", async () => {
    sends.comprehend.mockResolvedValue({
      ResultList: [{ Labels: [{ Name: "INSULT", Score: 0.9 }] }],
    });
    expect(await screen("text")).toEqual({ flagged: true, reason: "INSULT" });
  });

  it("passes low scores and labels it doesn't screen", async () => {
    sends.comprehend.mockResolvedValue({
      ResultList: [{ Labels: [{ Name: "INSULT", Score: 0.2 }, { Name: "OTHER", Score: 0.99 }] }, {}],
    });
    expect(await screen("text")).toEqual({ flagged: false });
    sends.comprehend.mockResolvedValue({});
    expect(await screen("text")).toEqual({ flagged: false });
  });

  it("splits long text so all of it is screened", async () => {
    sends.comprehend.mockResolvedValue({ ResultList: [] });
    await screen("a".repeat(1200));
    const segments = sends.comprehend.mock.calls[0][0].input.TextSegments;
    expect(segments.map((s) => s.Text.length)).toEqual([500, 500, 200]);
  });

  it("fails open when the service errors", async () => {
    sends.comprehend.mockRejectedValue(new Error("down"));
    expect(await screen("text")).toEqual({ flagged: false });
  });
});

describe("notifyReview", () => {
  it("emails a review link without the comment text", async () => {
    await notifyReview("reports");
    const { input } = sends.ses.mock.calls[0][0];
    expect(input.Destination.ToAddresses).toEqual(["owner@example.com"]);
    expect(input.Message.Body.Text.Data).toContain("https://hopeandtruthministry.com/moderation/");
    expect(input.Message.Body.Text.Data).toContain("reports");
  });

  it("swallows a send failure", async () => {
    sends.ses.mockRejectedValue(new Error("nope"));
    await expect(notifyReview("screening")).resolves.toBeUndefined();
  });
});

describe("deleteAccount", () => {
  it("deletes the user from the pool by username", async () => {
    await deleteAccount("ruth@example.com");
    expect(sends.cognito.mock.calls[0][0].input).toEqual({
      UserPoolId: "pool-1",
      Username: "ruth@example.com",
    });
  });
});

describe("postExists", () => {
  it("checks the published page once and caches the answer", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    expect(await postExists("sermons", "cached-post")).toBe(true);
    expect(await postExists("sermons", "cached-post")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("https://hopeandtruthministry.com/sermons/cached-post/", {
      method: "HEAD",
    });
  });

  it("caches a 404 but retries after a server error", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 404 });
    vi.stubGlobal("fetch", fetchMock);
    expect(await postExists("sermons", "missing-post")).toBe(false);
    expect(await postExists("sermons", "missing-post")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue({ status: 503 });
    expect(await postExists("sermons", "flaky-post")).toBe(false);
    expect(await postExists("sermons", "flaky-post")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("treats a network failure as not found", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await postExists("sermons", "offline-post")).toBe(false);
  });
});

describe("verifyHuman", () => {
  const verdict = (success) => ({ ok: true, json: async () => ({ success }) });

  beforeEach(() => {
    resetTurnstileSecret();
    sends.secrets.mockReset();
    process.env.TURNSTILE_SECRET_ID = "test/cloudflare";
    process.env.TURNSTILE_SECRET_KEY = "cloudflare";
    sends.secrets.mockResolvedValue({
      SecretString: JSON.stringify({ other: "unrelated", cloudflare: "test-secret" }),
    });
  });

  it("sends the secret, token and IP to the verifier, reading the secret once", async () => {
    const fetchMock = vi.fn().mockResolvedValue(verdict(true));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("pass");
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("pass");
    expect(sends.secrets).toHaveBeenCalledTimes(1);
    expect(sends.secrets.mock.calls[0][0].input).toEqual({ SecretId: "test/cloudflare" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const form = new URLSearchParams(init.body);
    expect(form.get("secret")).toBe("test-secret");
    expect(form.get("response")).toBe("tok");
    expect(form.get("remoteip")).toBe("203.0.113.7");
  });

  it("fails a token the verifier rejects, or a missing token without calling it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(verdict(false));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("fail");
    fetchMock.mockClear();
    expect(await verifyHuman(undefined, "203.0.113.7")).toBe("fail");
    expect(await verifyHuman("", "203.0.113.7")).toBe("fail");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns error when the verifier can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("error");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 502 }));
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("error");
  });

  it("gives up on a slow verifier so the request can't hang", async () => {
    const fetchMock = vi.fn().mockResolvedValue(verdict(true));
    vi.stubGlobal("fetch", fetchMock);
    await verifyHuman("tok", "203.0.113.7");
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError")));
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("error");
  });

  it("fails, not passes, when the secret can't be read", async () => {
    const fetchMock = vi.fn().mockResolvedValue(verdict(true));
    vi.stubGlobal("fetch", fetchMock);
    sends.secrets.mockRejectedValue(new Error("AccessDeniedException"));
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("fail");
    sends.secrets.mockResolvedValue({ SecretString: "not json" });
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("fail");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails without calling the verifier when the secret lacks the expected key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(verdict(true));
    vi.stubGlobal("fetch", fetchMock);
    sends.secrets.mockResolvedValue({ SecretString: JSON.stringify({ other: "unrelated" }) });
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("fail");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the cloudflare key by default and sends no IP when there is none", async () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: false }) });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verifyHuman("tok")).toBe("fail");
    const form = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expect(form.get("secret")).toBe("test-secret");
    expect(form.has("remoteip")).toBe(false);
    vi.mocked(console.error).mockRestore();
  });

  it("logs the verifier's error codes when it rejects a token", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: false, "error-codes": ["invalid-input-secret"] }) }),
    );
    expect(await verifyHuman("tok", "203.0.113.7")).toBe("fail");
    expect(log.mock.calls.flat().join(" ")).toContain("invalid-input-secret");
    log.mockRestore();
  });

  it("passes everything when no secret is configured", async () => {
    delete process.env.TURNSTILE_SECRET_ID;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyHuman(undefined, "203.0.113.7")).toBe("pass");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
