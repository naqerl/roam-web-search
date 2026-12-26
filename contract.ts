// The web search tools kind (`naqerl.web-search.tools`): whether the session's agents get the web search tools
// (`naqerl__web_search__tools__search`, `naqerl__web_search__tools__read`), one switch each. The plugin seeds one in
// Pi, so every session has them unless a place hides it or a nearer one overrides it. Data only: every facet imports it.

import type { IdOf } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { webSearchPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations.
export { messages } from "./messages.ts";

/** The web search tools' switches, in the order Settings shows them. */
export const WEB_SEARCH_SWITCHES = ["search", "read"] as const;

/** The web search tools: one switch per tool; Use gives the agents those switched on. */
export const WebSearchToolsKind = webSearchPlugin.thing("tools", toolSwitches(WEB_SEARCH_SWITCHES, "Web search"));

/** A web search tools thing's id. */
export type WebSearchToolsId = IdOf<typeof WebSearchToolsKind>;
