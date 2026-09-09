/**
 * TypeScript client for the ITOC360 Events API.
 *
 * ITOC360 is an incident management and on-call platform. This package sends
 * events to an ITOC360 source, which then runs them through the tenant's
 * escalation policies, on-call schedules and notification channels.
 *
 * ```ts
 * import { ITOC360, Severity, Status } from "@itoc360/sdk";
 *
 * const client = new ITOC360({ token: process.env.ITOC360_TOKEN! });
 *
 * await client.sendAlert({
 *   fingerprint: "db-primary-disk-full",
 *   summary: "Disk usage on db-primary is at 95%",
 *   severity: Severity.Critical,
 *   status: Status.Firing,
 * });
 * ```
 *
 * `fingerprint` is the deduplication key: ITOC360 groups every event carrying
 * the same fingerprint into one alert, so send the same value for the firing
 * and the resolved event.
 *
 * The token belongs on a server. It grants the ability to raise alerts in your
 * organization, so it must never be bundled into a browser or a mobile app.
 */

export { buildPayload, Severity, Status, validateAlert } from "./alert.js";
export type { Alert, AlertmanagerPayload } from "./alert.js";

export { DEFAULT_BASE_URL, ITOC360, VERSION } from "./client.js";
export type {
  ClientOptions,
  EventResponse,
  FetchLike,
  RequestOptions,
} from "./client.js";

export {
  APIError,
  ITOC360Error,
  MissingTokenError,
  TransportError,
  ValidationError,
} from "./errors.js";
