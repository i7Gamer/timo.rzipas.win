/** What both model runtimes return for one chat call. */
export interface ModelReply {
  content: string;
  /** "stop" when the reply is complete; anything else was cut off. */
  finishReason: string;
  promptMs: number;
  generationMs: number;
  /** Prompt tokens really read; the cached catalogue is not counted. */
  promptTokens: number;
  outputTokens: number;
}

/** Per-request settings shared by both runtimes. */
export interface Sampling {
  temperature: number;
  seed: number;
  maxTokens: number;
  /** Used by Ollama only: for llama-server it is a launch flag. */
  contextTokens: number;
}
