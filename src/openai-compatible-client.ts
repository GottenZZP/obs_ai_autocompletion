import { requestUrl } from "obsidian";
import { getMaxTokens, type ChatMessage } from "./prompt";
import { SseDecoder } from "./sse-decoder";
import type { AutocompleteSettings } from "./types";

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
}

interface ModelsResponse {
  data?: Array<{
    id?: string;
  }>;
  error?: {
    message?: string;
  };
}

interface ChatCompletionChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
    text?: string | null;
  }>;
  error?: {
    message?: string;
  };
}

interface CompletionResponse {
  choices?: Array<{
    text?: string | null;
  }>;
  error?: {
    message?: string;
  };
}

type StreamUpdateCallback = (content: string) => void;
type DeltaExtractor = (chunk: ChatCompletionChunk) => string | null | undefined;

const extractChatDelta: DeltaExtractor = (chunk) =>
  chunk.choices?.[0]?.delta?.content;
const extractFimDelta: DeltaExtractor = (chunk) => chunk.choices?.[0]?.text;

export class OpenAICompatibleClient {
  async listModels(
    settings: AutocompleteSettings,
    signal: AbortSignal
  ): Promise<string[]> {
    const response = await waitForRequest(
      requestUrl({
        url: getApiEndpoint(settings.baseUrl, "models"),
        method: "GET",
        headers: createHeaders(settings, false),
        throw: false
      }),
      signal
    );
    const data = response.json as ModelsResponse;

    if (response.status >= 400) {
      throw new Error(
        data.error?.message || `获取模型失败：HTTP ${response.status}`
      );
    }

    return Array.from(
      new Set(
        (data.data ?? [])
          .map((model) => model.id?.trim() ?? "")
          .filter(Boolean)
      )
    ).sort((left, right) => left.localeCompare(right));
  }

  async complete(
    settings: AutocompleteSettings,
    messages: ChatMessage[],
    signal: AbortSignal,
    maxTokens = getMaxTokens(settings),
    temperature = settings.temperature
  ): Promise<string> {
    const endpoint = getApiEndpoint(settings.baseUrl, "chat/completions");

    const requestBody = createRequestBody(
      settings,
      messages,
      maxTokens,
      false,
      temperature
    );

    const response = await waitForRequest(
      requestUrl({
        url: endpoint,
        method: "POST",
        headers: createHeaders(settings, true),
        body: JSON.stringify(requestBody),
        throw: false
      }),
      signal
    );
    const data = response.json as ChatCompletionResponse;

    if (response.status >= 400) {
      throw new Error(
        data.error?.message || `API 请求失败：HTTP ${response.status}`
      );
    }

    return data.choices?.[0]?.message?.content ?? "";
  }

  async completeStreaming(
    settings: AutocompleteSettings,
    messages: ChatMessage[],
    signal: AbortSignal,
    onUpdate: StreamUpdateCallback,
    maxTokens = getMaxTokens(settings)
  ): Promise<string> {
    return this.streamCompletion(
      getApiEndpoint(settings.baseUrl, "chat/completions"),
      createHeaders(settings, true),
      JSON.stringify(createRequestBody(settings, messages, maxTokens, true)),
      signal,
      onUpdate,
      extractChatDelta
    );
  }

  async completeFim(
    settings: AutocompleteSettings,
    prefix: string,
    suffix: string,
    signal: AbortSignal,
    maxTokens = getMaxTokens(settings),
    temperature = settings.temperature
  ): Promise<string> {
    const response = await waitForRequest(
      requestUrl({
        url: getApiEndpoint(getFimBaseUrl(settings), "completions"),
        method: "POST",
        headers: createHeaders(settings, true),
        body: JSON.stringify(
          createFimRequestBody(
            settings,
            prefix,
            suffix,
            maxTokens,
            false,
            temperature
          )
        ),
        throw: false
      }),
      signal
    );
    const data = response.json as CompletionResponse;

    if (response.status >= 400) {
      throw new Error(
        data.error?.message || `API 请求失败：HTTP ${response.status}`
      );
    }

    return data.choices?.[0]?.text ?? "";
  }

  async completeFimStreaming(
    settings: AutocompleteSettings,
    prefix: string,
    suffix: string,
    signal: AbortSignal,
    onUpdate: StreamUpdateCallback,
    maxTokens = getMaxTokens(settings)
  ): Promise<string> {
    return this.streamCompletion(
      getApiEndpoint(getFimBaseUrl(settings), "completions"),
      createHeaders(settings, true),
      JSON.stringify(
        createFimRequestBody(settings, prefix, suffix, maxTokens, true)
      ),
      signal,
      onUpdate,
      extractFimDelta
    );
  }

  private async streamCompletion(
    endpoint: string,
    headers: Record<string, string>,
    body: string,
    signal: AbortSignal,
    onUpdate: StreamUpdateCallback,
    extractDelta: DeltaExtractor
  ): Promise<string> {
    let content = "";
    let streamFinished = false;

    const consumeEvent = (event: string): void => {
      if (streamFinished || !event.trim()) {
        return;
      }
      if (event.trim() === "[DONE]") {
        streamFinished = true;
        return;
      }

      let chunk: ChatCompletionChunk;
      try {
        chunk = JSON.parse(event) as ChatCompletionChunk;
      } catch {
        throw new Error("无法解析 AI 服务返回的流式数据。");
      }

      if (chunk.error?.message) {
        throw new Error(chunk.error.message);
      }

      const delta = extractDelta(chunk);
      if (!delta) {
        return;
      }

      content += delta;
      onUpdate(content);
    };

    if (isNodeStreamingAvailable()) {
      await streamWithNode(endpoint, headers, body, signal, consumeEvent);
    } else {
      await streamWithFetch(endpoint, headers, body, signal, consumeEvent);
    }

    return content;
  }
}

