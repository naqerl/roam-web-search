// Turning a fetched page into readable text: decode, extract HTML to Markdown, keep plain text, report PDFs, and cap
// at 64,000 characters. Ported from pi-web-search's read/document.ts without its worker thread or Markdown link
// rewriting pass.

import { extractHtml } from "./html.ts";
import { providerError } from "./http.ts";
import { MAX_DOCUMENT_CHARS } from "./own.ts";
import type { Page } from "./reader-http.ts";

const MIN_HTML_CHARS = 120;

export interface DocumentText {
	text: string;
	title?: string;
	truncated?: boolean;
	source?: "local";
}

export function textOf(page: Page): string {
	const charset = /(?:^|;)\s*charset=["']?([\w-]+)/iu.exec(page.contentType)?.[1] ?? "utf-8";
	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charset);
	} catch {
		decoder = new TextDecoder("utf-8");
	}
	return decoder.decode(page.bytes, { stream: page.truncated });
}

export function documentFromPage(page: Page, url: URL): DocumentText {
	const mime = (page.contentType.split(";")[0] ?? "").trim().toLowerCase();
	if (page.pdf) {
		return {
			text: `PDF not extracted: ${url.href}. Download it and pass it to the model directly.`,
			source: "local",
		};
	}
	const text = textOf(page);
	const base = page.url ?? url;
	if (
		mime === "text/html" ||
		mime === "application/xhtml+xml" ||
		(!mime && /^\s*<(?:!doctype\s+html|html|head|body)\b/iu.test(text))
	) {
		const html = extractHtml(text, base.href);
		if (!page.truncated && html.text.replace(/\s/gu, "").length < MIN_HTML_CHARS) {
			throw providerError("parse_error", "The HTML page has too little readable text and may require JavaScript.", {
				retryable: true,
			});
		}
		return { ...html, source: "local", truncated: Boolean(html.text.length > MAX_DOCUMENT_CHARS || page.truncated) };
	}
	const textMime =
		!mime || mime.startsWith("text/") || /^(?:application\/(?:[\w.+-]*\+)?(?:json|xml|yaml|javascript))$/u.test(mime);
	if (!textMime || text.includes("\0")) {
		throw providerError("parse_error", "The URL returned a file format the local reader cannot extract.", {
			retryable: true,
		});
	}
	return { text, source: "local", truncated: page.truncated };
}

/** Cap text at MAX_DOCUMENT_CHARS without splitting a surrogate pair. */
export function capDocument(text: string): DocumentText {
	if (text.length <= MAX_DOCUMENT_CHARS) return { text, truncated: false };
	let end = MAX_DOCUMENT_CHARS;
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff) end--;
	return { text: text.slice(0, end), truncated: true };
}
