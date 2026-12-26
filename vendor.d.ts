// Minimal type declarations for dependencies that ship no TypeScript types (or ship unusual module declarations).

declare module "@mixmark-io/domino" {
	export function createDocument(html?: string, force?: boolean): Document;
}

declare module "turndown" {
	interface TurndownOptions {
		headingStyle?: "setext" | "atx";
		codeBlockStyle?: "indented" | "fenced";
	}
	export default class TurndownService {
		constructor(options?: TurndownOptions);
		remove(filter: string | string[]): void;
		turndown(input: string): string;
	}
}
