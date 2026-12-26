// Plugin identity and contract data: plugin name, tools kind agent namespace, exact agent tool names, and the
// under-400-character on-demand instructions rule.

import assert from "node:assert/strict";
import { it } from "node:test";
import { agentKind } from "@earendil-works/pi-roam/v1";
import { WEB_SEARCH_SWITCHES, WebSearchToolsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { webSearchPlugin } from "../plugin.ts";
import { WEB_SEARCH_READ, WEB_SEARCH_SEARCH, WEB_SEARCH_TOOLS } from "../tool-names.ts";
import { WEB_SEARCH_INSTRUCTIONS } from "../worker.ts";

it("names the plugin, tools kind and agent tools as promised", () => {
	assert.equal(webSearchPlugin.name, "naqerl.web-search");
	assert.equal(WebSearchToolsKind.name, "naqerl.web-search.tools");
	assert.equal(agentKind(WebSearchToolsKind.name), "naqerl__web_search__tools");
	assert.equal(WEB_SEARCH_TOOLS, "naqerl__web_search__tools");
	assert.equal(WEB_SEARCH_SEARCH, "naqerl__web_search__tools__search");
	assert.equal(WEB_SEARCH_READ, "naqerl__web_search__tools__read");
	assert.deepEqual([...WEB_SEARCH_SWITCHES], ["search", "read"]);
	assert.equal(messages("kindTitle"), "Web search");
	assert.ok(WEB_SEARCH_INSTRUCTIONS.length < 400, `instructions are ${WEB_SEARCH_INSTRUCTIONS.length} chars`);
});
