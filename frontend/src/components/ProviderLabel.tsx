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

export function ProviderLabel({ id, name }: { id: string; name: string }) {
  const label = labels[id];
  if (!label) return <span className="break-words">{name}</span>;
  const [Icon, shortName] = label;
  return <span className="inline-flex items-center gap-1.5 align-middle" title={name}>
    <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
    <span aria-hidden="true">{shortName}</span>
    <span className="sr-only">{name}</span>
  </span>;
}
