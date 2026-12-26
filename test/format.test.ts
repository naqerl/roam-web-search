// Answer formatting rules: structured results/sources keep every hit within bounds, formatted text stays within the
// 8,000-character output budget, warnings are cleaned, and empty/failed answers still render.

import assert from "node:assert/strict";
import { it } from "node:test";
import { formatReadAnswer, formatSearchAnswer, OUTPUT_BUDGET_CHARS, SEARCH_EXCERPT_CHARS } from "../format.ts";
import type { ReadAnswer, SearchHit } from "../own.ts";

function hit(index: number, textSize = 100): SearchHit {
	return {
		title: `Result ${index}`,
		url: `https://example.com/page-${index}`,
		source: "exa",
		citedText: "x".repeat(textSize),
		published: "2024-02-01",
	};
}

it("formatSearchAnswer bounds excerpts, keeps all structured hits, and keeps text under budget", () => {
	const hits = Array.from({ length: 20 }, (_, index) => hit(index, 2000));
	const formatted = formatSearchAnswer({
		query: "example query",
		scope: "web",
		providers: ["exa"],
		hits,
		warnings: ["line one\nline two"],
		maxResults: 20,
	});
	assert.equal(formatted.results.length, 20);
	assert.equal(formatted.results[0]?.excerpt.length, SEARCH_EXCERPT_CHARS);
	assert.equal(formatted.sources.length, 20);
	assert.ok(formatted.text.length <= OUTPUT_BUDGET_CHARS, `text length ${formatted.text.length}`);
	assert.match(formatted.text, /^# Web search: example query/u);
	assert.match(formatted.text, /## Results/u);
	assert.match(formatted.text, /## Sources/u);
	assert.match(formatted.text, /## Warnings/u);
	assert.ok(
		formatted.warnings.some((warning) => /budget/u.test(warning)),
		"budget note present",
	);
	assert.ok(formatted.results.every((result) => result.excerpt.length <= SEARCH_EXCERPT_CHARS));
});

it("formatSearchAnswer renders empty and failed searches with warnings", () => {
	const formatted = formatSearchAnswer({
		query: "nothing",
		scope: "both",
		providers: [],
		hits: [],
		warnings: ["exa failed (timeout): Request timed out after 20000ms."],
	});
	assert.deepEqual(formatted.results, []);
	assert.deepEqual(formatted.sources, []);
	assert.match(formatted.text, /No results returned\./u);
	assert.match(formatted.text, /exa failed \(timeout\)/u);
});

it("formatReadAnswer caps the formatted answer while warnings explain shortening", () => {
	const pages: ReadAnswer["results"] = [
		{
			url: "https://example.com/a",
			title: "Page A",
			source: "local",
			text: "word ".repeat(4000),
			truncated: false,
		},
		{
			url: "https://example.com/b",
			source: "jina",
			text: "text ".repeat(4000),
			truncated: true,
		},
	];
	const formatted = formatReadAnswer(pages, ["URL 2 used Jina after local reading failed (timeout)."]);
	assert.ok(formatted.text.length <= OUTPUT_BUDGET_CHARS, `text length ${formatted.text.length}`);
	assert.match(formatted.text, /^# URL read/u);
	assert.match(formatted.text, /## Page 1/u);
	assert.ok(formatted.warnings.some((warning) => /shortened|budget/u.test(warning)));
});
