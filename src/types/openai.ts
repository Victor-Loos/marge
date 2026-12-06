export const THINKING_MODES = ["default", "disabled", "enabled"] as const;
export type ThinkingMode = (typeof THINKING_MODES)[number];

export const THINKING_FORMATS = ["chat-template", "reasoning-effort"] as const;
export type ThinkingFormat = (typeof THINKING_FORMATS)[number];

export interface OpenAIConfiguration {
  /** Base URL of an OpenAI-compatible API. An empty value disables network operations. */
  baseUrl: string;
  model: string;
  /** Request SSE for generation; defaults on in plugin settings, optional for direct clients. */
  stream?: boolean;
  /** Omit reasoning parameters in default mode to retain endpoint compatibility. */
  thinking?: ThinkingMode;
  /** The server's protocol for toggling reasoning; defaults to chat-template. */
  thinkingFormat?: ThinkingFormat;
  apiKey?: string;
  additionalHeaders: Record<string, string>;
  timeoutMs: number;
  maxContextTokens: number;
}
