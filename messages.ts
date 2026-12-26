// The web search plugin's texts people see: its tools kind's title, note and switch labels in Settings.

import { webSearchPlugin } from "./plugin.ts";

/** The web search plugin's texts, by key. */
export const messages = webSearchPlugin.messages({
	en: {
		kindTitle: "Web search",
		toolsNote: "Agents can search the public web and public code, and read public web pages.",
		toolsHidden: "Disabled here: agents here and below get no web search tools.",
		toolSearch: "Search the web and code",
		toolSearchLine: "Public web search (Exa, Parallel) and public code search (grep.app, Sourcegraph).",
		toolRead: "Read web pages",
		toolReadLine: "Fetch public HTTP(S) URLs and extract readable text.",
	},
});
