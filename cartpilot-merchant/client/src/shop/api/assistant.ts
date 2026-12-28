import { apiRequest } from "@/lib/api/platform";
import type { AssistantChatResponse } from "./types";

export interface AssistantChatPayload {
  message: string;
  history?: Array<{ role: string; content: string }>;
  store_slug?: string | null;
  lat?: number;
  lng?: number;
  cart?: {
    store_slug?: string;
    items: Array<{ product_id: string; qty: number }>;
  };
}

export async function chatWithAssistant(
  payload: AssistantChatPayload
): Promise<AssistantChatResponse> {
  return apiRequest("/api/market/assistant/chat", {
    method: "POST",
    auth: "customer",
    body: JSON.stringify(payload),
  });
}
