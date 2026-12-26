// Keyless and optional-key retrieval providers, ported from pi-web-search into plain TypeScript:
// Exa (keyless MCP or keyed REST), Parallel (MCP), grep.app (MCP), Sourcegraph (SSE API), and Jina Reader.

import { parseCodeQuery } from "./code-query.ts";
import { capDocument } from "./document.ts";
import { domainMatcher, recencyStart } from "./filters.ts";
import { getJson, getText, isProviderError, type ProviderError, postJson, providerError } from "./http.ts";
import { withMcpSession } from "./mcp.ts";
import type { SearchHit, SearchRequest, StreamResult } from "./own.ts";
import { sliceText } from "./text.ts";

export const EXA_SEARCH_URL = "https://api.exa.ai/search";
export const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
const EXA_ADVANCED_SEARCH_TOOL = "web_search_advanced_exa";
const EXA_ADVANCED_MCP_URL = `${EXA_MCP_URL}?tools=${EXA_ADVANCED_SEARCH_TOOL},web_fetch_exa`;
const EXA_HIGHLIGHT_SENTENCES = 3;

export const PARALLEL_MCP_URL = "https://search.parallel.ai/mcp";
export const GREP_MCP_URL = "https://mcp.grep.app";
export const SOURCEGRAPH_STREAM_URL = "https://sourcegraph.com/.api/search/stream";
export const JINA_READER_URL = "https://r.jina.ai/";

const LANGUAGE_FILTER_WARNING =
	"grep.app's language filter is unreliable and may have returned no matches; treat zero results with a language filter as inconclusive.";

function envKey(...names: string[]): string | undefined {
	for (const name of names) {
		const value = process.env[name]?.trim();
		if (value) return value;
	}
	return undefined;
}

export function exaApiKey(): string | undefined {
	return envKey("EXA_API_KEY");
}
export function parallelApiKey(): string | undefined {
	return envKey("PARALLEL_API_KEY");
}

