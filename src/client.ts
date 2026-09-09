import { buildPayload, validateAlert, type Alert } from "./alert.js";
import { APIError, MissingTokenError, TransportError } from "./errors.js";

/** ITOC360 API endpoint used unless {@link ClientOptions.baseUrl} says otherwise. */
export const DEFAULT_BASE_URL = "https://api.itoc360.app";

/** Version of this SDK, reported in the User-Agent header. */
export const VERSION = "0.1.0";

const EVENTS_PATH = "/functions/v1/events";

/**
 * Caps how much of an error response is kept, so a misbehaving proxy cannot
 * push an unbounded reply into an error message.
 */
const MAX_ERROR_DETAIL = 8 * 1024;

/** The subset of `fetch` this SDK relies on. */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<Response>;

/** Options for {@link ITOC360}. */
export interface ClientOptions {
  /**
   * The source token, created alongside a source in the ITOC360 web
   * application. It identifies both the organization the events belong to and
   * the payload format the endpoint expects.
   *
   * Read it from the environment or a secret store. Never commit it, and
   * never ship it to a browser — anyone who can read it can raise alerts in
   * your organization.
   */
  token: string;

  /**
   * A different ITOC360 deployment, for self-hosted installations and for
   * tests. A trailing slash is ignored.
   */
  baseUrl?: string;

  /** Milliseconds to wait for each request. Defaults to 30000. */
  timeout?: number;

  /**
   * Replaces the default User-Agent, which identifies this SDK and its
   * version. Prefer appending to it over replacing it.
   */
  userAgent?: string;

  /**
   * The `fetch` implementation to send through, which is where proxies,
   * retries and instrumentation belong. Defaults to the global `fetch`.
   */
  fetch?: FetchLike;
}

/** Per-request options. */
export interface RequestOptions {
  /**
   * Cancels the request. It is combined with the client's timeout, so
   * whichever fires first aborts the call.
   */
  signal?: AbortSignal;
}

/** The event ITOC360 recorded, returned on success. */
export interface EventResponse {
  /** Identifier of the stored event. */
  id: string;
  /** Organization the source belongs to. */
  tenantId: string;
  /** Provider the source is configured for. */
  providerId: number | null;
  /** Source the token resolved to. */
  sourceId: string;
  /** `"ALERT"` for a firing event and `"RESOLVE"` for a resolved one. */
  type: string;
  /** Deduplication key ITOC360 derived from the payload. */
  fingerprint: string;
  /** The body as ITOC360 stored it. */
  payload: unknown;
  /** When the event was recorded, or `null` if it could not be parsed. */
  createdAt: Date | null;
  /** The response exactly as ITOC360 sent it. */
  raw: Record<string, unknown>;
}

/** Ties the client timeout and a caller-supplied signal into one signal. */
interface Attempt {
  signal: AbortSignal;
  timedOut: () => boolean;
  dispose: () => void;
}

