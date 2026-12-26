## [0.1.0]

### Added

- Pi Roam-native web search tools kind (`naqerl.web-search.tools`) with `search` and `read` agent tools under
  `naqerl__web_search__tools`, each with its own switch.
- Settings page for the two switches.
- Keyless Exa and Parallel web search, grep.app and Sourcegraph code search, local SSRF-safe HTML reading with
  Readability/Turndown extraction, and Jina Reader fallback for retryable local failures.
- Structured answers with bounded excerpts, cited sources, warnings, and Markdown text within an 8,000-character
  budget; pages capped at 64,000 characters.
