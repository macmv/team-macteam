export type ChatMessage = { readonly role: "user" | "assistant"; readonly content: string };
export type AssistantMode = "workflow" | "text";

export type ChatResponse = { readonly message: string; readonly source?: string };
export type ConversationHistory = Record<AssistantMode, ReadonlyArray<ChatMessage>>;

function chatMessages(value: unknown): ReadonlyArray<ChatMessage> {
  return Array.isArray(value)
    ? value.filter(
        (item): item is ChatMessage =>
          typeof item === "object" &&
          item !== null &&
          ((item as ChatMessage).role === "user" || (item as ChatMessage).role === "assistant") &&
          typeof (item as ChatMessage).content === "string",
      )
    : [];
}

/** Restore CascadeAI conversations for this browser session. */
export async function loadChatHistory(): Promise<ConversationHistory> {
  const response = await fetch("/api/assistant-history");
  if (!response.ok) throw new Error(`Chat history returned HTTP ${response.status}`);
  const body = (await response.json()) as { workflow?: unknown; text?: unknown };
  return { workflow: chatMessages(body.workflow), text: chatMessages(body.text) };
}

/** Persist CascadeAI conversations for this browser session. */
export async function saveChatHistory(history: ConversationHistory): Promise<void> {
  const response = await fetch("/api/assistant-history", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(history),
  });
  if (!response.ok) throw new Error(`Chat history returned HTTP ${response.status}`);
}

/** Ask the workflow assistant a question, including the live canvas as context. */
export async function chatWithWorkflow(
  messages: ReadonlyArray<ChatMessage>,
  source: string,
  mode: AssistantMode,
): Promise<ChatResponse> {
  const response = await fetch("/api/assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, source, mode }),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message =
      typeof body === "object" && body !== null && "error" in body
        ? String(body.error)
        : `The assistant returned HTTP ${response.status}`;
    throw new Error(message);
  }
  if (typeof body !== "object" || body === null || !("message" in body)) {
    throw new Error("The assistant returned an invalid response");
  }
  const responseSource = (body as { source?: unknown }).source;
  return {
    message: String(body.message),
    ...(typeof responseSource === "string" ? { source: responseSource } : {}),
  };
}
