import * as vscode from 'vscode';
import { getDocumentLines, isJsonlDocument, parseJsonlEntries } from './formatter';

const DEBOUNCE_MS = 200;

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * Validates JSONL/NDJSON documents and publishes syntax errors to a
 * DiagnosticCollection.
 *
 * - Validates immediately when a document is opened.
 * - Re-validates ~200 ms after the last change (debounced per document).
 * - Clears diagnostics when a document is closed.
 *
 * Each record is parsed independently by `parseJsonlEntries`, so one broken
 * line never prevents diagnostics for the rest of the file.
 */
export class JsonlDiagnostics implements vscode.Disposable {
	private readonly collection: vscode.DiagnosticCollection;
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly disposables: vscode.Disposable[] = [];
	private disposed = false;

	constructor() {
		this.collection = vscode.languages.createDiagnosticCollection('jsonl-formatter');
		this.disposables.push(
			this.collection,
			vscode.workspace.onDidOpenTextDocument(document => {
				if (isJsonlDocument(document)) {
					this.validate(document);
				}
			}),
			vscode.workspace.onDidChangeTextDocument(event => {
				if (isJsonlDocument(event.document)) {
					this.scheduleValidation(event.document);
				}
			}),
			vscode.workspace.onDidCloseTextDocument(document => {
				if (isJsonlDocument(document) || this.timers.has(document.uri.toString())) {
					this.clear(document.uri);
				}
			}),
		);
	}

	/** Validates every JSONL/NDJSON document that is already open. */
	public validateOpenDocuments(): void {
		for (const document of vscode.workspace.textDocuments) {
			if (isJsonlDocument(document)) {
				this.validate(document);
			}
		}
	}

	/** Parses each record independently and updates diagnostics for `document`. */
	public validate(document: vscode.TextDocument): void {
		if (this.disposed || document.isClosed || !isJsonlDocument(document)) {
			return;
		}

		const lines = getDocumentLines(document);
		const entries = parseJsonlEntries(lines);
		const diagnostics: vscode.Diagnostic[] = [];
		const lastLine = Math.max(0, lines.length - 1);

		for (const entry of entries) {
			if (entry.kind !== 'invalid' || !entry.error) {
				continue;
			}

			const error = entry.error;
			const startLine = clamp(error.line, 0, lastLine);
			const endLine = clamp(error.endLine, startLine, lastLine);
			const startColumn = clamp(error.column, 0, (lines[startLine] ?? '').length);
			let endColumn = clamp(error.endColumn, 0, (lines[endLine] ?? '').length);
			if (endLine === startLine && endColumn < startColumn) {
				endColumn = startColumn;
			}

			const range = new vscode.Range(startLine, startColumn, endLine, endColumn);
			const diagnostic = new vscode.Diagnostic(range, error.message, vscode.DiagnosticSeverity.Error);
			diagnostic.source = 'jsonl-formatter';
			diagnostic.code = 'json-syntax';
			diagnostics.push(diagnostic);
		}

		this.collection.set(document.uri, diagnostics);
	}

	/** Schedules validation for `document`, debounced by ~200 ms. */
	public scheduleValidation(document: vscode.TextDocument): void {
		if (this.disposed) {
			return;
		}

		const key = document.uri.toString();
		const existing = this.timers.get(key);
		if (existing !== undefined) {
			clearTimeout(existing);
		}

		const timer = setTimeout(() => {
			this.timers.delete(key);
			if (!this.disposed && !document.isClosed) {
				this.validate(document);
			}
		}, DEBOUNCE_MS);

		this.timers.set(key, timer);
	}

	/** Cancels pending validation and clears diagnostics for `uri`. */
	public clear(uri: vscode.Uri): void {
		const key = uri.toString();
		const timer = this.timers.get(key);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.timers.delete(key);
		}
		this.collection.delete(uri);
	}

	public dispose(): void {
		this.disposed = true;
		for (const timer of this.timers.values()) {
			clearTimeout(timer);
		}
		this.timers.clear();
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
		this.disposables.length = 0;
	}
}