export function publicResultUrl(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	try {
		const url = new URL(value);
		if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) {
			return value;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

// ---------------------------------------------------------------- Exa

interface ExaRestResult {
	title?: string;
	url?: string;
	publishedDate?: string | null;
	highlights?: string[];
}

export function exaObjective(query: string): string {
	return `Find the most relevant web pages that answer: ${query}`;
}

/** Parse the plain text of `web_search_exa` into hits. */
export function parseExaSearchText(text: string): SearchHit[] {
	const results: SearchHit[] = [];
	let group: { title?: string; url?: string; published?: string; highlights: string[] } | undefined;
	let inHighlights = false;
	const lines = text.split(/\r?\n/u);
	const TITLE_LINE = /^\s*Title:\s*(.*)$/;
	const URL_LINE = /^\s*URL:\s*(.*)$/;
	const PUBLISHED_LINE = /^\s*Published:\s*(.*)$/;
	const AUTHOR_LINE = /^\s*Author:/;
	const HIGHLIGHTS_MARKER = /^\s*Highlights:/;
	const HIGHLIGHT_LINE = /^\s*>\s?(.*)$/;

	const pushGroup = (g: typeof group) => {
		if (!g?.url) return;
		const citedText = g.highlights.join("\n").trim();
		results.push({
			title: g.title,
			url: g.url,
			source: "exa",
			published: g.published,
			citedText,
		});
	};

	for (const [index, line] of lines.entries()) {
		if (line.trim().length === 0 || line.trim() === "---") {
			const next = lines[index + 1] ?? "";
			const afterNext = lines[index + 2] ?? "";
			if ((TITLE_LINE.test(next) && URL_LINE.test(afterNext)) || /^Searched \d+ sources\b/.test(next)) {
				inHighlights = false;
			} else if (inHighlights && group && line.trim().length === 0) {
				group.highlights.push("");
			}
			continue;
		}
		if (!inHighlights) {
			const title = TITLE_LINE.exec(line);
			if (title) {
				pushGroup(group);
				const value = title[1] ?? "";
				const trimmed = value.trim();
				group = {
					title: trimmed.length === 0 || trimmed.toLowerCase() === "n/a" ? undefined : trimmed,
					highlights: [],
				};
				inHighlights = false;
				continue;
			}
			const url = URL_LINE.exec(line);
			if (url) {
				if (group?.url !== undefined) {
					pushGroup(group);
					group = undefined;
				}
				group ??= { highlights: [] };
				group.url = (url[1] ?? "").trim();
				inHighlights = false;
				continue;
			}
			const published = PUBLISHED_LINE.exec(line);
			if (published) {
				group ??= { highlights: [] };
				const value = published[1] ?? "";
				const trimmed = value.trim();
				group.published = trimmed.length === 0 || trimmed.toLowerCase() === "n/a" ? undefined : trimmed;
				inHighlights = false;
				continue;
			}
			if (AUTHOR_LINE.test(line)) {
				inHighlights = false;
				continue;
			}
			if (HIGHLIGHTS_MARKER.test(line)) {
				group ??= { highlights: [] };
				inHighlights = true;
				continue;
			}
		}
		if (!inHighlights || !group) continue;
		const quoted = HIGHLIGHT_LINE.exec(line);
		const highlight = (quoted ? (quoted[1] ?? "") : line).trim();
		if (highlight.length === 0 || highlight === "...") continue;
		group.highlights.push(highlight);
	}
	pushGroup(group);
	return results;
}

function exaSearchDetail(result: ExaRestResult): SearchHit | undefined {
	const url = publicResultUrl(result.url);
	if (!url) return undefined;
	const highlights = Array.isArray(result.highlights)
		? result.highlights.filter((highlight): highlight is string => typeof highlight === "string")
		: [];
	const citedText = highlights.join("\n").trim();
	return {
		title: result.title,
		url,
		source: "exa",
		citedText,
		...(typeof result.publishedDate === "string" ? { published: result.publishedDate } : {}),
	};
}

function parseExaAdvancedSearch(text: string): SearchHit[] | undefined {
	try {
		const body: unknown = JSON.parse(text);
		if (!isRecord(body) || !Array.isArray(body.results)) return undefined;
		const parsed = body.results.flatMap((value) => {
			if (!isRecord(value)) return [];
			return exaSearchDetail(value as ExaRestResult) ?? [];
		});
		if (body.results.length > 0 && parsed.length === 0) return undefined;
		return parsed;
	} catch {
		return undefined;
	}
}

const EXA_SERVICE_RE = /\bexa\b/i;
const EXA_REFUSAL_RE = /rate[ -]?limit(?:ed)?|too many requests|\b429\b|quota|temporarily unavailable|api key|upgrade/i;

function isExaRateLimitRefusal(reply: string, hasContent: boolean): boolean {
	return !hasContent && EXA_SERVICE_RE.test(reply) && EXA_REFUSAL_RE.test(reply);
}

export async function exaSearch(req: SearchRequest): Promise<StreamResult> {
	const key = exaApiKey();
	return key ? exaKeyedSearch(req, key) : exaKeylessSearch(req);
}

async function exaKeyedSearch(req: SearchRequest, apiKey: string): Promise<StreamResult> {
	const domains = req.filters?.domains ?? [];
	const includes = domains.filter((domain) => !domain.startsWith("-"));
	const excludes = domains.filter((domain) => domain.startsWith("-")).map((domain) => domain.slice(1));
	const body: Record<string, unknown> = {
		query: req.query,
		numResults: req.maxResults,
		type: "auto",
		...(includes.length > 0 ? { includeDomains: includes } : {}),
		...(excludes.length > 0 ? { excludeDomains: excludes } : {}),
		...(req.filters?.recency ? { startPublishedDate: recencyStart(req.filters.recency) } : {}),
		contents: { highlights: { numSentences: EXA_HIGHLIGHT_SENTENCES }, text: false, summary: false },
	};
	const raw = await postJson<unknown>(EXA_SEARCH_URL, {
		headers: { "x-api-key": apiKey },
		body,
		signal: req.signal,
		timeoutMs: req.timeoutMs,
	});
	if (!isRecord(raw)) {
		throw providerError("parse_error", `Response from ${EXA_SEARCH_URL} was not a JSON object.`);
	}
	const values = Array.isArray(raw.results) ? raw.results : [];
	const hits = values.flatMap((value) => {
		if (!isRecord(value)) return [];
		return exaSearchDetail(value as ExaRestResult) ?? [];
	});
	return { hits, warnings: [], providers: ["exa"] };
}

async function exaKeylessSearch(req: SearchRequest): Promise<StreamResult> {
	const domains = req.filters?.domains ?? [];
	const includes = domains.filter((domain) => !domain.startsWith("-"));
	const excludes = domains.filter((domain) => domain.startsWith("-")).map((domain) => domain.slice(1));
	const recency = req.filters?.recency;
	const advanced = includes.length > 0 || excludes.length > 0 || recency !== undefined;
	const warnings: string[] = [];
	const reply = await withMcpSession(
		{
			url: advanced ? EXA_ADVANCED_MCP_URL : EXA_MCP_URL,
			timeoutMs: req.timeoutMs,
			signal: req.signal,
			retryExpiredSession: true,
		},
		async (client) => {
			const searchArgs: Record<string, unknown> = { query: req.query, numResults: req.maxResults };
			if (advanced) {
				return client.callTool(EXA_ADVANCED_SEARCH_TOOL, {
					...searchArgs,
					...(includes.length > 0 ? { includeDomains: includes } : {}),
					...(excludes.length > 0 ? { excludeDomains: excludes } : {}),
					...(recency ? { startPublishedDate: recencyStart(recency) } : {}),
					enableHighlights: true,
					highlightsMaxCharacters: 400,
				});
			}
			return client.callTool("web_search_exa", { ...searchArgs, objective: exaObjective(req.query) });
		},
	);

	const advancedHits = advanced ? parseExaAdvancedSearch(reply) : undefined;
	const hits = advanced ? (advancedHits ?? []) : parseExaSearchText(reply);
	const hasContent = hits.length > 0;
	if (isExaRateLimitRefusal(reply, hasContent)) {
		throw providerError(
			"rate_limited",
			"Exa's keyless MCP endpoint refused this request (rate limit). Set EXA_API_KEY for a keyed quota; otherwise the next provider in the chain answers.",
		);
	}
	if (advanced && advancedHits === undefined) {
		throw providerError("parse_error", "Exa advanced search returned no structured results.", { retryable: true });
	}
	if (!advanced && !hasContent) {
		if (reply.trim().length > 0) {
			warnings.push("Exa search returned unparsed content.");
			return {
				hits: [{ source: "exa", citedText: reply, type: "unparsed" }],
				warnings,
				providers: ["exa"],
			};
		}
		warnings.push("Exa search returned no content.");
	}
	return { hits, warnings, providers: ["exa"] };
}

// ---------------------------------------------------------------- Parallel

interface ParallelResult {
	url: string;
	title: string | null;
	publish_date: string | null;
	excerpts: string[];
}

/** Parallel sometimes emits `host/path` Markdown link targets; make only those absolute. */
export function normalizeMarkdownLinkTargets(text: string): string {
	return text.replace(
		/(!?)\[((?:[^[\]\n]|\[[^[\]\n]{0,512}\]){0,512})\]\(([^()\s]+)/gu,
		(_match, image: string | undefined, label: string, target: string) =>
			!image && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}\//iu.test(target)
				? `[${label}](https://${target}`
				: _match,
	);
}

function normalizeParallelResults(value: unknown): ParallelResult[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry): ParallelResult[] => {
		if (!isRecord(entry) || typeof entry.url !== "string" || !/^https?:\/\//iu.test(entry.url)) return [];
		return [
			{
				url: entry.url,
				title: typeof entry.title === "string" ? entry.title : null,
				publish_date: typeof entry.publish_date === "string" ? entry.publish_date : null,
				excerpts: Array.isArray(entry.excerpts)
					? entry.excerpts.filter((v): v is string => typeof v === "string")
					: [],
			},
		];
	});
}

function normalizeWarnings(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item): string[] => {
		const message = typeof item === "string" ? item : isRecord(item) ? item.message : undefined;
		return typeof message === "string" && message.length > 0 ? [message] : [];
	});
}

