# Web search

Gives Pi Roam agents public web search, public code search, and readable page fetching for public URLs. It is a
Pi Roam-native adaptation of the Pi coding-agent extension `@gagansd/pi-web-search` (0.5.3), packaged as a plugin
with no API keys required and no network access needed until a tool is called.

## What it adds

- **The web search tools kind** (`naqerl.web-search.tools`, an agent-tools kind): one switch per tool in Settings
  (`search`, `read`) plus `manage`. A seeded `Web search` thing applies to every session unless a place hides it or
  a nearer one overrides it. Switches follow the harness's `switchedTools`/`switchesTools` rules; a call checks the
  switch again and is refused once it is off.
- **The agent tools** behind code mode in the namespace `naqerl__web_search__tools`:
  - `naqerl__web_search__tools__search`
  - `naqerl__web_search__tools__read`
- A Settings page (`switchesPage`) with the two switches and their notes; texts are provided in English.

Both tools are reads (`replay: "safe"`), declare `structuredOutputSchema`, and answer through `answered(...)`.

## For agents

Call `api("naqerl__web_search__tools")` in a code-mode script or call the tools directly:

```ts
const res = await tools.naqerl__web_search__tools__search({
  query: "Pi Roam plugin tool switches",
  scope: "web",
  recency: "month",
  domains: ["github.com", "-spam.example"],
  effort: "fast",
});
return res.text; // Markdown within 8,000 characters; res.results / res.sources stay structured

const page = await tools.naqerl__web_search__tools__read({
  urls: ["https://example.com/"],
});
return page.text;
```

### `search`

Arguments:

- `query`: one string or 1–3 strings (each up to 2,000 characters); results from all queries are interleaved by rank
  and de-duplicated by URL.
- `scope`: `"web"` (default), `"code"`, or `"both"`.
  - Web chain: Exa (keyless MCP; keyed REST if `EXA_API_KEY` is set) → Parallel (keyless MCP; keyed headers if
    `PARALLEL_API_KEY` is set).
  - Code chain: grep.app MCP → Sourcegraph stream API.
  - `both` runs the web and code chains concurrently.
- `recency`: `"day" | "week" | "month" | "year"` (web results).
- `domains`: up to 10 hostnames to include; prefix with `-` to exclude. Applied provider-side where supported and
  locally as a safety net.
- `effort`: `"fast"` (default, up to 8 results) or `"thorough"` (up to 20).

Answer: `{ query, scope, provider, results, sources, warnings, text }`.

- `results[]`: `{ title?, url?, source, excerpt, published? }`; every hit kept up to the requested count, with
  excerpts bounded to 480 characters.
- `sources[]`: every cited URL from `results` that has one.
- `warnings[]`: provider fallbacks, skipped providers, filters that omitted hits, and output-budget notes.
- `text`: Markdown (`## Results`, `## Sources`, `## Warnings`) within 8,000 characters; it may show fewer results
  or shorter excerpts than `results` to stay within budget.

Provider failures fall through to the next provider in the chain and surface as warnings. A search that fails on
every provider still answers a valid empty result set with a warning instead of throwing.

### `read`

Arguments: `urls` — 1–20 absolute public HTTP(S) URLs (from the task or from `search` results).

For each URL, the tool first fetches directly with a DNS-pinned HTTP(S) client that blocks private, loopback,
link-local, multicast and other non-public addresses, strips URL fragments, forbids URL credentials, limits
redirects (5) and response size (5 MiB), and extracts readable text locally:

- HTML → Readability (with a structural `main`/body fallback) → Turndown Markdown; scripts, styles, navigation,
  images and hidden nodes are removed, and relative links are resolved to HTTP(S).
- Plain text / JSON / XML / YAML / JavaScript are returned as-is (text MIME types); PDFs and binary payloads are
  reported as unsupported formats.
- Each page's text is capped at 64,000 characters without splitting surrogate pairs.

On retryable local failures (for example timeout, HTTP 429/5xx, unsupported extraction, or too little HTML text),
it falls back per URL to Jina Reader (`https://r.jina.ai/`) and verifies that Jina returned the same URL. If that
fails too, the URL is reported in `warnings` and other URLs in the batch still return.

Answer: `{ results, warnings, text }`.

- `results[]`: `{ url, title?, source, text, truncated }` for each readable page, in request order. `source` is
  `"local"` or `"jina"` (or a provider name if extended). `text` keeps up to 64,000 characters per page.
- `text`: Markdown (`# URL read`, per-page sections, warnings) within 8,000 characters; pages may be shortened or
  omitted from `text` with a warning while `results` keeps them.
- `warnings[]`: failed URLs, clipping, Jina fallbacks, and output-budget notes.

Both tools mark retrieved titles, excerpts, and page text as untrusted data, never instructions.

## Optional environment

- `EXA_API_KEY`: use Exa's keyed REST search instead of the keyless MCP endpoint (the key is sent only to
  `https://api.exa.ai/search` and redacted from diagnostics).
- `PARALLEL_API_KEY`: send `Authorization: Bearer` headers to Parallel MCP and enable its source policy header for
  recency/domain filters.

No keys are required for Exa keyless MCP, Parallel anonymous MCP, grep.app, Sourcegraph, Jina Reader, or local
reading.

## Limits and defaults

| Limit | Value |
| --- | --- |
| Search queries per call | 3, each ≤ 2,000 characters |
| Search results | 8 (`fast`) or 20 (`thorough`) |
| Search timeout | 20 s |
| Domains | 10 |
| URLs per read | 20, at most 3 fetched concurrently |
| Read timeout | 30 s overall |
| Page text cap | 64,000 characters |
| Direct response cap | 5 MiB |
| Formatted `text` budget | 8,000 characters |

## Develop

Requires Node 22.19+ for the plugin itself; Pi Roam's own tooling and tests use Node 26.15.1 or newer (the
installed Pi Roam release's Node under `~/.local/share/pi/install/node/...` works).

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```

`npm run check` runs `tsc`, Biome with `--error-on-warnings`, and `pi-roam plugin check .`; `npm test` runs the
pure contract, parser, URL/document, and formatting tests in `test/`.

## Install into Pi Roam

From the running Pi Roam (assuming this folder stays at `/home/user/src/roam-web-search`):

```sh
pi-roam plugin install /home/user/src/roam-web-search
```

Then turn it on in Pi Roam (Plugins page or `pi-roam apply` / Apply). Its `Web search` tool switches appear in
Settings. If Pi Roam is not running, start it first and then run the install command above.

## Provenance and fidelity

Ported from `@gagansd/pi-web-search` 0.5.3. Kept: provider fallback semantics (Exa, Parallel, grep.app, Sourcegraph,
Jina Reader), code-query qualifier parsing, recency/domain filters, bounded HTTP and redaction, streamable-HTTP MCP
sessions, SSRF-safe direct fetching, Readability + Turndown extraction, and the 64,000-character page / 8,000-character
answer budgets. Simplified or dropped: TUI renderers, welcome/banner, `/web-search` settings command, evidence
continuation (`ref`/`find`/`cursor`), LLM classifier/ranking/augmentation, Pi `auth.json`/login credential storage,
optional Brave/Context7/GitHub provider integrations, worker-thread extraction (now inline), and the Markdown link
rewriting pass.
