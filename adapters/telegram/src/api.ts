/** The few Bot API shapes and calls this adapter needs. */

export interface TelegramUser {
  readonly id: number;
  readonly language_code?: string;
}

export interface Message {
  readonly message_id: number;
  readonly from?: TelegramUser;
  readonly chat: { readonly id: number; readonly type: string };
  readonly text?: string;
  /** Present on photo messages, such as song cards. */
  readonly photo?: readonly unknown[];
}

export interface CallbackQuery {
  readonly id: string;
  readonly from: TelegramUser;
  readonly message?: Message;
  readonly data?: string;
}

export interface Update {
  readonly update_id: number;
  readonly message?: Message;
  readonly callback_query?: CallbackQuery;
}

export interface Button {
  readonly text: string;
  readonly callback_data?: string;
  readonly url?: string;
}

/** Calls a Bot API method and resolves with its `result`. */
export type TelegramApi = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export function createTelegramApi(
  token: string,
  baseUrl = "https://api.telegram.org",
  doFetch: typeof fetch = globalThis.fetch,
): TelegramApi {
  return async (method, params = {}, timeoutMs = 15_000) => {
    // The URL contains the token, so it must never reach an error message.
    const response = await doFetch(`${baseUrl}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await response.json().catch(() => undefined)) as
      | { ok?: boolean; result?: unknown; description?: string }
      | undefined;
    if (body?.ok !== true) {
      throw new Error(`Telegram ${method} failed: ${body?.description ?? `HTTP ${response.status}`}`);
    }
    return body.result;
  };
}
