import { useEffect, useRef, useState, type FormEvent } from "react";
import { chatWithWorkflow, type ChatMessage } from "./ai-chat.ts";

type WorkflowChatProps = {
  readonly source: string;
  readonly onSourceChange: (source: string) => void;
};

const WELCOME: ChatMessage = {
  role: "assistant",
  content:
    "Tell me what you want to build or change. I can inspect this canvas and apply workflow edits directly.",
};

export function WorkflowChat({ source, onSourceChange }: WorkflowChatProps) {
  const [messages, setMessages] = useState<ReadonlyArray<ChatMessage>>([WELCOME]);
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string>();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (content === "" || isSending) return;
    const nextMessages = [...messages, { role: "user" as const, content }];
    setMessages(nextMessages);
    setDraft("");
    setError(undefined);
    setIsSending(true);
    try {
      const result = await chatWithWorkflow(nextMessages.slice(1), source);
      setMessages((current) => [...current, { role: "assistant", content: result.message }]);
      if (result.source !== undefined) onSourceChange(result.source);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The assistant could not respond");
    } finally {
      setIsSending(false);
    }
  }

  return (
    <div className="workflow-chat">
      <div className="workflow-chat__intro">
        <span className="workflow-chat__spark" aria-hidden="true">
          ✦
        </span>
        <div>
          <strong>Workflow AI</strong>
          <span>Powered through AI Gateway</span>
        </div>
      </div>
      <div className="workflow-chat__messages" aria-live="polite">
        {messages.map((message, index) => (
          <div className={`chat-message chat-message--${message.role}`} key={index}>
            <small>{message.role === "assistant" ? "AI" : "You"}</small>
            <p>{message.content}</p>
          </div>
        ))}
        {isSending && <div className="chat-thinking">Editing the workflow…</div>}
        <div ref={endRef} />
      </div>
      {error !== undefined && (
        <div className="workflow-chat__error" role="alert">
          {error}
        </div>
      )}
      <form className="workflow-chat__form" onSubmit={(event) => void submit(event)}>
        <textarea
          aria-label="Message the workflow assistant"
          placeholder="Create a workflow that…"
          rows={4}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div>
          <span>Enter to send · Shift+Enter for newline</span>
          <button disabled={isSending || draft.trim() === ""} type="submit">
            Send ↗
          </button>
        </div>
      </form>
    </div>
  );
}
