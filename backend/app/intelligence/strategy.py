"""High-level growth initiatives, grounded in the brand's available records."""
from sqlalchemy import select

from app.intelligence import data as D
from app.models import PageSnapshot

INITIATIVES = ("content_hub", "qa_library", "discovery")


def strategy_context(db, brand):
    domains = []
    for domain in D.primary_domains(db, brand.id):
        run = D.latest_crawl_run(db, domain.id)
        pages = db.scalars(select(PageSnapshot).where(
            PageSnapshot.crawl_run_id == run.id, PageSnapshot.content_type == "html"
        ).order_by(PageSnapshot.url).limit(40)).all() if run else []
        queries = D.gsc_query_page_rows(db, domain.id, 90, limit=12)
        domains.append({"id": str(domain.id), "hostname": domain.hostname, "base_url": domain.base_url,
                        "crawl_run_id": str(run.id) if run else None,
                        "crawl_finished_at": run.finished_at if run else None,
                        "html_pages": run.html_pages if run else None,
                        "sample_pages": [{"id": str(p.id), "url": p.url, "title": p.title,
                                          "robots_index": p.robots_index} for p in pages],
                        "search_topics": queries})
    return {"brand": {"id": str(brand.id), "brand": brand.brand_name, "description": brand.description},
            "domains": domains,
            "target_keywords": [{"id": str(k.id), "text": k.text} for k in D.target_keywords(db, brand.id)[:12]],
            "evidence_tables": {"brand": "brands", "domains": "domains", "crawl_run_id": "crawl_runs",
                                "sample_pages": "page_snapshots", "search_topics.ids": "search_observations", "target_keywords": "keywords"},
            "limitations": "Page samples are not a complete inventory. No sitemap verification is available here. "
                            "A missing sample or missing search data does not prove a page or sitemap is absent. "
                            "Brand details and target keywords establish relevance, not measured demand or likely uplift."}


def drafts_from_context(context):
    from app.intelligence.playbook import Draft

    if not context["domains"]:
        return []
    brand = context["brand"]
    evidence = [{"table": "brands", "record_ids": [brand["id"]],
                 "summary": "Brand context; these are proposed initiatives, not verified site defects.",
                 "measurement_type": "declared"}]
    topics = []
    seen = set()
    for domain in context["domains"]:
        for q in domain["search_topics"]:
            if q["query"].casefold() in seen:
                continue
            seen.add(q["query"].casefold())
            topics.append({"topic": q["query"], "source": "Search Console", "reason": f"{q['impressions']} observed impressions; review the existing page before creating another.",
                           "page": q["page"]})
            evidence.append({"table": "search_observations", "record_ids": q["ids"],
                             "summary": f"Observed search demand for {q['query']}", "measurement_type": "first_party"})
    for keyword in context["target_keywords"]:
        if keyword["text"].casefold() not in seen:
            seen.add(keyword["text"].casefold())
            topics.append({"topic": keyword["text"], "source": "Target keyword", "reason": "Declared audience interest; validate demand before publishing."})
            evidence.append({"table": "keywords", "record_ids": [keyword["id"]], "summary": keyword["text"], "measurement_type": "declared"})
    common = {"evidence": evidence[:25], "confidence": .7 if any(d["search_topics"] for d in context["domains"]) else .45,
              "target_keywords": [t["topic"] for t in topics[:12]],
              "source": "strategy", "target_urls": []}
    return [
        Draft("strategy:content_hub", "strategy", "content", "Build or expand a useful blog and topic hub",
              f"Give {brand['brand']} a structured library that answers customer problems and leads readers to the product. "
              "Start with the observed queries or target topics below; this is a proposed growth program, not a claim that the site lacks a blog.",
              ["Week 1: inventory existing articles and group customer questions into 2–3 relevant themes. Reuse or improve existing pages where the intent is already covered.",
               "Weeks 2–3: pilot one topic hub and 3–5 supporting articles with original examples, expert review, clear authorship and a relevant next step.",
               "Link the hub, articles and relevant product pages together. Add a useful navigation entry so readers and crawlers can reach them.",
               "After 4–8 weeks: compare impressions, clicks, engaged visits and conversions for the pilot pages; expand topics that help users. Use the weekly article routine for ongoing publishing."],
              impact=80, effort=4, suggestions={"topics": topics[:12],
              "success_criteria": ["One reviewed topic hub and 3–5 useful supporting articles are live, reachable and connected to a relevant product journey."],
              "measurement": "Record baseline, publication dates and the actual pilot URLs in the tracked action. Track the selected pages in Results and review Search Console and analytics after 4–8 weeks; growth is not guaranteed."}, **common),
        Draft("strategy:qa_library", "strategy", "ai_visibility", "Build or improve an expert-reviewed Q&A library",
              "Clear, accurate answers can serve visitors and give search and AI systems useful material to reference. "
              "Prioritize questions customers actually ask; adding Q&A pages does not guarantee AI citations.",
              ["Choose 10 real customer questions from search queries, support conversations and tracked AI prompts. Check existing answers before adding pages.",
               "Pilot 5 substantial answers: state the question, give a direct answer, then examples, limitations and sources. Add an expert reviewer and an accurate review date.",
               "Use a dedicated page only when the answer warrants it; group short related answers on a useful guide. Avoid near-duplicate or thin pages at scale.",
               "Keep answers accessible as page text, link them from relevant hubs, and verify indexing and crawler access. Use structured data only when applicable and consistent with visible content.",
               "Measure search clicks, useful visits, conversions and repeated AI prompt citations over 4–8 weeks. Improve answers based on what users still need."],
              impact=75, effort=4, suggestions={"topics": topics[:12],
              "success_criteria": ["Five reviewed answers address distinct customer needs, cite reliable sources and link to related guides and relevant product pages."],
              "measurement": "Compare the same tracked prompts across repeated AI visibility runs; also monitor answer-page traffic and conversions. FAQ markup is not an AI ranking shortcut."}, **common),
        Draft("strategy:discovery", "strategy", "website", "Make content discoverable with sitemaps and internal links",
              "Content investment needs a reliable path to discovery. Audit sitemap coverage and navigation as the library grows; "
              "the available records do not establish whether the current sitemap is missing or valid.",
              ["Audit the current XML sitemap, robots.txt references and Search Console sitemap status before making changes.",
               "Create or update the sitemap automatically from public, canonical, indexable URLs returning HTTP 200. Exclude redirects, duplicates, private pages and development hosts; use accurate lastmod dates.",
               "Reference the sitemap in robots.txt and submit it in Search Console. Check processing errors and inspect representative new pages; sitemap submission does not guarantee indexing.",
               "Link every important article and answer from a relevant hub or navigation path. Verify canonical, noindex and crawler-access settings for a sample of pages.",
               "Recheck after each content release. Compare intended sitemap URLs, crawl-discovered pages and Search Console indexing observations; fix unexplained gaps."],
              impact=70, effort=3, suggestions={
              "success_criteria": ["Sitemap processing succeeds, intended canonical pages are included, and important pages have internal links."],
              "measurement": "Record sitemap processing and URL inspection results, then monitor discovery and impressions. A crawl sample alone cannot prove Google indexing."}, **common),
    ]


def strategy_items(db, brand):
    return drafts_from_context(strategy_context(db, brand))
