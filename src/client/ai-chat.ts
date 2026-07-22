export type ChatMessage = { readonly role: "user" | "assistant"; readonly content: string };
export type AssistantMode = "workflow" | "text";

export type ChatResponse = { readonly message: string; readonly source?: string };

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
