// Local HTML to readable Markdown extraction: Domino parses, Readability selects the article, with a structural
// fallback, and Turndown converts to Markdown. Ported from pi-web-search's read/worker.mjs, run inline instead of in a
// worker thread (no worker file to ship beside the bundled facet).

import { createDocument } from "@mixmark-io/domino";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";

export interface ExtractedHtml {
	text: string;
	title?: string;
}

const REMOVE_SELECTOR =
	"script,style,template,noscript,iframe,object,embed,svg,canvas,picture,img,video,audio,[hidden],[aria-hidden=true]";
const CHROME_SELECTOR = "nav,footer,aside,[role=navigation],[role=banner],[role=contentinfo]";

/** Extract readable Markdown text from an HTML string. */
export function extractHtml(html: string, baseUrl: string): ExtractedHtml {
	// Domino ships no DOM types of its own; its Document implements the DOM shapes used here.
	const document = createDocument(html) as unknown as Document;
	for (const element of document.querySelectorAll(REMOVE_SELECTOR)) {
		element.parentNode?.removeChild(element);
	}
	for (const element of document.querySelectorAll("a[href]")) {
		const href = (element.getAttribute("href") ?? "").trim();
		let kept: string | undefined;
		if (href && !href.startsWith("#")) {
			try {
				const url = new URL(href, baseUrl);
				if (url.protocol === "http:" || url.protocol === "https:") {
					kept = /^https?:\/\//iu.test(href) ? href : url.href;
				}
			} catch {
				// Non-URL targets keep their labels only.
			}
		}
		if (kept) element.setAttribute("href", kept);
		else element.removeAttribute("href");
	}
	for (const element of document.querySelectorAll("[style]")) {
		if (
			/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/iu.test(
				element.getAttribute("style") ?? "",
			)
		) {
			element.parentNode?.removeChild(element);
		}
	}
	const body = document.body ?? document.documentElement;
	const visibleLength = textLength(body);
	let article: { content?: string | null; title?: string | null; textContent?: string | null } | null = null;
	try {
		article = new Readability(document.cloneNode(true) as Document, { maxElemsToParse: 100_000 }).parse();
	} catch {
		// Try structural extraction below.
	}
	let content = article?.content ?? "";
	const title = article?.title || document.title || undefined;
	if ((article?.textContent?.replace(/\s/gu, "").length ?? 0) < visibleLength / 2) {
		// A structural extractor retains reference docs and multi-section pages that Readability can skip.
		for (const element of document.querySelectorAll(CHROME_SELECTOR)) {
			element.parentNode?.removeChild(element);
		}
		const root = document.querySelector("main,[role=main]") ?? body;
		if (textLength(root) > (article?.textContent?.replace(/\s/gu, "").length ?? 0)) {
			content = root.innerHTML;
		}
	}
	const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
	converter.remove(["img", "picture"]);
	return { text: converter.turndown(content), title };
}

function textLength(element: Element | null): number {
	return (element?.textContent ?? "").replace(/\s/gu, "").length;
}
