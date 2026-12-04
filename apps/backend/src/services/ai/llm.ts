/**
 * Shared LLM provider for the AI orchestration layer (Vercel AI SDK).
 *
 * Uses the OpenAI-compatible Chat Completions API so the same code works with
 * OpenAI, NVIDIA NIM, or any custom OpenAI-compatible endpoint configured via
 * LLM_API_KEY / LLM_BASE_URL / LLM_MODEL.
 */

import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import { config } from '../../config';
import { ServiceUnavailableError } from '../../utils/errors';

/** True when an LLM API key is configured; services fall back to heuristics otherwise. */
export function isLlmConfigured(): boolean {
  return Boolean(config.LLM_API_KEY);
}

let cachedModel: LanguageModel | undefined;

/** Returns the configured chat model, or throws if no API key is set. */
export function getChatModel(): LanguageModel {
  if (!config.LLM_API_KEY) {
    throw new ServiceUnavailableError('LLM_API_KEY is not configured. Set it in .env to enable AI features.');
  }

  if (!cachedModel) {
    const provider = createOpenAI({
      apiKey: config.LLM_API_KEY,
      ...(config.LLM_BASE_URL ? { baseURL: config.LLM_BASE_URL } : {}),
    });
    cachedModel = provider.chat(config.LLM_MODEL);
  }

  return cachedModel;
}
