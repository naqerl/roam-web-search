// Provider HTTP helpers for Pi Roam's web search plugin: bounded fetch, timeouts, typed provider errors, JSON and
// streamable-HTTP MCP envelopes. Ported and simplified from pi-web-search's providers/http.ts; no Pi dependencies.

import type { ProviderErrorCode } from "./own.ts";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/** A stable retrieval error, used for fallback decisions and diagnostics. */
export class ProviderError extends Error {
	code: ProviderErrorCode;
	status?: number;
	rpcCode?: number;
	retryable: boolean;
	retryAfterMs?: number;
	constructor(
		code: ProviderErrorCode,
		message: string,
		opts: { status?: number; rpcCode?: number; retryable?: boolean; retryAfterMs?: number } = {},
	) {
		super(message);
		this.name = "ProviderError";
		this.code = code;
		this.status = opts.status;
		this.rpcCode = opts.rpcCode;
		this.retryAfterMs = opts.retryAfterMs;
		this.retryable = opts.retryable ?? isRetryable(code, opts.status);
	}
}

const RETRYABLE_CODES = new Set<ProviderErrorCode>(["http_error", "rate_limited", "network_error", "timeout"]);

function isRetryable(code: ProviderErrorCode, status?: number): boolean {
	if (code === "http_error") return status === undefined || status >= 500;
	return RETRYABLE_CODES.has(code);
}

export function providerError(
	code: ProviderErrorCode,
	message: string,
	opts: { status?: number; rpcCode?: number; retryable?: boolean; retryAfterMs?: number } = {},
): ProviderError {
	return new ProviderError(code, message, opts);
}

export function isProviderError(value: unknown): value is ProviderError {
	return value instanceof ProviderError;
}

export function timeoutError(timeoutMs: number): ProviderError {
	return providerError("timeout", `Request timed out after ${timeoutMs}ms.`, { retryable: true });
}

export function abortedError(): ProviderError {
	return providerError("aborted", "Request aborted.", { retryable: false });
}

export interface ComposedSignal {
	signal: AbortSignal;
	dispose(): void;
}

function reasonFrom(signal: AbortSignal | undefined): ProviderError {
	const reason = signal?.reason;
	return reason instanceof ProviderError ? reason : abortedError();
}

/** A deadline composed with an optional caller signal. Dispose releases the timer and listener. */
export function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): ComposedSignal {
	const controller = new AbortController();
	const abort = (reason: ProviderError) => {
		if (!controller.signal.aborted) controller.abort(reason);
	};
	const onCallerAbort = () => abort(reasonFrom(signal));
	if (signal) {
		if (signal.aborted) abort(reasonFrom(signal));
		else signal.addEventListener("abort", onCallerAbort, { once: true });
	}
	const timer =
		Number.isFinite(timeoutMs) && timeoutMs > 0
			? setTimeout(() => abort(timeoutError(timeoutMs)), timeoutMs)
			: undefined;
	return {
		signal: controller.signal,
		dispose() {
			if (timer !== undefined) clearTimeout(timer);
			signal?.removeEventListener("abort", onCallerAbort);
		},
	};
}

/** Observe a promise until it settles or the signal aborts; cancellation rejects only the waiter. */
export function awaitWithSignal<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		void pending.catch(() => {});
		return Promise.reject(reasonFrom(signal));
	}
	return new Promise<T>((resolve, reject) => {
		const abort = () => {
			signal.removeEventListener("abort", abort);
			reject(reasonFrom(signal));
		};
		signal.addEventListener("abort", abort, { once: true });
		pending.then(
			(value) => {
				signal.removeEventListener("abort", abort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", abort);
				reject(error);
			},
		);
	});
}

export function retryAfterMs(value: string | null, now = Date.now()): number | undefined {
	if (!value?.trim()) return undefined;
	const seconds = Number(value);
	const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
	return Number.isFinite(delay) && delay >= 0 ? Math.min(delay, 60_000) : undefined;
}

