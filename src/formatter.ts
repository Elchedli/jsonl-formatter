import * as vscode from 'vscode';

/** Supported formatting modes. */
export type JsonlMode = 'pretty' | 'compact';

/** Options that control how JSONL lines are re-serialized. */
export interface JsonlFormatOptions {
	/** Formatting mode. */
	mode: JsonlMode;
	/** Number of spaces per indentation level (pretty mode only). */
	tabSize: number;
	/** Line separator used in the formatted output. */
	eol: string;
}

/** Options for formatting a whole document's text. */
export interface JsonlTextFormatOptions {
	mode: JsonlMode;
	tabSize: number;
	/** Line separator; auto-detected from the text when omitted. */
	eol?: string;
}

/** A JSON syntax error mapped to a zero-based range in the document. */
export interface JsonlParseError {
	message: string;
	line: number;
	column: number;
	endLine: number;
	endColumn: number;
}

/** A single logical entry (record, blank line, or invalid block) in a JSONL file. */
export interface JsonlEntry {
	kind: 'blank' | 'valid' | 'invalid';
	/** Zero-based first line of the entry. */
	startLine: number;
	/** Zero-based last line of the entry (inclusive). */
	endLine: number;
	/** Parsed value for `valid` entries. */
	value?: unknown;
	/** Mapped syntax error for `invalid` entries. */
	error?: JsonlParseError;
}

/** Language IDs used for JSON Lines / NDJSON documents. */
export const JSONL_LANGUAGE_IDS = ['jsonl', 'ndjson'];

/** File extensions treated as JSON Lines / NDJSON. */
export const JSONL_FILE_EXTENSIONS = ['.jsonl', '.ndjson'];

const BOM = '\uFEFF';
const MIN_TAB_SIZE = 1;
const MAX_TAB_SIZE = 16;

type ParseResult =
	| { ok: true; value: unknown }
	| { ok: false; error: unknown };

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function clampTabSize(tabSize: number): number {
	if (typeof tabSize !== 'number' || !Number.isFinite(tabSize)) {
		return 2;
	}
	return clamp(Math.trunc(tabSize), MIN_TAB_SIZE, MAX_TAB_SIZE);
}

function tryParse(source: string): ParseResult {
	try {
		return { ok: true, value: JSON.parse(source) };
	} catch (error) {
		return { ok: false, error };
	}
}

function stripBom(line: string): string {
	return line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
}

/**
 * Tracks bracket nesting depth across a line while ignoring brackets that
 * appear inside JSON strings. String state deliberately resets on each line
 * because JSON strings cannot contain unescaped newlines.
 */
function scanBracketDepth(line: string, initialDepth: number): number {
	let depth = initialDepth;
	let inString = false;

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inString) {
			if (ch === '\\') {
				i++;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
		} else if (ch === '{' || ch === '[') {
			depth++;
		} else if (ch === '}' || ch === ']') {
			depth--;
		}
	}

	return depth;
}

/** Removes V8's positional suffix so the Problems panel shows a clean message. */
function cleanErrorMessage(message: string): string {
	const cleaned = message
		.replace(/\s+in JSON at position \d+(?:\s*\(line \d+ column \d+\))?/g, '')
		.replace(/\s+at position \d+(?:\s*\(line \d+ column \d+\))?/g, '')
		.replace(/^JSON\.parse:\s*/i, '')
		.trim();
	return cleaned.length > 0 ? cleaned : (message.trim() || 'Invalid JSON');
}

function offsetToLineColumn(source: string, offset: number): { line: number; column: number } {
	const clamped = clamp(offset, 0, source.length);
	let line = 0;
	let lineStart = 0;
	for (let i = 0; i < clamped; i++) {
		if (source.charCodeAt(i) === 10) {
			line++;
			lineStart = i + 1;
		}
	}
	return { line, column: clamped - lineStart };
}

