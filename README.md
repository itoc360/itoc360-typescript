# ITOC360 TypeScript SDK

[![npm](https://img.shields.io/npm/v/@itoc360/sdk)](https://www.npmjs.com/package/@itoc360/sdk)
[![Test](https://github.com/itoc360/itoc360-typescript/actions/workflows/test.yml/badge.svg)](https://github.com/itoc360/itoc360-typescript/actions/workflows/test.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

TypeScript client for the [ITOC360](https://www.itoc360.com) Events API.

ITOC360 is an incident management and on-call platform. This SDK sends events
to an ITOC360 source, which runs them through your escalation policies, on-call
schedules and notification channels — SMS, voice calls, email and push.

No dependencies. Built on the platform `fetch`, so it runs on Node, Deno, Bun
and edge runtimes alike.

## Installation

```bash
npm install @itoc360/sdk
```

Requires Node 20 or later, or any runtime with a global `fetch`.

## Quick start

```ts
import { ITOC360, Severity, Status } from "@itoc360/sdk";

const client = new ITOC360({ token: process.env.ITOC360_TOKEN! });

await client.sendAlert({
  fingerprint: "db-primary-disk-full",
  summary: "Disk usage on db-primary is at 95%",
  severity: Severity.Critical,
  status: Status.Firing,
});
```

## Authentication

Every request carries a **source token**. Create a source in the
[ITOC360 app](https://itoc360.app), choose its provider type, and copy the
token it generates. The token identifies both the organization the events
belong to and the payload format the endpoint expects.

The SDK sends it as an RFC 6750 bearer token.

> **Keep the token on the server.** It grants the ability to raise alerts in
> your organization. Because this package runs in browsers too, it is easy to
> import it into frontend code by accident — don't. Send alerts from your API
> routes, workers or backend services, never from code that ships to a client.

## Sending alerts

`sendAlert` takes a provider-independent `Alert` and expands it into the
Prometheus Alertmanager webhook payload:

```ts
const event = await client.sendAlert({
  fingerprint: "db-primary-disk-full",
  summary: "Disk usage on db-primary is at 95%",
  description: "The data volume has less than 5% free space left.",
  severity: Severity.Critical,
  status: Status.Firing,
  labels: { instance: "db-01", service: "payments" },
});

console.log(event.id, event.type); // -> "...", "ALERT"
```

Resolve it later by sending the same fingerprint with `Status.Resolved`:

```ts
await client.sendAlert({
  fingerprint: "db-primary-disk-full",
  summary: "Disk usage on db-primary is back to normal",
  status: Status.Resolved,
});
```

### Fingerprints

`fingerprint` is the deduplication key. ITOC360 groups every event carrying the
same fingerprint into one alert, so an event whose fingerprint matches an open
alert updates it instead of paging someone again.

Derive it from whatever makes the condition unique — the host, the check and
the object it watches — and keep it identical between the firing and the
resolved event. A value that changes per run raises a new alert every time.

### Severity

`severity` becomes the alert's priority in ITOC360:

| Severity            | Priority |
| ------------------- | -------- |
| `Severity.Critical` | CRITICAL |
| `Severity.Error`    | HIGH     |
| `Severity.Warning`  | MEDIUM   |
| `Severity.Info`     | LOW      |

Defaults to `Severity.Warning`. Plain strings work too — `severity: "critical"`
type-checks, because `Severity` is a string union.

### Which sources sendAlert works with

`sendAlert` produces the Alertmanager payload, so the source must be configured
for a provider that speaks it:

`prometheus` · `mimir` · `cortex` · `loki` · `signoz` · `grafana`

## Other providers

ITOC360 supports over forty providers, each expecting its own vendor payload —
Datadog, Zabbix, Dynatrace, CloudWatch, Splunk and the rest. `sendRaw` sends
any JSON-serializable value and imposes no shape of its own:

```ts
await client.sendRaw({
  alert_id: "42",
  alert_transition: "Triggered",
  alert_title: "CPU high on web-03",
  alert_type: "error",
});
```

Match the payload to the provider your source is configured for; see the
[ITOC360 documentation](https://docs.itoc360.com) for each format.

## Configuration

```ts
const client = new ITOC360({
  token,
  baseUrl: "https://itoc360.internal.example",
  timeout: 10_000,
  userAgent: "acme-pager/2.1",
  fetch: instrumentedFetch,
});
```

| Option      | Purpose                                                  |
| ----------- | -------------------------------------------------------- |
| `baseUrl`   | Point at a self-hosted deployment or a test server       |
| `timeout`   | Milliseconds to wait for each request; defaults to 30000 |
| `userAgent` | Identify your application in ITOC360's request logs      |
| `fetch`     | Your own `fetch` — proxies, retries, instrumentation     |

Both methods accept an `AbortSignal` for cancellation, combined with the
client timeout so whichever fires first wins:

```ts
await client.sendAlert(alert, { signal: AbortSignal.timeout(5_000) });
```

## Error handling

A rejected request throws `APIError`, carrying the status and the server's own
message. Neither the token nor any request header ever appears in it.

```ts
import { APIError, TransportError } from "@itoc360/sdk";

try {
  await client.sendAlert(alert);
} catch (error) {
  if (error instanceof APIError) {
    if (error.unauthorized) {
      // the token is missing or matches no source
    } else if (error.subscriptionInactive) {
      // the subscription has lapsed; the event was dropped
    } else if (error.retryable) {
      // a server-side failure — worth sending again
    }
  } else if (error instanceof TransportError) {
    // the request never reached ITOC360
  }
}
```

An alert missing its fingerprint or summary throws `ValidationError` before any
request is made. Every error derives from `ITOC360Error`.

## Development

```bash
npm install
npm run verify   # typecheck, lint, format check, tests, build
```

The tests run against a local HTTP server and never contact ITOC360.

## Links

- [itoc360.com](https://www.itoc360.com) — product
- [itoc360.app](https://itoc360.app) — sign in
- [docs.itoc360.com](https://docs.itoc360.com) — documentation
- [itoc360-go](https://github.com/itoc360/itoc360-go) — the Go SDK
- [itoc360 on PyPI](https://pypi.org/project/itoc360/) — the Python SDK

## License

Apache License 2.0. Copyright 2026 ITOC360 INC. See [LICENSE](LICENSE).
