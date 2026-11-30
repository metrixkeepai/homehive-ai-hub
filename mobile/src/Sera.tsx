import { useState } from "react";
import { ArrowUpRight, Sparkles } from "lucide-react";
import { invoke } from "./transport";
import { recordSection } from "./manifest.mjs";
type Message = { role: "user" | "assistant"; content: string };
export function Sera({ ws, open }: { ws: string | null; open: (id: string) => void }) {
  const [messages, setMessages] = useState<Message[]>([]),
    [refs, setRefs] = useState<{ id: string; title: string; section: string }[]>([]),
    [draft, setDraft] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [consent, setConsent] = useState(false);
  async function ask(value: string) {
    if (!consent || busy || !value.trim()) return;
    setBusy(true);
    setError("");
    const history: Message[] = [...messages.slice(-10), { role: "user", content: value.trim() }];
    try {
      const r = await invoke<{ reply: string; refs?: typeof refs }>("askSera", {
        workspaceId: ws,
        messages: history,
      });
      setMessages([...history, { role: "assistant", content: r.reply }]);
      setRefs((r.refs ?? []).filter((r) => recordSection(r.section)));
      setDraft("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="page">
      <p className="kicker">Workspace assistant</p>
      <h1>Sera</h1>
      <div className="sera-orb">
        <Sparkles size={40} />
      </div>
      <h2>Ask about your records</h2>
      <label className="check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        Allow Sera to process my question and relevant records with OpenAI.
      </label>
      {messages.length === 0 && (
        <div className="suggestions">
          {["Which warranties expire soon?", "What assets have I saved?"].map((x) => (
            <button disabled={!consent || busy} key={x} onClick={() => ask(x)}>
              {x}
              <ArrowUpRight size={16} />
            </button>
          ))}
        </div>
      )}
      {messages.map((m, i) => (
        <div key={i} className={"bubble " + m.role}>
          <strong>{m.role === "user" ? "You" : "Sera"}</strong>
          <p>{m.content}</p>
        </div>
      ))}
      {refs.map((r) => (
        <button key={r.id} onClick={() => open(r.id)}>
          {r.title} ↗
        </button>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(draft);
        }}
      >
        <label>
          Question
          <textarea maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} />
        </label>
        <button className="primary" disabled={busy || !consent || !draft.trim()}>
          {busy ? "Looking up your records…" : "Ask Sera"}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
