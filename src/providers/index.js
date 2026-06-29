import { OpenAIProvider } from './openai.js';
import { AnthropicProvider } from './anthropic.js';
import { GeminiProvider } from './gemini.js';
import { OllamaProvider } from './ollama.js';
import { CodexProvider } from './codex.js';

export function getProvider(providerName) {
  switch (providerName.toLowerCase()) {
    case 'openai': return new OpenAIProvider();
    case 'anthropic': return new AnthropicProvider();
    case 'gemini': return new GeminiProvider();
    case 'ollama': return new OllamaProvider();
    case 'codex': return new CodexProvider();
    default:
      console.warn(`Unknown provider '${providerName}', falling back to OpenAI.`);
      return new OpenAIProvider();
  }
}
