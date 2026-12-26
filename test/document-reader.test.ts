// Pure URL and document rules: public HTTP(S) URL validation blocks private/internal targets and credentials;
// document extraction turns HTML into Markdown, keeps plain text, rejects binary/JavaScript-only pages, and caps at
// 64,000 characters without splitting surrogate pairs.

import assert from "node:assert/strict";
import { it } from "node:test";
import { capDocument, documentFromPage } from "../document.ts";
import { isProviderError } from "../http.ts";
import { MAX_DOCUMENT_CHARS } from "../own.ts";
import { fetchPinnedPage, publicHttpUrl } from "../reader-http.ts";

function codeOf(fn: () => unknown): string | undefined {
	try {
		fn();
	} catch (error) {
		return isProviderError(error) ? error.code : undefined;
	}
	return undefined;
}

it("publicHttpUrl accepts public HTTP(S) URLs and rejects credentials, other schemes and internal names", () => {
	const url = publicHttpUrl("https://Example.com:8443/path#frag");
	assert.equal(url.href, "https://example.com:8443/path");
	assert.equal(
		codeOf(() => publicHttpUrl("file:///etc/passwd")),
		"parse_error",
	);
	assert.equal(
		codeOf(() => publicHttpUrl("https://user:pass@example.com/")),
		"parse_error",
	);
	assert.equal(
		codeOf(() => publicHttpUrl("http://localhost/")),
		"blocked_private_network",
	);
	assert.equal(
		codeOf(() => publicHttpUrl("http://printer.local/")),
		"blocked_private_network",
	);
});

it("fetchPinnedPage refuses literal private, loopback and link-local addresses before connecting", async () => {
	const signal = new AbortController().signal;
	for (const target of [
		"http://127.0.0.1/",
		"http://[::1]/",
		"http://169.254.169.254/latest/meta-data",
		"http://10.0.0.1/",
		"http://192.168.1.1/",
	]) {
		await assert.rejects(
			() => fetchPinnedPage(new URL(target), signal),
			(error: unknown) => isProviderError(error) && error.code === "blocked_private_network",
			target,
		);
	}
});

it("documentFromPage extracts HTML to Markdown with resolved links and no navigation or scripts", () => {
	const html =
		"<!doctype html><html><head><title>Doc Title</title></head><body>" +
		"<nav>Site menu should go away</nav>" +
		"<main><h1>Heading</h1><p>This readable paragraph is long enough to clear the extractor's minimum text " +
		'length and mentions a <a href="/relative">relative link</a> plus <a href="https://example.com/abs">an absolute link</a>.</p>' +
		'<script>alert("bad")</script><img src="/x.png" alt="image"></main></body></html>';
	const doc = documentFromPage(
		{ bytes: Buffer.from(html), contentType: "text/html; charset=utf-8", truncated: false },
		new URL("https://example.com/page"),
	);
	assert.equal(doc.title, "Doc Title");
	assert.match(doc.text, /Heading/u);
	assert.match(doc.text, /\[relative link\]\(https:\/\/example\.com\/relative\)/u);
	assert.match(doc.text, /\[an absolute link\]\(https:\/\/example\.com\/abs\)/u);
	assert.doesNotMatch(doc.text, /Site menu/u);
	assert.doesNotMatch(doc.text, /alert/u);
	assert.doesNotMatch(doc.text, /!\[/u);
});

it("documentFromPage keeps plain text, reports PDFs, and rejects short HTML or binary payloads", () => {
	const plain = documentFromPage(
		{ bytes: Buffer.from("plain text body"), contentType: "text/plain", truncated: false },
		new URL("https://example.com/a.txt"),
	);
	assert.equal(plain.text, "plain text body");

	const pdf = documentFromPage(
		{ bytes: Buffer.from("%PDF-1.7"), contentType: "application/pdf", truncated: false, pdf: true },
		new URL("https://example.com/a.pdf"),
	);
	assert.match(pdf.text, /PDF not extracted/u);

	assert.equal(
		codeOf(() =>
			documentFromPage(
				{ bytes: Buffer.from("<html><body>hi</body></html>"), contentType: "text/html", truncated: false },
				new URL("https://example.com/short"),
			),
		),
		"parse_error",
	);
	assert.equal(
		codeOf(() =>
			documentFromPage(
				{ bytes: Buffer.from([0, 1, 2, 3]), contentType: "application/octet-stream", truncated: false },
				new URL("https://example.com/bin"),
			),
		),
		"parse_error",
	);
});

it("capDocument caps at 64,000 characters and never splits a surrogate pair", () => {
	const text = `${"a".repeat(MAX_DOCUMENT_CHARS - 1)}😀zzz`;
	const capped = capDocument(text);
	assert.equal(capped.truncated, true);
	assert.equal(capped.text.length, MAX_DOCUMENT_CHARS - 1);
	const last = capped.text.charCodeAt(capped.text.length - 1);
	assert.ok(last < 0xd800 || last > 0xdfff, "no lonely high surrogate");
	assert.deepEqual(capDocument("short"), { text: "short", truncated: false });
});
