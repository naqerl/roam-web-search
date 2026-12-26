// The web search plugin on the page: its tools kind's page (`switchesPage`: its switches in Settings) and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, SearchIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { WEB_SEARCH_SWITCHES, WebSearchToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	switchesPage(self, WebSearchToolsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: SearchIcon,
		switches: WEB_SEARCH_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			search: {
				label: messages.message("toolSearch"),
				line: messages.message("toolSearchLine"),
			},
			read: {
				label: messages.message("toolRead"),
				line: messages.message("toolReadLine"),
			},
		},
	});
});