/**
 * Converts a JSON.parse failure into a document-mapped error range.
 *
 * @param source The exact string that was passed to JSON.parse.
 * @param startLine Document line where `source` starts (zero-based).
 * @param leadingOffset Column offset on the first source line where `source` begins.
 * @param lines All document lines (used for clamping to real line lengths).
 * @param entryEndLine Last document line belonging to the invalid entry.
 */
function buildParseError(
	error: unknown,
	source: string,
	startLine: number,
	leadingOffset: number,
	lines: string[],
	entryEndLine: number,
): JsonlParseError {
	const rawMessage = error instanceof Error ? error.message : String(error);
	const message = cleanErrorMessage(rawMessage);
	const lastLine = Math.max(0, lines.length - 1);

	let located: { line: number; column: number } | undefined;
	const positionMatch = /at position (\d+)/.exec(rawMessage);
	const lineColumnMatch = /line (\d+) column (\d+)/.exec(rawMessage);

	if (positionMatch) {
		located = offsetToLineColumn(source, Number(positionMatch[1]));
	} else if (lineColumnMatch) {
		located = {
			line: Math.max(0, Number(lineColumnMatch[1]) - 1),
			column: Math.max(0, Number(lineColumnMatch[2]) - 1),
		};
	}

	if (located) {
		const docLine = clamp(startLine + located.line, 0, lastLine);
		const lineText = lines[docLine] ?? '';
		const baseOffset = located.line === 0 ? leadingOffset : 0;
		let column = clamp(located.column + baseOffset, 0, lineText.length);
		let endColumn = lineText.length;

		if (column >= endColumn) {
			// Error at (or past) end of line: highlight the final character.
			column = Math.max(0, endColumn - 1);
			if (endColumn === 0) {
				endColumn = column + 1;
			}
		}

		return { message, line: docLine, column, endLine: docLine, endColumn };
	}

	// No position information: highlight the whole invalid entry.
	const firstLineText = lines[startLine] ?? '';
	const firstNonWhitespace = firstLineText.search(/\S/);
	const startColumn = firstNonWhitespace >= 0 ? firstNonWhitespace : 0;
	const endLine = clamp(entryEndLine, startLine, lastLine);
	const endColumn = endLine === startLine
		? Math.max(firstLineText.length, startColumn + 1)
		: Math.max((lines[endLine] ?? '').length, 1);

	return {
		message,
		line: clamp(startLine, 0, lastLine),
		column: startColumn,
		endLine,
		endColumn: Math.min(endColumn, Math.max((lines[endLine] ?? '').length, 1)),
	};
}

/**
 * Splits a JSONL document into entries.
 *
 * Every non-blank line is first validated on its own so one broken line can
 * never invalidate the rest of the file. Lines that fail individually but open
 * a bracketed object/array are treated as a multi-line block (for example
 * pretty-printed records) and validated as a unit once the brackets balance.
 * If the brackets never balance, only the opening line is reported as invalid
 * and validation continues with the following lines.
 */
export function parseJsonlEntries(lines: string[]): JsonlEntry[] {
	const entries: JsonlEntry[] = [];
	let i = 0;

	while (i < lines.length) {
		const raw = i === 0 ? stripBom(lines[i]) : lines[i];
		const trimmed = raw.trim();

		if (trimmed.length === 0) {
			entries.push({ kind: 'blank', startLine: i, endLine: i });
			i++;
			continue;
		}

		const single = tryParse(trimmed);
		if (single.ok) {
			entries.push({ kind: 'valid', startLine: i, endLine: i, value: single.value });
			i++;
			continue;
		}

		const leadingOffset = Math.max(0, raw.indexOf(trimmed));
		let depth = scanBracketDepth(raw, 0);

		if (depth > 0) {
			let j = i;
			while (depth > 0 && j + 1 < lines.length) {
				j++;
				depth = scanBracketDepth(lines[j], depth);
			}

			if (depth <= 0) {
				const blockLines = lines.slice(i, j + 1);
				const source = blockLines
					.map((line, index) => (index === 0 ? stripBom(line) : line))
					.join('\n');
				const blockResult = tryParse(source);

				if (blockResult.ok) {
					entries.push({ kind: 'valid', startLine: i, endLine: j, value: blockResult.value });
				} else {
					entries.push({
						kind: 'invalid',
						startLine: i,
						endLine: j,
						error: buildParseError(blockResult.error, source, i, 0, lines, j),
					});
				}
				i = j + 1;
				continue;
			}

			// Unterminated block: report only the opening line and keep going.
			entries.push({
				kind: 'invalid',
				startLine: i,
				endLine: i,
				error: buildParseError(single.error, trimmed, i, leadingOffset, lines, i),
			});
			i++;
			continue;
		}

		entries.push({
			kind: 'invalid',
			startLine: i,
			endLine: i,
			error: buildParseError(single.error, trimmed, i, leadingOffset, lines, i),
		});
		i++;
	}

	return entries;
}

