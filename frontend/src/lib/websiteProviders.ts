export const analytics = { key: "google_analytics_4", name: "Google Analytics 4", shortName: "GA4" } as const;
export const searchConsole = { key: "google_search_console", name: "Google Search Console", shortName: "GSC" } as const;
export const bing = { key: "bing_webmaster", name: "Bing Webmaster Tools", shortName: "Bing Webmaster Tools" } as const;
export const websiteProviders = [analytics, searchConsole, bing] as const;

export function connectionLabel(provider: typeof websiteProviders[number], name: string, id: string) {
  const shortId = id.slice(0, 8);
  if (!name || name === provider.name || name === provider.shortName) return shortId;
  return `${name} · ${shortId}`;
}
