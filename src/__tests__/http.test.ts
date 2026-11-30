import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { http, passthrough } from "msw";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startHttpServer } from "../http.js";
import { createMcpServer } from "../server.js";
import { server as mswServer } from "../test-utils/setup.js";

vi.mock("../server.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../server.js")>();
  return { ...actual, createMcpServer: vi.fn(actual.createMcpServer) };
});

let httpServer: Server;
let port: number;

interface Reply {
  status: number;
  body: string;
}

function send(
  method: string,
  path: string,
  body?: unknown,
  host = `127.0.0.1:${port}`
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          Host: host,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
      }
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** Parse a JSON-RPC result from either a JSON or an SSE response body. */
function rpcResult(body: string): Record<string, unknown> {
  const json = body.startsWith("{") ? body : (body.match(/^data: (.*)$/m)?.[1] ?? "{}");
  return JSON.parse(json).result;
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  },
};

beforeAll(async () => {
  httpServer = await startHttpServer({
    host: "127.0.0.1",
    port: 0,
    allowedHosts: ["myhost.example.ts.net:9443"],
    readOnly: true,
  });
  port = (httpServer.address() as AddressInfo).port;
});

beforeEach(() => {
  // Let requests to the local server through the global MSW interceptor.
  mswServer.use(http.all(/^http:\/\/(127\.0\.0\.1|myhost)/, () => passthrough()));
});

afterAll(async () => {
  await new Promise((resolve) => httpServer.close(resolve));
});

describe("HTTP transport", () => {
  it("answers initialize", async () => {
    const reply = await send("POST", "/mcp", initialize);

    expect(reply.status).toBe(200);
    expect(rpcResult(reply.body).serverInfo).toMatchObject({ name: "teams-mcp" });
  });

  it("lists tools without a session", async () => {
    const reply = await send("POST", "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" });

    expect(reply.status).toBe(200);
    const tools = rpcResult(reply.body).tools as { name: string }[];
    expect(tools.map((t) => t.name)).toContain("auth_status");
  });

  it("accepts a configured extra Host header", async () => {
    const reply = await send("POST", "/mcp", initialize, "myhost.example.ts.net:9443");

    expect(reply.status).toBe(200);
  });

  it("rejects an unknown Host header", async () => {
    const reply = await send("POST", "/mcp", initialize, "evil.example.com");

    expect(reply.status).toBe(403);
  });

  it("rejects methods other than POST", async () => {
    const reply = await send("GET", "/mcp");

    expect(reply.status).toBe(405);
  });

  it("returns 500 when the server can't be built", async () => {
    vi.mocked(createMcpServer).mockRejectedValueOnce(new Error("boom"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const reply = await send("POST", "/mcp", initialize);

    expect(reply.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledWith("Error handling MCP request:", expect.any(Error));
    errorSpy.mockRestore();
  });

  it("returns 404 outside /mcp", async () => {
    const reply = await send("POST", "/other", initialize);

    expect(reply.status).toBe(404);
  });
});