export async function parallelSearch(req: SearchRequest): Promise<StreamResult> {
	const key = parallelApiKey();
	const headers: Record<string, string> = {};
	if (key) headers.Authorization = `Bearer ${key}`;
	const domains = req.filters?.domains ?? [];
	if (key && domains.length > 0) {
		const includes = domains.filter((domain) => !domain.startsWith("-"));
		const excludes = domains.filter((domain) => domain.startsWith("-")).map((domain) => domain.slice(1));
		const sourcePolicy = {
			...(includes.length > 0 ? { include_domains: includes } : {}),
			...(excludes.length > 0 ? { exclude_domains: excludes } : {}),
			...(req.filters?.recency ? { after_date: recencyStart(req.filters.recency).slice(0, 10) } : {}),
		};
		if (Object.keys(sourcePolicy).length > 0) {
			headers["x-parallel-search-config"] = JSON.stringify({ advanced_settings: { source_policy: sourcePolicy } });
		}
	}
	const text = await withMcpSession(
		{
			url: PARALLEL_MCP_URL,
			headers: Object.keys(headers).length > 0 ? headers : undefined,
			timeoutMs: req.timeoutMs,
			signal: req.signal,
			retryExpiredSession: true,
		},
		(client) =>
			client.callTool("web_search", {
				objective: req.query,
				search_queries: [req.query],
			}),
	);
	let payload: unknown;
	try {
		payload = JSON.parse(text);
	} catch {
		throw providerError("parse_error", "Parallel web_search returned no structured results.");
	}
	if (!isRecord(payload) || !Array.isArray(payload.results)) {
		throw providerError("parse_error", "Parallel web_search returned no structured results.");
	}
	const raw = payload.results;
	const valid = normalizeParallelResults(raw);
	if (raw.length > 0 && valid.length === 0) {
		throw providerError("parse_error", "Parallel web_search returned no valid result URLs.");
	}
	const allows = domains.length > 0 ? domainMatcher(domains) : () => true;
	const warnings = normalizeWarnings(payload.warnings);
	if (!key && req.filters?.recency) {
		warnings.push(`Parallel anonymous MCP cannot apply recency "${req.filters.recency}".`);
	}
	if (Array.isArray(payload.errors) && payload.errors.length > 0) {
		warnings.push(`Parallel reported errors for ${payload.errors.length} URL(s).`);
	}
	const hits: SearchHit[] = valid
		.filter((entry) => allows(entry.url))
		.slice(0, req.maxResults)
		.map((entry) => ({
			title: entry.title ?? undefined,
			url: entry.url,
			source: "parallel",
			published: entry.publish_date ?? undefined,
			citedText: entry.excerpts.map(normalizeMarkdownLinkTargets).join("\n"),
			type: "content",
		}));
	return { hits, warnings, providers: ["parallel"] };
}

