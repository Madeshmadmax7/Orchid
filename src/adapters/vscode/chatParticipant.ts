// ============================================================================
// Orchid — Chat Participant (@orchid)
// ============================================================================
// Handles @orchid chat queries with:
//   - Dynamic QueryRouter + CallFrequencyAnalyzer + BM25 + Graph retrieval
//   - Multi-tool-call collection and bounded agentic edit/read/create loop
//   - Workspace path-boundary validation
//   - Honest file-based token reporting
// ============================================================================

import * as vscode from 'vscode';
import * as path from 'path';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { QueryRouter } from '../../core/retrieval/queryRouter';
import { SymbolRetriever } from '../../core/retrieval/symbolRetriever';
import { GraphRetriever } from '../../core/retrieval/graphRetriever';
import { SemanticRetriever } from '../../core/retrieval/semanticRetriever';
import { HybridRetriever } from '../../core/retrieval/hybridRetriever';
import { ContextRanker } from '../../core/retrieval/contextRanker';
import { ContextCompressor } from '../../core/retrieval/contextCompressor';
import { CallFrequencyAnalyzer } from '../../core/retrieval/callFrequencyAnalyzer';
import { PromptBuilder, extractAssistantTurnText } from './promptBuilder';
import { ModelSelector } from './modelSelector';
import { ConfigService } from './configService';
import { ByokClient, ByokChatMessage } from './byokClient';
import { RepositoryAnalyzer } from './repositoryAnalyzer';
import { MetadataStore } from './metadataStore';
import {
  buildProjectManifest,
  serializeManifestCompact,
} from '../../core/knowledge/manifestBuilder';

let lastTokenReport: string | undefined;

export function getLastTokenReport(): string | undefined {
  return lastTokenReport;
}

export class ChatParticipant {
  private outputChannel: vscode.OutputChannel;

  constructor(
    private projectIndex: ProjectIndex,
    private graph: DependencyGraph,
    private configService: ConfigService,
    outputChannel?: vscode.OutputChannel,
    private byokClient?: ByokClient,
    private analyzer?: RepositoryAnalyzer,
    private metadataStore?: MetadataStore
  ) {
    this.outputChannel = outputChannel ?? vscode.window.createOutputChannel('Orchid');
  }

  register(context: vscode.ExtensionContext): void {
    const participant = vscode.chat.createChatParticipant(
      'orchid.participant',
      this.handleRequest.bind(this)
    );
    participant.iconPath = vscode.Uri.joinPath(
      context.extensionUri,
      'resources',
      'icon.svg'
    );
    context.subscriptions.push(participant);
  }

  private resolveSafeWorkspaceUri(requestedPath: string): vscode.Uri {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      throw new Error('No open workspace folder.');
    }

