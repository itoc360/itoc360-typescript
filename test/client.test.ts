import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  APIError,
  ITOC360,
  MissingTokenError,
  Severity,
  Status,
  TransportError,
  type Alert,
  type FetchLike,
} from "../src/index.js";
import {
  startFakeEventsApi,
  SUCCESS_BODY,
  TEST_TOKEN,
  type FakeEventsApi,
} from "./server.js";

let api: FakeEventsApi;

beforeEach(async () => {
  api = await startFakeEventsApi();
});

afterEach(async () => {
  await api.close();
});

/** A valid alert, for tests where the alert is not the subject. */
function sampleAlert(): Alert {
  return {
    fingerprint: "db-primary-disk-full",
    summary: "Disk usage on db-primary is at 95%",
    severity: Severity.Critical,
    status: Status.Firing,
  };
}

function client(overrides: { timeout?: number; userAgent?: string } = {}): ITOC360 {
  return new ITOC360({ token: TEST_TOKEN, baseUrl: api.url, ...overrides });
}

describe("constructor", () => {
  it.each(["", "   "])("rejects an empty token (%j)", (token) => {
    expect(() => new ITOC360({ token })).toThrow(MissingTokenError);
  });

  it("ignores a trailing slash on the base URL", async () => {
    const withSlash = new ITOC360({ token: TEST_TOKEN, baseUrl: `${api.url}/` });
    await withSlash.sendAlert(sampleAlert());

    expect(api.requests[0]?.path).toBe("/functions/v1/events");
  });
});

