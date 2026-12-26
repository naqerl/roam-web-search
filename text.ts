// Small text helpers shared by extraction and formatting.

/** Slice `text` to at most `max` UTF-16 code units without splitting a surrogate pair. */
export function sliceText(text: string, max: number): string {
	if (max <= 0) return "";
	if (text.length <= max) return text;
	let end = max;
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff) end--;
	return text.slice(0, end);
}

/** Collapse whitespace and clamp for one-line metadata fields. */
export function compactLine(text: string, max: number): string {
	const flat = text
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/gu, " ")
		.trim();
	return sliceText(flat, max);
}