// ---------------------------------------------------------------- grep.app

interface GrepHit {
	repo?: string;
	path?: string;
	url?: string;
	license?: string;
	snippets: string[];
}

/** Parse grep.app's plain-text MCP reply into hits. */
export function parseGrepSearchText(text: string, maxResults: number): SearchHit[] {
	const hits: GrepHit[] = [];
	let current: GrepHit | undefined;
	let snippetLines: string[] | undefined;

	const flushSnippet = () => {
		const body = snippetLines?.join("\n").replace(/\s+$/u, "");
		if (current && body) current.snippets.push(body);
		snippetLines = undefined;
	};
	const flushHit = () => {
		flushSnippet();
		if (current && (current.repo || current.path || current.url)) hits.push(current);
		current = undefined;
	};
	const readValue = (line: string) => {
		const index = line.indexOf(":");
		return index === -1 ? "" : line.slice(index + 1).trim();
	};

	for (const raw of text.split("\n")) {
		const line = raw.trimEnd();
		if (line.trimStart().startsWith("--- Snippet")) {
			snippetLines = snippetLines ?? [];
			continue;
		}
		if (snippetLines !== undefined) {
			if (raw.trimStart().startsWith("Repository:") && !/^\s/u.test(raw)) {
				flushHit();
				current = { repo: readValue(raw), snippets: [] };
				continue;
			}
			snippetLines.push(raw);
			continue;
		}
		if (line.trimStart().startsWith("Snippets:")) continue;
		const trimmed = line.trimStart();
		if (trimmed.startsWith("Repository:")) {
			flushHit();
			current = { repo: readValue(trimmed), snippets: [] };
			continue;
		}
		if (!current) continue;
		if (trimmed.startsWith("Path:")) current.path = readValue(trimmed);
		else if (trimmed.startsWith("URL:")) current.url = readValue(trimmed);
		else if (trimmed.startsWith("License:")) current.license = readValue(trimmed);
	}
	flushHit();

	return hits.slice(0, maxResults).map((hit) => ({
		title: hit.repo && hit.path ? `${hit.repo}/${hit.path}` : (hit.repo ?? hit.path),
		url: hit.url,
		source: "grep",
		type: "content",
		...(hit.snippets.length > 0 ? { citedText: hit.snippets.join("\n\n") } : {}),
	}));
}

