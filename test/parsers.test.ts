// Pure parser and filter rules: code-query qualifiers, Exa/grep.app/Sourcegraph result parsing, domain and recency
// filters. No network, no server.

import assert from "node:assert/strict";
import { it } from "node:test";
import { parseCodeQuery } from "../code-query.ts";
import { domainMatcher, recencyStart, validateDomains } from "../filters.ts";
import { parseExaSearchText, parseGrepSearchText, parseSourcegraphStream } from "../providers.ts";

it("parseCodeQuery strips repo: and language: qualifiers from the literal", () => {
	assert.deepEqual(parseCodeQuery('repo:acme/demo language:TypeScript "function foo"'), {
		literal: '"function foo"',
		repo: "acme/demo",
		languages: ["TypeScript"],
	});
	assert.deepEqual(parseCodeQuery('foo repo:acme/demo language:"ts"'), {
		literal: "foo",
		repo: "acme/demo",
		languages: ["ts"],
	});
	assert.deepEqual(parseCodeQuery("just a literal"), { literal: "just a literal", languages: [] });
});

it("parseExaSearchText reads titled groups with highlights and published dates", () => {
	const text = [
		"Title: Example domain",
		"URL: https://example.com/a",
		"Published: 2024-01-02",
		"Author: Someone",
		"Highlights:",
		"> first highlight",
		"> second highlight",
		"",
		"---",
		"Title: Second",
		"URL: https://example.com/b",
		"Highlights:",
		"> only one",
	].join("\n");
	const hits = parseExaSearchText(text);
	assert.equal(hits.length, 2);
	assert.deepEqual(hits[0], {
		title: "Example domain",
		url: "https://example.com/a",
		source: "exa",
		published: "2024-01-02",
		citedText: "first highlight\nsecond highlight",
	});
	assert.equal(hits[1]?.title, "Second");
	assert.equal(hits[1]?.url, "https://example.com/b");
	assert.equal(hits[1]?.citedText, "only one");
});

it("parseGrepSearchText reads repository, path, URL and indented snippet lines", () => {
	const text = [
		"Repository: acme/demo",
		"Path: src/app.ts",
		"URL: https://github.com/acme/demo/blob/main/src/app.ts",
		"License: MIT",
		"--- Snippet 1",
		"const x = 1;",
		"Repository: acme/other",
		"Path: lib/b.ts",
		"URL: https://github.com/acme/other/blob/main/lib/b.ts",
		"License: Apache-2.0",
		"--- Snippet 1",
		"export const y = 2;",
	].join("\n");
	const hits = parseGrepSearchText(text, 8);
	assert.equal(hits.length, 2);
	assert.deepEqual(hits[0], {
		title: "acme/demo/src/app.ts",
		url: "https://github.com/acme/demo/blob/main/src/app.ts",
		source: "grep",
		type: "content",
		citedText: "const x = 1;",
	});
	assert.equal(hits[1]?.citedText, "export const y = 2;");
	assert.equal(parseGrepSearchText("No results found", 8).length, 0);
});

it("parseSourcegraphStream reads match and alert events and reports fatal errors", () => {
	const stream = [
		"event: matches",
		'data: [{"repository":"github.com/acme/demo","path":"src/a.ts","commit":"abc123","lineMatches":[{"line":"const x = 1;"}]}]',
		"",
		"event: alert",
		'data: {"title":"Notice","description":"partial results"}',
		"",
		"event: done",
		"data: {}",
	].join("\n");
	const parsed = parseSourcegraphStream(stream, 8);
	assert.equal(parsed.results.length, 1);
	assert.deepEqual(parsed.results[0], {
		title: "acme/demo/src/a.ts",
		url: "https://github.com/acme/demo/blob/abc123/src/a.ts",
		source: "sourcegraph",
		type: "content",
		citedText: "const x = 1;",
	});
	assert.deepEqual(parsed.warnings, ["Notice: partial results"]);
	assert.equal(parsed.fatal, undefined);

	const failed = parseSourcegraphStream('event: error\ndata: {"message":"upstream failed"}\n', 8);
	assert.equal(failed.fatal, "upstream failed");
	assert.equal(failed.fatalCode, "tool_error");
});

it("domains normalize, include and exclude with '-'", () => {
	const domains = validateDomains(["Example.COM", "-ads.example.com", "bücher.example"]);
	assert.deepEqual(domains, ["example.com", "-ads.example.com", "xn--bcher-kva.example"]);
	const allows = domainMatcher(domains);
	assert.equal(allows("https://docs.example.com/a"), true);
	assert.equal(allows("https://example.com/a"), true);
	assert.equal(allows("https://ads.example.com/a"), false);
	assert.equal(allows("https://other.org/a"), false);
	assert.throws(() => validateDomains(["https://example.com"]), RangeError);
	assert.throws(() => validateDomains(Array.from({ length: 11 }, (_, index) => `host${index}.example`)), RangeError);
});

it("recencyStart is in the past and ordered day < week < month < year", () => {
	const now = Date.now();
	const stamps = (["day", "week", "month", "year"] as const).map((value) => Date.parse(recencyStart(value)));
	for (const stamp of stamps) assert.ok(stamp < now);
	assert.deepEqual(
		stamps,
		[...stamps].sort((a, b) => b - a),
	);
	assert.ok(stamps[3] !== undefined && stamps[0] !== undefined && stamps[3] < stamps[0]);
});
