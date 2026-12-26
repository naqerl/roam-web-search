// Markdown answer formatting within the 8,000-character output budget. Structured `results` keep every hit/page
// (bounded excerpts, capped page text); `text` is the compact answer an agent can return or cite directly.

import { MAX_DOCUMENT_CHARS, MAX_RESULTS, type ReadAnswer, type SearchAnswer, type SearchHit } from "./own.ts";
import { compactLine, sliceText } from "./text.ts";

export const OUTPUT_BUDGET_CHARS = 8_000;
export const SEARCH_EXCERPT_CHARS = 480;

export interface FormattedSearch {
	results: SearchAnswer["results"];
	sources: SearchAnswer["sources"];
	warnings: string[];
	text: string;
}

export interface FormattedRead {
	warnings: string[];
	text: string;
}

const WARNING_CHARS = 500;

function cleanWarning(warning: string): string {
	return sliceText(compactLine(warning, WARNING_CHARS), WARNING_CHARS);
}

function safeUrl(url: string): string {
	return url.replaceAll("<", "%3C").replaceAll(">", "%3E");
}

function linkText(title: string | undefined, url: string): string {
	const label = compactLine(title && title.trim().length > 0 ? title : url, 140)
		.replaceAll("[", "\\[")
		.replaceAll("]", "\\]");
	return `[${label}](<${safeUrl(url)}>)`;
}

function indentLines(value: string, prefix: string): string {
	return value
		.split(/\r?\n/u)
		.map((line) => prefix + line)
		.join("\n");
}

function warningSection(warnings: readonly string[]): string {
	if (warnings.length === 0) return "";
	return `\n\n## Warnings\n\n${warnings.map((warning) => `- ${indentLines(warning, "  ").trimStart()}`).join("\n")}`;
}

/** Format structured search hits into results/sources and a Markdown answer within the output budget. */
export function formatSearchAnswer(args: {
	query: string;
	scope: "web" | "code" | "both";
	providers: readonly string[];
	hits: readonly SearchHit[];
	warnings: readonly string[];
	maxResults?: number;
}): FormattedSearch {
	const maxResults = args.maxResults ?? MAX_RESULTS;
	const hits = args.hits.slice(0, maxResults);
	const results: SearchAnswer["results"] = hits.map((hit) => {
		const excerpt = sliceText((hit.citedText ?? "").replace(/\s+$/u, ""), SEARCH_EXCERPT_CHARS);
		return {
			...(hit.title !== undefined ? { title: hit.title } : {}),
			...(hit.url !== undefined ? { url: hit.url } : {}),
			source: hit.source,
			excerpt,
			...(typeof hit.published === "string" && hit.published.length > 0 ? { published: hit.published } : {}),
		};
	});
	const sources: SearchAnswer["sources"] = hits.flatMap((hit) =>
		hit.url
			? [
					{
						title: hit.title && hit.title.trim().length > 0 ? hit.title : hit.url,
						url: hit.url,
					},
				]
			: [],
	);
	const baseWarnings = [...new Set(args.warnings.map(cleanWarning).filter((warning) => warning.length > 0))];
	const header =
		`# Web search: ${compactLine(args.query, 200) || "(empty query)"}\n\n` +
		`Scope: ${args.scope} | Sources: ${args.providers.length > 0 ? args.providers.join(", ") : "none"}`;

	const render = (shownCount: number, excerptCap: number, shownWarnings: readonly string[]): string => {
		const shown = results.slice(0, shownCount);
		const shownSources = shown.flatMap((result) =>
			result.url ? [{ title: result.title ?? result.url, url: result.url }] : [],
		);
		const blocks: string[] = [header];
		if (shown.length === 0) blocks.push("No results returned.");
		else {
			const lines = shown.map((result, index) => {
				const title = result.title ?? result.url ?? "(untitled)";
				const head = result.url ? linkText(title, result.url) : title;
				const meta = [`source: ${result.source}`];
				if (result.published) meta.push(`published: ${result.published}`);
				const excerpt = sliceText(result.excerpt, excerptCap).trim();
				const body = excerpt.length > 0 ? `\n   > ${indentLines(excerpt, "   > ").trimStart()}` : "";
				return `${index + 1}. ${head}\n   - ${meta.join(" | ")}${body}`;
			});
			blocks.push(`## Results\n\n${lines.join("\n\n")}`);
			if (shownSources.length > 0) {
				blocks.push(
					`## Sources\n\n${shownSources
						.map((source, index) => `${index + 1}. ${linkText(source.title, source.url)}`)
						.join("\n")}`,
				);
			}
		}
		return blocks.join("\n\n") + warningSection(shownWarnings);
	};

	let shownCount = results.length;
	let excerptCap = SEARCH_EXCERPT_CHARS;
	let warnings = baseWarnings;
	while (true) {
		const extras: string[] = [];
		if (shownCount < results.length) {
			extras.push(
				`Answer text shows ${shownCount} of ${results.length} results to fit the ${OUTPUT_BUDGET_CHARS}-character budget; \`results\` keeps all.`,
			);
		}
		const shortened = results.slice(0, shownCount).some((result) => result.excerpt.length > excerptCap);
		if (shortened) extras.push("Some excerpts in the answer text were shortened to fit the output budget.");
		warnings = [...baseWarnings, ...extras];
		const text = render(shownCount, excerptCap, warnings);
		if (text.length <= OUTPUT_BUDGET_CHARS) return { results, sources, warnings, text };
		if (excerptCap > 40) {
			excerptCap = Math.floor(excerptCap / 2);
			continue;
		}
		if (shownCount > 1) {
			shownCount--;
			continue;
		}
		if (excerptCap > 0) {
			excerptCap = 0;
			continue;
		}
		// Last resort: trim the warning list and hard-slice the final text.
		const shortWarnings = warnings.slice(0, 4).map((warning) => sliceText(warning, 160));
		const shortText = render(shownCount, 0, shortWarnings);
		return {
			results,
			sources,
			warnings: shortWarnings,
			text: shortText.length <= OUTPUT_BUDGET_CHARS ? shortText : sliceText(shortText, OUTPUT_BUDGET_CHARS),
		};
	}
}

