import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ICachePlugin, TokenCacheContext } from "@azure/msal-node";

const CACHE_PATH = join(homedir(), ".teams-mcp-token-cache.json");

/**
 * Custom file-based cache plugin for MSAL Node
 * Stores tokens (including refresh tokens) in a JSON file.
 *
 * Several server processes (one per MCP client session) share this file, and
 * one process can refresh tokens concurrently, so each write goes to its own temp file and are renamed into place: a rename is
 * atomic, and readers never see a half-written or interleaved cache.
 */
export const cachePlugin: ICachePlugin = {
  async beforeCacheAccess(cacheContext: TokenCacheContext): Promise<void> {
    try {
      const data = await fs.readFile(CACHE_PATH, "utf8");
      cacheContext.tokenCache.deserialize(data);
    } catch (error) {
      // File doesn't exist or is invalid - start with empty cache
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("Warning: Could not read token cache:", error);
      }
    }
  },

  async afterCacheAccess(cacheContext: TokenCacheContext): Promise<void> {
    if (cacheContext.cacheHasChanged) {
      const tmpPath = `${CACHE_PATH}.${randomUUID()}.tmp`;
      try {
        const data = cacheContext.tokenCache.serialize();
        await fs.writeFile(tmpPath, data, { encoding: "utf8", mode: 0o600 });
        await fs.rename(tmpPath, CACHE_PATH);
      } catch (error) {
        console.error("Warning: Could not write token cache:", error);
        await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      }
    }
  },
};

export { CACHE_PATH };
