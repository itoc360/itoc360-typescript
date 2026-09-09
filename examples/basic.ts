/**
 * Sends one alert to ITOC360 and then resolves it.
 *
 * Reads the source token from the ITOC360_TOKEN environment variable:
 *
 * ```bash
 * export ITOC360_TOKEN=...
 * npx tsx examples/basic.ts
 * ```
 */
import { APIError, ITOC360, Severity, Status, TransportError } from "../src/index.js";

// The fingerprint ties the two events below to the same alert, so keep it
// derived from the condition rather than generated per run.
const FINGERPRINT = "example-service-disk-usage";

async function main(): Promise<void> {
  const token = process.env.ITOC360_TOKEN;
  if (!token) {
    console.error("set ITOC360_TOKEN to the token of an ITOC360 source");
    process.exitCode = 1;
    return;
  }

  const client = new ITOC360({ token });

  try {
    const firing = await client.sendAlert({
      fingerprint: FINGERPRINT,
      summary: "Disk usage on example-service is at 95%",
      description: "The data volume has less than 5% free space left.",
      severity: Severity.Critical,
      status: Status.Firing,
      labels: { instance: "example-01", service: "example-service" },
    });
    console.log(`raised alert: id=${firing.id} type=${firing.type}`);

    const resolved = await client.sendAlert({
      fingerprint: FINGERPRINT,
      summary: "Disk usage on example-service is back to normal",
      severity: Severity.Critical,
      status: Status.Resolved,
    });
    console.log(`resolved alert: id=${resolved.id} type=${resolved.type}`);
  } catch (error) {
    process.exitCode = 1;

    if (error instanceof APIError) {
      if (error.unauthorized) {
        console.error("ITOC360_TOKEN is not a valid source token");
      } else if (error.subscriptionInactive) {
        console.error("the ITOC360 subscription for this organization is not active");
      } else {
        console.error(`ITOC360 rejected the alert: ${error.message}`);
      }
      return;
    }

    if (error instanceof TransportError) {
      console.error(`could not reach ITOC360: ${error.message}`);
      return;
    }

    throw error;
  }
}

await main();
