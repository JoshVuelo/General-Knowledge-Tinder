import { useState } from "react";
import { addNote } from "../store";

export default function QuickThought({ topicId }: { topicId?: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await addNote(text, topicId);
      setText("");
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="fab" title="Quick thought" onClick={() => setOpen(true)}>💡</button>
      {open && (
        <div className="sheet-backdrop" onClick={() => setOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3>Quick thought</h3>
            <p className="muted">An idea this sparked? It steers future topics and becomes a node in your tree.</p>
            <textarea autoFocus rows={3} placeholder="e.g. Tattoo art, how styles spread across cultures" value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); }} />
            <div className="row">
              <button className="ghost" onClick={() => setOpen(false)}>Cancel</button>
              <button className="primary" disabled={busy || !text.trim()} onClick={save}>{busy ? "Saving…" : "Save thought"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
