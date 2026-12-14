/** Translates text into `to`, or undefined when the service says nothing useful. Throws when it can't be reached. */
export type Translate = (text: string, to: "en" | "fa") => Promise<string | undefined>;

export interface LibreTranslateOptions {
  /** Base address of a LibreTranslate-compatible server, e.g. https://libretranslate.example.com */
  readonly url: string;
  readonly apiKey?: string | undefined;
  /** Injectable for tests. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** The servers refuse long texts, so a song goes in pieces cut at line breaks. */
const MAX_PIECE = 1800;

/** Splits at line breaks into pieces of at most `max` characters; one longer line is cut. */
export function pieces(text: string, max = MAX_PIECE): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    for (let rest = line; ; rest = rest.slice(max)) {
      const part = rest.slice(0, max);
      if (current !== "" && current.length + 1 + part.length > max) {
        out.push(current);
        current = "";
      }
      current = current === "" ? part : `${current}\n${part}`;
      if (rest.length <= max) break;
    }
  }
  if (current !== "") out.push(current);
  return out;
}

export function createLibreTranslate(options: LibreTranslateOptions): Translate {
  const doFetch = options.fetch ?? globalThis.fetch;
  const endpoint = `${options.url.replace(/\/+$/, "")}/translate`;
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function one(q: string, target: string): Promise<string> {
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        q,
        source: "auto",
        target,
        format: "text",
        ...(options.apiKey ? { api_key: options.apiKey } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`translation request failed with HTTP ${response.status}`);
    const data: unknown = await response.json();
    const text = typeof data === "object" && data !== null ? (data as { translatedText?: unknown }).translatedText : undefined;
    if (typeof text !== "string") throw new Error("translation request returned no text");
    return text;
  }

  return async (text, to) => {
    const wanted = text.trim();
    if (wanted === "") return undefined;
    const done: string[] = [];
    for (const piece of pieces(wanted)) done.push(await one(piece, to));
    return done.join("\n");
  };
}
