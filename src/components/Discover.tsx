import { useEffect, useRef, useState } from "react";
import { decide, refillDeck, undo, useStore } from "../store";
import type { Topic } from "../types";
import { go } from "../router";

const THRESHOLD = 110;

function Card({ topic, onDecide, top }: { topic: Topic; onDecide: (d: Topic["status"]) => void; top: boolean }) {
  const [drag, setDrag] = useState({ x: 0, y: 0, active: false });
  const [leaving, setLeaving] = useState<null | { x: number; y: number }>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  const finish = (d: Topic["status"]) => {
    const target = d === "liked" ? { x: 600, y: 0 } : d === "disliked" ? { x: -600, y: 0 } : { x: 0, y: -800 };
    setLeaving(target);
    setTimeout(() => onDecide(d), 220);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!top) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY };
    setDrag({ x: 0, y: 0, active: true });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!start.current) return;
    setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y, active: true });
  };
  const onPointerUp = () => {
    if (!start.current) return;
    start.current = null;
    const { x, y } = drag;
    if (x > THRESHOLD) finish("liked");
    else if (x < -THRESHOLD) finish("disliked");
    else if (y < -THRESHOLD * 1.2 && Math.abs(x) < THRESHOLD) finish("saved");
    else setDrag({ x: 0, y: 0, active: false });
  };

  const pos = leaving || drag;
  const rot = pos.x / 18;
  const hint = drag.x > 40 ? "like" : drag.x < -40 ? "nope" : drag.y < -60 ? "later" : "";
  return (
    <div
      className={`card ${top ? "top" : "under"} ${drag.active ? "dragging" : ""}`}
      style={top ? { transform: `translate(${pos.x}px, ${pos.y}px) rotate(${rot}deg)`, opacity: leaving ? 0 : 1 } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {hint && <div className={`stamp ${hint}`}>{hint === "like" ? "DIVE IN" : hint === "nope" ? "NEVER" : "LATER"}</div>}
      <div className="card-meta">
        <span className="pill">{topic.category}</span>
        <span className={`pill ${topic.mode}`}>{topic.mode === "explore" ? "🧭 explore" : "🎯 for you"}</span>
      </div>
      {topic.origin && topic.origin.kind !== "ai" && (
        <div className="origin" onPointerDown={(e) => e.stopPropagation()}>
          🔥 {topic.origin.url ? <a href={topic.origin.url} target="_blank" rel="noreferrer">{topic.origin.label}</a> : topic.origin.label}
        </div>
      )}
      <h2>{topic.title}</h2>
      <p>{topic.teaser}</p>
      <div className="tags">{topic.tags.map((t) => <span key={t}>#{t}</span>)}</div>
      {top && (
        <div className="card-actions" onPointerDown={(e) => e.stopPropagation()}>
          <button className="round nope" title="Never show again" onClick={() => finish("disliked")}>✕</button>
          <button className="round later" title="Save for later" onClick={() => finish("saved")}>🔖</button>
          <button className="round like" title="Dive deeper" onClick={() => finish("liked")}>♥</button>
        </div>
      )}
    </div>
  );
}

export default function Discover() {
  const topics = useStore((s) => s.app!.topics);
  const deckLoading = useStore((s) => s.deckLoading);
  const deckError = useStore((s) => s.deckError);
  const lastDecision = useStore((s) => s.lastDecision);
  const pending = topics.filter((t) => t.status === "pending");
  // empty deck and nothing running: ask again (also retries after errors, with a pause)
  useEffect(() => {
    if (pending.length || deckLoading) return;
    const t = setTimeout(() => refillDeck(true), deckError ? 8000 : 300);
    return () => clearTimeout(t);
  }, [pending.length, deckLoading, deckError]);
  const liked = topics.filter((t) => t.status === "liked").length;

  return (
    <div className="discover">
      <header className="bar">
        <h1>Discover</h1>
        <div className="bar-actions">
          {lastDecision && <button className="ghost" onClick={undo}>↶ Undo</button>}
          <button className="ghost" onClick={() => go("tree")}>🌳 {liked}</button>
        </div>
      </header>
      <div className="deck">
        {pending.slice(0, 2).reverse().map((t, i, arr) => (
          <Card key={t.id} topic={t} top={i === arr.length - 1} onDecide={(d) => decide(t.id, d)} />
        ))}
        {!pending.length && (
          <div className="empty">
            {deckLoading ? (
              <>
                <div className="spinner" />
                <p>Finding new topics for you…</p>
              </>
            ) : deckError ? (
              <>
                <p className="error">{deckError}</p>
                <button className="primary" onClick={() => refillDeck(true)}>Try again</button>
              </>
            ) : (
              <button className="primary" onClick={() => refillDeck(true)}>Load topics</button>
            )}
          </div>
        )}
      </div>
      <p className="hint muted">Swipe right to dive in, left to never see it again, up to save for later.</p>
    </div>
  );
}
