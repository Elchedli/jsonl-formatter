import * as vscode from 'vscode';
import {
	getDocumentLines,
	isJsonlDocument,
	jsonlDocumentSelector,
	JsonlFormattingProvider,
	parseJsonlEntries,
} from './formatter';
import type { JsonlMode } from './formatter';
import { JsonlDiagnostics } from './diagnostics';

async function formatActiveEditor(provider: JsonlFormattingProvider, mode: JsonlMode): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		void vscode.window.showWarningMessage('JSONL Formatter: open a .jsonl or .ndjson file to format.');
		return;
	}

	const document = editor.document;
	if (!isJsonlDocument(document)) {
		void vscode.window.showWarningMessage('JSONL Formatter: the active file is not a JSONL/NDJSON file.');
		return;
	}

	const entries = parseJsonlEntries(getDocumentLines(document));
	const validCount = entries.filter(entry => entry.kind === 'valid').length;
	const invalidCount = entries.filter(entry => entry.kind === 'invalid').length;

	if (validCount === 0 && invalidCount === 0) {
		vscode.window.setStatusBarMessage('JSONL Formatter: nothing to format.', 2000);
		return;
	}

	const edits = provider.createDocumentEdits(document, mode);
	if (edits.length > 0) {
		const applied = await editor.edit(editBuilder => {
			for (const edit of edits) {
				editBuilder.replace(edit.range, edit.newText);
			}
		});
		if (!applied) {
			void vscode.window.showErrorMessage('JSONL Formatter: could not apply formatting edits.');
			return;
		}
	}

	if (invalidCount > 0) {
		const noun = invalidCount === 1 ? 'record' : 'records';
		void vscode.window.showWarningMessage(
			`JSONL Formatter: left ${invalidCount} invalid ${noun} unchanged. See the Problems panel for details.`,
		);
	} else {
		const label = mode === 'pretty' ? 'pretty-printed' : 'compacted';
		vscode.window.setStatusBarMessage(`JSONL Formatter: ${label} ${validCount} record${validCount === 1 ? '' : 's'}.`, 2500);
	}
}

export function activate(context: vscode.ExtensionContext): void {
	const formattingProvider = new JsonlFormattingProvider();
	const diagnostics = new JsonlDiagnostics();

	context.subscriptions.push(
		diagnostics,
		vscode.languages.registerDocumentFormattingEditProvider(jsonlDocumentSelector, formattingProvider),
		vscode.languages.registerDocumentRangeFormattingEditProvider(jsonlDocumentSelector, formattingProvider),
		vscode.commands.registerCommand('jsonl-formatter.prettyPrint', () => formatActiveEditor(formattingProvider, 'pretty')),
		vscode.commands.registerCommand('jsonl-formatter.compact', () => formatActiveEditor(formattingProvider, 'compact')),
	);

	// Documents opened before activation (e.g. restored editors) get validated too.
	diagnostics.validateOpenDocuments();
}

export function deactivate(): void {
	// Everything is disposed through context.subscriptions.
}