function summarizeBody(bodyText: string): string {
	const collapsed = bodyText.replace(/\s+/gu, " ").trim();
	if (collapsed.length === 0) return "";
	if (/<!doctype|<html|<title>/iu.test(collapsed)) return "upstream returned an HTML error page";
	return collapsed.length > 300 ? `${collapsed.slice(0, 300)}…` : collapsed;
}

export function normalizeHttpError(response: Response, bodyText: string): ProviderError {
	const status = response.status;
	const detail = summarizeBody(bodyText);
	const suffix = detail ? `: ${detail}` : "";
	if (status === 429) {
		return providerError("rate_limited", `HTTP 429 too many requests${suffix}`, {
			status,
			retryable: true,
			retryAfterMs: retryAfterMs(response.headers.get("retry-after")),
		});
	}
	return providerError("http_error", `HTTP ${status}${suffix}`, { status });
}

/** Redact credential headers' values from diagnostics. */
export function redactor(headers?: Record<string, string>): (text: string) => string {
	const values = Object.entries(headers ?? {})
		.flatMap(([name, value]) => {
			const lower = name.toLowerCase();
			if (lower === "authorization") return [value.replace(/^Bearer\s+/iu, "")];
			if (lower === "x-api-key" || lower === "x-subscription-token") return [value];
			return [];
		})
		.filter(Boolean);
	if (values.length === 0) return (text) => text;
	const escaped = [...new Set(values)]
		.sort((a, b) => b.length - a.length)
		.map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
		.join("|");
	const expression = new RegExp(escaped, "gu");
	return (text) => text.replace(expression, "[redacted]");
}

export interface RequestOptions {
	method?: "GET" | "POST";
	headers?: Record<string, string>;
	/** JSON body for POST requests. */
	body?: unknown;
	signal?: AbortSignal;
	timeoutMs?: number;
	maxResponseBytes?: number;
	allowEmptyBody?: boolean;
	/** Run after response headers arrive, before the body is read; may throw to stop reading. */
	onResponse?: (response: Response) => void;
}

/** Send one request and return its body text with bounded decoding and normalized errors. */
export async function requestText(url: string, options: RequestOptions = {}): Promise<string> {
	const method = options.method ?? "POST";
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
	const redact = redactor(options.headers);
	const composed = withTimeout(options.signal, timeoutMs);
	try {
		if (composed.signal.aborted) throw reasonFrom(composed.signal);
		let response: Response;
		try {
			response = await fetch(url, {
				method,
				redirect: "error",
				headers: {
					...(method === "POST" ? { "Content-Type": "application/json" } : {}),
					Accept: "application/json, text/event-stream",
					...options.headers,
				},
				...(method === "POST" ? { body: JSON.stringify(options.body) } : {}),
				signal: composed.signal,
			});
		} catch (error) {
			if (isProviderError(error)) throw error;
			if (composed.signal.aborted) throw reasonFrom(composed.signal);
			const message = error instanceof Error ? error.message : String(error);
			throw providerError("network_error", `Request failed: ${redact(message)}`, { retryable: true });
		}
		options.onResponse?.(response);
		const text = await readResponseText(response, maxBytes, composed.signal);
		if (!response.ok) {
			const error = normalizeHttpError(response, text);
			throw providerError(error.code, redact(error.message), {
				status: error.status,
				retryable: error.retryable,
				retryAfterMs: error.retryAfterMs,
			});
		}
		if (text.trim().length === 0 && !options.allowEmptyBody) {
			throw providerError("parse_error", `Empty response body from ${url}.`);
		}
		return text;
	} catch (error) {
		if (isProviderError(error)) throw error;
		if (composed.signal.aborted) throw reasonFrom(composed.signal);
		const message = error instanceof Error ? error.message : String(error);
		throw providerError("network_error", `Request failed: ${redact(message)}`, { retryable: true });
	} finally {
		composed.dispose();
	}
}

