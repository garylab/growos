const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A provider's name with its vendor removed, for rows sitting under that vendor's heading.
 *
 * "SerpApi (Bing positions)" under a row already labelled SerpApi says the vendor twice; the useful half is what
 * this particular provider does. Only applied where the vendor genuinely repeats — a vendor with one provider
 * keeps its full name, because there the row carries the whole identity and trimming it would lose more than it
 * saves ("Reddit API" becoming "API"). Falls back to the full name whenever stripping leaves nothing meaningful.
 */
export function shortName(name: string, vendor: string, siblings: number): string {
  const v = (vendor ?? "").trim();
  if (!v || (siblings < 2 && v !== "SerpApi")) return name;
  // Trailing attribution: "YouTube search (SerpApi)" / "TikTok Discover (SerpApi)".
  let out = name.replace(new RegExp(`\\s*\\(${escapeRe(v)}\\)\\s*$`, "i"), "").trim();
  if (out.toLowerCase().startsWith(v.toLowerCase())) {
    // Leading vendor: "SerpApi Extract (…)" -> "Extract (…)", "SerpApi (Bing positions)" -> "Bing positions".
    const rest = out.slice(v.length).trim().replace(/^[-–—:·]\s*/, "");
    const unwrapped = /^\(.*\)$/.test(rest) ? rest.slice(1, -1).trim() : rest;
    if (unwrapped.length >= 3) out = unwrapped;
  }
  if (!out) return name;
  return /^[a-z]/.test(out) ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}
