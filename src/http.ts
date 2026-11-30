import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createMcpServer } from "./server.js";

export const MCP_PATH = "/mcp";

export interface HttpServerOptions {
  host: string;
  port: number;
  /** Extra Host header values to accept, e.g. "nitro.example.ts.net:9443". */
  allowedHosts: string[];
  readOnly: boolean;
}

/**
 * Serve MCP over Streamable HTTP at POST /mcp, in stateless mode: every request
 * gets its own McpServer and transport, all sharing the GraphService singleton
 * and its token cache. The endpoint has no authentication of its own; expose it
 * only on a trusted network.
 */
export async function startHttpServer(options: HttpServerOptions): Promise<Server> {
  // Filled in once the port is bound; until then every Host is rejected.
  const hostAllowlist = new Set<string>();
  const server = createServer(async (req, res) => {
    // Checking Host blocks DNS rebinding: a web page can't reach the server through its own hostname.
    if (!hostAllowlist.has(req.headers.host?.toLowerCase() ?? "")) {
      res.writeHead(403).end();
      return;
    }
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== MCP_PATH) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }

    try {
      const mcp = await createMcpServer(options.readOnly);
      const transport = new StreamableHTTPServerTransport();
      res.on("close", () => {
        void mcp.close();
      });
      // The SDK's transport typings clash with exactOptionalPropertyTypes.
      await mcp.connect(transport as Transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error("Error handling MCP request:", error);
      if (!res.headersSent) {
        res.writeHead(500).end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => resolve());
  });

  // Host headers a local client sends for the bound port, plus the configured extras.
  const { port } = server.address() as AddressInfo;
  for (const host of [
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
    ...options.allowedHosts,
  ]) {
    hostAllowlist.add(host.toLowerCase());
  }
  return server;
}
