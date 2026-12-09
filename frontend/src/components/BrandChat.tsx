import { useEffect, useRef, useState, type RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUp, History, SquarePen, MessageCircle, PanelRightClose, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api, ApiError, type Brand } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { brandPath } from "@/hooks/useBrand";
import { Button } from "@/components/ui/button";
import { ChatReply } from "@/components/ChatReply";
import { capturePageContext, type PageContext } from "@/lib/chat-page-context";

interface Answer { conversation_id: string; answer: string; sources: { label: string; path: string }[] }
type ChatEvent = { type: "start"; conversation_id: string } | { type: "report"; label: string } | { type: "text"; text: string }
  | ({ type: "done" } & Answer) | { type: "error"; message: string };

async function readAnswer(response: Response, update: (event: ChatEvent) => void): Promise<Answer> {
  if (response.headers.get("content-type")?.includes("application/json")) return response.json();
  if (!response.body) throw new Error("The chat connection closed. Try again.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The answer was interrupted. Please retry your question.");
      buffer += value;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trimEnd();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("data:")) continue;
        const event: ChatEvent = JSON.parse(line.slice(5));
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "done") return event;
        update(event);
      }
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

interface Exchange { question: string; answer: string | null; sources: Answer["sources"]; request_id: string; status: string }
interface Conversation { id: string; title: string; updated_at: string }
interface ConversationDetail extends Conversation { exchanges: Exchange[] }
const questions = ["Why did traffic change last month?", "What should I work on first?"];

