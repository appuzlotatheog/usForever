import { GoogleGenAI } from '@google/genai';
import { toolDefinitions } from '../tools.js';

export class GeminiProvider {
  constructor() {
    this.client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    this.model = process.env.MODEL || 'gemini-1.5-pro';
    
    this.tools = [{
        functionDeclarations: toolDefinitions.map(t => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }))
    }];
  }

  async handleChat({ systemPrompt, chatMessage }) {
    const response = await this.client.models.generateContent({
      model: this.model,
      contents: chatMessage,
      config: {
        systemInstruction: systemPrompt,
        tools: this.tools,
        temperature: 0.2
      }
    });

    const calls = response.functionCalls || [];
    const toolCalls = calls.map(fc => ({
      name: fc.name,
      args: fc.args
    }));

    return {
      text: response.text || '',
      toolCalls
    };
  }
}
