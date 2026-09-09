/**
 * A local stand-in for the ITOC360 Events API.
 *
 * Every test runs against a real HTTP server on loopback, so the client's own
 * transport is exercised rather than mocked out. No test ever contacts
 * ITOC360.
 */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** The event row ITOC360 returns on a successful send. */
export const SUCCESS_BODY = {
  id: "3f0a1c2e-1111-4222-8333-444455556666",
  tenant_id: "aaaa1111-2222-3333-4444-555566667777",
  provider_id: 21,
  source_id: "bbbb1111-2222-3333-4444-555566667777",
  type: "ALERT",
  fingerprint: "9c1185a5c5e9fc54612808977ee8f548",
  payload: { status: "firing" },
  created_at: "2026-09-07T11:04:22.123456+00:00",
} as const;

export const TEST_TOKEN = "itoc-test-token-do-not-use";

/** What the server saw for one request. */
export interface Recorded {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
  json: () => unknown;
}

/** A server that answers with whatever the test sets. */
export interface FakeEventsApi {
  readonly url: string;
  readonly requests: Recorded[];
  /** Status to answer with. Defaults to 200. */
  status: number;
  /** Body to answer with. An object is encoded as JSON; a string is sent raw. */
  body: unknown;
  /** Milliseconds to wait before answering. Defaults to 0. */
  delay: number;
  close: () => Promise<void>;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

/** Starts the stand-in API on an ephemeral loopback port. */
export async function startFakeEventsApi(): Promise<FakeEventsApi> {
  const requests: Recorded[] = [];
  const state = { status: 200, body: SUCCESS_BODY as unknown, delay: 0 };

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const [path = "", query = ""] = (request.url ?? "").split("?");
    const body = await readBody(request);

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers[key.toLowerCase()] = value;
    }

    requests.push({
      method: request.method ?? "",
      path,
      query,
      headers,
      body,
      json: () => JSON.parse(body) as unknown,
    });

    const payload =
      typeof state.body === "string" ? state.body : JSON.stringify(state.body);

    const send = (): void => {
      response.writeHead(state.status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload).toString(),
      });
      response.end(payload);
    };

    if (state.delay > 0) setTimeout(send, state.delay);
    else send();
  };

  // createServer expects a synchronous handler, so the promise is launched
  // rather than returned.
  const server: Server = createServer((request, response) => {
    void handle(request, response);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    requests,
    get status() {
      return state.status;
    },
    set status(value: number) {
      state.status = value;
    },
    get body() {
      return state.body;
    },
    set body(value: unknown) {
      state.body = value;
    },
    get delay() {
      return state.delay;
    },
    set delay(value: number) {
      state.delay = value;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
