import OpenAI from 'openai';
import { toolDefinitions } from '../tools.js';

export class OpenAIProvider {
  constructor() {
    this.client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    this.model = process.env.MODEL || 'gpt-4-turbo';
    
    this.tools = toolDefinitions.map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    }));
  }

  async handleChat({ systemPrompt, chatMessage }) {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: chatMessage }
      ],
      tools: this.tools,
      tool_choice: 'auto'
    });

    const msg = response.choices[0].message;
    const toolCalls = msg.tool_calls?.map(tc => {
      let args = {};
      try {
        args = JSON.parse(tc.function.arguments);
      } catch (e) {
        console.error(`Failed to parse OpenAI tool arguments: ${tc.function.arguments}`, e);
      }
      return {
        name: tc.function.name,
        args
      };
    }) || [];

    return {
      text: msg.content || '',
      toolCalls
    };
  }
}