describe("sendAlert", () => {
  it("sends the request ITOC360 expects", async () => {
    const event = await client().sendAlert(sampleAlert());

    expect(api.requests).toHaveLength(1);
    const recorded = api.requests[0];

    expect(recorded?.method).toBe("POST");
    expect(recorded?.path).toBe("/functions/v1/events");
    expect(recorded?.headers.authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(recorded?.headers["content-type"]).toBe("application/json");
    expect(recorded?.headers["user-agent"]).toMatch(/^itoc360-typescript\//);

    // The token must never travel in the URL.
    expect(recorded?.query).toBe("");
    expect(recorded?.path).not.toContain(TEST_TOKEN);

    const body = recorded?.json() as Record<string, unknown>;
    expect(body.status).toBe("firing");
    expect(body.alerts).toHaveLength(1);

    expect(event.type).toBe("ALERT");
    expect(event.id).toBe(SUCCESS_BODY.id);
    expect(event.providerId).toBe(21);
    expect(event.tenantId).toBe(SUCCESS_BODY.tenant_id);
    expect(event.createdAt?.getUTCFullYear()).toBe(2026);
    expect(event.raw).toEqual(SUCCESS_BODY);
  });

  it("rejects an invalid alert without contacting ITOC360", async () => {
    await expect(client().sendAlert({ fingerprint: "", summary: "s" })).rejects.toThrow(
      /invalid alert: fingerprint/,
    );
    expect(api.requests).toHaveLength(0);
  });
});

describe("sendRaw", () => {
  it("sends the payload verbatim", async () => {
    // A Datadog-shaped payload, to show sendRaw imposes no format of its own.
    const payload = {
      alert_id: "42",
      alert_transition: "Triggered",
      alert_title: "CPU high",
      alert_type: "error",
    };
    await client().sendRaw(payload);

    const body = api.requests[0]?.json();
    expect(body).toEqual(payload);
    expect(body).not.toHaveProperty("alerts");
  });

  it("rejects a payload that cannot be encoded", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    await expect(client().sendRaw(circular)).rejects.toThrow(TransportError);
    expect(api.requests).toHaveLength(0);
  });

  it("rejects a payload that encodes to nothing", async () => {
    await expect(client().sendRaw(undefined)).rejects.toThrow(TransportError);
    expect(api.requests).toHaveLength(0);
  });
});

describe("options", () => {
  it("uses a custom user agent", async () => {
    await client({ userAgent: "acme-pager/2.1" }).sendAlert(sampleAlert());
    expect(api.requests[0]?.headers["user-agent"]).toBe("acme-pager/2.1");
  });

  it("uses a supplied fetch implementation", async () => {
    const seen: string[] = [];
    const spy: FetchLike = (input, init) => {
      seen.push(input);
      return globalThis.fetch(input, init);
    };

    const custom = new ITOC360({ token: TEST_TOKEN, baseUrl: api.url, fetch: spy });
    await custom.sendAlert(sampleAlert());

    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(`${api.url}/functions/v1/events`);
  });
});

describe("API errors", () => {
  const cases: {
    name: string;
    status: number;
    body: unknown;
    detail: string;
    unauthorized: boolean;
    subscriptionInactive: boolean;
    retryable: boolean;
  }[] = [
    {
      name: "invalid payload",
      status: 400,
      body: { error: "Invalid payload" },
      detail: "Invalid payload",
      unauthorized: false,
      subscriptionInactive: false,
      retryable: false,
    },
    {
      name: "missing token",
      status: 401,
      body: { error: "Unauthorized" },
      detail: "Unauthorized",
      unauthorized: true,
      subscriptionInactive: false,
      retryable: false,
    },
    {
      name: "unknown token",
      status: 404,
      body: { error: "Source not found" },
      detail: "Source not found",
      unauthorized: true,
      subscriptionInactive: false,
      retryable: false,
    },
    {
      name: "unknown token, lowercased",
      status: 404,
      body: { error: "source not found" },
      detail: "source not found",
      unauthorized: true,
      subscriptionInactive: false,
      retryable: false,
    },
    {
      name: "missing tenant is not a credential failure",
      status: 404,
      body: { error: "Tenant not found" },
      detail: "Tenant not found",
      unauthorized: false,
      subscriptionInactive: false,
      retryable: false,
    },
    {
      name: "lapsed subscription",
      status: 402,
      body: { error: "Tenant subscription is not active" },
      detail: "Tenant subscription is not active",
      unauthorized: false,
      subscriptionInactive: true,
      retryable: false,
    },
    {
      name: "request timeout",
      status: 408,
      body: { error: "Request Timeout" },
      detail: "Request Timeout",
      unauthorized: false,
      subscriptionInactive: false,
      retryable: true,
    },
    {
      name: "rate limited",
      status: 429,
      body: { error: "Too Many Requests" },
      detail: "Too Many Requests",
      unauthorized: false,
      subscriptionInactive: false,
      retryable: true,
    },
    {
      name: "server failure",
      status: 500,
      body: { error: "Internal Server Error" },
      detail: "Internal Server Error",
      unauthorized: false,
      subscriptionInactive: false,
      retryable: true,
    },
  ];

  it.each(cases)("maps $name", async (testCase) => {
    api.status = testCase.status;
    api.body = testCase.body;

    try {
      await client().sendAlert(sampleAlert());
      expect.unreachable("expected an APIError");
    } catch (error) {
      expect(error).toBeInstanceOf(APIError);
      const apiErr = error as APIError;
      expect(apiErr.status).toBe(testCase.status);
      expect(apiErr.detail).toBe(testCase.detail);
      expect(apiErr.unauthorized).toBe(testCase.unauthorized);
      expect(apiErr.subscriptionInactive).toBe(testCase.subscriptionInactive);
      expect(apiErr.retryable).toBe(testCase.retryable);
      expect(apiErr.message).not.toContain(TEST_TOKEN);
    }
  });

  it("keeps a bounded excerpt of a non-JSON gateway reply", async () => {
    api.status = 502;
    api.body = "<html>\n  <body>bad gateway</body>\n</html>";

    await expect(client().sendAlert(sampleAlert())).rejects.toMatchObject({
      status: 502,
      detail: "<html> <body>bad gateway</body> </html>",
      retryable: true,
    });
  });

  it("truncates a very long error body", async () => {
    api.status = 502;
    api.body = "x".repeat(5000);

    try {
      await client().sendAlert(sampleAlert());
      expect.unreachable("expected an APIError");
    } catch (error) {
      const detail = (error as APIError).detail;
      expect(detail).toHaveLength(203); // 200 characters plus the ellipsis
      expect(detail.endsWith("...")).toBe(true);
    }
  });

  it("falls back to the status text for an empty body", async () => {
    api.status = 403;
    api.body = "";

    await expect(client().sendAlert(sampleAlert())).rejects.toMatchObject({
      status: 403,
      detail: "Forbidden",
    });
  });
});

describe("transport failures", () => {
  it("reports an unreachable server", async () => {
    const url = api.url;
    await api.close();

    const unreachable = new ITOC360({ token: TEST_TOKEN, baseUrl: url, timeout: 2000 });
    const error = await unreachable.sendAlert(sampleAlert()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransportError);
    expect((error as Error).message).not.toContain(TEST_TOKEN);

    // Restart one so the shared teardown has something to close.
    api = await startFakeEventsApi();
  });

  it("reports a malformed success body", async () => {
    api.body = "{not json";

    const error = await client()
      .sendAlert(sampleAlert())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransportError);
    expect((error as Error).message).not.toContain(TEST_TOKEN);
  });

  it("reports a success body that is not an object", async () => {
    api.body = "[1, 2, 3]";
    await expect(client().sendAlert(sampleAlert())).rejects.toThrow(TransportError);
  });

  it("times out", async () => {
    api.delay = 500;

    const error = await client({ timeout: 50 })
      .sendAlert(sampleAlert())
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransportError);
    expect((error as Error).message).toMatch(/timed out after 50ms/);
  });

  it("honours a caller-supplied abort signal", async () => {
    api.delay = 500;
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 20);

    const error = await client()
      .sendAlert(sampleAlert(), { signal: controller.signal })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransportError);
    expect((error as Error).message).toMatch(/aborted/);
  });

  it("rejects immediately for an already-aborted signal", async () => {
    const error = await client()
      .sendAlert(sampleAlert(), { signal: AbortSignal.abort() })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransportError);
    expect(api.requests).toHaveLength(0);
  });
});

describe("response parsing", () => {
  it("tolerates a sparse or odd body", async () => {
    api.body = { id: "abc", created_at: "not a timestamp" };

    const event = await client().sendAlert(sampleAlert());

    expect(event.id).toBe("abc");
    expect(event.createdAt).toBeNull();
    expect(event.type).toBe("");
    expect(event.providerId).toBeNull();
  });

  it("accepts a Z-suffixed timestamp", async () => {
    api.body = { ...SUCCESS_BODY, created_at: "2026-09-07T11:04:22Z" };

    const event = await client().sendAlert(sampleAlert());

    expect(event.createdAt?.toISOString()).toBe("2026-09-07T11:04:22.000Z");
  });
});
