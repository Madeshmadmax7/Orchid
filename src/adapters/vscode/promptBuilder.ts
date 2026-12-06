// ============================================================================
// Orchid — Prompt Builder
// ============================================================================
// Builds LanguageModelChatMessage[] safely, properly extracting string values
// from VS Code ChatResponseMarkdownPart history items and adapting context
// budget dynamically to the selected model's capacity.
// ============================================================================

import * as vscode from 'vscode';
import { RetrievedContext, QueryIntent, CompressionResult } from '../../core/types';
import { ContextCompressor } from '../../core/retrieval/contextCompressor';

export function extractAssistantTurnText(turn: vscode.ChatResponseTurn): string {
  const chunks: string[] = [];
  for (const part of turn.response) {
    if (part instanceof vscode.ChatResponseMarkdownPart) {
      chunks.push(part.value.value);
    } else if (part instanceof vscode.ChatResponseAnchorPart) {
      const title = part.title ?? (part.value instanceof vscode.Uri ? part.value.fsPath : '');
      if (title) chunks.push(title);
    }
  }
  return chunks.join('');
}

export class PromptBuilder {
  constructor(private compressor: ContextCompressor) {}

  buildPrompt(
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    retrievedContexts: RetrievedContext[],
    intent?: QueryIntent,
    maxContextTokens: number = 6000
  ): {
    messages: vscode.LanguageModelChatMessage[];
    compressionResult: CompressionResult;
  } {
    const messages: vscode.LanguageModelChatMessage[] = [];

    const systemInstruction =
      'You are Orchid, an expert software engineering assistant grounded in deterministic structural analysis of the user\'s codebase.\n' +
      'Use the provided RELEVANT PROJECT CONTEXT to answer requests accurately.\n' +
      '\n' +
      '=== EXPLANATION RULES ===\n' +
      'When explaining or analysing architecture, provide a thorough, structured breakdown: purpose, internal flow, participating components, dependencies, and edge cases.\n' +
      '\n' +
      '=== CODE GENERATION / MODIFICATION RULES ===\n' +
      'RULE 1 — READ FIRST: Before editing any existing file, call `orchid_read_source` to obtain exact current content.\n' +
      'RULE 2 — USE TOOLS: Use `orchid_edit` for changes to existing files and `orchid_create_file` for new files. Do not emit code fences as a substitute for editing.\n' +
      'RULE 3 — COMPLETE CODE ONLY: Write complete, production-ready code with zero placeholder comments or stubs.\n' +
      'RULE 4 — EXACT MATCH: Provide exact `originalText` obtained from `orchid_read_source`.\n' +
      'RULE 5 — CONFIRM AFTER: After all tool edits succeed, summarize what was changed and why.\n' +
      '\n' +
      '=== GENERAL RULES ===\n' +
      'Never invent files, symbols, or APIs not verified in context or via `orchid_read_source`.\n' +
      'If context is insufficient, clearly note what is missing and suggest running `Orchid: Analyze Project`.';

    let historyChars = 0;
    for (const msg of context.history) {
      if (msg instanceof vscode.ChatRequestTurn) {
        messages.push(vscode.LanguageModelChatMessage.User(msg.prompt));
        historyChars += msg.prompt.length;
      } else if (msg instanceof vscode.ChatResponseTurn) {
        const text = extractAssistantTurnText(msg);
        if (text) {
          messages.push(vscode.LanguageModelChatMessage.Assistant(text));
          historyChars += text.length;
        }
      }
    }

    const overheadTokens = Math.ceil(
      (systemInstruction.length + request.prompt.length + historyChars) / 4
    );
    const dynamicBudget = Math.max(1000, maxContextTokens - Math.min(overheadTokens, Math.floor(maxContextTokens * 0.4)));

    const compressionResult = this.compressor.compress(
      retrievedContexts,
      dynamicBudget,
      intent
    );

    const finalPrompt =
      `${systemInstruction}\n\n=== PROJECT CONTEXT ===\n` +
      `${compressionResult.text}\n=======================\n\n` +
      `User Question:\n${request.prompt}`;

    messages.push(vscode.LanguageModelChatMessage.User(finalPrompt));
    return { messages, compressionResult };
  }
}
