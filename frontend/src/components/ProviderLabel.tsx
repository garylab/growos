import { Braces, Database, Link2 } from "lucide-react";

// Dashboard Icons by Homarr Labs. Files are bundled so provider lists work offline.
const dashboardIcons: Record<string, string> = {
  bing_webmaster: "microsoft-bing", bluesky: "bluesky", claude: "claude-ai", crux: "google-chrome",
  gemini: "google-gemini", google: "google", google_analytics_4: "google-analytics",
  google_search_console: "google-search-console", "hacker news": "hacker-news", instagram: "instagram-icon",
  mastodon: "mastodon", ollama: "ollama", openai: "openai", openrouter: "open-router",
  perplexity: "perplexity", reddit: "reddit", "x / twitter": "x", youtube_data: "youtube",
};
const darkInvert = new Set(["ollama", "openai", "open-router", "x"]);

const localLogos: Record<string, string> = {
  ahrefs: "ahrefs.jpg", apify: "apify.png", dataforseo: "dataforseo.jpg", lighthouse_cli: "lighthouse.svg",
  pagespeed_insights: "pagespeedinsights.svg", rss: "rss.svg", "rss / atom feeds": "rss.svg",
  semrush: "semrush.svg", serpapi: "serpapi.jpg", siteone: "siteone-crawler.svg",
};
const shortNames: Record<string, string> = {
  google_search_console: "GSC", google_analytics_4: "GA4", bing_webmaster: "Bing",
  pagespeed_insights: "PageSpeed", crux: "CrUX", rss: "RSS", openai_compatible: "OpenAI-compatible",
  custom_backlinks: "Backlinks API", custom_source: "Custom source",
};
const genericIcons = new Map([
  ["openai_compatible", Braces], ["openai-compatible api", Braces],
  ["custom_backlinks", Link2], ["custom_source", Database], ["custom json api", Database],
]);

export function ProviderLabel({ id, name, brand, fullName }: { id: string; name: string; brand?: string; fullName?: boolean }) {
  const key = id.toLowerCase();
  const vendor = brand?.toLowerCase() ?? "";
  const dashboard = dashboardIcons[key] ?? dashboardIcons[vendor];
  const file = dashboard ? `dashboard-icons/${dashboard}.svg` : localLogos[key] ?? localLogos[vendor];
  const Icon = genericIcons.get(key) ?? genericIcons.get(vendor);
  const shortName = fullName ? undefined : shortNames[key];
  return <span className={`${fullName ? "flex w-full" : "inline-flex"} min-w-0 items-center gap-1.5 align-middle`} data-tooltip={name}>
    {file ? <img src={`/logos/${file}`} alt=""
      className={`h-4 w-4 shrink-0 object-contain ${dashboard && darkInvert.has(dashboard) ? "dark:invert" : file === "siteone-crawler.svg" ? "invert dark:invert-0" : ""}`} />
      : Icon && <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />}
    {shortName ? <><span aria-hidden="true">{shortName}</span><span className="sr-only">{name}</span></>
      : <span className="break-words">{name}</span>}
  </span>;
}