function excerpt(text: string, max = 200): string {
	const flat = Array.from(
		text
			.replace(/\p{Cc}/gu, " ")
			.replace(/\s+/gu, " ")
			.trim(),
	);
	return flat.length > max ? `${flat.slice(0, max).join("")}…` : flat.join("");
}

export async function grepSearch(req: SearchRequest): Promise<StreamResult> {
	const parsed = parseCodeQuery(req.query);
	const warnings = parsed.languages.length > 0 ? [LANGUAGE_FILTER_WARNING] : [];
	const args: Record<string, unknown> = { query: parsed.literal };
	if (parsed.repo !== undefined) args.repo = parsed.repo;
	if (parsed.languages.length > 0) args.language = parsed.languages;

	let text: string;
	try {
		text = await withMcpSession(
			{ url: GREP_MCP_URL, timeoutMs: req.timeoutMs, signal: req.signal, retryExpiredSession: true },
			(client) => client.callTool("searchGitHub", args),
		);
	} catch (error) {
		if (isProviderError(error) && error.code === "tool_error") {
			if (/no results found/iu.test(error.message)) text = "No results found";
			else if (/too many|rate.?limit|429/iu.test(error.message)) {
				throw providerError("rate_limited", "grep.app is rate-limiting requests; try later or use another source.");
			} else throw error;
		} else {
			throw error;
		}
	}
	const hits = parseGrepSearchText(text, req.maxResults);
	const upstream = text.trim();
	const noMatches = /no results found/iu.test(upstream);
	const noMatchWarnings =
		hits.length > 0
			? []
			: upstream.length === 0
				? ["grep.app returned an empty reply."]
				: noMatches
					? [
							parsed.repo !== undefined
								? `grep.app found no matches in repo:${parsed.repo}. That repository may not be indexed; retry without the repo: qualifier, or with a shorter literal identifier.`
								: "grep.app found no matches. Retry with a shorter literal identifier (not a sentence), or drop repo:/language: qualifiers.",
						]
					: [`grep.app replied with content this tool could not parse: ${excerpt(upstream)}`];
	return { hits, warnings: [...warnings, ...noMatchWarnings], providers: ["grep"] };
}

// ---------------------------------------------------------------- Sourcegraph