export function BrandChat({ brand, trigger, pageContent }: {
  brand: Brand; trigger: RefObject<HTMLButtonElement>; pageContent: RefObject<HTMLDivElement>;
}) {
  const open = useAppStore(s => s.chatOpen);
  const setOpen = useAppStore(s => s.setChatOpen);
  const [compact, setCompact] = useState(() => !window.matchMedia("(min-width: 1024px)").matches);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const base = `/brands/${brand.id}/chat`;
  const userId = useAppStore(s => s.user?.id ?? "system");
  const scope = `${userId}:${brand.id}`;
  const currentId = useAppStore(s => s.activeChats[scope]);
  const setActiveChat = useAppStore(s => s.setActiveChat);
  const [restore, setRestore] = useState<"waiting" | "ready" | "failed">(currentId === null ? "ready" : "waiting");
  const [history, setHistory] = useState<Conversation[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const retry = useRef<{ question: string; id: string; pageContext: PageContext } | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState("");
  const [partial, setPartial] = useState("");
  const [report, setReport] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  useEffect(() => {
    const screen = window.matchMedia("(min-width: 1024px)");
    const update = () => setCompact(!screen.matches);
    screen.addEventListener("change", update);
    return () => screen.removeEventListener("change", update);
  }, []);
  useEffect(() => { if (open) end.current?.scrollIntoView({ block: "nearest" }); }, [open, pending, partial, exchanges]);
  useEffect(() => { if (open && !compact) input.current?.focus(); }, [open, compact]);

  useEffect(() => {
    if (!open || restore !== "waiting") return;
    let active = true;
    async function load() {
      try {
        // For browsers without a saved selection, resume the newest conversation.
        const id = currentId === undefined
          ? (await api.get<Conversation[]>(`${base}/conversations`))[0]?.id
          : currentId;
        const chat = id ? await api.get<ConversationDetail>(`${base}/conversations/${id}`) : null;
        if (!active) return;
        setExchanges(chat?.exchanges ?? []);
        setActiveChat(scope, chat?.id ?? null);
        setRestore("ready");
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) {
          setActiveChat(scope, null);
          setRestore("ready");
        } else {
          setError("Could not restore your conversation.");
          setRestore("failed");
        }
      }
    }
    void load();
    return () => { active = false; };
  }, [open, restore, currentId, base, scope, setActiveChat]);

  function selectChat(chat: Conversation | null, turns: Exchange[] = []) {
    setActiveChat(scope, chat?.id ?? null);
    setRestore("ready");
    setExchanges(turns);
    setDraft("");
    setError("");
    retry.current = null;
    setShowHistory(false);
  }

  async function manage(action: () => Promise<void>) {
    if (busy || sending.current) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load chat history."); }
    finally { setBusy(false); }
  }
  function openHistory() {
    manage(async () => {
      setHistory(await api.get<Conversation[]>(`${base}/conversations`));
      setShowHistory(true);
    });
  }
  function openChat(id: string) {
    manage(async () => {
      const chat = await api.get<ConversationDetail>(`${base}/conversations/${id}`);
      selectChat(chat, chat.exchanges);
    });
  }
  function removeChat(chat: Conversation) {
    if (!window.confirm(`Delete “${chat.title}” and its messages?`)) return;
    manage(async () => {
      await api.delete(`${base}/conversations/${chat.id}`);
      if (currentId === chat.id) selectChat(null);
      setHistory(list => list.filter(item => item.id !== chat.id));
      setShowHistory(true);
    });
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || sending.current || busy || restore !== "ready") return;
    sending.current = true;
    controller.current = new AbortController();
    setPartial("");
    setReport("");
    setError("");
    setPending(question);
    setDraft("");
    try {
      if (retry.current?.question !== question) {
        const last = exchanges[exchanges.length - 1];
        // A random id also works on LAN deployments without HTTPS.
        const id = last?.question === question && !last.answer ? last.request_id : Array.from(
          crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
        retry.current = { question, id, pageContext: capturePageContext(question, pageContent.current) };
      }
      const requestId = retry.current.id;
      const response = await api.stream(base, {
        question, conversation_id: currentId ?? null, request_id: requestId, page_context: retry.current.pageContext,
      }, controller.current.signal);
      const result = await readAnswer(response, event => {
        if (event.type === "start") setActiveChat(scope, event.conversation_id);
        if (event.type === "text") setPartial(previous => previous + event.text);
        if (event.type === "report") { setReport(event.label); setPartial(""); }
      });
      setExchanges(previous => [...previous.filter(e => e.request_id !== requestId), {
        question, ...result, request_id: requestId, status: "complete",
      }]);
      setActiveChat(scope, result.conversation_id);
      retry.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach the chat model. Try again.");
      setDraft(question);
    } finally {
      sending.current = false;
      setPending("");
    }
  }
  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  const questionBubble = (text: string) => <p className="ml-7 whitespace-pre-wrap break-words rounded-xl bg-slate-100 px-3 py-2 dark:bg-slate-800">{text}</p>;
  const panel = <>
    <div className="flex shrink-0 items-center gap-1 border-b px-3 py-2">
      <MessageCircle aria-hidden className="mr-1 h-5 w-5 shrink-0 text-primary" />
      <h2 className="min-w-0 flex-1 truncate font-semibold">{brand.brand_name || brand.name}</h2>
      <Button size="icon" variant="ghost" aria-label="New chat" data-tooltip="New chat" disabled={!!pending || busy || restore === "waiting"}
        onClick={() => { selectChat(null); requestAnimationFrame(() => input.current?.focus()); }}>
        <SquarePen className="h-4 w-4" />
      </Button>
      <Button size="icon" variant="ghost" aria-label="History" data-tooltip="History" disabled={!!pending || busy || restore === "waiting"}
        aria-pressed={showHistory} onClick={() => showHistory ? setShowHistory(false) : openHistory()}>
        <History className="h-4 w-4" />
      </Button>
      {compact && <Button size="icon" variant="ghost" aria-label="Collapse brand chat" data-tooltip="Collapse chat" onClick={close}><PanelRightClose className="h-4 w-4" /></Button>}
    </div>
    {showHistory ? <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <h3 className="mb-2 text-sm font-semibold">Chat history</h3>
      {!history.length && <p className="text-sm text-muted-foreground">No saved chats for this brand.</p>}
      {history.map(chat => <div key={chat.id} className="flex items-center border-b py-1">
        <button disabled={busy} onClick={() => openChat(chat.id)} className="min-w-0 flex-1 rounded px-2 py-2 text-left hover:bg-accent">
          <span className="block truncate text-sm">{chat.title}</span>
          <time className="text-xs text-muted-foreground" dateTime={chat.updated_at}>{new Date(chat.updated_at).toLocaleString()}</time>
        </button>
        <Button size="icon" variant="ghost" disabled={busy} aria-label={`Delete ${chat.title}`} onClick={() => removeChat(chat)}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>)}
    </div> : <>
    <div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm" role="log" aria-label="Conversation" aria-live="polite">
      {restore === "waiting" && <p role="status">Loading conversation…</p>}
      {restore === "failed" && <Button variant="outline" size="sm" onClick={() => { setError(""); setRestore("waiting"); }}>Retry loading chat</Button>}
      {restore === "ready" && !exchanges.length && !pending && <div className="space-y-2">
        {questions.map(q => <button key={q} onClick={() => send(q)} className="block w-full rounded-lg border px-3 py-2.5 text-left hover:bg-accent">{q}</button>)}
      </div>}
      {exchanges.map((e, i) => <article key={i} className="mb-5 space-y-3">
        {questionBubble(e.question)}
        <ChatReply text={e.answer ?? "No reply saved."} />
        <div aria-label="Reports consulted" className="flex flex-wrap gap-2">
          {e.sources.map(s => <Link key={s.label} to={brandPath(brand.slug, s.path)} onClick={() => compact && close()}
            className="rounded border px-2 py-1 text-xs text-primary hover:underline">{s.label}</Link>)}
        </div>
      </article>)}
      {pending && <div className="space-y-3">{questionBubble(pending)}{partial ? <ChatReply text={partial} />
        : <p role="status" className="text-muted-foreground">{report ? `Checking ${report}…` : "Checking brand reports…"}</p>}</div>}
      <div ref={end} />
    </div>
    <form className="shrink-0 space-y-2 p-3" onSubmit={e => { e.preventDefault(); send(draft); }}>
      <div className="flex items-end gap-2 rounded-lg border bg-background p-2 focus-within:ring-1 focus-within:ring-ring">
        <textarea ref={input} aria-label="Question about this brand" placeholder="Ask about this brand…" rows={2} maxLength={2000}
          className="min-w-0 flex-1 resize-none bg-transparent p-1 text-sm outline-none" value={draft} readOnly={!!pending || restore !== "ready"}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); }
          }} />
        <Button type="submit" size="icon" aria-label="Send question" disabled={!!pending || restore !== "ready" || !draft.trim()}><ArrowUp className="h-4 w-4" /></Button>
      </div>
    </form></>}
    {error && <p role="alert" className="px-3 pb-2 text-sm text-destructive">{error}</p>}
  </>;
  if (!open) return null;
  if (compact) return <Dialog.Root open onOpenChange={v => { if (!v) close(); }}>
    <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
      <Dialog.Content aria-describedby={undefined} onCloseAutoFocus={e => e.preventDefault()}
        className="fixed inset-y-0 right-0 z-50 flex h-dvh w-full max-w-sm flex-col bg-background shadow-xl">
        <Dialog.Title className="sr-only">Brand chat</Dialog.Title>{panel}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
  return <section aria-label="Brand chat" className="flex h-full w-[22rem] shrink-0 flex-col border-l bg-background xl:w-96"
    onKeyDown={e => { if (e.key === "Escape") close(); }}>{panel}</section>;
}
