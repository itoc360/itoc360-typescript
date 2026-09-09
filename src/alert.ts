import { ValidationError } from "./errors.js";

/**
 * Urgency of an alert.
 *
 * ITOC360 maps it to the alert's priority: `critical` to CRITICAL, `error` to
 * HIGH, `warning` to MEDIUM and `info` to LOW. Any other value leaves the
 * alert without a priority.
 */
export const Severity = {
  Critical: "critical",
  Error: "error",
  Warning: "warning",
  Info: "info",
} as const;

export type Severity = (typeof Severity)[keyof typeof Severity];

/**
 * Whether an alert is starting or ending. `firing` opens or updates an alert
 * and `resolved` closes it. No other value is accepted by ITOC360.
 */
export const Status = {
  Firing: "firing",
  Resolved: "resolved",
} as const;

export type Status = (typeof Status)[keyof typeof Status];

/** Labels the sender in the payload ITOC360 stores. */
const DEFAULT_RECEIVER = "itoc360-typescript";

/** A single alert to send to ITOC360. */
export interface Alert {
  /**
   * Identifies the alert across its lifetime. Required.
   *
   * ITOC360 deduplicates on this value: an event whose fingerprint matches an
   * open alert updates that alert instead of raising a new one. Derive it from
   * what makes the condition unique — the host, the check and the object it
   * watches, say — and keep it stable between the firing and the resolved
   * event.
   */
  fingerprint: string;

  /**
   * One-line description shown as the alert's title in ITOC360 and in the
   * notifications it sends. Required.
   */
  summary: string;

  /** Optional longer text shown alongside the summary. */
  description?: string;

  /** Sets the alert's priority. Defaults to `warning`. */
  severity?: Severity;

  /** Whether the alert is firing or resolved. Defaults to `firing`. */
  status?: Status;

  /**
   * Arbitrary key-value pairs describing the alert, such as the instance or
   * the service it concerns. Escalation rules can match on them.
   *
   * A `severity` key is added from {@link severity}; an explicit entry here
   * does not override it.
   */
  labels?: Record<string, string>;

  /**
   * Additional key-value pairs carried with the alert. `summary` and
   * `description` are filled in from the fields above.
   */
  annotations?: Record<string, string>;

  /** When the condition began. Defaults to the time of sending. */
  startsAt?: Date;

  /**
   * When the condition cleared. Sent only for resolved alerts, where it
   * defaults to the time of sending.
   */
  endsAt?: Date;

  /**
   * Optional link back to whatever raised the alert — a dashboard, a run, a
   * log query.
   */
  generatorUrl?: string;

  /** Names the sender in the stored payload. Defaults to `itoc360-typescript`. */
  receiver?: string;
}

/** One entry of {@link AlertmanagerPayload.alerts}. */
interface AlertmanagerAlert {
  status: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  fingerprint: string;
  endsAt?: string;
  generatorURL?: string;
}

/**
 * The Prometheus Alertmanager webhook body — the format ITOC360 expects from
 * prometheus, mimir, cortex, loki, signoz and grafana sources.
 */
export interface AlertmanagerPayload {
  receiver: string;
  status: string;
  alerts: AlertmanagerAlert[];
  groupLabels: Record<string, string>;
  commonLabels: Record<string, string>;
  commonAnnotations: Record<string, string>;
  version: string;
  groupKey: string;
}

/** Renders a date as RFC 3339 in UTC, to the second. */
function rfc3339(value: Date): string {
  return `${value.toISOString().slice(0, 19)}Z`;
}

/**
 * Checks that an alert can be sent. {@link ITOC360.sendAlert} calls this
 * before every request, so calling it directly is only useful to report a
 * problem earlier.
 *
 * @throws {ValidationError} if a required field is missing or the status is
 * not one ITOC360 accepts.
 */
export function validateAlert(alert: Alert): void {
  if (!alert.fingerprint) {
    throw new ValidationError(
      "fingerprint",
      "required: ITOC360 deduplicates alerts on this value, and events sent " +
        "without one collapse into a single alert",
    );
  }
  if (!alert.summary) {
    throw new ValidationError(
      "summary",
      "required: it is the alert title shown in ITOC360 and in notifications",
    );
  }
  // Read as a plain string: a JavaScript caller is not bound by the Status
  // union, and an unknown value makes ITOC360 answer 500 rather than 400.
  const status: string | undefined = alert.status;
  if (status !== undefined && status !== Status.Firing && status !== Status.Resolved) {
    throw new ValidationError(
      "status",
      `${status}: must be either "firing" or "resolved"`,
    );
  }
}

/**
 * Expands an alert into the Alertmanager body ITOC360 reads, applying the
 * documented defaults.
 *
 * @param now Clock reading used for the timestamps the alert leaves unset.
 */
export function buildPayload(
  alert: Alert,
  now: Date = new Date(),
): AlertmanagerPayload {
  const status = alert.status ?? Status.Firing;
  const severity = alert.severity ?? Severity.Warning;
  const receiver = alert.receiver ?? DEFAULT_RECEIVER;

  // ITOC360 reads the priority from alerts[0].labels.severity, so the field
  // wins over any entry the caller put in labels.
  const labels: Record<string, string> = { ...alert.labels, severity };

  // ITOC360 renders the alert title from commonAnnotations.summary.
  const annotations: Record<string, string> = {
    ...alert.annotations,
    summary: alert.summary,
  };
  if (alert.description) annotations.description = alert.description;

  const entry: AlertmanagerAlert = {
    status,
    labels,
    annotations,
    startsAt: rfc3339(alert.startsAt ?? now),
    fingerprint: alert.fingerprint,
  };
  if (alert.generatorUrl) entry.generatorURL = alert.generatorUrl;

  if (status === Status.Resolved) {
    entry.endsAt = rfc3339(alert.endsAt ?? now);
  } else if (alert.endsAt) {
    entry.endsAt = rfc3339(alert.endsAt);
  }

  return {
    receiver,
    status,
    alerts: [entry],
    groupLabels: { fingerprint: alert.fingerprint },
    commonLabels: labels,
    commonAnnotations: annotations,
    version: "4",
    groupKey: alert.fingerprint,
  };
}
