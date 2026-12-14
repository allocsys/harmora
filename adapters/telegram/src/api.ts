/** The few Bot API shapes and calls this adapter needs. */

export interface TelegramUser {
  readonly id: number;
  readonly language_code?: string;
  readonly first_name?: string;
}

export interface Message {
  readonly message_id: number;
  readonly from?: TelegramUser;
  readonly chat: { readonly id: number; readonly type: string };
  readonly text?: string;
  readonly caption?: string;
  /** Present on photo messages, such as song cards. */
  readonly photo?: readonly unknown[];
  /** Present on audio messages, e.g. a forwarded song. */
  readonly audio?: { readonly title?: string; readonly performer?: string };
}

export interface CallbackQuery {
  readonly id: string;
  readonly from: TelegramUser;
  readonly message?: Message;
  readonly data?: string;
}

/** Text typed after the bot's name in any chat. */
export interface InlineQuery {
  readonly id: string;
  readonly from: TelegramUser;
  readonly query: string;
}

export interface Update {
  readonly update_id: number;
  readonly message?: Message;
  readonly callback_query?: CallbackQuery;
  readonly inline_query?: InlineQuery;
}

/** Telegram's button colors; older apps show an unstyled button instead. */
export type ButtonStyle = "primary" | "success" | "danger";

export interface Button {
  readonly text: string;
  readonly callback_data?: string;
  readonly url?: string;
  readonly style?: ButtonStyle;
}

const MAX_RETRIES = 2;
const MAX_RETRY_AFTER_S = 30;
/** Failures where the request never reached Telegram, so sending again can't duplicate it. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

function neverSent(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause;
  return typeof cause?.code === "string" && NOT_SENT.has(cause.code);
}

/** JSON, or a multipart form when a parameter is a file to upload. */
function encode(params: Record<string, unknown>): { headers?: Record<string, string>; body: string | FormData } {
  if (!Object.values(params).some((value) => value instanceof Blob)) {
    return { headers: { "content-type": "application/json" }, body: JSON.stringify(params) };
  }
  const form = new FormData();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (value instanceof Blob) form.set(name, value, `${name}.png`);
    else form.set(name, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return { body: form };
}

/** Calls a Bot API method and resolves with its `result`. */
export type TelegramApi = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export function createTelegramApi(
  token: string,
  baseUrl = "https://api.telegram.org",
  doFetch: typeof fetch = globalThis.fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): TelegramApi {
  return async (method, params = {}, timeoutMs = 15_000) => {
    // Edits can safely be repeated; new messages only if the first never left.
    const repeatable = method.startsWith("edit") || method.startsWith("set");
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        // The URL contains the token, so it must never reach an error message.
        response = await doFetch(`${baseUrl}/bot${token}/${method}`, {
          method: "POST",
          ...encode(params),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const network = error instanceof TypeError && (repeatable || neverSent(error));
        if (!network || attempt >= MAX_RETRIES) throw error;
        await sleep(500 * 2 ** attempt);
        continue;
      }
      const body = (await response.json().catch(() => undefined)) as
        | { ok?: boolean; result?: unknown; description?: string; parameters?: { retry_after?: number } }
        | undefined;
      if (body?.ok === true) return body.result;
      // Telegram rejected the call without acting on it, and says when to try again.
      const wait = body?.parameters?.retry_after;
      if (wait !== undefined && wait <= MAX_RETRY_AFTER_S && attempt < MAX_RETRIES) {
        await sleep(wait * 1000);
        continue;
      }
      throw new Error(`Telegram ${method} failed: ${body?.description ?? `HTTP ${response.status}`}`);
    }
  };
}
