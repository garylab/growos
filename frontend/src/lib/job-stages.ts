import { ChartNoAxesCombined, Database, ListChecks, Sparkles, type LucideIcon } from "lucide-react";

/** Pipeline stages, in the order work flows: collect raw data, discover targets, measure, then plan.
 * These are product stages rather than queue dependencies — the worker may run them in parallel — but they
 * are the order a result becomes useful in, so both the Run dialog and the pipeline diagram read left to right. */
export const jobStages = [
  { key: "collect", title: "Collect data", icon: Database },
  { key: "discover", title: "Discover", icon: Sparkles },
  { key: "measure", title: "Measure visibility", icon: ChartNoAxesCombined },
  { key: "plan", title: "Plan & track", icon: ListChecks },
] as const satisfies readonly { key: string; title: string; icon: LucideIcon }[];

export type JobStage = typeof jobStages[number]["key"];
export interface JobDetail { stage: JobStage; title: string; description: string; payment?: string }

/** Human names and cost explanations per task type. A task with no entry still appears, under Collect. */
export const jobDetails: Record<string, JobDetail> = {
  crawl_domain: { stage: "collect", title: "Website crawl & SEO audit", description: "Find pages and technical SEO issues." },
  measure_performance: { stage: "collect", title: "Page speed", description: "Measure performance with Lighthouse / PageSpeed." },
  sync_search_console: { stage: "collect", title: "Google Search Console", description: "Import search clicks, impressions and queries." },
  sync_bing_webmaster: { stage: "collect", title: "Bing Webmaster Tools", description: "Import search performance from Bing." },
  sync_analytics: { stage: "collect", title: "Website analytics", description: "Import traffic and conversions from GA4." },
  suggest_keywords: {
    stage: "discover", title: "Suggest keywords", description: "Find search terms from your website and search data.",
    payment: "May use AI input and output tokens to read your website and suggest more keywords when saved Search Console and crawl data are insufficient. Using the saved data itself costs no provider credits.",
  },
  suggest_competitors: {
    stage: "discover", title: "Suggest competitors", description: "Find competitors from citations and your website.",
    payment: "May use AI input and output tokens to identify competitors from your website when saved AI citations do not provide enough suggestions. Reusing saved citations costs no provider credits.",
  },
  suggest_prompts: {
    stage: "discover", title: "Suggest AI prompts", description: "Turn target keywords into buyer questions.",
    payment: "Uses search-provider credits to fetch People Also Ask questions for your target keywords. May also use AI input and output tokens to generate additional prompts from your website. Sampling the answers is a separate job.",
  },
  run_ai_visibility: {
    stage: "measure", title: "AI visibility sampling", description: "Check brand mentions and citations in AI answers.",
    payment: "Uses AI tokens for model API answers, or search-provider credits for supported AI search surfaces. Usage grows with active prompts, samples per prompt and the providers sampled; grounding or search calls may add charges.",
  },
  sync_rankings: {
    stage: "measure", title: "Keyword rankings", description: "Check search positions for your target keywords.",
    payment: "Uses search-provider credits to fetch results for each target keyword across connected ranking providers. Extra result pages or AI Overview requests may consume additional searches.",
  },
  sync_keyword_metrics: {
    stage: "measure", title: "Keyword metrics", description: "Refresh search volume, difficulty and CPC.",
    payment: "Uses keyword-data provider credits or API quota to look up metrics such as search volume, difficulty and cost per click for your target keywords. CPC is a reported metric; this job does not buy ads.",
  },
  sync_backlinks: {
    stage: "measure", title: "Backlinks", description: "Refresh referring domains and incoming links.",
    payment: "Uses backlink-provider credits or API quota to retrieve referring domains for each primary website. Providers that support individual backlink details receive an additional request for those links.",
  },
  monitor_brand_mentions: {
    stage: "measure", title: "Brand mentions", description: "Find mentions of your brand and competitors.",
    payment: "Connected paid sources may charge credits or usage fees to search for brand names, aliases and competitors. Public sources such as Hacker News and Bluesky do not themselves consume paid provider credits.",
  },
  build_growth_plan: { stage: "plan", title: "Rebuild growth plan", description: "Prioritize actions using the latest saved data." },
  measure_outcomes: { stage: "plan", title: "Verify tasks and measure results", description: "Check completion evidence and update measured results for Growth Plan tasks." },
  snapshot_scorecard: { stage: "plan", title: "Scorecard snapshot", description: "Save today’s scores to track progress over time." },
  generate_content: { stage: "plan", title: "Write content", description: "Draft content for a planned action." },
};

export const stageOf = (taskType: string): JobStage => jobDetails[taskType]?.stage ?? "collect";
export const jobTitle = (taskType: string, fallback?: string) => jobDetails[taskType]?.title ?? fallback ?? taskType;
