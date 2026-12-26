// The web search plugin on the server: its tools kind's switches, a value per thing (`switchesValue`), so places can
// hide the tools or override the switches.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { WEB_SEARCH_SWITCHES, WebSearchToolsKind } from "./contract.ts";
import { webSearchPlugin } from "./plugin.ts";

/** The web search tools' switches, a value per thing (`switchesValue`). */
const WebSearchSwitches = webSearchPlugin.thingValue(
	WebSearchToolsKind,
	"switches",
	switchesValue(WEB_SEARCH_SWITCHES),
);

export default defineFacet((host) => {
	serveToolSwitches(host, WebSearchToolsKind, WEB_SEARCH_SWITCHES, WebSearchSwitches);
});
