/** Telegram refuses messages over 4096 characters, so a long text goes in pieces cut at line breaks. */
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

/** Telegram buttons take addresses of about 2000 characters, so a long text is opened in part. */
const MAX_URL = 1800;

/**
 * An address that opens Google Translate with the text filled in: as many whole
 * lines as fit, or the start of the first line when even that is too long.
 * Undefined when there is no text.
 */
export function googleTranslateUrl(text: string, to: "en" | "fa"): string | undefined {
  const base = `https://translate.google.com/?sl=auto&tl=${to}&op=translate&text=`;
  const fits = (candidate: string) => base.length + encodeURIComponent(candidate).length <= MAX_URL;
  try {
    const lines = text.trim().split("\n");
    let kept = "";
    for (const line of lines) {
      const next = kept === "" ? line : `${kept}\n${line}`;
      if (!fits(next)) break;
      kept = next;
    }
    if (kept === "") {
      // Take as much of the first line as fits, never splitting a character.
      for (const char of lines[0] ?? "") {
        if (!fits(kept + char)) break;
        kept += char;
      }
    }
    return kept.trim() === "" ? undefined : `${base}${encodeURIComponent(kept)}`;
  } catch {
    // Text with a broken character can't be put in an address.
    return undefined;
  }
}