async function readResponseText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
	const lengthHeader = response.headers.get("content-length");
	if (lengthHeader !== null && Number(lengthHeader) > maxBytes) {
		throw providerError("parse_error", "Response exceeded the response size cap.");
	}
	if (!response.body) {
		const text = await response.text();
		if (Buffer.byteLength(text, "utf8") > maxBytes) {
			throw providerError("parse_error", "Response exceeded the response size cap.");
		}
		return text;
	}
	const reader = response.body.getReader();
	const cancel = () => {
		void reader.cancel(signal.reason).catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	if (signal.aborted) cancel();
	const decoder = new TextDecoder();
	const parts: string[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value) {
				total += value.byteLength;
				if (total > maxBytes) {
					throw providerError("parse_error", "Response exceeded the response size cap.");
				}
				parts.push(decoder.decode(value, { stream: true }));
			}
		}
		parts.push(decoder.decode());
		return parts.join("");
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

/** POST JSON and parse the JSON reply. */
export async function postJson<T>(url: string, options: RequestOptions): Promise<T> {
	const text = await requestText(url, { ...options, method: "POST" });
	return parseJson<T>(url, text, redactor(options.headers));
}

/** GET JSON. */
export async function getJson<T>(url: string, options: Omit<RequestOptions, "body" | "method"> = {}): Promise<T> {
	const text = await requestText(url, { ...options, method: "GET" });
	return parseJson<T>(url, text, redactor(options.headers));
}

/** GET plain text. */
export async function getText(url: string, options: Omit<RequestOptions, "body" | "method"> = {}): Promise<string> {
	return requestText(url, { ...options, method: "GET" });
}

function parseJson<T>(url: string, text: string, redact: (text: string) => string): T {
	try {
		return JSON.parse(text) as T;
	} catch {
		throw providerError("parse_error", `Response from ${url} was not valid JSON: ${redact(text.slice(0, 200))}`);
	}
}

/** Concatenated SSE `data:` payloads; also accepts GitHub's bare JSON lines. */
export function extractSseData(bodyText: string): string[] {
	const payloads: string[] = [];
	let current: string[] = [];
	const flush = () => {
		if (current.length > 0) payloads.push(current.join("\n"));
		current = [];
	};
	for (const rawLine of bodyText.split("\n")) {
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		if (line.length === 0) {
			flush();
			continue;
		}
		if (line.startsWith(":")) continue;
		if (line.startsWith("data:")) {
			current.push(line.slice("data:".length).trimStart());
			continue;
		}
		if (line.startsWith("event:") || line.startsWith("id:") || line.startsWith("retry:")) continue;
		if (line.startsWith("{") || line.startsWith("[")) current.push(line);
	}
	flush();
	return payloads;
}

/** POST a JSON-RPC message to a streamable-HTTP MCP endpoint and select the matching reply. */
export async function postSseJson<T>(
	url: string,
	options: RequestOptions,
	selectMessage?: (message: unknown) => boolean,
): Promise<T> {
	const text = await requestText(url, { ...options, method: "POST" });
	const redact = redactor(options.headers);
	if (text.trim().length === 0) {
		if (options.allowEmptyBody) return undefined as T;
		throw providerError("parse_error", `Empty response body from ${url}.`);
	}
	const trimmed = text.trimStart();
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		const message = parseJson<unknown>(url, text, redact);
		if (!selectMessage) return message as T;
		const replies = Array.isArray(message) ? message : [message];
		const found = replies.find(selectMessage);
		if (found === undefined) {
			throw providerError(
				"parse_error",
				`No JSON-RPC response matching the request id in the response from ${url}.`,
			);
		}
		return found as T;
	}
	const frames = extractSseData(text);
	if (frames.length === 0) {
		throw providerError("parse_error", `No SSE data frames in the response from ${url}.`);
	}
	if (!selectMessage) {
		const last = frames[frames.length - 1];
		if (last === undefined) throw providerError("parse_error", `No SSE data frames in the response from ${url}.`);
		return parseJson<T>(url, last, redact);
	}
	for (const frame of frames) {
		let message: unknown;
		try {
			message = JSON.parse(frame);
		} catch {
			continue;
		}
		if (selectMessage(message)) return message as T;
	}
	throw providerError("parse_error", `No JSON-RPC response matching the request id in the response from ${url}.`);
}
