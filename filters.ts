// Web search filters: recency windows and hostname includes/excludes (ported from pi-web-search's providers/filters.ts).

import { domainToASCII } from "node:url";
import { MAX_DOMAINS, RECENCIES, type Recency, type WebFilters } from "./own.ts";

/** Start of a recency window as an ISO timestamp. */
export function recencyStart(recency: Recency): string {
	const days = { day: 1, week: 7, month: 31, year: 365 };
	return new Date(Date.now() - days[recency] * 86_400_000).toISOString();
}

/** Normalize a hostname as supplied in a search-level domain policy; undefined when invalid. */
export function normalizeDomain(value: string): string | undefined {
	const trimmed = value.trim().toLowerCase().replace(/\.$/u, "");
	const excluded = trimmed.startsWith("-");
	const input = excluded ? trimmed.slice(1) : trimmed;
	if (!input || /[\s/\\:@?#%]/u.test(input)) return;
	const host = domainToASCII(input);
	if (
		!host ||
		host.length > 253 ||
		host.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
	) {
		return;
	}
	return (excluded ? "-" : "") + host;
}

/** Split domains into includes and excludes. */
export function domainPolicy(domains: readonly string[] = []): { includes: string[]; excludes: string[] } {
	const includes: string[] = [];
	const excludes: string[] = [];
	for (const domain of domains) {
		if (domain.startsWith("-")) excludes.push(domain.slice(1));
		else includes.push(domain);
	}
	return { includes, excludes };
}

/** A predicate over public HTTP(S) URLs matching a domain policy. */
export function domainMatcher(domains: readonly string[]): (value?: string) => boolean {
	const { includes, excludes } = domainPolicy(domains);
	return (value) => {
		if (!value) return false;
		try {
			const url = new URL(value);
			if (url.protocol !== "http:" && url.protocol !== "https:") return false;
			const host = url.hostname.replace(/\.$/u, "");
			const matches = (domain: string) => host === domain || host.endsWith(`.${domain}`);
			return !excludes.some(matches) && (includes.length === 0 || includes.some(matches));
		} catch {
			return false;
		}
	};
}

/** Validate and normalize a user-supplied domain list; throws `invalid_input` on bad input. */
export function validateDomains(domains: unknown): string[] {
	if (!Array.isArray(domains) || domains.length > MAX_DOMAINS) {
		throw new RangeError(`domains accepts at most ${MAX_DOMAINS} hostnames.`);
	}
	const normalized = domains.map((domain) => (typeof domain === "string" ? normalizeDomain(domain) : undefined));
	if (normalized.some((domain) => domain === undefined)) {
		throw new RangeError("domains must contain hostnames, optionally prefixed with '-'.");
	}
	return [...new Set(normalized as string[])];
}

/** Check a recency string. */
export function isRecency(value: unknown): value is Recency {
	return typeof value === "string" && (RECENCIES as readonly string[]).includes(value);
}

/** Apply include/exclude filters to hits locally (for providers that don't apply them natively). */
export function applyDomainFilter<T extends { url?: string }>(hits: T[], domains?: string[]): T[] {
	if (!domains?.length) return hits;
	const allows = domainMatcher(domains);
	return hits.filter((hit) => allows(hit.url));
}

/** Inclusive/exclusive helper for provider-native filters. */
export function hasFilters(filters: WebFilters | undefined): filters is WebFilters {
	return filters !== undefined && (filters.recency !== undefined || (filters.domains?.length ?? 0) > 0);
}
