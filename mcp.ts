// A small streamable-HTTP MCP client for keyless hosted search servers (Exa, Parallel, grep.app). Ported from
// pi-web-search's providers/mcp.ts; supports session headers, session expiry retry, SSE/JSON replies, and tool calls.

import { ProviderError, postSseJson, providerError } from "./http.ts";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
const CLOSE_TIMEOUT_MS = 2000;

class SessionExpiredError extends ProviderError {
	constructor() {
		super("http_error", "MCP session expired", { status: 404, retryable: true });
	}
}

export interface McpSessionOptions {
	url: string;
	headers?: Record<string, string>;
	signal?: AbortSignal;
	timeoutMs?: number;
	retryExpiredSession?: boolean;
}

export interface McpClient {
	callTool(name: string, args: Record<string, unknown>): Promise<string>;
	close(): Promise<void>;
}

interface JsonRpcResponse {
	jsonrpc?: string;
	id?: number | string | null;
	result?: unknown;
	error?: { code?: number; message?: string };
}

interface SessionState {
	id?: string;
	protocolVersion?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonRpcMessage(value: unknown): value is JsonRpcResponse {
	return isPlainObject(value) && value.jsonrpc === "2.0" && ("result" in value || "error" in value);
}

export function collectTextContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const candidate = block as { type?: unknown; text?: unknown };
		if (candidate.type === "text" && typeof candidate.text === "string") parts.push(candidate.text);
	}
	return parts.join("\n");
}

function isTransientRpcCode(code: number | undefined): boolean {
	return code === undefined || code === -32603 || (code >= -32099 && code <= -32000);
}

/** Run calls against one MCP session; a 404 on an existing session opens a fresh one and retries once. */
export async function withMcpSession<T>(
	options: McpSessionOptions,
	body: (client: McpClient) => Promise<T>,
): Promise<T> {
	let state: SessionState | undefined;
	let opening: Promise<SessionState> | undefined;
	let nextId = 1;

	const headersFor = (s: SessionState): Record<string, string> | undefined => {
		const headers: Record<string, string> = { ...options.headers };
		if (s.id) headers["Mcp-Session-Id"] = s.id;
		if (s.protocolVersion) headers["MCP-Protocol-Version"] = s.protocolVersion;
		return Object.keys(headers).length > 0 ? headers : undefined;
	};

	const rpc = async (s: SessionState, method: string, params?: Record<string, unknown>): Promise<unknown> => {
		const id = nextId++;
		const response = await postSseJson<JsonRpcResponse>(
			options.url,
			{
				body: { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) },
				headers: headersFor(s),
				signal: options.signal,
				timeoutMs: options.timeoutMs,
				onResponse: (httpResponse) => {
					if (options.retryExpiredSession && s.id !== undefined && httpResponse.status === 404) {
						throw new SessionExpiredError();
					}
					const sessionHeader = httpResponse.headers.get("mcp-session-id");
					if (sessionHeader) s.id = sessionHeader;
				},
			},
			(value) => isJsonRpcMessage(value) && value.id === id,
		);
		if (!isJsonRpcMessage(response)) {
			throw providerError("parse_error", `MCP ${method} returned a malformed JSON-RPC message.`);
		}
		if (response.error) {
			const code = typeof response.error.code === "number" ? response.error.code : undefined;
			const message =
				typeof response.error.message === "string" && response.error.message.length > 0
					? response.error.message
					: "unknown error";
			throw providerError("rpc_error", `MCP ${method} failed: ${message}`, {
				rpcCode: code,
				retryable: isTransientRpcCode(code),
			});
		}
		if (response.result === undefined || response.result === null) {
			throw providerError("parse_error", `MCP ${method} response had no result field.`);
		}
		return response.result;
	};

	const open = async (): Promise<SessionState> => {
		const s: SessionState = {};
		const result = await rpc(s, "initialize", {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: { name: "naqerl-web-search", version: "0.1.0" },
		});
		if (isPlainObject(result) && typeof result.protocolVersion === "string" && result.protocolVersion.length > 0) {
			s.protocolVersion = result.protocolVersion;
		}
		await postSseJson<undefined>(
			options.url,
			{
				body: { jsonrpc: "2.0", method: "notifications/initialized" },
				headers: headersFor(s),
				signal: options.signal,
				timeoutMs: options.timeoutMs,
				allowEmptyBody: true,
			},
			undefined,
		);
		return s;
	};

	const ensure = async (): Promise<SessionState> => {
		if (state) return state;
		if (!opening) {
			opening = open()
				.then((s) => {
					state = s;
					return s;
				})
				.finally(() => {
					opening = undefined;
				});
		}
		return opening;
	};

	const discard = async (s: SessionState): Promise<void> => {
		if (state === s) state = undefined;
		if (!s.id) return;
		const headers: Record<string, string> = { ...options.headers, "Mcp-Session-Id": s.id };
		if (s.protocolVersion) headers["MCP-Protocol-Version"] = s.protocolVersion;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), CLOSE_TIMEOUT_MS);
		try {
			const response = await fetch(options.url, {
				method: "DELETE",
				redirect: "error",
				headers,
				signal: controller.signal,
			});
			void response.body?.cancel().catch(() => {});
		} catch {
			// Best-effort cleanup.
		} finally {
			clearTimeout(timer);
		}
	};

	const callToolResult = async (
		s: SessionState,
		name: string,
		args: Record<string, unknown>,
	): Promise<Record<string, unknown>> => {
		const result = await rpc(s, "tools/call", { name, arguments: args });
		if (!isPlainObject(result)) {
			throw providerError("parse_error", `MCP tool ${name} returned a non-object result.`);
		}
		return result;
	};

	const callTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
		for (let attempt = 0; ; attempt++) {
			const s = await ensure();
			try {
				const result = await callToolResult(s, name, args);
				const text = collectTextContent(result.content);
				if (result.isError === true) {
					throw providerError(
						"tool_error",
						`MCP tool ${name} reported an error: ${text.length > 0 ? text : "no message"}`,
						{ retryable: true },
					);
				}
				if (text.length > 0) return text;
				if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
				return text;
			} catch (error) {
				if (error instanceof SessionExpiredError && options.retryExpiredSession && attempt === 0) {
					await discard(s);
					continue;
				}
				throw error;
			}
		}
	};

	try {
		await ensure();
		return await body({
			callTool,
			close: async () => {
				if (state) await discard(state);
			},
		});
	} finally {
		if (state) await discard(state);
	}
}
