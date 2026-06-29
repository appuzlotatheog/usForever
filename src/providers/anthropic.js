import Anthropic from '@anthropic-ai/sdk';
import { toolDefinitions } from '../tools.js';

export class AnthropicProvider {
  constructor() {
    this.client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    this.model = process.env.MODEL || 'claude-3-5-sonnet-20240620';
    
    this.tools = toolDefinitions.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters
    }));
  }

  async handleChat({ systemPrompt, chatMessage }) {
    const response = await this.client.messages.create({
      model: this.model,
      system: systemPrompt,
      max_tokens: 1024,
      messages: [{ role: 'user', content: chatMessage }],
      tools: this.tools
    });

    const toolCalls = response.content
      .filter(block => block.type === 'tool_use')
      .map(block => ({
        name: block.name,
        args: block.input
      }));

    const text = response.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('\n');

    return { text, toolCalls };
  }
}