/** Format read pages into an answer text within the output budget; structured `results` keep full page text. */
export function formatReadAnswer(
	pages: readonly ReadAnswer["results"][number][],
	rawWarnings: readonly string[],
): FormattedRead {
	const baseWarnings = [...new Set(rawWarnings.map(cleanWarning).filter((warning) => warning.length > 0))];
	if (pages.length === 0) {
		const text = `# URL read\n\nNo readable pages returned.${warningSection(baseWarnings)}`;
		return { warnings: baseWarnings, text };
	}
	const header = "# URL read";
	const render = (shownCount: number, perPageCap: number, shownWarnings: readonly string[]): string => {
		const shown = pages.slice(0, shownCount);
		const blocks: string[] = [header];
		shown.forEach((page, index) => {
			const head =
				page.title && page.title.trim().length > 0 ? linkText(page.title, page.url) : linkText(undefined, page.url);
			const meta = [`source: ${page.source}`, `truncated: ${page.truncated ? "yes" : "no"}`];
			const bodyText = sliceText(page.text, perPageCap).replace(/\s+$/u, "");
			blocks.push(
				`## Page ${index + 1}: ${head}\n\n- URL: ${safeUrl(page.url)}\n- ${meta.join(" | ")}\n\n${bodyText.length > 0 ? bodyText : "(no text)"}`,
			);
		});
		return blocks.join("\n\n") + warningSection(shownWarnings);
	};

	let shownCount = pages.length;
	let perPageCap = 1_600;
	let warnings = baseWarnings;
	const totalChars = pages.reduce((sum, page) => sum + page.text.length, 0);
	while (true) {
		const extras: string[] = [];
		if (shownCount < pages.length) {
			extras.push(
				`Answer text shows ${shownCount} of ${pages.length} pages to fit the ${OUTPUT_BUDGET_CHARS}-character budget; \`results\` keeps all.`,
			);
		}
		const shortened = pages.slice(0, shownCount).some((page) => page.text.length > perPageCap);
		if (shortened || totalChars > perPageCap * shownCount) {
			if (shortened)
				extras.push(
					`Page text in the answer is shortened to fit the output budget; \`results\` keeps each page up to ${MAX_DOCUMENT_CHARS} characters.`,
				);
		}
		warnings = [...baseWarnings, ...extras];
		const text = render(shownCount, perPageCap, warnings);
		if (text.length <= OUTPUT_BUDGET_CHARS) return { warnings, text };
		if (perPageCap > 100) {
			perPageCap = Math.floor(perPageCap / 2);
			continue;
		}
		if (shownCount > 1) {
			shownCount--;
			continue;
		}
		if (perPageCap > 0) {
			perPageCap = 0;
			continue;
		}
		const shortWarnings = warnings.slice(0, 4).map((warning) => sliceText(warning, 160));
		const shortText = render(shownCount, 0, shortWarnings);
		return {
			warnings: shortWarnings,
			text: shortText.length <= OUTPUT_BUDGET_CHARS ? shortText : sliceText(shortText, OUTPUT_BUDGET_CHARS),
		};
	}
}
