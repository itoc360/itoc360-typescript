/**
 * Base class for every error this package throws, so a caller can catch
 * everything from the SDK with a single clause.
 */
export class ITOC360Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ITOC360Error";
  }
}

/**
 * Thrown when a client is created without a source token.
 */
export class MissingTokenError extends ITOC360Error {
  constructor() {
    super("a source token is required");
    this.name = "MissingTokenError";
  }
}

/**
 * Thrown when the request never produced an HTTP response.
 *
 * A refused connection, a DNS failure, a TLS problem, an abort or a timeout
 * all end up here. The originating error is available as {@link cause}.
 */
export class TransportError extends ITOC360Error {
  override readonly cause: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "TransportError";
    this.cause = cause;
  }
}

/**
 * Thrown when an {@link Alert} cannot be sent as written. The request is
 * rejected locally and never reaches ITOC360.
 */
export class ValidationError extends ITOC360Error {
  /** Name of the offending {@link Alert} field. */
  readonly field: string;

  constructor(field: string, message: string) {
    super(`invalid alert: ${field}: ${message}`);
    this.name = "ValidationError";
    this.field = field;
  }
}

/**
 * Thrown when ITOC360 answers with a non-2xx status.
 *
 * {@link message} carries the server's own explanation when the response body
 * is the documented `{"error": "..."}` object, and a short generic description
 * otherwise. Neither the source token nor any request header is ever included.
 */
export class APIError extends ITOC360Error {
  /** HTTP status returned by ITOC360. */
  readonly status: number;

  /** Server-supplied explanation, without the status prefix. */
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`request failed with status ${String(status)}: ${detail}`);
    this.name = "APIError";
    this.status = status;
    this.detail = detail;
  }

  /**
   * Whether the token was missing or not recognised.
   *
   * ITOC360 answers 401 when no token is presented and 404 when the token
   * matches no source, so both count as credential failures. Telling that 404
   * apart from a genuinely missing resource means reading the server's
   * wording; should ITOC360 rephrase it, this stops recognising the case but
   * {@link status} and {@link detail} still describe what happened.
   */
  get unauthorized(): boolean {
    if (this.status === 401) return true;
    return (
      this.status === 404 && this.detail.trim().toLowerCase() === "source not found"
    );
  }

  /**
   * Whether the organization's ITOC360 subscription has lapsed. ITOC360
   * answers 402 in that case and drops the event.
   */
  get subscriptionInactive(): boolean {
    return this.status === 402;
  }

  /**
   * Whether the request is worth sending again unchanged. Server-side
   * failures, rate limiting and a timed-out request are; a rejected payload
   * is not.
   */
  get retryable(): boolean {
    return this.status === 408 || this.status === 429 || this.status >= 500;
  }
}