function quoteSourcegraphToken(value: string): string {
	return /^[A-Za-z0-9_./+-]+$/u.test(value) ? value : `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function toSourcegraphRepo(repo: string): string {
	const trimmed = repo.replace(/^\/+/u, "");
	if (/^(github\.com|gitlab\.com|bitbucket\.org)\//u.test(trimmed)) return trimmed;
	return /^[^/]+\/[^/]+$/u.test(trimmed) ? `github.com/${trimmed}` : trimmed;
}

export function buildSourcegraphQuery(raw: string, maxResults: number): string {
	const parsed = parseCodeQuery(raw);
	const parts = [parsed.literal];
	if (parsed.repo !== undefined) {
		const exactRepo = `^${toSourcegraphRepo(parsed.repo).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`;
		parts.push(`repo:${quoteSourcegraphToken(exactRepo)}`);
	}
	for (const language of parsed.languages) {
		parts.push(`lang:${quoteSourcegraphToken(language)}`);
	}
	parts.push(`count:${maxResults}`);
	return parts.filter((part) => part.length > 0).join(" ");
}

export function parseSourcegraphStream(
	text: string,
	maxResults: number,
): { results: SearchHit[]; warnings: string[]; fatal?: string; fatalCode?: "tool_error" | "parse_error" } {
	const results: SearchHit[] = [];
	const warnings: string[] = [];
	let fatal: string | undefined;
	let fatalCode: "tool_error" | "parse_error" | undefined;
	let recognized = false;
	let event = "message";
	let data: string[] = [];

	const markFatal = (message: string, code: "tool_error" | "parse_error") => {
		fatal ??= message;
		fatalCode ??= code;
	};
	const readString = (record: Record<string, unknown>, key: string): string | undefined => {
		const value = record[key];
		return typeof value === "string" && value.length > 0 ? value : undefined;
	};
	const parseMatch = (value: unknown): SearchHit | undefined => {
		if (!isRecord(value)) return undefined;
		const repo = readString(value, "repository");
		const path = readString(value, "path");
		if (!repo || !path) return undefined;
		const commit = readString(value, "commit");
		const lines = Array.isArray(value.lineMatches)
			? value.lineMatches.flatMap((match) => (isRecord(match) && typeof match.line === "string" ? [match.line] : []))
			: [];
		const ref = commit && commit.length > 0 ? commit : "HEAD";
		const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
		const url = repo.startsWith("github.com/")
			? `https://github.com/${repo.slice("github.com/".length)}/blob/${encodePath(ref)}/${encodePath(path)}`
			: `https://sourcegraph.com/${repo}${commit && commit.length > 0 ? `@${commit}` : ""}/-/blob/${encodePath(path)}`;
		return {
			title: `${repo.replace(/^github\.com\//u, "")}/${path}`,
			url,
			source: "sourcegraph",
			type: "content",
			...(lines.length > 0 ? { citedText: lines.join("\n") } : {}),
		};
	};
	const flush = () => {
		const payload = data.join("\n").trim();
		data = [];
		if (payload.length === 0) {
			event = "message";
			return;
		}
		if (event === "matches") {
			recognized = true;
			let parsed: unknown;
			try {
				parsed = JSON.parse(payload);
			} catch {
				parsed = undefined;
			}
			if (!Array.isArray(parsed)) {
				markFatal("Sourcegraph matches payload was not a JSON array.", "parse_error");
			} else {
				for (const item of parsed) {
					const hit = parseMatch(item);
					if (hit) {
						results.push(hit);
						if (results.length >= maxResults) break;
					}
				}
			}
		} else if (event === "alert") {
			recognized = true;
			try {
				const parsed: unknown = JSON.parse(payload);
				if (isRecord(parsed)) {
					const title = readString(parsed, "title");
					const description = readString(parsed, "description");
					const message = [title, description].filter(Boolean).join(": ");
					if (message) warnings.push(message);
				} else {
					markFatal("Sourcegraph alert payload was not JSON.", "parse_error");
				}
			} catch {
				markFatal("Sourcegraph alert payload was not JSON.", "parse_error");
			}
		} else if (event === "error") {
			recognized = true;
			try {
				const parsed: unknown = JSON.parse(payload);
				markFatal(
					isRecord(parsed)
						? (readString(parsed, "message") ?? "Sourcegraph search failed.")
						: "Sourcegraph search failed.",
					"tool_error",
				);
			} catch {
				markFatal("Sourcegraph search failed.", "tool_error");
			}
		} else if (event === "done" || event === "progress" || event === "filters") {
			recognized = true;
		}
		event = "message";
	};

	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		if (line.length === 0) {
			flush();
			continue;
		}
		if (line.startsWith("event:")) {
			event = line.slice("event:".length).trim() || "message";
			continue;
		}
		if (line.startsWith("data:")) data.push(line.slice("data:".length).trimStart());
	}
	flush();
	if (!recognized && results.length === 0) {
		markFatal("Sourcegraph returned no recognized search events.", "parse_error");
	}
	return { results: results.slice(0, maxResults), warnings, fatal, fatalCode };
}

export async function sourcegraphSearch(req: SearchRequest): Promise<StreamResult> {
	const url = new URL(SOURCEGRAPH_STREAM_URL);
	url.searchParams.set("q", buildSourcegraphQuery(req.query, req.maxResults));
	url.searchParams.set("v", "V3");
	const body = await getText(url.href, {
		headers: { Accept: "text/event-stream", "User-Agent": "naqerl-web-search" },
		signal: req.signal,
		timeoutMs: req.timeoutMs,
	});
	const parsed = parseSourcegraphStream(body, req.maxResults);
	if (parsed.fatal !== undefined && parsed.results.length === 0) {
		throw providerError(parsed.fatalCode ?? "tool_error", parsed.fatal, { retryable: true });
	}
	const warnings = [...parsed.warnings];
	if (parsed.fatal !== undefined) warnings.push(`Sourcegraph search was incomplete: ${parsed.fatal}`);
	return { hits: parsed.results, warnings, providers: ["sourcegraph"] };
}

