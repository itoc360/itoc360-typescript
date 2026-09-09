import { describe, expect, it } from "vitest";

import {
  buildPayload,
  Severity,
  Status,
  validateAlert,
  ValidationError,
  type Alert,
} from "../src/index.js";

/** The clock reading used wherever a test needs the defaults to be predictable. */
const FIXED_NOW = new Date("2026-09-07T11:04:22.000Z");

describe("validateAlert", () => {
  it("accepts a complete alert", () => {
    expect(() => {
      validateAlert({ fingerprint: "fp", summary: "s" });
    }).not.toThrow();
  });

  it("accepts a resolved alert", () => {
    expect(() => {
      validateAlert({ fingerprint: "fp", summary: "s", status: Status.Resolved });
    }).not.toThrow();
  });

  it.each([
    ["fingerprint", { fingerprint: "", summary: "s" }],
    ["summary", { fingerprint: "fp", summary: "" }],
    // ITOC360 answers 500 rather than 400 for an unknown status, so the SDK
    // rejects it before the request goes out.
    ["status", { fingerprint: "fp", summary: "s", status: "acknowledged" }],
  ])("rejects a missing or invalid %s", (field, alert) => {
    try {
      validateAlert(alert as Alert);
      expect.unreachable("expected a ValidationError");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).field).toBe(field);
    }
  });
});

describe("buildPayload", () => {
  it("applies the documented defaults", () => {
    const payload = buildPayload(
      { fingerprint: "fp", summary: "Disk full" },
      FIXED_NOW,
    );

    expect(payload.status).toBe("firing");
    expect(payload.receiver).toBe("itoc360-typescript");
    expect(payload.alerts).toHaveLength(1);

    const entry = payload.alerts[0];
    expect(entry?.labels.severity).toBe("warning");
    expect(entry?.startsAt).toBe("2026-09-07T11:04:22Z");
    expect(entry?.endsAt).toBeUndefined();
  });

  it("carries the fields ITOC360 reads", () => {
    const alert: Alert = {
      fingerprint: "db-primary-disk-full",
      summary: "Disk usage on db-primary is at 95%",
      description: "The data volume has less than 5% free space left.",
      severity: Severity.Critical,
      labels: { instance: "db-01" },
    };
    const payload = buildPayload(alert, FIXED_NOW);
    const entry = payload.alerts[0];

    // ITOC360 deduplicates on alerts[0].fingerprint.
    expect(entry?.fingerprint).toBe(alert.fingerprint);
    // It reads the priority from alerts[0].labels.severity.
    expect(entry?.labels.severity).toBe("critical");
    // It renders the alert title from commonAnnotations.summary.
    expect(payload.commonAnnotations.summary).toBe(alert.summary);
    expect(payload.commonAnnotations.description).toBe(alert.description);
    expect(entry?.labels.instance).toBe("db-01");
  });

  it("lets the severity field win over a severity label", () => {
    const payload = buildPayload(
      {
        fingerprint: "fp",
        summary: "s",
        severity: Severity.Critical,
        labels: { severity: "info" },
      },
      FIXED_NOW,
    );

    expect(payload.alerts[0]?.labels.severity).toBe("critical");
  });

  it("does not mutate the caller's objects", () => {
    const labels = { instance: "db-01" };
    const annotations = { runbook: "https://example.test/runbook" };

    buildPayload({ fingerprint: "fp", summary: "s", labels, annotations }, FIXED_NOW);

    expect(labels).toEqual({ instance: "db-01" });
    expect(annotations).toEqual({ runbook: "https://example.test/runbook" });
  });

  it("sets endsAt for a resolved alert", () => {
    const payload = buildPayload(
      { fingerprint: "fp", summary: "s", status: Status.Resolved },
      FIXED_NOW,
    );

    expect(payload.status).toBe("resolved");
    expect(payload.alerts[0]?.endsAt).toBe("2026-09-07T11:04:22Z");
  });

  it("renders timestamps as RFC 3339 in UTC", () => {
    const payload = buildPayload(
      {
        fingerprint: "fp",
        summary: "s",
        status: Status.Resolved,
        // 14:04 in UTC+03:00 is 11:04 UTC.
        startsAt: new Date("2026-09-07T14:04:22+03:00"),
        endsAt: new Date("2026-09-07T14:09:22+03:00"),
      },
      FIXED_NOW,
    );

    expect(payload.alerts[0]?.startsAt).toBe("2026-09-07T11:04:22Z");
    expect(payload.alerts[0]?.endsAt).toBe("2026-09-07T11:09:22Z");
  });

  it("omits generatorURL unless a link is given", () => {
    expect(
      buildPayload({ fingerprint: "fp", summary: "s" }, FIXED_NOW).alerts[0]
        ?.generatorURL,
    ).toBeUndefined();

    expect(
      buildPayload(
        { fingerprint: "fp", summary: "s", generatorUrl: "https://example.test/run/1" },
        FIXED_NOW,
      ).alerts[0]?.generatorURL,
    ).toBe("https://example.test/run/1");
  });

  it("satisfies the fields the provider schema requires", () => {
    // The prometheus provider's JSON Schema requires receiver, status and
    // alerts; everything else is optional.
    const payload: unknown = JSON.parse(
      JSON.stringify(buildPayload({ fingerprint: "fp", summary: "s" }, FIXED_NOW)),
    );
    const record = payload as Record<string, unknown>;

    expect(record.receiver).toBeDefined();
    expect(record.status).toBeDefined();
    expect(Array.isArray(record.alerts)).toBe(true);
  });

  it("accepts plain strings for severity and status", () => {
    // Severity and Status are string unions, so callers can pass literals.
    const payload = buildPayload(
      { fingerprint: "fp", summary: "s", severity: "error", status: "resolved" },
      FIXED_NOW,
    );

    expect(payload.status).toBe("resolved");
    expect(payload.alerts[0]?.labels.severity).toBe("error");
  });
});
