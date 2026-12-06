// ============================================================================
// Orchid — BYOK (Bring Your Own Key) AI Client
// ============================================================================
// Supports OpenAI-compatible (OpenAI, OpenRouter, Groq, Ollama), Anthropic,
// and Google Gemini APIs with keys stored securely in VS Code SecretStorage.
// ============================================================================

import * as vscode from 'vscode';
import { AiProviderMode, OrchidConfig } from '../../core/config/orchidConfig';

const SECRET_KEY_ID = 'orchid.byok.apiKey';

export interface ByokChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export class ByokClient {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async setApiKey(apiKey: string): Promise<void> {
    await this.secrets.store(SECRET_KEY_ID, apiKey.trim());
  }

  async getApiKey(): Promise<string | undefined> {
    const val = await this.secrets.get(SECRET_KEY_ID);
    return val?.trim() || undefined;
  }

  async clearApiKey(): Promise<void> {
    await this.secrets.delete(SECRET_KEY_ID);
  }

  async isConfigured(aiCfg: OrchidConfig['ai']): Promise<boolean> {
    const key = await this.getApiKey();
    if (key) return true;
    // Allow keyless local Ollama / LM Studio endpoints
    return (
      aiCfg.provider === 'openai-compatible' &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(aiCfg.byokBaseUrl)
    );
  }

  async sendChat(
    messages: ByokChatMessage[],
    aiCfg: OrchidConfig['ai'],
    token?: vscode.CancellationToken,
    overrideProvider?: Exclude<AiProviderMode, 'auto' | 'vscode-lm'>
  ): Promise<{ text: string; modelLabel: string }> {
    const provider =
      overrideProvider ??
      (aiCfg.provider === 'anthropic' || aiCfg.provider === 'gemini'
        ? aiCfg.provider
        : 'openai-compatible');

    const apiKey = await this.getApiKey();
    const isLocalEndpoint = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(
      aiCfg.byokBaseUrl
    );
    if (!apiKey && !(provider === 'openai-compatible' && isLocalEndpoint)) {
      throw new Error(
        'No BYOK API key configured. Run "Orchid: Set BYOK API Key" first.'
      );
    }

    const controller = new AbortController();
    const cancelSub = token?.onCancellationRequested(() => controller.abort());

    try {
      if (provider === 'anthropic') {
        const model = aiCfg.byokModel || 'claude-3-5-sonnet-latest';
        const sysMsg = messages.find((m) => m.role === 'system')?.content;
        const chatMsgs = messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role, content: m.content }));

        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey ?? '',
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: 4096,
            ...(sysMsg ? { system: sysMsg } : {}),
            messages: chatMsgs,
          }),
          signal: controller.signal,
        });

        if (!resp.ok) {
          throw new Error(`Anthropic API error (${resp.status}): ${await resp.text()}`);
        }
        const data = (await resp.json()) as {
          content?: Array<{ type?: string; text?: string }>;
        };
        const text = (data.content ?? [])
          .filter((c) => c.type === 'text' && c.text)
          .map((c) => c.text!)
          .join('');
        return { text, modelLabel: `anthropic/${model}` };
      }

      if (provider === 'gemini') {
        const model = aiCfg.byokModel || 'gemini-2.5-flash';
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(apiKey ?? '')}`;

        const contents = messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          }));
        const sysMsg = messages.find((m) => m.role === 'system')?.content;

        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(sysMsg ? { systemInstruction: { parts: [{ text: sysMsg }] } } : {}),
            contents,
          }),
          signal: controller.signal,
        });

        if (!resp.ok) {
          throw new Error(`Gemini API error (${resp.status}): ${await resp.text()}`);
        }
        const data = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text =
          data.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? '')
            .join('') ?? '';
        return { text, modelLabel: `gemini/${model}` };
      }

      // OpenAI-compatible (OpenAI, OpenRouter, Groq, Ollama, vLLM)
      const base = (aiCfg.byokBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const model = aiCfg.byokModel || 'gpt-4o-mini';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      const resp = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        throw new Error(`OpenAI-compatible API error (${resp.status}): ${await resp.text()}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      return { text, modelLabel: `byok/${model}` };
    } finally {
      cancelSub?.dispose();
    }
  }
}