function startAttempt(timeout: number, external?: AbortSignal): Attempt {
  const controller = new AbortController();
  let timedOut = false;

  const forward = (): void => {
    controller.abort(external?.reason);
  };

  if (external?.aborted) {
    controller.abort(external.reason);
  } else if (external) {
    external.addEventListener("abort", forward, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", forward);
    },
  };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseTimestamp(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toEventResponse(body: Record<string, unknown>): EventResponse {
  const providerId = body.provider_id;
  return {
    id: asString(body.id),
    tenantId: asString(body.tenant_id),
    providerId: typeof providerId === "number" ? providerId : null,
    sourceId: asString(body.source_id),
    type: asString(body.type),
    fingerprint: asString(body.fingerprint),
    payload: body.payload,
    createdAt: parseTimestamp(body.created_at),
    raw: body,
  };
}

/** Turns a rejected response into an {@link APIError}. */
async function apiError(response: Response): Promise<APIError> {
  let text = "";
  try {
    // fetch has already buffered the body; the slice bounds what is kept.
    text = (await response.text()).slice(0, MAX_ERROR_DETAIL).trim();
  } catch {
    text = "";
  }

  if (text === "") {
    return new APIError(response.status, response.statusText || "no message returned");
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      for (const key of ["error", "message"] as const) {
        const value = record[key];
        if (typeof value === "string" && value !== "") {
          return new APIError(response.status, value);
        }
      }
    }
  } catch {
    // Not the documented shape — a gateway or proxy replied.
  }

  const excerpt = text.split(/\s+/).join(" ");
  return new APIError(
    response.status,
    excerpt.length > 200 ? `${excerpt.slice(0, 200)}...` : excerpt,
  );
}

/**
 * Sends events to a single ITOC360 source.
 *
 * An instance is safe to share across concurrent calls.
 */
export class ITOC360 {
  readonly #token: string;
  readonly #baseUrl: string;
  readonly #timeout: number;
  readonly #userAgent: string;
  readonly #fetch: FetchLike;

  /**
   * @throws {MissingTokenError} if the token is empty.
   */
  constructor(options: ClientOptions) {
    if (!options.token || options.token.trim() === "") {
      throw new MissingTokenError();
    }

    // The ambient types declare globalThis.fetch as always present, but it is
    // absent before Node 18 and in some stripped-down runtimes, so it is read
    // through an honestly optional shape.
    const { fetch: globalFetch } = globalThis as { fetch?: FetchLike };
    const impl = options.fetch ?? globalFetch;
    if (impl === undefined) {
      throw new TransportError(
        "no fetch implementation available: use Node 18 or later, or pass one " +
          "as the fetch option",
      );
    }

    this.#token = options.token;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#timeout = options.timeout ?? 30_000;
    this.#userAgent = options.userAgent ?? `itoc360-typescript/${VERSION}`;
    this.#fetch = impl;
  }

  /**
   * Sends an alert to ITOC360.
   *
   * The alert is expanded into the Prometheus Alertmanager webhook payload, so
   * the source must be configured for a provider that speaks it: prometheus,
   * mimir, cortex, loki, signoz or grafana. For any other provider, build that
   * vendor's payload and use {@link sendRaw}.
   *
   * @throws {ValidationError} if the alert is missing a fingerprint or a
   * summary, in which case ITOC360 is never contacted.
   * @throws {APIError} if ITOC360 rejects the request.
   * @throws {TransportError} if the request never reached ITOC360.
   */
  async sendAlert(alert: Alert, options: RequestOptions = {}): Promise<EventResponse> {
    validateAlert(alert);
    return this.sendRaw(buildPayload(alert), options);
  }

  /**
   * Sends `payload` to ITOC360 as the event body, encoded as JSON.
   *
   * It applies no shape of its own, so it works with every provider ITOC360
   * supports: pass the payload that provider documents. Use {@link sendAlert}
   * instead when the source speaks the Alertmanager format.
   *
   * @throws {APIError} if ITOC360 rejects the request.
   * @throws {TransportError} if the request never reached ITOC360.
   */
  async sendRaw(
    payload: unknown,
    options: RequestOptions = {},
  ): Promise<EventResponse> {
    // JSON.stringify is typed as returning a string but yields undefined for
    // undefined, a symbol and a bare function.
    let encoded: unknown;
    try {
      encoded = JSON.stringify(payload);
    } catch (cause) {
      throw new TransportError("the payload could not be encoded as JSON", cause);
    }
    if (typeof encoded !== "string") {
      throw new TransportError("the payload could not be encoded as JSON");
    }
    const body = encoded;

    const attempt = startAttempt(this.#timeout, options.signal);
    let response: Response;
    try {
      response = await this.#fetch(this.#baseUrl + EVENTS_PATH, {
        method: "POST",
        headers: {
          // The token travels in a header, never in the URL, so it stays out
          // of proxy and server logs.
          Authorization: `Bearer ${this.#token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": this.#userAgent,
        },
        body,
        signal: attempt.signal,
      });
    } catch (cause) {
      if (attempt.timedOut()) {
        throw new TransportError(
          `the request to ITOC360 timed out after ${String(this.#timeout)}ms`,
          cause,
        );
      }
      if (options.signal?.aborted) {
        throw new TransportError("the request to ITOC360 was aborted", cause);
      }
      throw new TransportError("could not reach ITOC360", cause);
    } finally {
      attempt.dispose();
    }

    if (!response.ok) {
      throw await apiError(response);
    }

    let decoded: unknown;
    try {
      decoded = await response.json();
    } catch (cause) {
      throw new TransportError("ITOC360 returned a body that is not JSON", cause);
    }
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new TransportError("ITOC360 returned a body that is not an object");
    }
    return toEventResponse(decoded as Record<string, unknown>);
  }
}
