// The agents' web search tools' installed names: named under the web search tools kind (`naqerl.web-search.tools`),
// beside its own make, config and switch, for the worker facet that installs them and the texts that name them.

import { agentKind, agentTool } from "@earendil-works/pi-roam/v1";
import { WebSearchToolsKind } from "./contract.ts";

/** The tools' namespace: the web search tools kind's. */
export const WEB_SEARCH_TOOLS = agentKind(WebSearchToolsKind.name);

/** `search`: public web and code search, with filters. */
export const WEB_SEARCH_SEARCH = agentTool(WebSearchToolsKind.name, "search");

/** `read`: fetch public HTTP(S) URLs and extract readable page text. */
export const WEB_SEARCH_READ = agentTool(WebSearchToolsKind.name, "read");
