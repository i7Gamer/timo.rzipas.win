// The configured model: which runtime serves it, and the one chat call the
// gateway and the evaluator both use.
import { createAnswer, type Chat } from './answer.ts';
import { chatWithLlama, loadLlamaConfig, modelRuntime } from './llama.ts';
import type { ModelReply, Sampling } from './model-reply.ts';
import { chatWithOllama, loadOllamaConfig } from './ollama.ts';

/**
 * The context one request needs: the whole catalogue in one language, the
 * recent turns and the question. answer.test.ts keeps the prompt inside it and
 * llama-profile.test.ts the llama-server launch profile.
 */
export const CONTEXT_TOKENS = 8192;
const SAMPLING: Sampling = {
  temperature: 0,
  seed: 23,
  maxTokens: 192,
  contextTokens: CONTEXT_TOKENS,
};
export const WARMUP_TIMEOUT_MS = 120_000;
const WARMUP_QUESTIONS = {
  en: 'Which project used Flask?',
  de: 'Welches Projekt nutzt Flask?',
} as const;

/**
 * Reads the model settings once, at startup, so an invalid or missing one
 * stops the gateway instead of failing every question.
 */
export function connectModel(
  env: Record<string, string | undefined>,
  onReply?: (reply: ModelReply) => void,
) {
  const runtime = modelRuntime(env);
  const llama = runtime === 'llama-server' ? loadLlamaConfig(env) : undefined;
  const ollama = llama ? undefined : loadOllamaConfig(env);

  const chat: Chat = async (messages, format, signal) => {
    const reply = llama
      ? await chatWithLlama(llama, messages, format, signal, SAMPLING)
      : await chatWithOllama(ollama!, messages, format, signal, SAMPLING);
    onReply?.(reply);
    if (env.ASK_TIMINGS === 'on') {
      // Numbers only: neither the question nor the answer is logged.
      const { promptMs, generationMs, promptTokens, outputTokens } = reply;
      console.log(
        JSON.stringify({
          event: 'ask-model-timing',
          runtime,
          promptMs,
          generationMs,
          promptTokens,
          outputTokens,
        }),
      );
    }
    if (reply.finishReason !== 'stop')
      throw new Error('Invalid local model response');
    return JSON.parse(reply.content);
  };
  const answer = createAnswer(chat);

  return {
    runtime,
    /** Named in health reports: the llama-server alias or the Ollama model. */
    name: llama?.alias ?? ollama!.model,
    answer,
    /** Reads both catalogues into the prompt cache before the first visitor. */
    async warmUp(signal: AbortSignal) {
      for (const locale of ['en', 'de'] as const)
        await answer(WARMUP_QUESTIONS[locale], locale, [], signal);
    },
  };
}
