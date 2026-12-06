import { decide, useStore } from "../store";
import { go } from "../router";

export default function Saved() {
  const topics = useStore((s) => s.app!.topics);
  const saved = topics.filter((t) => t.status === "saved").sort((a, b) => (b.decidedAt || 0) - (a.decidedAt || 0));
  return (
    <div className="page">
      <header className="bar"><h1>Saved for later</h1></header>
      {!saved.length && <p className="muted pad">Nothing saved yet. Swipe a card up or tap 🔖 to keep it for later.</p>}
      <ul className="list">
        {saved.map((t) => (
          <li key={t.id} className="item">
            <div className="item-main">
              <span className="pill">{t.category}</span>
              <h3>{t.title}</h3>
              <p className="muted">{t.teaser}</p>
            </div>
            <div className="item-actions">
              <button className="small nope" onClick={() => decide(t.id, "disliked")}>✕ Never</button>
              <button className="small like" onClick={() => { decide(t.id, "liked"); go(`topic/${t.id}`); }}>♥ Dive in</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
