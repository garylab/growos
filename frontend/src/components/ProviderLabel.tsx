import {
  siBluesky, siClaude, siGoogle, siGoogleanalytics, siGooglesearchconsole, siGooglechrome, siGooglegemini, siInstagram, siLighthouse, siMastodon,
  siOllama, siOpenrouter, siPagespeedinsights, siPerplexity, siReddit, siRss, siSemrush, siX,
  siYcombinator, siYoutube, type SimpleIcon,
} from "simple-icons";
import microsoftBing from "@/assets/simple-icons-11.15.0-microsoftbing.json";
import openAI from "@/assets/simple-icons-14.15.0-openai.json";
import { Braces, ChartNoAxesColumn, Database, Gauge, Globe, Link2, Monitor, Rss, Search, type LucideIcon } from "lucide-react";

const labels: Record<string, [LucideIcon, string]> = {
  google_search_console: [Search, "GSC"],
  google_analytics_4: [ChartNoAxesColumn, "GA4"],
  bing_webmaster: [Globe, "Bing"],
  pagespeed_insights: [Gauge, "PageSpeed"],
  crux: [Monitor, "CrUX"],
  rss: [Rss, "RSS"],
  openai_compatible: [Braces, "OpenAI-compatible"],
  custom_backlinks: [Link2, "Backlinks API"],
  custom_source: [Database, "Custom source"],
};

const logos: Record<string, Pick<SimpleIcon, "path" | "hex">> = {
  bing_webmaster: microsoftBing, google_analytics_4: siGoogleanalytics, google_search_console: siGooglesearchconsole,
  bluesky: siBluesky, claude: siClaude, gemini: siGooglegemini, google: siGoogle,
  crux: siGooglechrome, pagespeed_insights: siPagespeedinsights, "hacker news": siYcombinator,
  instagram: siInstagram, lighthouse_cli: siLighthouse, mastodon: siMastodon, ollama: siOllama, openai: openAI,
  openrouter: siOpenrouter, perplexity: siPerplexity, reddit: siReddit, rss: siRss,
  semrush: siSemrush, "x / twitter": siX, youtube_data: siYoutube,
};

const localLogos: Record<string, string> = {
  ahrefs: "ahrefs.jpg", apify: "apify.png", dataforseo: "dataforseo.jpg",
  serpapi: "serpapi.jpg", siteone: "siteone-crawler.svg",
};

export function ProviderLabel({ id, name, brand, fullName }: { id: string; name: string; brand?: string; fullName?: boolean }) {
  const label = labels[id];
  const logo = logos[id.toLowerCase()] ?? logos[brand?.toLowerCase() ?? ""];
  const localLogo = localLogos[id.toLowerCase()] ?? localLogos[brand?.toLowerCase() ?? ""];
  if (!label && !logo && !localLogo) return <span className="break-words">{name}</span>;
  const Icon = label?.[0];
  const shortName = fullName ? undefined : label?.[1];
  const darkLogo = logo?.hex === "000000" || logo === openAI;
  return <span className={`${fullName ? "flex w-full" : "inline-flex"} min-w-0 items-center gap-1.5 align-middle`} title={name}>
    {localLogo ? <img src={`/logos/${localLogo}`} alt=""
      className={`${fullName ? "h-4 w-4" : ""} max-h-[16px] max-w-[16px] shrink-0 object-contain ${id === "siteone" ? "invert dark:invert-0" : "rounded-sm"}`} />
    : logo ? <svg aria-hidden="true" viewBox="0 0 24 24" fill={`#${logo.hex}`}
      className={`h-4 w-4 shrink-0 ${darkLogo ? "dark:rounded-sm dark:bg-slate-100 dark:p-px" : ""}`}>
      <path d={logo.path} />
    </svg> : Icon && <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />}
    {shortName ? <><span aria-hidden="true">{shortName}</span><span className="sr-only">{name}</span></>
      : <span className="break-words">{name}</span>}
  </span>;
}
