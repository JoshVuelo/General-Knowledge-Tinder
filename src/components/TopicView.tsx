import { useEffect, useRef, useState } from "react";
import { ask, decide, isStale, loadChat, loadResearch, retryAsk, startResearch, useStore } from "../store";
import Breakdown from "./Breakdown";

function Progress({ status }: { status?: string }) {
  const steps = [
    { key: "gathering", label: "Searching news, reference and community sources" },
    { key: "synthesizing", label: "Cross-checking sources and writing the breakdown" },
  ];
  const idx = steps.findIndex((s) => s.key === status);
  return (
    <div className="progress">
      <div className="spinner" />
      <ul>
        {steps.map((s, i) => (
          <li key={s.key} className={i < idx ? "done" : i === idx ? "active" : ""}>{i < idx ? "✓" : i === idx ? "…" : "○"} {s.label}</li>
        ))}
      </ul>
      <p className="muted small">{idx === -1 ? "Waiting for other research to finish first. " : ""}This usually takes 30 to 60 seconds. You can keep swiping meanwhile.</p>
    </div>
  );
}

export default function TopicView({ id }: { id: string }) {
  const topic = useStore((s) => s.app!.topics.find((t) => t.id === id));
  const research = useStore((s) => s.research[id]);
  const queued = useStore((s) => !!s.queued[id]);
  const chat = useStore((s) => s.chats[id]);
  const [q, setQ] = useState("");
  const chatEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadResearch(id);
    loadChat(id);
  }, [id]);

  // poll while something is running for this topic
  const running = queued || research?.status === "gathering" || research?.status === "synthesizing" || chat?.some((m) => m.status === "gathering" || m.status === "synthesizing");
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      if (!queued) loadResearch(id);
      loadChat(id);
    }, 8000);
    return () => clearInterval(t);
  }, [running, queued, id]);

  if (!topic) return <div className="page"><p className="muted pad">Topic not found.</p></div>;

  const send = (question: string) => {
    if (!question.trim()) return;
    ask(id, question.trim());
    setQ("");
    setTimeout(() => chatEnd.current?.scrollIntoView({ behavior: "smooth" }), 100);
  };

  const r = research;
  const stale = isStale(r) && !queued;

  return (
    <div className="page topic">
      <header className="bar">
        <button className="ghost" onClick={() => history.back()}>←</button>
        <span className="pill">{topic.category}</span>
      </header>
      <h1 className="topic-title">{topic.title}</h1>
      <p className="muted">{topic.teaser}</p>

      {topic.status !== "liked" && (
        <div className="row">
          {topic.status === "saved" && <span className="pill">🔖 saved for later</span>}
          <button className="small like" onClick={() => { decide(id, "liked"); }}>♥ Dive in</button>
        </div>
      )}

      {topic.status === "liked" && (
        <>
          {(queued || (!stale && (r?.status === "gathering" || r?.status === "synthesizing"))) && <Progress status={r?.status} />}
          {(r?.status === "error" || stale) && (
            <div className="error-box">
              <p>{stale ? "The last research run did not finish." : r?.error}</p>
              <button className="primary" onClick={() => startResearch(id)}>Retry research</button>
            </div>
          )}
          {r === null && !queued && <button className="primary" onClick={() => startResearch(id)}>Start research</button>}
          {r?.status === "done" && r.result && (
            <>
              <Breakdown b={r.result} onRabbitHole={send} />
              <button className="ghost small" disabled={queued} onClick={() => startResearch(id)}>↻ Refresh with latest news</button>
            </>
          )}

          <section className="chat">
            <h3>🕳 Rabbit holes</h3>
            <p className="muted small">Ask about any aspect. Each question gets its own source check and becomes a branch in your tree.</p>
            {chat?.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="bubble user">{m.text}</div>
              ) : (
                <div key={m.id} className="bubble bot">
                  {(m.status === "gathering" || m.status === "synthesizing") && <Progress status={m.status} />}
                  {m.status === "error" && (
                    <div className="error-box">
                      <p>{m.error}</p>
                      {!m.id.startsWith("tmp") && <button className="small" onClick={() => retryAsk(id, m.id)}>Retry</button>}
                    </div>
                  )}
                  {m.status === "done" && m.result && <Breakdown b={m.result} onRabbitHole={send} compact />}
                </div>
              ),
            )}
            <div ref={chatEnd} />
            <form className="ask" onSubmit={(e) => { e.preventDefault(); send(q); }}>
              <textarea rows={2} placeholder="What do you want to dig into?" value={q} onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(q); } }} />
              <button className="primary" type="submit" disabled={!q.trim()}>Ask</button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
