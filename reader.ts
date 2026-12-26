// Reading public web pages: try the local pinned reader first, fall back to Jina Reader for retryable failures on
// public URLs, and keep per-URL failures as warnings. Ported from pi-web-search's read/index.ts.

import { capDocument, documentFromPage } from "./document.ts";
import { isProviderError, type ProviderError, providerError, withTimeout } from "./http.ts";
import { MAX_URLS, type ReadRequest } from "./own.ts";
import { jinaReadOne } from "./providers.ts";
import { fetchPinnedPage, publicHttpUrl } from "./reader-http.ts";

const CONCURRENCY = 3;

export interface ReadPageResult {
	url: string;
	title?: string;
	source: string;
	text: string;
	truncated: boolean;
}

export interface ReadOutcome {
	pages: ReadPageResult[];
	warnings: string[];
}

interface Attempt {
	page?: ReadPageResult;
	warnings: string[];
	error?: ProviderError;
}

/** Fetch and extract up to 20 unique URLs, at most 3 at a time. */
export async function readPages(req: ReadRequest): Promise<ReadOutcome> {
	const urls = [...new Set(req.urls)].slice(0, MAX_URLS);
	if (urls.length === 0) {
		throw providerError("invalid_input", "urls must contain at least one URL.");
	}
	const operation = withTimeout(req.signal, req.timeoutMs);
	const attempts = new Array<Attempt>(urls.length);
	let next = 0;
	try {
		await Promise.all(
			Array.from({ length: Math.min(CONCURRENCY, urls.length) }, async () => {
				while (next < urls.length) {
					operation.signal.throwIfAborted();
					const index = next++;
					const raw = urls[index];
					if (raw === undefined) continue;
					attempts[index] = await readOne(raw, index, req, operation.signal);
				}
			}),
		);
		operation.signal.throwIfAborted();
		const pages = attempts.flatMap((attempt) => (attempt?.page ? [attempt.page] : []));
		const warnings = attempts.flatMap((attempt) => attempt?.warnings ?? []);
		if (pages.length === 0) {
			const first = attempts.find((attempt) => attempt?.error)?.error;
			const detail = warnings.length > 0 ? ` ${warnings.join("; ")}` : "";
			throw providerError(first?.code ?? "parse_error", `No URLs returned readable content.${detail}`, {
				status: first?.status,
				retryable: false,
			});
		}
		return { pages, warnings };
	} finally {
		operation.dispose();
	}
}

async function readOne(raw: string, index: number, req: ReadRequest, signal: AbortSignal): Promise<Attempt> {
	const warnings: string[] = [];
	let url: URL;
	try {
		url = publicHttpUrl(raw);
	} catch (error) {
		const failure = normalize(error, "parse_error", "Invalid URL.");
		return { warnings: [`URL ${index + 1}: ${failure.message}`], error: failure };
	}
	const local = withTimeout(signal, Math.max(1, Math.floor(req.timeoutMs * 0.65)));
	let localFailure: ProviderError | undefined;
	try {
		const page = await fetchPinnedPage(url, local.signal);
		const document = documentFromPage(page, url);
		if (document.text.trim().length === 0) {
			throw providerError("parse_error", "URL returned no readable text.", { retryable: true });
		}
		const capped = capDocument(document.text);
		const truncated = Boolean(document.truncated || capped.truncated);
		if (truncated) {
			warnings.push(
				`URL ${index + 1} evidence clipped at the ${capped.truncated ? "64000-character" : "5 MiB"} limit.`,
			);
		}
		return {
			page: {
				url: raw,
				...(document.title ? { title: document.title } : {}),
				source: "local",
				text: capped.text,
				truncated,
			},
			warnings,
		};
	} catch (error) {
		if (signal.aborted) throw signal.reason;
		localFailure = normalize(error, "parse_error", "Local URL reading failed.");
	} finally {
		local.dispose();
	}

	const failure = localFailure;
	if (failure.retryable && req.jinaFallback !== false) {
		try {
			const fetched = await jinaReadOne(raw, { signal, timeoutMs: req.timeoutMs });
			warnings.push(`URL ${index + 1} used Jina after local reading failed (${failure.code}).`);
			if (fetched.clipped) warnings.push(`URL ${index + 1} evidence clipped at the 64000-character limit.`);
			return {
				page: {
					url: raw,
					...(fetched.hit.title ? { title: fetched.hit.title } : {}),
					source: "jina",
					text: fetched.hit.citedText ?? "",
					truncated: fetched.clipped,
				},
				warnings,
			};
		} catch (error) {
			if (signal.aborted) throw signal.reason;
			const fallback = normalize(error, "parse_error", "Jina URL reading failed.");
			const message = `Local URL reading failed (${failure.code}). Jina fallback failed (${fallback.code}).`;
			warnings.push(`URL ${index + 1}: ${message}`);
			return { warnings, error: fallback };
		}
	}
	warnings.push(`URL ${index + 1}: ${failure.message}`);
	return { warnings, error: failure };
}

function normalize(error: unknown, code: "parse_error", message: string): ProviderError {
	if (isProviderError(error)) return error;
	return providerError(code, error instanceof Error ? error.message : message, { retryable: false });
}
