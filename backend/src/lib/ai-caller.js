import { logError, logInfo } from '../logger.js';

/**
 * Universal AI caller supporting OpenAI and Gemini with tool calling
 */

/**
 * Call AI with messages and optional tools
 * @param {Object} config - { provider, model, apiKey }
 * @param {Array} messages - [{ role, content }]
 * @param {Object} options - { temperature, maxTokens, tools, toolChoice, responseFormat }
 * @returns {Object} - { content, toolCalls, tokensUsed, model }
 */
export async function callAI(config, messages, options = {}) {
  const {
    temperature = 0.7,
    maxTokens = 1000,
    tools = null,
    toolChoice = 'auto',
    responseFormat = null,
  } = options;

  if (config.provider === 'openai') {
    return callOpenAI(config, messages, { temperature, maxTokens, tools, toolChoice, responseFormat });
  } else if (config.provider === 'gemini') {
    return callGemini(config, messages, { temperature, maxTokens, tools, responseFormat });
  } else if (config.provider === 'openrouter') {
    return callOpenRouter(config, messages, { temperature, maxTokens, tools, toolChoice, responseFormat });
  }

  throw new Error(`Provedor de IA não suportado: ${config.provider}`);
}

/**
 * Process a complete agent turn, handling tool calls recursively
 * @param {Object} config - AI config
 * @param {Array} messages - conversation messages
 * @param {Object} options - AI options
 * @param {Function} toolExecutor - async (toolName, args) => result string
 * @param {number} maxIterations - prevent infinite loops
 * @returns {Object} - { content, tokensUsed, model, toolCallsExecuted }
 */
export async function callAIWithTools(config, messages, options, toolExecutor, maxIterations = 8) {
  let totalTokens = 0;
   let toolCallsExecuted = [];
   let lastReasoning = null;
   let lastModelContent = null;
  let currentMessages = [...messages];

  for (let i = 0; i < maxIterations; i++) {
      const result = await callAI(config, currentMessages, options);
      totalTokens += result.tokensUsed || 0;
      lastModelContent = result.content || null;

      // Capture reasoning
      if (result.content && result.content.toLowerCase().includes('pensamento:')) {
        const parts = result.content.split(/pensamento:/i);
        lastReasoning = parts[1].split('\n')[0].trim();
        logInfo('ai_caller.reasoning', {
          provider: config.provider,
          model: config.model,
          reasoning: lastReasoning
        });
      }

    // If no tool calls, return the final content
    if (!result.toolCalls || result.toolCalls.length === 0) {
      return {
        content: result.content,
        tokensUsed: totalTokens,
        model: result.model,
        toolCallsExecuted,
        lastModelContent,
      };
    }

    // Execute tool calls
    for (const toolCall of result.toolCalls) {
      logInfo('ai_caller.tool_call_executing', {
        provider: config.provider,
        model: config.model,
        toolName: toolCall.name,
        args: toolCall.arguments,
      });

      const toolResult = await toolExecutor(toolCall.name, toolCall.arguments);
       toolCallsExecuted.push({
         name: toolCall.name,
         arguments: toolCall.arguments,
         result: toolResult,
         reasoning: lastReasoning,
       });
       lastReasoning = null; // reset for next iteration

      logInfo('ai_caller.tool_call_executed', {
        provider: config.provider,
        model: config.model,
        toolName: toolCall.name,
        args: toolCall.arguments,
        resultPreview: typeof toolResult === 'string' ? toolResult.substring(0, 500) : JSON.stringify(toolResult).substring(0, 500),
      });

      // Add tool call and result to messages for next iteration
      if (config.provider === 'openai' || config.provider === 'openrouter') {
        currentMessages.push({
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: toolCall.id,
            type: 'function',
            function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) }
          }]
        });
        currentMessages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: typeof toolResult === 'string' ? toolResult : JSON.stringify(toolResult),
        });
      } else {
        // For Gemini, append as user context
        currentMessages.push({
          role: 'user',
          content: `[Resultado da ferramenta "${toolCall.name}"]: ${typeof toolResult === 'string' ? toolResult : JSON.stringify(toolResult)}`,
        });
      }
    }
  }

  // Max iterations reached, return last content
  const finalResult = await callAI(config, currentMessages, { ...options, tools: null });
  totalTokens += finalResult.tokensUsed || 0;

  return {
    content: finalResult.content,
    tokensUsed: totalTokens,
    model: finalResult.model,
    toolCallsExecuted,
    lastModelContent: finalResult.content || lastModelContent,
  };
}

// ==================== OpenAI ====================

