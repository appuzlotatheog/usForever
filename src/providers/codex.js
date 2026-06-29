import { toolDefinitions } from '../tools.js';

export class CodexProvider {
  constructor() {
    this.accessToken = process.env.CHATGPT_ACCESS_TOKEN;
    this.accountId = process.env.CHATGPT_ACCOUNT_ID;
    this.model = process.env.MODEL || 'gpt-5.1-codex';
    this.baseUrl = 'https://chatgpt.com/backend-api';

    if (!this.accessToken || !this.accountId) {
      console.warn('[CodexProvider] CHATGPT_ACCESS_TOKEN and CHATGPT_ACCOUNT_ID env variables must be set.');
    }

    // Map tools to OpenAI responses standard format
    this.tools = toolDefinitions.map(t => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }));
  }

  async handleChat({ systemPrompt, chatMessage }) {
    if (!this.accessToken || !this.accountId) {
      throw new Error('CHATGPT_ACCESS_TOKEN and CHATGPT_ACCOUNT_ID must be configured for Codex provider.');
    }

    // Construct the Codex input message format (nested developer/user inputs)
    const input = [
      {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: chatMessage
          }
        ]
      }
    ];

    const body = {
      model: this.model,
      store: false,
      stream: true,
      instructions: systemPrompt,
      input: input,
      tools: this.tools,
      reasoning: {
        effort: 'medium',
        summary: 'auto'
      },
      text: {
        verbosity: 'medium'
      },
      include: ['reasoning.encrypted_content']
    };

    console.log('[CodexProvider] Sending request to ChatGPT backend-api...');
    const response = await fetch(`${this.baseUrl}/codex/responses`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.accessToken}`,
        'chatgpt-account-id': this.accountId,
        'OpenAI-Beta': 'responses=experimental',
        'originator': 'codex_cli_rs',
        'accept': 'text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Codex API error: ${response.status} ${response.statusText} - ${errText}`);
    }

    console.log('[CodexProvider] Connection established, reading stream...');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullText = '';
    let finalResponse = null;
    const outputItems = [];
    
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        
        const chunk = decoder.decode(value, { stream: true });
        fullText += chunk;

        // Check if we received any events in the current buffer
        const lines = fullText.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.substring(6));
              if (data.type === 'response.output_item.done' && data.item) {
                if (!outputItems.some(existing => existing.id === data.item.id)) {
                  outputItems.push(data.item);
                }
              }
              if (data.type === 'response.done' || data.type === 'response.completed') {
                finalResponse = data.response;
              }
            } catch (e) {
              // Ignore partial JSON lines
            }
          }
        }

        if (finalResponse) {
          await reader.cancel();
          break;
        }
      }
    } catch (err) {
      console.error('[CodexProvider] Error reading stream:', err);
    }

    if (!finalResponse) {
      throw new Error('Could not find completed response event (response.done) in Codex stream.');
    }

    // Extract text responses and tool calls from the collected output items
    let text = '';
    const toolCalls = [];

    for (const item of outputItems) {
      if (item.type === 'message' && item.role === 'assistant' && item.content) {
        const textPart = item.content.find(c => c.text);
        if (textPart && textPart.text) {
          text += textPart.text;
        }
      } else if (item.type === 'function_call') {
        let args = item.arguments;
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch (e) {
            console.error('Failed to parse Codex tool call arguments:', args, e);
            args = {};
          }
        }
        toolCalls.push({
          name: item.name,
          args: args || {}
        });
      }
    }

    console.log(`[CodexProvider] Done. Text: "${text}", ToolCalls: ${toolCalls.length}`);
    return {
      text,
      toolCalls
    };
  }
}