/**
 * Formats an array of lines (no trailing newline handling).
 * - `pretty`: each valid record is indented with `tabSize` spaces and separated
 *   from the next record by a blank line.
 * - `compact`: each valid record becomes a single line.
 * Blank lines are skipped; invalid lines/blocks are preserved verbatim.
 */
export function formatJsonlLines(lines: string[], options: JsonlFormatOptions): string {
	const entries = parseJsonlEntries(lines);
	const eol = options.eol;
	const separator = options.mode === 'pretty' ? eol + eol : eol;
	const indent = ' '.repeat(clampTabSize(options.tabSize));
	let output = '';
	let previous: JsonlEntry | undefined;

	for (const entry of entries) {
		if (entry.kind === 'blank') {
			continue;
		}

		let chunk: string;
		if (entry.kind === 'invalid') {
			chunk = lines.slice(entry.startLine, entry.endLine + 1).join(eol);
		} else {
			const serialized = options.mode === 'pretty'
				? JSON.stringify(entry.value, null, indent)
				: JSON.stringify(entry.value);
			if (serialized === undefined) {
				continue;
			}
			chunk = serialized;
		}

		if (previous !== undefined) {
			// Keep consecutive invalid lines together, untouched, with no inserted gap.
			const consecutiveInvalid = entry.kind === 'invalid'
				&& previous.kind === 'invalid'
				&& entry.startLine === previous.endLine + 1;
			output += consecutiveInvalid ? eol : separator;
		}

		output += chunk;
		previous = entry;
	}

	return output;
}

/** Formats the full text of a JSONL/NDJSON document. */
export function formatJsonlText(text: string, options: JsonlTextFormatOptions): string {
	const eol = options.eol ?? (text.includes('\r\n') ? '\r\n' : '\n');
	const hasBom = text.charCodeAt(0) === 0xfeff;
	const body = hasBom ? text.slice(1) : text;

	if (body.trim().length === 0) {
		return hasBom ? BOM : '';
	}

	const endsWithNewline = /\r?\n$/.test(body);
	const lines = body.split(/\r?\n/);
	const formatted = formatJsonlLines(lines, { mode: options.mode, tabSize: options.tabSize, eol });
	const trailing = endsWithNewline && formatted.length > 0 ? eol : '';

	return (hasBom ? BOM : '') + formatted + trailing;
}

/** Returns the text of every line in a VS Code document. */
export function getDocumentLines(document: vscode.TextDocument): string[] {
	const lines: string[] = [];
	for (let i = 0; i < document.lineCount; i++) {
		lines.push(document.lineAt(i).text);
	}
	return lines;
}

/** True when the document is a `.jsonl`/`.ndjson` file or uses a JSONL language ID. */
export function isJsonlDocument(document: vscode.TextDocument): boolean {
	const languageId = document.languageId.toLowerCase();
	if (JSONL_LANGUAGE_IDS.includes(languageId)) {
		return true;
	}
	const path = (document.uri.scheme === 'file' ? document.uri.fsPath : document.fileName).toLowerCase();
	return JSONL_FILE_EXTENSIONS.some(extension => path.endsWith(extension));
}

