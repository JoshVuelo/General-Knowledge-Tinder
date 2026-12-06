import { useState } from "react";
import { addOwnTopic, deleteNote, useStore } from "../store";
import { go } from "../router";

export default function Library() {
  const app = useStore((s) => s.app!);
  const research = useStore((s) => s.research);
  const queued = useStore((s) => s.queued);
  const [q, setQ] = useState("");
  const liked = app.topics
    .filter((t) => t.status === "liked")
    .filter((t) => !q || (t.title + t.category + t.tags.join(" ")).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.decidedAt || 0) - (a.decidedAt || 0));
  const notes = [...app.notes].reverse();
  const questionsBy = (id: string) => app.questions.filter((x) => x.topicId === id).length;

  return (
    <div className="page">
      <header className="bar"><h1>Library</h1></header>
      <input className="search" placeholder="Search your topics" value={q} onChange={(e) => setQ(e.target.value)} />
      <h4 className="section">Topics you dove into ({liked.length})</h4>
      {!liked.length && <p className="muted pad">Swipe right on topics to collect them here.</p>}
      <ul className="list">
        {liked.map((t) => {
          const r = research[t.id];
          const status = queued[t.id] ? "researching…" : r?.status === "done" ? "ready" : r?.status === "error" ? "failed" : r === undefined || r === null ? "not started" : "";
          return (
            <li key={t.id} className="item clickable" onClick={() => go(`topic/${t.id}`)}>
              <div className="item-main">
                <span className="pill">{t.category}</span>
                {status && <span className={`pill status ${status.replace("…", "")}`}>{status}</span>}
                {questionsBy(t.id) > 0 && <span className="pill">🕳 {questionsBy(t.id)}</span>}
                <h3>{t.title}</h3>
              </div>
            </li>
          );
        })}
      </ul>
      <h4 className="section">Quick thoughts ({notes.length})</h4>
      <ul className="list">
        {notes.map((n) => (
          <li key={n.id} className="item note">
            <div className="item-main">
              <p>💡 {n.text}</p>
              <small className="muted">{new Date(n.createdAt).toLocaleDateString()}</small>
            </div>
            <div className="item-actions">
              <button className="small" onClick={async () => { const t = await addOwnTopic(n.text.slice(0, 80), n.id); go(`topic/${t.id}`); }}>Explore now</button>
              <button className="small nope" onClick={() => deleteNote(n.id)}>Delete</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
