import { useEffect, useState } from "react";
import { api, clearPasscode } from "../api";
import { decide, refreshTrends, saveSettings, toast, useStore } from "../store";

export default function SettingsView() {
  const settings = useStore((s) => s.app!.settings);
  const topics = useStore((s) => s.app!.topics);
  const [ratio, setRatio] = useState(Math.round(settings.exploreRatio * 100));
  const [about, setAbout] = useState(settings.aboutMe);
  const [health, setHealth] = useState<Awaited<ReturnType<typeof api.health>> | null>(null);
  const [showRejected, setShowRejected] = useState(false);
  const [trends, setTrends] = useState<Awaited<ReturnType<typeof api.trendStatus>> | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.trendStatus().then(setTrends).catch(() => {});
  }, []);
  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
  }, []);
  const rejected = topics.filter((t) => t.status === "disliked").reverse();
  const stats = {
    liked: topics.filter((t) => t.status === "liked").length,
    saved: topics.filter((t) => t.status === "saved").length,
    rejected: rejected.length,
  };

  return (
    <div className="page">
      <header className="bar"><h1>Settings</h1></header>

      <section className="setting">
        <h3>Exploration vs. your interests</h3>
        <p className="muted small">How many new cards are pure exploration across all fields versus close to what you liked.</p>
        <input type="range" min={0} max={100} step={10} value={ratio} onChange={(e) => setRatio(Number(e.target.value))}
          onPointerUp={() => saveSettings({ exploreRatio: ratio / 100 })} onKeyUp={() => saveSettings({ exploreRatio: ratio / 100 })} />
        <div className="row spread small"><span>🧭 {ratio}% explore</span><span>🎯 {100 - ratio}% for you</span></div>
      </section>

      <section className="setting">
        <h3>About me</h3>
        <p className="muted small">Used for the "What it could mean for you" part. For example where you live, your job, your plans.</p>
        <textarea rows={4} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="e.g. Pilot based in Frankfurt, 1,500 hours, looking at European airlines" />
        <button className="small" disabled={about === settings.aboutMe} onClick={() => saveSettings({ aboutMe: about })}>Save</button>
      </section>

      <section className="setting">
        <h3>Stats</h3>
        <p className="small">♥ {stats.liked} dove in · 🔖 {stats.saved} saved · ✕ {stats.rejected} never again</p>
        <button className="link-btn" onClick={() => setShowRejected(!showRejected)}>{showRejected ? "▾" : "▸"} Rejected topics</button>
        {showRejected && (
          <ul className="list">
            {rejected.map((t) => (
              <li key={t.id} className="item">
                <div className="item-main"><span>{t.title}</span></div>
                <button className="small" onClick={() => decide(t.id, "saved")}>Restore</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="setting">
        <h3>Trend sources</h3>
        <p className="muted small">Ideas come from what is trending right now, collected daily without AI. TikTok and Instagram have no free public access, so they are not used.</p>
        {trends ? (
          <>
            <p className="small">
              {trends.items} items ({trends.unused} unused) · {trends.updatedAt ? "updated " + new Date(trends.updatedAt).toLocaleString() : "not collected yet"}
              {!trends.youtube && <><br /><span className="muted">YouTube trending is off (needs a free YOUTUBE_API_KEY).</span></>}
            </p>
            <ul className="src-list">{Object.entries(trends.sources).sort().map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul>
          </>
        ) : <p className="muted small">Checking…</p>}
        <button className="small" disabled={busy} onClick={async () => {
          setBusy(true);
          await refreshTrends(trends?.parts || 4);
          setTrends(await api.trendStatus().catch(() => trends));
          setBusy(false);
          toast("Trends refreshed");
        }}>{busy ? "Collecting…" : "↻ Refresh trends now"}</button>
      </section>

      <section className="setting">
        <h3>AI and sources</h3>
        {health ? (
          <p className="small">
            Model: <b>{health.provider}</b>
            {!health.ai && <span className="error"> · No AI key set (GEMINI_API_KEY)</span>}
            <br />Sources: Google News, Bing News, GDELT, Wikipedia, Reddit, Hacker News{health.tavily ? ", Tavily web search" : ""}
          </p>
        ) : <p className="muted small">Checking…</p>}
      </section>

      {health?.passcodeSet && <button className="ghost" onClick={() => { clearPasscode(); location.reload(); }}>Log out on this device</button>}
    </div>
  );
}