    for (const folder of folders) {
      const wsRoot = path.resolve(folder.uri.fsPath);
      const candidate = path.isAbsolute(requestedPath)
        ? path.resolve(requestedPath)
        : path.resolve(wsRoot, requestedPath);

      const rel = path.relative(wsRoot, candidate);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return vscode.Uri.file(candidate);
      }
    }

    throw new Error(`Access denied: "${requestedPath}" is outside the workspace.`);
  }

  private async handleRequest(
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    response: vscode.ChatResponseStream,
    token: vscode.CancellationToken
  ): Promise<vscode.ChatResult> {
    if (this.projectIndex.totalFiles === 0) {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (folder && this.analyzer) {
        response.progress('First-time project indexing (creating manifest.json)...');
        try {
          await this.analyzer.analyzeProject(folder, token);
        } catch (err) {
          response.markdown(
            `⚠️ Auto-indexing failed: ${err instanceof Error ? err.message : String(err)}. Run \`Orchid: Analyze Project\`.`
          );
          return {};
        }
      }
      if (this.projectIndex.totalFiles === 0) {
        response.markdown(
          '**Orchid found no supported source files to index.** Open a workspace containing TS/JS/Python/Go/Rust/Java files.'
        );
        return {};
      }
    }

    const config = this.configService.getConfig();
    response.progress('Searching project architecture...');

    // Build dynamic retrieval pipeline from live config & project index
    const callFilter = new CallFrequencyAnalyzer(
      this.projectIndex,
      config.analysis.callFrequencyThreshold,
      config.analysis.ignoredCalls,
      config.analysis.maxEffectsPerSymbol
    );
    const queryRouter = new QueryRouter(
      this.projectIndex,
      config.retrieval.customSynonyms,
      config.retrieval.enableDynamicCooccurrence
    );
    const symbolRetriever = new SymbolRetriever(this.projectIndex);
    const graphRetriever = new GraphRetriever(
      this.graph,
      this.projectIndex,
      config.retrieval.traceMaxDepth
    );
    const semanticRetriever = new SemanticRetriever(this.projectIndex);
    const hybridRetriever = new HybridRetriever(
      symbolRetriever,
      graphRetriever,
      semanticRetriever,
      this.projectIndex
    );
    const contextRanker = new ContextRanker(this.projectIndex);
    const compressor = new ContextCompressor(
      callFilter,
      config.analysis.maxEffectsPerSymbol
    );
    const promptBuilder = new PromptBuilder(compressor);

    const parsedQuery = queryRouter.parseQuery(request.prompt);
    parsedQuery.maxResults = config.retrieval.maxResults;

    const allContexts = hybridRetriever.retrieve(parsedQuery);
    const rankedContexts = contextRanker.rank(allContexts, parsedQuery);

    const usedFiles = new Set(rankedContexts.map((c) => c.filePath));
    if (usedFiles.size > 0) {
      response.markdown(`*Retrieved context from ${usedFiles.size} file(s):*\n`);
      for (const file of usedFiles) {
        response.markdown(`- \`${file}\`\n`);
      }
      response.markdown('---\n\n');
    }

    const useExplicitByok =
      config.ai.provider === 'openai-compatible' ||
      config.ai.provider === 'anthropic' ||
      config.ai.provider === 'gemini';

    // Select VS Code LM model unless explicit BYOK is requested
    const modelResult = useExplicitByok
      ? null
      : await ModelSelector.selectForTask(
          parsedQuery.intent,
          request.prompt,
          this.outputChannel,
          config.ai
        );

    const canFallbackByok =
      !modelResult &&
      config.ai.provider !== 'vscode-lm' &&
      this.byokClient &&
      (await this.byokClient.isConfigured(config.ai));

    if (useExplicitByok || canFallbackByok) {
      if (!this.byokClient) {
        response.markdown('⚠️ BYOK client not initialized.');
        return {};
      }
      const byokBudget = config.ai.maxContextTokens;
      const { compressionResult } = promptBuilder.buildPrompt(
        request,
        context,
        rankedContexts,
        parsedQuery.intent,
        byokBudget
      );
      this.recordTokenReport(
        request.prompt,
        parsedQuery.intent,
        `BYOK (${config.ai.provider}/${config.ai.byokModel})`,
        'byok',
        usedFiles,
        compressionResult,
        byokBudget,
        config.ai.autoShowDebugOutput
      );

      response.progress(`Using BYOK (${config.ai.byokModel})...`);
      try {
        const byokMsgs: ByokChatMessage[] = [
          {
            role: 'system',
            content:
              'You are Orchid, an expert software engineer grounded in the provided AST project context. Answer accurately and provide complete code blocks when modifications are requested.',
          },
        ];
        for (const msg of context.history) {
          if (msg instanceof vscode.ChatRequestTurn) {
            byokMsgs.push({ role: 'user', content: msg.prompt });
          } else if (msg instanceof vscode.ChatResponseTurn) {
            const txt = extractAssistantTurnText(msg);
            if (txt) byokMsgs.push({ role: 'assistant', content: txt });
          }
        }
        byokMsgs.push({
          role: 'user',
          content: `=== PROJECT CONTEXT ===\n${compressionResult.text}\n=======================\n\nQuestion:\n${request.prompt}`,
        });

        const { text } = await this.byokClient.sendChat(byokMsgs, config.ai, token);
        response.markdown(text);
      } catch (err) {
        response.markdown(
          `\n\n*BYOK error: ${err instanceof Error ? err.message : String(err)}*`
        );
      }
      return { metadata: { retrievedContexts: rankedContexts.length } };
    }

    const effectiveBudget = modelResult?.effectiveContextBudget ?? config.ai.maxContextTokens;
    const { messages, compressionResult } = promptBuilder.buildPrompt(
      request,
      context,
      rankedContexts,
      parsedQuery.intent,
      effectiveBudget
    );

    this.recordTokenReport(
      request.prompt,
      parsedQuery.intent,
      modelResult?.label ?? 'None',
      modelResult?.tier ?? 'n/a',
      usedFiles,
      compressionResult,
      effectiveBudget,
      config.ai.autoShowDebugOutput
    );

    if (!modelResult) {
      response.markdown(
        '⚠️ No VS Code language model is available and no BYOK key is configured. Enable Copilot or run `Orchid: Set BYOK API Key`.'
      );
      return {};
    }

    const selectedModel = modelResult.model;
    response.progress(`Using ${modelResult.label} (${modelResult.tier} tier)...`);

    const tools = this.buildToolDefinitions();
    let orchidAnswered = false;
    let orchidResponseText = '';

    try {
      const maxIterations = Math.max(1, config.ai.maxEditIterations);
      let iteration = 0;

      while (iteration < maxIterations && !token.isCancellationRequested) {
        iteration++;
        const chatResponse = await selectedModel.sendRequest(
          messages,
          { tools },
          token
        );

        const toolCalls: vscode.LanguageModelToolCallPart[] = [];
        let textBuffer = '';

        for await (const fragment of chatResponse.stream) {
          if (fragment instanceof vscode.LanguageModelToolCallPart) {
            toolCalls.push(fragment);
          } else if (fragment instanceof vscode.LanguageModelTextPart) {
            textBuffer += fragment.value;
          } else if (typeof fragment === 'string') {
            textBuffer += fragment;
          }
        }

        if (toolCalls.length === 0) {
          if (textBuffer.trim()) {
            response.markdown(textBuffer);
            orchidResponseText += textBuffer;
          }
          break;
        }

        // Append assistant turn containing optional text + ALL tool calls
        const assistantParts: Array<
          vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart
        > = [];
        if (textBuffer.trim()) {
          assistantParts.push(new vscode.LanguageModelTextPart(textBuffer));
        }
        assistantParts.push(...toolCalls);
        messages.push(vscode.LanguageModelChatMessage.Assistant(assistantParts));

        // Execute every tool call and return a corresponding result part for each
        const resultParts: vscode.LanguageModelToolResultPart[] = [];
        for (const call of toolCalls) {
          const toolOutput = await this.executeToolCall(call, response);
          resultParts.push(
            new vscode.LanguageModelToolResultPart(call.callId, [
              new vscode.LanguageModelTextPart(toolOutput),
            ])
          );
        }
        messages.push(vscode.LanguageModelChatMessage.User(resultParts));
      }

      if (iteration >= maxIterations) {
        response.markdown(
          `\n\n⚠️ *Stopped after reaching maximum tool iteration limit (${maxIterations}).*`
        );
      }

      orchidAnswered = true;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(`[Orchid] LM error: ${errorMsg}`);
      orchidAnswered = false;
    }

    if (orchidAnswered && orchidResponseText) {
      const cantAnswerPatterns = [
        /i don'?t have enough context/i,
        /insufficient context/i,
        /no relevant (project )?context found/i,
        /beyond (the |my )?(available |provided )?context/i,
      ];
      if (cantAnswerPatterns.some((p) => p.test(orchidResponseText))) {
        this.outputChannel.appendLine(
          '[Orchid] Response indicated insufficient context; falling back to direct model.'
        );
        orchidAnswered = false;
      }
    }

    if (!orchidAnswered) {
      try {
        response.progress('Answering with model fallback...');
        const fallbackMessages: vscode.LanguageModelChatMessage[] = [];
        for (const msg of context.history) {
          if (msg instanceof vscode.ChatRequestTurn) {
            fallbackMessages.push(vscode.LanguageModelChatMessage.User(msg.prompt));
          } else if (msg instanceof vscode.ChatResponseTurn) {
            const text = extractAssistantTurnText(msg);
            if (text) {
              fallbackMessages.push(vscode.LanguageModelChatMessage.Assistant(text));
            }
          }
        }
        fallbackMessages.push(vscode.LanguageModelChatMessage.User(request.prompt));

        const fallbackResponse = await selectedModel.sendRequest(
          fallbackMessages,
          {},
          token
        );

        response.markdown(
          "\n\n---\nℹ️ *Orchid context was insufficient for this query. Direct model response:*\n\n"
        );
        for await (const fragment of fallbackResponse.stream) {
          if (fragment instanceof vscode.LanguageModelTextPart) {
            response.markdown(fragment.value);
          } else if (typeof fragment === 'string') {
            response.markdown(fragment);
          }
        }
      } catch (fallbackErr) {
        const errorMsg =
          fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        response.markdown(`\n\n*Error: Could not get a response. ${errorMsg}*`);
      }
    }

    return { metadata: { retrievedContexts: rankedContexts.length } };
  }

  private recordTokenReport(
    prompt: string,
    intent: string,
    modelLabel: string,
    tier: string,
    usedFiles: Set<string>,
    compressionResult: ReturnType<PromptBuilder['buildPrompt']>['compressionResult'],
    budget: number,
    autoShow: boolean
  ): void {
    let retrievedFilesChars = 0;
    for (const filePath of usedFiles) {
      const meta = this.projectIndex.getFile(filePath);
      if (meta) {
        retrievedFilesChars += meta.charCount ?? meta.loc * 35;
      }
    }
    const rawFilesTokens = Math.ceil(retrievedFilesChars / 4);
    const finalTokens = compressionResult.tokenCount;
    const reductionPct =
      rawFilesTokens > 0
        ? (((rawFilesTokens - finalTokens) / rawFilesTokens) * 100).toFixed(1)
        : '0.0';

    const report =
      `ORCHID CONTEXT REPORT\n\n` +
      `Query: "${prompt}"\n` +
      `Intent: ${intent}\n` +
      `Model: ${modelLabel} (${tier})\n` +
      `Raw Retrieved Files (if sent whole): ${retrievedFilesChars} chars (~${rawFilesTokens} tokens)\n` +
      `Orchid Candidate Pre-Compression: ~${compressionResult.candidateTokenCount} tokens\n` +
      `Orchid Emitted Context: ${compressionResult.text.length} chars (~${finalTokens} tokens)\n` +
      `Context Reduction vs Full Retrieved Files: ${reductionPct}%\n` +
      `Files: ${compressionResult.filesConsidered} | Symbols Retrieved: ${compressionResult.symbolsRetrieved} | Included: ${compressionResult.symbolsIncluded}\n` +
      `Levels: L1=${compressionResult.contextLevels.L1}, L2=${compressionResult.contextLevels.L2}, L3=${compressionResult.contextLevels.L3}\n` +
      `Budget: ${budget} tokens`;

    lastTokenReport = report;
    this.outputChannel.appendLine(`\n${report}\n`);
    if (autoShow) {
      this.outputChannel.show(true);
    }
  }

  private async executeToolCall(
    call: vscode.LanguageModelToolCallPart,
    response: vscode.ChatResponseStream
  ): Promise<string> {
    const args = (call.input ?? {}) as Record<string, unknown>;

    if (call.name === 'orchid_get_manifest') {
      response.progress('Reading compact project manifest...');
      const wsName = vscode.workspace.workspaceFolders?.[0]?.name ?? 'workspace';
      const manifest = buildProjectManifest(wsName, this.projectIndex, this.graph);
      const manifestPath = this.metadataStore?.getManifestPath();
      return (
        (manifestPath ? `// Manifest path: ${manifestPath}\n` : '') +
        serializeManifestCompact(manifest)
      );
    }

    if (call.name === 'orchid_read_source') {
      response.progress(`Reading ${String(args.filePath ?? 'file')}...`);
      try {
        const filePath = String(args.filePath ?? '');
        const uri = this.resolveSafeWorkspaceUri(filePath);
        const doc = await vscode.workspace.openTextDocument(uri);
        if (typeof args.startLine === 'number' && typeof args.endLine === 'number') {
          const start = Math.max(0, args.startLine - 1);
          const end = Math.min(doc.lineCount - 1, args.endLine - 1);
          const lines: string[] = [];
          for (let i = start; i <= end; i++) {
            lines.push(doc.lineAt(i).text);
          }
          return lines.join('\n');
        }
        return doc.getText();
      } catch (e) {
        return `Failed to read source: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    if (call.name === 'orchid_create_file') {
      const filePath = String(args.filePath ?? '');
      const content = String(args.content ?? '');
      response.progress(`Creating ${filePath}...`);
      try {
        const uri = this.resolveSafeWorkspaceUri(filePath);
        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.createFile(uri, { ignoreIfExists: false, overwrite: false });
        workspaceEdit.insert(uri, new vscode.Position(0, 0), content);
        const success = await vscode.workspace.applyEdit(workspaceEdit);
        if (success) {
          await vscode.window.showTextDocument(uri);
          response.markdown(`\n\n✅ *Created \`${filePath}\`.*\n`);
          return `File created successfully: ${filePath}`;
        }
        return `Failed to create file: ${filePath}`;
      } catch (e) {
        return `Error creating file: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    if (call.name === 'orchid_edit') {
      response.progress('Applying workspace edits...');
      const modifications = Array.isArray(args.modifications)
        ? (args.modifications as Array<{
            filePath?: string;
            edits?: Array<{ originalText?: string; replacementText?: string }>;
          }>)
        : [];

      if (modifications.length === 0) {
        return 'No modifications provided.';
      }

      const workspaceEdit = new vscode.WorkspaceEdit();
      let errors = '';
      const editedPaths: string[] = [];

      for (const mod of modifications) {
        if (!mod.filePath || !Array.isArray(mod.edits)) continue;

        let uri: vscode.Uri;
        let doc: vscode.TextDocument;
        try {
          uri = this.resolveSafeWorkspaceUri(mod.filePath);
          doc = await vscode.workspace.openTextDocument(uri);
        } catch (e) {
          errors += `Cannot open ${mod.filePath}: ${e instanceof Error ? e.message : String(e)}\n`;
          continue;
        }

        const docText = doc.getText();
        for (const edit of mod.edits) {
          if (
            typeof edit.originalText !== 'string' ||
            typeof edit.replacementText !== 'string'
          ) {
            continue;
          }

          const idx = docText.indexOf(edit.originalText);
          if (idx === -1) {
            errors += `Could not find originalText in ${mod.filePath}.\n`;
          } else if (docText.lastIndexOf(edit.originalText) !== idx) {
            errors += `Ambiguous match for originalText in ${mod.filePath}; provide more surrounding lines.\n`;
          } else {
            const range = new vscode.Range(
              doc.positionAt(idx),
              doc.positionAt(idx + edit.originalText.length)
            );
            workspaceEdit.replace(uri, range, edit.replacementText);
            if (!editedPaths.includes(mod.filePath)) {
              editedPaths.push(mod.filePath);
            }
          }
        }
      }

      if (errors) {
        return `Edit validation errors:\n${errors}Read the file with orchid_read_source and retry.`;
      }

      const success = await vscode.workspace.applyEdit(workspaceEdit);
      if (success) {
        response.markdown(
          `\n\n✅ *Applied edits to ${editedPaths.map((p) => `\`${p}\``).join(', ')}. Review changes in editor.*\n`
        );
        return `Successfully applied edits to: ${editedPaths.join(', ')}`;
      }
      return 'Failed to apply workspace edit internally.';
    }

    return `Unknown tool: ${call.name}`;
  }

  private buildToolDefinitions(): vscode.LanguageModelChatTool[] {
    return [
      {
        name: 'orchid_get_manifest',
        description:
          'Fetch the compact persistent JSON manifest (all indexed file paths, component types, exports, active/unused local imports, and dependency edges). Call this first for repo-wide or refactoring tasks instead of reading dozens of files.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'orchid_read_source',
        description:
          'Read source code of a workspace file before editing. Optionally pass startLine and endLine (1-indexed).',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: { type: 'string', description: 'Workspace-relative or absolute path' },
            startLine: { type: 'number', description: 'Optional start line (1-indexed)' },
            endLine: { type: 'number', description: 'Optional end line (inclusive)' },
          },
          required: ['filePath'],
        },
      },
      {
        name: 'orchid_edit',
        description:
          'Edit existing workspace files. Call orchid_read_source first so originalText matches exactly.',
        inputSchema: {
          type: 'object',
          properties: {
            modifications: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  filePath: { type: 'string' },
                  edits: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        originalText: { type: 'string' },
                        replacementText: { type: 'string' },
                      },
                      required: ['originalText', 'replacementText'],
                    },
                  },
                },
                required: ['filePath', 'edits'],
              },
            },
          },
          required: ['modifications'],
        },
      },
      {
        name: 'orchid_create_file',
        description: 'Create a new file inside the workspace with complete implementation.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: { type: 'string' },
            content: { type: 'string' },
          },
          required: ['filePath', 'content'],
        },
      },
    ];
  }
}
