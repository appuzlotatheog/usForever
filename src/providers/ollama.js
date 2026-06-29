import { toolDefinitions } from '../tools.js';

export class OllamaProvider {
  constructor() {
    this.baseUrl = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
    this.model = process.env.MODEL || 'llama3';
    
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
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: chatMessage }
        ],
        tools: this.tools,
        stream: false
      })
    });

    if (!response.ok) {
      throw new Error(`Ollama error: ${response.statusText}`);
    }

    const data = await response.json();
    const msg = data.message;
    
    const toolCalls = msg.tool_calls?.map(tc => {
      let args = tc.function.arguments;
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args);
        } catch (e) {
          console.error(`Failed to parse Ollama tool arguments: ${args}`, e);
          args = {};
        }
      }
      return {
        name: tc.function.name,
        args: args || {}
      };
    }) || [];

    return {
      text: msg.content || '',
      toolCalls
    };
  }
}