/** Document selector covering the contributed language and `.jsonl`/`.ndjson` files. */
export const jsonlDocumentSelector: vscode.DocumentSelector = [
	{ language: 'jsonl' },
	{ language: 'ndjson' },
	{ scheme: 'file', pattern: '**/*.jsonl' },
	{ scheme: 'file', pattern: '**/*.ndjson' },
];

interface FormatterSettings {
	mode: JsonlMode;
	tabSize: number;
}

function readFormatterSettings(document: vscode.TextDocument): FormatterSettings {
	const config = vscode.workspace.getConfiguration('jsonlFormatter', document.uri);
	const configuredMode = config.get<string>('mode', 'pretty');
	const mode: JsonlMode = configuredMode === 'compact' ? 'compact' : 'pretty';
	const tabSize = clampTabSize(config.get<number>('tabSize', 2));
	return { mode, tabSize };
}

function documentEol(document: vscode.TextDocument): string {
	return document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
}

/**
 * Provides "Format Document" and "Format Selection" for JSONL/NDJSON files.
 */
export class JsonlFormattingProvider
	implements vscode.DocumentFormattingEditProvider, vscode.DocumentRangeFormattingEditProvider {

	/**
	 * Builds edits for the whole document.
	 * @param modeOverride When set, ignores the `jsonlFormatter.mode` setting.
	 */
	public createDocumentEdits(document: vscode.TextDocument, modeOverride?: JsonlMode): vscode.TextEdit[] {
		if (!isJsonlDocument(document)) {
			return [];
		}

		const settings = readFormatterSettings(document);
		const mode = modeOverride ?? settings.mode;
		const original = document.getText();
		const formatted = formatJsonlText(original, {
			mode,
			tabSize: settings.tabSize,
			eol: documentEol(document),
		});

		if (formatted === original) {
			return [];
		}

		const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(original.length));
		return [vscode.TextEdit.replace(fullRange, formatted)];
	}

	public provideDocumentFormattingEdits(document: vscode.TextDocument): vscode.TextEdit[] {
		return this.createDocumentEdits(document);
	}

	public provideDocumentRangeFormattingEdits(
		document: vscode.TextDocument,
		range: vscode.Range,
	): vscode.TextEdit[] {
		if (!isJsonlDocument(document)) {
			return [];
		}

		const settings = readFormatterSettings(document);
		const lines = getDocumentLines(document);
		if (lines.length === 0) {
			return [];
		}

		// A selection ending at column 0 of a line does not include that line.
		let requestedEndLine = range.end.line;
		if (range.end.character === 0 && range.end.line > range.start.line) {
			requestedEndLine = range.end.line - 1;
		}

		const lastDocumentLine = lines.length - 1;
		const selectionStart = clamp(range.start.line, 0, lastDocumentLine);
		const selectionEnd = clamp(Math.max(requestedEndLine, selectionStart), 0, lastDocumentLine);

		const entries = parseJsonlEntries(lines);
		const intersecting = entries.filter(entry =>
			entry.kind !== 'blank'
			&& entry.startLine <= selectionEnd
			&& entry.endLine >= selectionStart,
		);

		if (intersecting.length === 0) {
			return [];
		}

		// Expand to whole records so partially selected multi-line blocks stay intact.
		const firstLine = intersecting[0].startLine;
		const lastLine = intersecting[intersecting.length - 1].endLine;
		const blockLines = lines.slice(firstLine, lastLine + 1);
		const eol = documentEol(document);

		const formatted = formatJsonlLines(blockLines, {
			mode: settings.mode,
			tabSize: settings.tabSize,
			eol,
		});

		if (formatted === blockLines.join(eol)) {
			return [];
		}

		const editRange = new vscode.Range(
			new vscode.Position(firstLine, 0),
			new vscode.Position(lastLine, lines[lastLine].length),
		);
		return [vscode.TextEdit.replace(editRange, formatted)];
	}
}
