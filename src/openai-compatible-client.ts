import { requestUrl } from "obsidian";
import { getMaxTokens, type ChatMessage } from "./prompt";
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
    maxTokens = getMaxTokens(settings)
  ): Promise<string> {
    const endpoint = getApiEndpoint(settings.baseUrl, "chat/completions");

    const requestBody: Record<string, unknown> = {
      model: settings.model.trim(),
      messages,
      temperature: settings.temperature,
      max_tokens: maxTokens,
      stream: false
    };

    if (settings.disableReasoning) {
      if (settings.provider === "deepseek") {
        requestBody.thinking = { type: "disabled" };
      } else {
        requestBody.reasoning_effort = "none";
      }
    }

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
