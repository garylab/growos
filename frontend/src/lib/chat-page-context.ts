import TurndownService from "turndown";

export interface PageContext {
  url: string;
  title: string;
  section: string;
  scroll_percent: number;
  markdown?: string;
}

const markdownLimit = 12_000;
const headingTags = "h1,h2,h3,h4,h5,h6";
const excluded = [
  "script", "style", "template", "noscript", "iframe", "object", "embed", "canvas", "nav",
  "input", "textarea", "[contenteditable]:not([contenteditable=false])",
  "[hidden]", "[aria-hidden=true]", "[inert]", ".sr-only", "[role=tooltip]",
].join(",");

function pageAddress(url: URL): string {
  // Preserve GrowOS deep links and filters. Sign-in callbacks can carry credentials in the URL.
  const search = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (["item", "status", "q"].includes(key)) search.append(key, value);
  }
  const fragment = /^#[\w.-]+$/.test(url.hash) ? url.hash : "";
  return (url.pathname + (search.size ? `?${search}` : "") + fragment).slice(0, 2048);
}

const converter = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced" });
converter.addRule("reportTable", {
  filter: "table",
  replacement: (_, table) => {
    const rows = Array.from((table as HTMLTableElement).rows);
    if (!rows.length) return "";
    const lines = rows.map(row => {
      const cells = Array.from(row.cells, cell => converter.turndown(cell).replace(/\s+/g, " ").replace(/\|/g, "\\|"));
      return `| ${cells.join(" | ")} |`;
    });
    const columns = rows[0].cells.length;
    if (!rows[0].querySelector("th")) lines.unshift(`|${"  |".repeat(columns)}`);
    lines.splice(1, 0, `|${" --- |".repeat(columns)}`);
    const caption = (table as HTMLTableElement).caption?.textContent;
    return `\n\n${caption ? caption + "\n\n" : ""}${lines.join("\n")}\n\n`;
  },
});

interface Heading { tag: string; label: string; top: number }

/** Build an inert, rendered copy with only the attributes needed for Markdown. */
function renderedCopy(node: Node, doc: Document, headings: Heading[], viewport?: DOMRect): Node | null {
  if (node.nodeType === Node.TEXT_NODE) return doc.createTextNode(node.textContent ?? "");
  if (!(node instanceof Element) || node.matches(excluded)) return null;
  const style = getComputedStyle(node);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return null;
  if (viewport && style.display !== "contents" && !node.closest("thead")) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom < viewport.top || rect.top > viewport.bottom) return null;
  }
  if (node instanceof SVGElement) {
    if (node.localName !== "svg") return null;
    // Charts supply tick labels as SVG text. Icons and paths have no readable page content.
    return doc.createTextNode(Array.from(node.querySelectorAll("text"), text => text.textContent).join(" "));
  }
  if (node instanceof HTMLImageElement) return doc.createTextNode(node.alt);
  if (node instanceof HTMLSelectElement) return doc.createTextNode(Array.from(node.selectedOptions, o => o.label).join(", "));
  const copy = doc.createElement(node.localName);
  if (node instanceof HTMLAnchorElement && ["http:", "https:"].includes(node.protocol) && node.hasAttribute("href")) {
    const url = new URL(node.href);
    const address = url.origin === window.location.origin ? pageAddress(url) : url.origin + url.pathname;
    copy.setAttribute("href", address);
  }
  if (node instanceof HTMLOListElement && node.hasAttribute("start")) copy.setAttribute("start", String(node.start));

  const children = node instanceof HTMLDetailsElement && !node.open ? node.querySelectorAll(":scope > summary") : node.childNodes;
  for (const child of children) {
    const rendered = renderedCopy(child, doc, headings, viewport);
    if (rendered) copy.appendChild(rendered);
  }
  if (node.matches(headingTags)) {
    const label = (copy.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 240);
    if (label) headings.push({ tag: node.localName, label, top: node.getBoundingClientRect().top });
  }
  return copy;
}

// A question may name a row, metric or heading without explicitly mentioning the page.
const filler = new Set(("about after again also any are ask back before being brand can change could did does down each " +
  "explain find first for from get give going had has have help how into just know last like look make many " +
  "may might more most much need new next only our please provide should show some tell than that the their them " +
  "then there these they thing this those through understand use want was well were what when where which who " +
  "why will with work would write you your").split(" "));
const pageReference = [
  /\b(?:this|that|these|those|current|the) (?:page|screen|view|section|dashboard|table|chart|graph|report|row|column|metric|result|figure|number|value|data)s?\b/i,
  /\b(?:(?:see|shown?|seeing|displayed|happening|listed|mean) here|on (?:my|the) screen)\b/i,
  /\b(?:am i|i['’]m|i am) (?:looking at|viewing|seeing)\b/i,
  /\b(?:summari[sz]e|explain|interpret|fix) (?:this|these|that)(?:\s*[?.!]|$)/i,
  /\bwhat (?:does (?:this|that)|do (?:these|those)) mean\b/i,
];

function keywords(value: string): string[] {
  return (value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => word.length >= 3 && !filler.has(word))
    .map(word => word.length > 4 ? word.replace(/s$/, "") : word);
}

function relatesToPage(question: string, page: HTMLElement): boolean {
  if (pageReference.some(pattern => pattern.test(question))) return true;
  const terms = new Set(keywords(question));
  if (!terms.size) return false;
  const text = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    if (keywords(text.currentNode.textContent ?? "").some(word => terms.has(word))) return true;
  }
  return false;
}

export function capturePageContext(question: string, page: HTMLElement | null): PageContext {
  const url = pageAddress(new URL(window.location.href));
  const workspace = page?.closest("main");
  const context: PageContext = { url, title: document.title.slice(0, 240), section: "", scroll_percent: 0 };
  if (!workspace || !page) return context;
  const distance = workspace.scrollHeight - workspace.clientHeight;
  if (distance > 0) context.scroll_percent = Math.max(0, Math.min(100, Math.round(100 * workspace.scrollTop / distance)));

  const doc = document.implementation.createHTMLDocument();
  const headings: Heading[] = [];
  const copy = renderedCopy(page, doc, headings);
  if (!(copy instanceof HTMLElement)) return context;
  const viewport = workspace.getBoundingClientRect();
  context.title = headings.find(heading => heading.tag === "h1")?.label ?? context.title;
  // The heading just above the visible content still names the section while its body scrolls.
  const readingLine = viewport.top + Math.min(100, viewport.height / 4);
  context.section = (headings.filter(h => h.top <= readingLine).at(-1) ?? headings[0])?.label ?? "";
  if (!relatesToPage(question, copy)) return context;

  let markdown = converter.turndown(copy);
  if (markdown.length > markdownLimit) {
    const visible = renderedCopy(page, doc, [], viewport);
    const excerpt = visible instanceof HTMLElement ? converter.turndown(visible) : "";
    const marker = "[Page excerpt]\n\n";
    markdown = marker + (excerpt || markdown).slice(0, markdownLimit - marker.length);
  }
  if (markdown) context.markdown = markdown;
  return context;
}
