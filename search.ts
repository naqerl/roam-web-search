// Search orchestration: run a query against the provider chain for its scope, fall back across providers, merge
// scopes and queries, and apply filters locally as a safety net.

import { domainMatcher, hasFilters, recencyStart } from "./filters.ts";
import { isProviderError, providerError } from "./http.ts";
import type { SearchHit, SearchRequest, SearchScope, StreamResult, WebFilters } from "./own.ts";
import { exaSearch, grepSearch, parallelSearch, sourcegraphSearch } from "./providers.ts";

type Provider = (req: SearchRequest) => Promise<StreamResult>;

const WEB_CHAIN: ReadonlyArray<{ name: string; run: Provider }> = [
	{ name: "exa", run: exaSearch },
	{ name: "parallel", run: parallelSearch },
];

const CODE_CHAIN: ReadonlyArray<{ name: string; run: Provider }> = [
	{ name: "grep", run: grepSearch },
	{ name: "sourcegraph", run: sourcegraphSearch },
];

const MAX_QUERIES = 3;

function remainingMs(deadline: number): number {
	return Math.max(1, deadline - Date.now());
}

async function runChain(
	chain: ReadonlyArray<{ name: string; run: Provider }>,
	request: SearchRequest,
	deadline: number,
): Promise<StreamResult> {
	const hits: SearchHit[] = [];
	const warnings: string[] = [];
	const providers: string[] = [];
	for (const provider of chain) {
		request.signal?.throwIfAborted();
		const timeoutMs = remainingMs(deadline);
		if (timeoutMs <= 1) {
			warnings.push(`${provider.name} skipped: the search deadline passed.`);
			break;
		}
		try {
			const result = await provider.run({
				...request,
				timeoutMs,
				...(request.filters ? { filters: request.filters } : {}),
			});
			warnings.push(...result.warnings);
			if (result.hits.length > 0) {
				hits.push(...result.hits);
				providers.push(...result.providers);
				break;
			}
			// Empty result: try the next provider for this scope.
		} catch (error) {
			if (request.signal?.aborted) throw request.signal.reason ?? error;
			const failure = isProviderError(error)
				? error
				: providerError("unknown", error instanceof Error ? error.message : String(error));
			warnings.push(`${provider.name} failed (${failure.code}): ${failure.message}`);
		}
	}
	return { hits, warnings, providers };
}

function filterHits(hits: SearchHit[], filters: WebFilters | undefined): { hits: SearchHit[]; omitted: number } {
	if (!hasFilters(filters)) return { hits, omitted: 0 };
	const allows = filters?.domains?.length ? domainMatcher(filters.domains) : () => true;
	const cutoff = filters?.recency ? Date.parse(recencyStart(filters.recency)) : undefined;
	const kept: SearchHit[] = [];
	let omitted = 0;
	for (const hit of hits) {
		if (!hit.url || !allows(hit.url)) {
			omitted++;
			continue;
		}
		if (cutoff !== undefined && hit.published) {
			const published = Date.parse(hit.published);
			if (Number.isFinite(published) && published < cutoff) {
				omitted++;
				continue;
			}
		}
		kept.push(hit);
	}
	return { hits: kept, omitted };
}

export interface SearchExecution {
	hits: SearchHit[];
	warnings: string[];
	providers: string[];
}

/** Run one or up to three queries, in the requested scope, and return uncapped hits plus warnings. */
export async function runSearch(args: {
	queries: string[];
	scope: SearchScope;
	filters?: WebFilters;
	maxResults: number;
	timeoutMs: number;
	signal?: AbortSignal;
}): Promise<SearchExecution> {
	const queries = [...new Set(args.queries.map((query) => query.trim()).filter((query) => query.length > 0))];
	if (queries.length === 0) throw providerError("invalid_input", "query must contain at least one non-empty query.");
	if (queries.length > MAX_QUERIES)
		throw providerError("invalid_input", `query accepts at most ${MAX_QUERIES} queries.`);
	const deadline = Date.now() + args.timeoutMs;
	const scopes: Array<"web" | "code"> =
		args.scope === "both" ? ["web", "code"] : [args.scope === "code" ? "code" : "web"];
	const tasks = queries.flatMap((query) =>
		scopes.map(async (scope) => {
			const request: SearchRequest = {
				query,
				scope,
				maxResults: args.maxResults,
				timeoutMs: remainingMs(deadline),
				...(args.filters ? { filters: args.filters } : {}),
				...(args.signal ? { signal: args.signal } : {}),
			};
			const chain = scope === "code" ? CODE_CHAIN : WEB_CHAIN;
			const result = await runChain(chain, request, deadline);
			return { query, scope, result };
		}),
	);
	const settled = await Promise.all(tasks);
	args.signal?.throwIfAborted();

	const seen = new Set<string>();
	const hits: SearchHit[] = [];
	const warnings: string[] = [];
	const providers = new Set<string>();
	// Interleave scopes and queries by rank so one query does not crowd out the others.
	const maxHits = Math.max(0, ...settled.map((entry) => entry.result.hits.length));
	for (let rank = 0; rank < maxHits; rank++) {
		for (const entry of settled) {
			const hit = entry.result.hits[rank];
			if (!hit) continue;
			const key = hit.url ?? `${hit.source}:${hit.title ?? ""}:${hit.citedText ?? ""}`;
			if (seen.has(key)) continue;
			seen.add(key);
			hits.push(hit);
		}
	}
	for (const entry of settled) {
		warnings.push(...entry.result.warnings);
		for (const provider of entry.result.providers) providers.add(provider);
	}
	const filtered = filterHits(hits, args.filters);
	if (filtered.omitted > 0) {
		warnings.push(`${filtered.omitted} result(s) omitted by recency or domain filters.`);
	}
	return {
		hits: filtered.hits.slice(0, args.maxResults),
		warnings: dedupe(warnings),
		providers: [...providers],
	};
}

function dedupe(values: readonly string[]): string[] {
	return [...new Set(values.filter((value) => value.trim().length > 0))];
}
