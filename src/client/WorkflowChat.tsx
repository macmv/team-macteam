import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  chatWithWorkflow,
  loadChatHistory,
  saveChatHistory,
  type AssistantMode,
  type ChatMessage,
} from "./ai-chat.ts";

type WorkflowChatProps = {
  readonly source: string;
  readonly onSourceChange: (source: string) => void;
};

type DisplayMessage = ChatMessage & { readonly source?: string };

const WELCOME: Record<AssistantMode, DisplayMessage> = {
  workflow: {
    role: "assistant",
    content:
      "Describe a workflow to create or change. I’ll generate valid workflow JSON and apply it to the canvas.",
  },
  text: {
    role: "assistant",
    content: "Ask me about this workflow, the builder, or how to accomplish something with it.",
  },
};

export function WorkflowChat({ source, onSourceChange }: WorkflowChatProps) {
  const [mode, setMode] = useState<AssistantMode>("workflow");
  const [conversations, setConversations] = useState<
    Record<AssistantMode, ReadonlyArray<DisplayMessage>>
  >({ workflow: [WELCOME.workflow], text: [WELCOME.text] });
  const [draft, setDraft] = useState("");
  const [isHistoryLoaded, setIsHistoryLoaded] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string>();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    void loadChatHistory()
      .then((history) => {
        if (!active) return;
        setConversations((current) => ({
          workflow: [WELCOME.workflow, ...history.workflow, ...current.workflow.slice(1)],
          text: [WELCOME.text, ...history.text, ...current.text.slice(1)],
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (active) setIsHistoryLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isHistoryLoaded) return;
    const timeout = window.setTimeout(() => {
      void saveChatHistory({
        workflow: conversations.workflow.slice(1).map(({ role, content }) => ({ role, content })),
        text: conversations.text.slice(1).map(({ role, content }) => ({ role, content })),
      }).catch(() => {});
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [conversations, isHistoryLoaded]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversations, mode]);

  const messages = conversations[mode];

  async function submit(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (content === "" || isSending) return;
    const nextMessages = [...messages, { role: "user" as const, content }];
    setConversations((current) => ({ ...current, [mode]: nextMessages }));
    setDraft("");
    setError(undefined);
    setIsSending(true);
    try {
      const result = await chatWithWorkflow(
        nextMessages
          .slice(1)
          .map(({ role, content: messageContent }) => ({ role, content: messageContent })),
        source,
        mode,
      );
      setConversations((current) => ({
        ...current,
        [mode]: [
          ...current[mode],
          { role: "assistant", content: result.message, source: result.source },
        ],
      }));
      if (mode === "workflow" && result.source !== undefined) onSourceChange(result.source);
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
          <strong>CascadeAI</strong>
          <span>Powered through AI Gateway</span>
        </div>
      </div>
      <div className="assistant-mode-tabs" role="tablist" aria-label="Assistant mode">
        {(["workflow", "text"] as const).map((tab) => (
          <button
            className={mode === tab ? "is-active" : ""}
            type="button"
            role="tab"
            aria-selected={mode === tab}
            onClick={() => {
              setMode(tab);
              setError(undefined);
            }}
            key={tab}
          >
            {tab === "workflow" ? "Workflow" : "Text"}
          </button>
        ))}
      </div>
      <div className="workflow-chat__messages" aria-live="polite">
        {messages.map((message, index) => (
          <div className={`chat-message chat-message--${message.role}`} key={index}>
            <small>{message.role === "assistant" ? "AI" : "You"}</small>
            <p>{message.content}</p>
            {message.source !== undefined && (
              <div className="chat-workflow-json">
                <small>✓ Validated and formatted workflow JSON</small>
                <pre>{message.source}</pre>
              </div>
            )}
          </div>
        ))}
        {isSending && (
          <div className="chat-thinking">
            {mode === "workflow" ? "Generating workflow JSON…" : "Thinking…"}
          </div>
        )}
        <div ref={endRef} />
      </div>
      {error !== undefined && (
        <div className="workflow-chat__error" role="alert">
          {error}
        </div>
      )}
      <form className="workflow-chat__form" onSubmit={(event) => void submit(event)}>
        <textarea
          aria-label={`Message the ${mode} assistant`}
          placeholder={mode === "workflow" ? "Create a workflow that…" : "Ask about this workflow…"}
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
