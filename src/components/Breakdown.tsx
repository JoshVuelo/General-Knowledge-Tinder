import { Fragment, useState } from "react";
import type { Breakdown as B, Source } from "../types";

const KIND_LABEL: Record<string, { en: string; de: string }> = {
  "single-source": { en: "Single source", de: "Einzelquelle" },
  opinion: { en: "Opinion", de: "Meinung" },
  disputed: { en: "Disputed", de: "Umstritten" },
  speculation: { en: "Speculation", de: "Spekulation" },
  community: { en: "Community voice", de: "Community-Stimme" },
};

const T = {
  en: {
    core: "Core of truth", coreHint: "Reported by at least 2 independent outlets",
    persp: "Other perspectives", perspHint: "Not fully verified, shown for a wider view",
    key: "Key points", why: "Why it matters", you: "What it could mean for you",
    timeline: "Recent timeline", open: "Open questions", sources: "Sources", outlets: "outlets",
  },
  de: {
    core: "Gesicherter Kern", coreHint: "Von mindestens 2 unabhängigen Medien berichtet",
    persp: "Weitere Perspektiven", perspHint: "Nicht vollständig verifiziert, für einen breiteren Blick",
    key: "Kernpunkte", why: "Warum es wichtig ist", you: "Was es für dich bedeuten kann",
    timeline: "Zeitleiste", open: "Offene Fragen", sources: "Quellen", outlets: "Medien",
  },
};

/** Render text with [S1] / [S1, S4] citations as links. */
export function Cited({ text, sources }: { text: string; sources: Source[] }) {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const parts = text.split(/(\[S\d+(?:\s*[,;]\s*S\d+)*\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = p.match(/^\[(.+)\]$/);
        if (!m) return <Fragment key={i}>{p}</Fragment>;
        const ids = m[1].split(/[,;]/).map((x) => x.trim());
        return (
          <sup key={i} className="cite">
            {ids.map((id) => {
              const s = byId.get(id);
              return s ? (
                <a key={id} href={s.url} target="_blank" rel="noreferrer" title={`${s.outlet}: ${s.title}`}>
                  {id.slice(1)}
                </a>
              ) : null;
            })}
          </sup>
        );
      })}
    </>
  );
}

function Chips({ ids, sources }: { ids: string[]; sources: Source[] }) {
  const byId = new Map(sources.map((s) => [s.id, s]));
  return (
    <span className="chips">
      {ids.map((id) => {
        const s = byId.get(id);
        if (!s) return null;
        return (
          <a key={id} className={`chip ${s.type}`} href={s.url} target="_blank" rel="noreferrer" title={s.title}>
            {s.outlet.length > 22 ? s.domain : s.outlet}
          </a>
        );
      })}
    </span>
  );
}

export default function Breakdown({ b, onRabbitHole, compact }: { b: B; onRabbitHole?: (q: string) => void; compact?: boolean }) {
  const t = T[b.language] || T.en;
  const [showSources, setShowSources] = useState(false);
  const paras = (s: string) => s.split(/\n+/).filter(Boolean).map((p, i) => <p key={i}><Cited text={p} sources={b.sources} /></p>);
  return (
    <div className={`breakdown ${compact ? "compact" : ""}`}>
      <div className="meta-line muted">
        {b.stats.sources} {t.sources.toLowerCase()} · {b.stats.outlets} {t.outlets} · {Object.entries(b.stats.languages).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(" / ")} · {new Date(b.generatedAt).toLocaleDateString()}
      </div>
      {b.answer ? <div className="answer">{paras(b.answer)}</div> : <p className="tldr"><Cited text={b.tldr} sources={b.sources} /></p>}

      {b.coreFacts.length > 0 && (
        <section className="core">
          <h3>✅ {t.core}</h3>
          <p className="hint muted">{t.coreHint}</p>
          <ul>
            {b.coreFacts.map((f, i) => (
              <li key={i}>
                <span>{f.claim}</span>
                <div className="fact-meta"><span className="badge ok">{f.outlets} {t.outlets}</span><Chips ids={f.sources} sources={b.sources} /></div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {b.keyPoints.length > 0 && (
        <section>
          <h3>{t.key}</h3>
          {b.keyPoints.map((k, i) => (
            <div key={i} className="kp">
              <h4>{k.heading}</h4>
              <p><Cited text={k.text} sources={b.sources} /></p>
            </div>
          ))}
        </section>
      )}

      {b.perspectives.length > 0 && (
        <section className="persp">
          <h3>⚠️ {t.persp}</h3>
          <p className="hint muted">{t.perspHint}</p>
          <ul>
            {b.perspectives.map((p, i) => (
              <li key={i}>
                <span className={`badge ${p.kind}`}>{(KIND_LABEL[p.kind] || KIND_LABEL["single-source"])[b.language] || p.kind}</span>
                <span>{p.claim}</span>
                {p.note && <div className="muted small">{p.note}</div>}
                <Chips ids={p.sources} sources={b.sources} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {b.whyItMatters && <section><h3>{t.why}</h3>{paras(b.whyItMatters)}</section>}
      {b.impactOnYou && <section className="you"><h3>{t.you}</h3>{paras(b.impactOnYou)}</section>}

      {!compact && b.timeline.length > 0 && (
        <section>
          <h3>{t.timeline}</h3>
          <ul className="timeline">
            {b.timeline.map((e, i) => <li key={i}><b>{e.date}</b> {e.event}</li>)}
          </ul>
        </section>
      )}

      {b.openQuestions.length > 0 && (
        <section>
          <h3>{t.open}</h3>
          <ul>{b.openQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </section>
      )}

      {onRabbitHole && b.rabbitHoles.length > 0 && (
        <div className="holes">
          {b.rabbitHoles.map((r, i) => (
            <button key={i} className="hole" onClick={() => onRabbitHole(r.question)} title={r.question}>🕳 {r.title}</button>
          ))}
        </div>
      )}

      <button className="link-btn" onClick={() => setShowSources(!showSources)}>
        {showSources ? "▾" : "▸"} {t.sources} ({b.sources.length})
      </button>
      {showSources && (
        <ol className="sources">
          {b.sources.map((s) => (
            <li key={s.id} value={Number(s.id.slice(1))}>
              <span className={`chip ${s.type}`}>{s.type}</span> <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>
              <span className="muted"> · {s.outlet} · {s.lang}{s.date ? " · " + s.date.slice(0, 16) : ""}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
