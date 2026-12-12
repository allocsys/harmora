import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { Update } from "./api.ts";

export const WEBHOOK_PATH = "/telegram";
const MAX_BODY_BYTES = 1024 * 1024;

export interface ServerOptions {
  /** Expected in Telegram's secret token header. Without it the webhook is off. */
  readonly secret?: string | undefined;
  readonly onUpdate: (update: Update) => void;
}

function sameSecret(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Health check, plus the Telegram webhook when a secret is set. */
export function createHttpServer({ secret, onUpdate }: ServerOptions) {
  return createServer(async (request, response) => {
    const reply = (status: number, body = "") => {
      response.writeHead(status, { "content-type": "text/plain" });
      response.end(body);
    };
    try {
      if (request.method === "GET" && request.url === "/healthz") return reply(200, "ok");
      if (secret === undefined || request.method !== "POST" || request.url !== WEBHOOK_PATH) return reply(404);
      if (!sameSecret(request.headers["x-telegram-bot-api-secret-token"], secret)) return reply(401);
      const body = await readBody(request);
      if (body === undefined) return reply(413);
      const update = JSON.parse(body) as Update | null;
      if (typeof update?.update_id !== "number") return reply(400);
      // Answer at once: a slow reply makes Telegram send the update again.
      reply(200);
      onUpdate(update);
    } catch {
      if (!response.headersSent) reply(400);
    }
  });
}