async function callOpenAI(config, messages, options) {
  // Sanitize messages: OpenAI chat API only supports 'text' and 'image_url' content types
  const sanitizedMessages = messages.map(msg => {
    if (Array.isArray(msg.content)) {
      const filtered = msg.content.filter(part => 
        part.type === 'text' || part.type === 'image_url'
      );
      // If input_audio was present, add a placeholder
      const hadAudio = msg.content.some(p => p.type === 'input_audio');
      if (hadAudio && !filtered.some(p => p.type === 'text' && p.text?.includes('áudio'))) {
        filtered.push({ type: 'text', text: '[Conteúdo de áudio não suportado neste modelo]' });
      }
      if (filtered.length === 0) filtered.push({ type: 'text', text: '' });
      return { ...msg, content: filtered };
    }
    return msg;
  });

  const body = {
    model: config.model || 'gpt-4o-mini',
    messages: sanitizedMessages,
    temperature: typeof options.temperature === 'number' ? options.temperature : parseFloat(options.temperature) || 0.7,
    max_tokens: typeof options.maxTokens === 'number' ? options.maxTokens : parseInt(options.maxTokens, 10) || 1000,
  };

  if (options.tools) {
    body.tools = options.tools;
    body.tool_choice = options.toolChoice;
  }

  if (options.responseFormat) {
    body.response_format = options.responseFormat;
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI API error ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const choice = data.choices?.[0];

  const toolCalls = choice?.message?.tool_calls?.map(tc => ({
    id: tc.id,
    name: tc.function.name,
    arguments: JSON.parse(tc.function.arguments || '{}'),
  })) || [];

  return {
    content: choice?.message?.content || '',
    toolCalls,
    tokensUsed: data.usage?.total_tokens || 0,
    model: data.model,
  };
}

// ==================== Gemini ====================

async function callGemini(config, messages, options) {
  const model = config.model || 'gemini-2.5-flash';
  
  // Convert messages to Gemini format
  const contents = [];
  let systemInstruction = null;

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemInstruction = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
      continue;
    }
    if (msg.role === 'tool') continue;

    // Handle multimodal content (arrays with text + image_url/input_audio)
    if (Array.isArray(msg.content)) {
      const parts = [];
      for (const part of msg.content) {
        if (part.type === 'text') {
          parts.push({ text: part.text });
        } else if (part.type === 'image_url' && part.image_url?.url) {
          // Convert image URL to inline_data for Gemini
          const url = part.image_url.url;
          if (url.startsWith('data:')) {
            // Already base64 data URI
            const match = url.match(/^data:([^;]+);base64,(.+)$/);
            if (match) {
              parts.push({ inline_data: { mime_type: match[1], data: match[2] } });
            }
          } else {
            // External URL - download and convert to base64
            try {
              const imgResp = await fetch(url);
              if (imgResp.ok) {
                const imgBuf = await imgResp.arrayBuffer();
                const b64 = Buffer.from(imgBuf).toString('base64');
                const contentType = imgResp.headers.get('content-type') || 'image/jpeg';
                parts.push({ inline_data: { mime_type: contentType, data: b64 } });
              } else {
                parts.push({ text: '[Imagem não disponível]' });
              }
            } catch {
              parts.push({ text: '[Erro ao carregar imagem]' });
            }
          }
        } else if (part.type === 'input_audio' && part.input_audio?.data) {
          parts.push({
            inline_data: {
              mime_type: `audio/${part.input_audio.format || 'mp3'}`,
              data: part.input_audio.data,
            }
          });
        }
      }
      if (parts.length === 0) parts.push({ text: '' });
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts,
      });
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content || '' }],
      });
    }
  }

  const body = {
    contents,
    generationConfig: {
      temperature: options.temperature,
      maxOutputTokens: options.maxTokens,
    },
  };

  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  if (options.responseFormat?.type === 'json_object') {
    body.generationConfig.responseMimeType = 'application/json';
  }

  // Gemini tool calling
  if (options.tools) {
    body.tools = [{
      functionDeclarations: options.tools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
      })),
    }];
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini API error ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const candidate = data.candidates?.[0];
  const parts = candidate?.content?.parts || [];

  // Check for function calls
  const toolCalls = parts
    .filter(p => p.functionCall)
    .map((p, idx) => ({
      id: `gemini-tc-${Date.now()}-${idx}`,
      name: p.functionCall.name,
      arguments: p.functionCall.args || {},
    }));

  const textContent = parts
    .filter(p => p.text)
    .map(p => p.text)
    .join('');

  return {
    content: textContent,
    toolCalls,
    tokensUsed: data.usageMetadata?.totalTokenCount || 0,
    model,
  };
}

// ==================== OpenRouter ====================

async function callOpenRouter(config, messages, options) {
  // OpenRouter uses the same format as OpenAI
  const sanitizedMessages = messages.map(msg => {
    if (Array.isArray(msg.content)) {
      const filtered = msg.content.filter(part => 
        part.type === 'text' || part.type === 'image_url'
      );
      const hadAudio = msg.content.some(p => p.type === 'input_audio');
      if (hadAudio && !filtered.some(p => p.type === 'text' && p.text?.includes('áudio'))) {
        filtered.push({ type: 'text', text: '[Conteúdo de áudio não suportado neste modelo]' });
      }
      if (filtered.length === 0) filtered.push({ type: 'text', text: '' });
      return { ...msg, content: filtered };
    }
    return msg;
  });

  const body = {
    model: config.model || 'openai/gpt-4o-mini',
    messages: sanitizedMessages,
    temperature: typeof options.temperature === 'number' ? options.temperature : parseFloat(options.temperature) || 0.7,
    max_tokens: typeof options.maxTokens === 'number' ? options.maxTokens : parseInt(options.maxTokens, 10) || 1000,
  };

  if (options.tools) {
    body.tools = options.tools;
    body.tool_choice = options.toolChoice;
  }

  if (options.responseFormat) {
    body.response_format = options.responseFormat;
  }

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'http://localhost',
      'X-Title': 'Anatriello',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter API error ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const choice = data.choices?.[0];

  const toolCalls = choice?.message?.tool_calls?.map(tc => ({
    id: tc.id,
    name: tc.function.name,
    arguments: JSON.parse(tc.function.arguments || '{}'),
  })) || [];

  return {
    content: choice?.message?.content || '',
    toolCalls,
    tokensUsed: data.usage?.total_tokens || 0,
    model: data.model || config.model,
  };
}
