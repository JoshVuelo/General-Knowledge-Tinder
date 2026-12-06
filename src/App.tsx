import { useEffect, useState } from "react";
import { api, getPasscode, setPasscode } from "./api";
import { load, useStore } from "./store";
import { go, useRoute } from "./router";
import Discover from "./components/Discover";
import Saved from "./components/Saved";
import Library from "./components/Library";
import TreeView from "./components/TreeView";
import SettingsView from "./components/SettingsView";
import TopicView from "./components/TopicView";
import QuickThought from "./components/QuickThought";

const TABS = [
  { name: "discover", label: "Discover", icon: "🃏" },
  { name: "saved", label: "Later", icon: "🔖" },
  { name: "library", label: "Library", icon: "📚" },
  { name: "tree", label: "Tree", icon: "🌳" },
  { name: "settings", label: "Settings", icon: "⚙️" },
] as const;

function Login({ error }: { error: string | null }) {
  const [code, setCode] = useState("");
  return (
    <div className="login">
      <div className="logo">🌳</div>
      <h1>Knowledge Swipe</h1>
      <p className="muted">Enter your passcode to open your Tree of Knowledge.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPasscode(code.trim());
          load();
        }}
      >
        <input type="password" autoFocus placeholder="Passcode" value={code} onChange={(e) => setCode(e.target.value)} />
        <button className="primary" type="submit">Open</button>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

export default function App() {
  const route = useRoute();
  const app = useStore((s) => s.app);
  const loading = useStore((s) => s.loading);
  const authError = useStore((s) => s.authError);
  const toast = useStore((s) => s.toast);
  const topicId = route.name === "topic" ? route.id : undefined;

  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .health()
      .then((h) => setOpen(!h.passcodeSet))
      .catch(() => setOpen(false))
      .finally(() => load());
  }, []);

  if (open === null) return <div className="center muted">Loading…</div>;
  if (!app && authError === "Wrong passcode") return <Login error={getPasscode() ? authError : null} />;
  if (!app && authError) return <div className="center"><p className="error">{authError}</p><button className="primary" onClick={() => load()}>Retry</button></div>;
  if (!app) return <div className="center muted">{loading ? "Loading…" : "Could not load."}</div>;

  return (
    <div className={`app ${route.name === "tree" ? "wide" : ""}`}>
      <main>
        {route.name === "discover" && <Discover />}
        {route.name === "saved" && <Saved />}
        {route.name === "library" && <Library />}
        {route.name === "tree" && <TreeView />}
        {route.name === "settings" && <SettingsView />}
        {route.name === "topic" && <TopicView id={route.id} />}
      </main>
      <QuickThought topicId={topicId} />
      {toast && (
        <div className="toast" onClick={() => toast.topicId && go(`topic/${toast.topicId}`)}>
          {toast.text}
          {toast.topicId && <span className="link"> Open</span>}
        </div>
      )}
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.name} className={route.name === t.name ? "active" : ""} onClick={() => go(t.name)}>
            <span>{t.icon}</span>
            <small>{t.label}</small>
          </button>
        ))}
      </nav>
    </div>
  );
}