function createRequestBody(
  settings: AutocompleteSettings,
  messages: ChatMessage[],
  maxTokens: number,
  stream: boolean,
  temperature = settings.temperature
): Record<string, unknown> {
  const requestBody: Record<string, unknown> = {
    model: settings.model.trim(),
    messages,
    temperature,
    max_tokens: maxTokens,
    stream
  };

  if (settings.disableReasoning) {
    if (settings.provider === "deepseek") {
      requestBody.thinking = { type: "disabled" };
    } else {
      requestBody.reasoning_effort = "none";
    }
  }

  return requestBody;
}

function createFimRequestBody(
  settings: AutocompleteSettings,
  prefix: string,
  suffix: string,
  maxTokens: number,
  stream: boolean,
  temperature = settings.temperature
): Record<string, unknown> {
  return {
    model: settings.model.trim(),
    prompt: prefix,
    suffix,
    temperature,
    max_tokens: maxTokens,
    stream
  };
}

function getFimBaseUrl(settings: AutocompleteSettings): string {
  const base = settings.baseUrl.trim().replace(/\/+$/, "");
  // DeepSeek exposes FIM only under the /beta path; other OpenAI-compatible
  // servers serve /completions from the configured base directly.
  if (settings.provider === "deepseek" && !/\/beta$/.test(base)) {
    return `${base.replace(/\/v1$/, "")}/beta`;
  }

  return base;
}

function createHeaders(
  settings: AutocompleteSettings,
  includeContentType: boolean
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json"
  };

  if (includeContentType) {
    headers["Content-Type"] = "application/json";
  }

  if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }

  return headers;
}

function getApiEndpoint(baseUrl: string, path: string): string {
  const normalized = baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/, "");
  return normalized.endsWith(`/${path}`)
    ? normalized
    : `${normalized}/${path}`;
}

function isNodeStreamingAvailable(): boolean {
  return (
    typeof process !== "undefined" &&
    Boolean(process.versions?.node) &&
    typeof require === "function"
  );
}

async function streamWithFetch(
  endpoint: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  onEvent: (event: string) => void
): Promise<void> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body,
    signal
  });

  if (!response.ok) {
    throw new Error(
      getErrorMessage(await response.text(), response.status)
    );
  }
  if (!response.body) {
    throw new Error("当前环境无法读取 AI 服务的流式响应。");
  }

  const reader = response.body.getReader();
  const textDecoder = new TextDecoder();
  const sseDecoder = new SseDecoder();

  while (true) {
    const result = await reader.read();
    if (result.done) {
      break;
    }

    for (const event of sseDecoder.push(
      textDecoder.decode(result.value, { stream: true })
    )) {
      onEvent(event);
    }
  }

  for (const event of sseDecoder.push(textDecoder.decode())) {
    onEvent(event);
  }
  for (const event of sseDecoder.finish()) {
    onEvent(event);
  }
}

function streamWithNode(
  endpoint: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
  onEvent: (event: string) => void
): Promise<void> {
  const url = new URL(endpoint);
  const transport = url.protocol === "https:"
    ? require("https") as typeof import("node:https")
    : require("http") as typeof import("node:http");

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const request = transport.request(
      url,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": Buffer.byteLength(body)
        }
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const sseDecoder = new SseDecoder();
        let errorBody = "";
        response.setEncoding("utf8");

        response.on("data", (chunk: string) => {
          try {
            if (status >= 400) {
              errorBody += chunk;
              return;
            }
            for (const event of sseDecoder.push(chunk)) {
              onEvent(event);
            }
          } catch (error) {
            request.destroy();
            settle(
              error instanceof Error ? error : new Error(String(error))
            );
          }
        });
        response.on("end", () => {
          if (status >= 400) {
            settle(new Error(getErrorMessage(errorBody, status)));
            return;
          }

          try {
            for (const event of sseDecoder.finish()) {
              onEvent(event);
            }
            settle();
          } catch (error) {
            settle(
              error instanceof Error ? error : new Error(String(error))
            );
          }
        });
        response.on("error", (error) => settle(error));
      }
    );
    const onAbort = (): void => {
      request.destroy();
      settle(createAbortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
    request.on("error", (error) => {
      settle(signal.aborted ? createAbortError() : error);
    });
    request.end(body);
  });
}

function getErrorMessage(rawBody: string, status: number): string {
  try {
    const data = JSON.parse(rawBody) as ChatCompletionResponse;
    return data.error?.message || `API 请求失败：HTTP ${status}`;
  } catch {
    return rawBody.trim() || `API 请求失败：HTTP ${status}`;
  }
}

function waitForRequest<T>(
  requestPromise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
    requestPromise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The request was aborted.", "AbortError");
  }

  const error = new Error("The request was aborted.");
  error.name = "AbortError";
  return error;
}