// ---------------------------------------------------------------- Jina Reader

export async function jinaReadOne(
	raw: string,
	options: { signal?: AbortSignal; timeoutMs: number },
): Promise<{ hit: SearchHit; clipped: boolean }> {
	const url = new URL(raw);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
		throw providerError("parse_error", "Jina Reader requires public HTTP(S) URLs without credentials.");
	}
	url.hash = "";
	const body = await getJson<unknown>(JINA_READER_URL + url.href, {
		headers: {
			Accept: "application/json",
			"X-Respond-With": "markdown",
			"X-Retain-Images": "none",
			"X-Retain-Links": "none",
		},
		signal: options.signal,
		timeoutMs: options.timeoutMs,
		maxResponseBytes: 1024 * 1024,
	});
	const data = isRecord(body) && isRecord(body.data) ? body.data : undefined;
	if (!data || typeof data.content !== "string" || data.content.trim().length === 0 || typeof data.url !== "string") {
		throw providerError("parse_error", "Jina Reader returned no identified page content.", { retryable: true });
	}
	if (typeof data.httpStatus === "number" && data.httpStatus >= 400) {
		throw providerError("http_error", `Jina target returned HTTP ${data.httpStatus}.`, {
			status: data.httpStatus,
		});
	}
	let returned: URL;
	try {
		returned = new URL(data.url);
	} catch {
		throw providerError("parse_error", "Jina Reader returned an invalid page URL.", { retryable: true });
	}
	returned.hash = "";
	if (returned.href !== url.href) {
		throw providerError("parse_error", "Jina Reader returned a different page; content withheld.", {
			retryable: true,
		});
	}
	const capped = capDocument(data.content);
	return {
		hit: {
			url: url.href,
			title: typeof data.title === "string" ? data.title : undefined,
			source: "jina",
			type: "content",
			citedText: capped.text,
		},
		clipped: capped.truncated === true,
	};
}

/** Jina Reader over a batch of URLs (kept for completeness; the reader calls it per failing URL). */
export async function jinaFetch(req: {
	urls: string[];
	signal?: AbortSignal;
	timeoutMs: number;
}): Promise<StreamResult> {
	const urls = [...new Set(req.urls)].slice(0, 20);
	const results: Array<{ hit?: SearchHit; error?: unknown }> = new Array(urls.length);
	let cursor = 0;
	await Promise.all(
		Array.from({ length: Math.min(3, urls.length) }, async () => {
			while (cursor < urls.length) {
				const index = cursor++;
				const raw = urls[index];
				if (raw === undefined) continue;
				try {
					results[index] = { hit: (await jinaReadOne(raw, req)).hit };
				} catch (error) {
					if (req.signal?.aborted) throw req.signal.reason;
					results[index] = { error };
				}
			}
		}),
	);
	const hits = results.flatMap((entry) => (entry?.hit ? [entry.hit] : []));
	if (hits.length === 0) {
		throw (
			results.find((entry) => entry?.error)?.error ?? providerError("parse_error", "Jina Reader returned no pages.")
		);
	}
	const warnings = results.flatMap((entry, index) =>
		entry?.error
			? [`Jina URL ${index + 1} failed (${isProviderError(entry.error) ? entry.error.code : "unknown"}).`]
			: [],
	);
	return { hits, warnings, providers: ["jina"] };
}

// ---------------------------------------------------------------- helpers

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Bound the quoted excerpt used in search answers. */
export function excerptOf(hit: SearchHit, max = 400): string {
	return sliceText(hit.citedText ?? "", max);
}

/** Rethrow a normalized provider error for callers that need one. */
export function asProviderError(error: unknown): ProviderError {
	return isProviderError(error)
		? error
		: providerError("unknown", error instanceof Error ? error.message : String(error));
}
