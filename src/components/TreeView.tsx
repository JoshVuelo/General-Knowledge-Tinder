import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { hierarchy, tree as d3tree } from "d3-hierarchy";
import { regroup, treePatch, useStore } from "../store";
import { go } from "../router";
import type { AppState } from "../types";

type Kind = "root" | "branch" | "topic" | "note" | "question";
type Data = { label: string; kind: Kind; color: string; depth: number; topicId?: string };

const PALETTE = ["#7c9cff", "#ff9f6e", "#5fd3a5", "#e879f9", "#facc15", "#38bdf8", "#f87171", "#a3e635", "#c4b5fd", "#fb923c"];
const UNSORTED = "b__unsorted";

function MapNode({ data }: NodeProps<Node<Data>>) {
  return (
    <div className={`tnode ${data.kind}`} style={{ borderColor: data.color, ...(data.kind === "branch" ? { background: data.color + "22" } : {}) }}>
      <Handle type="target" position={Position.Top} className="center-handle" />
      {data.kind === "note" && "💡 "}
      {data.kind === "question" && "🕳 "}
      {data.label}
      <Handle type="source" position={Position.Bottom} className="center-handle" />
    </div>
  );
}
const nodeTypes = { map: MapNode };

interface G {
  id: string;
  parent: string | null;
  kind: Kind;
  label: string;
  topicId?: string;
}

function buildGraph(app: AppState): G[] {
  const { tree } = app;
  const branchIds = new Set(tree.branches.map((b) => b.id));
  const g: G[] = [{ id: "root", parent: null, kind: "root", label: "You" }];
  for (const b of tree.branches) g.push({ id: b.id, parent: b.parent && branchIds.has(b.parent) ? b.parent : "root", kind: "branch", label: b.label });
  const liked = app.topics.filter((t) => t.status === "liked");
  const likedIds = new Set(liked.map((t) => t.id));
  let unsorted = false;
  const branchOf = (id: string) => (tree.assign[id] && branchIds.has(tree.assign[id]) ? tree.assign[id] : null);
  for (const t of liked) {
    const b = branchOf(t.id);
    if (!b) unsorted = true;
    g.push({ id: t.id, parent: b || UNSORTED, kind: "topic", label: t.title, topicId: t.id });
  }
  for (const n of app.notes) {
    let p = branchOf(n.id);
    if (!p && n.topicId && likedIds.has(n.topicId)) p = n.topicId;
    if (!p) unsorted = true;
    g.push({ id: n.id, parent: p || UNSORTED, kind: "note", label: n.text.length > 60 ? n.text.slice(0, 57) + "…" : n.text });
  }
  for (const q of app.questions) {
    if (!likedIds.has(q.topicId)) continue;
    g.push({ id: "q:" + q.id, parent: q.topicId, kind: "question", label: q.text.length > 50 ? q.text.slice(0, 47) + "…" : q.text, topicId: q.topicId });
  }
  if (unsorted) g.push({ id: UNSORTED, parent: "root", kind: "branch", label: "New (not grouped yet)" });
  return g;
}

function layout(g: G[]): Map<string, { x: number; y: number; depth: number; top: string }> {
  const root = hierarchy<G>(g[0], (d) => g.filter((c) => c.parent === d.id));
  const depth = root.height || 1;
  const leaves = root.leaves().length;
  const radius = Math.max(150 * depth, (leaves * 64) / (2 * Math.PI));
  d3tree<G>()
    .size([2 * Math.PI, radius])
    .separation((a, b) => (a.parent === b.parent ? 1 : 2) / Math.max(1, a.depth))(root);
  const out = new Map<string, { x: number; y: number; depth: number; top: string }>();
  root.each((n: any) => {
    const a = n.x - Math.PI / 2;
    const top = n.ancestors().reverse()[1]?.data.id || "root";
    out.set(n.data.id, { x: Math.cos(a) * n.y, y: Math.sin(a) * n.y, depth: n.depth, top });
  });
  return out;
}

function Flow() {
  const app = useStore((s) => s.app!);
  const clustering = useStore((s) => s.clustering);
  const rf = useReactFlow();
  const [selected, setSelected] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [nodes, setNodes] = useState<Node<Data>[]>([]);
  const dragStart = useRef<Map<string, { x: number; y: number }>>(new Map());

  const graph = useMemo(() => buildGraph(app), [app]);
  const auto = useMemo(() => layout(graph), [graph]);

  const tops = graph.filter((x) => x.parent === "root").map((x) => x.id);
  const colorOf = (top: string) => (top === "root" ? "#e5e7eb" : top === UNSORTED ? "#9ca3af" : PALETTE[tops.indexOf(top) % PALETTE.length]);

  useEffect(() => {
    setNodes(
      graph.map((n) => {
        const a = auto.get(n.id)!;
        const pos = app.tree.positions[n.id] || { x: a.x, y: a.y };
        return {
          id: n.id,
          type: "map",
          position: pos,
          origin: [0.5, 0.5],
          selected: n.id === selected,
          data: { label: n.label, kind: n.kind, color: colorOf(a.top), depth: a.depth, topicId: n.topicId },
        };
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, auto, app.tree.positions]);

  const edges: Edge[] = useMemo(
    () =>
      graph
        .filter((n) => n.parent)
        .map((n) => ({
          id: `${n.parent}->${n.id}`,
          source: n.parent!,
          target: n.id,
          type: "straight",
          style: { stroke: colorOf(auto.get(n.id)!.top), strokeWidth: n.kind === "branch" ? 2.5 : 1.5, strokeDasharray: n.kind === "note" || n.kind === "question" ? "4 4" : undefined },
        })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, auto],
  );

  // auto-group new interests once when the tree opens
  const triedAuto = useRef(false);
  useEffect(() => {
    if (triedAuto.current) return;
    triedAuto.current = true;
    if (graph.some((n) => n.id === UNSORTED) && graph.filter((n) => n.kind === "topic" || n.kind === "note").length >= 2) regroup();
  }, [graph]);

  const descendants = useCallback(
    (id: string): string[] => {
      const kids = graph.filter((n) => n.parent === id).map((n) => n.id);
      return kids.flatMap((k) => [k, ...descendants(k)]);
    },
    [graph],
  );

  const onNodeDragStart = (_: any, node: Node<Data>) => {
    dragStart.current = new Map(nodes.filter((n) => [node.id, ...descendants(node.id)].includes(n.id)).map((n) => [n.id, { ...n.position }]));
  };
  const onNodeDrag = (_: any, node: Node<Data>) => {
    const s0 = dragStart.current.get(node.id);
    if (!s0 || node.data.kind === "topic" || node.data.kind === "note" || node.data.kind === "question") return;
    const dx = node.position.x - s0.x, dy = node.position.y - s0.y;
    setNodes((ns) => ns.map((n) => (n.id !== node.id && dragStart.current.has(n.id) ? { ...n, position: { x: dragStart.current.get(n.id)!.x + dx, y: dragStart.current.get(n.id)!.y + dy } } : n.id === node.id ? { ...n, position: node.position } : n)));
  };
  const onNodeDragStop = (_: any, node: Node<Data>) => {
    const moved: Record<string, { x: number; y: number }> = { [node.id]: node.position };
    const s0 = dragStart.current.get(node.id);
    if (s0 && node.data.kind !== "topic" && node.data.kind !== "note") {
      const dx = node.position.x - s0.x, dy = node.position.y - s0.y;
      for (const [id, p] of dragStart.current) if (id !== node.id) moved[id] = { x: p.x + dx, y: p.y + dy };
    }
    // dropped onto a branch? -> move it there
    const hit = rf
      .getIntersectingNodes(node)
      .find((n) => n.id !== node.id && ((n.data as Data).kind === "branch" || (n.data as Data).kind === "root") && n.id !== UNSORTED);
    const patch: Record<string, unknown> = { positions: moved };
    if (hit && (node.data.kind === "topic" || node.data.kind === "note") && hit.id !== "root") {
      patch.assign = { [node.id]: hit.id };
    } else if (hit && node.data.kind === "branch" && node.id !== UNSORTED && !descendants(node.id).includes(hit.id)) {
      patch.branchParent = { id: node.id, parent: hit.id === "root" ? null : hit.id };
    }
    treePatch(patch, (t) => {
      const next = { ...t, positions: { ...t.positions, ...moved } };
      if (patch.assign) next.assign = { ...t.assign, ...(patch.assign as any) };
      if (patch.branchParent) {
        const bp = patch.branchParent as { id: string; parent: string | null };
        next.branches = t.branches.map((b) => (b.id === bp.id ? { ...b, parent: bp.parent, manual: true } : b));
      }
      return next;
    });
  };

  const selBranch = app.tree.branches.find((b) => b.id === selected);

  return (
    <div className="tree-wrap">
      <div className="tree-toolbar">
        <button className="small" disabled={clustering} onClick={() => regroup()}>{clustering ? "Grouping…" : "✨ Regroup with AI"}</button>
        <button className="small" onClick={() => treePatch({ resetPositions: true }, (t) => ({ ...t, positions: {} }))}>↺ Auto layout</button>
        <button className="small" onClick={() => rf.fitView({ padding: 0.2, duration: 300 })}>⤢ Fit</button>
        <form className="inline" onSubmit={(e) => {
          e.preventDefault();
          if (!nameInput.trim()) return;
          if (selBranch) treePatch({ renameBranch: { id: selBranch.id, label: nameInput.trim() } });
          else treePatch({ newBranch: { label: nameInput.trim(), parent: null } });
          setNameInput("");
        }}>
          <input placeholder={selBranch ? `Rename "${selBranch.label}"` : "New branch name"} value={nameInput} onChange={(e) => setNameInput(e.target.value)} />
          <button className="small" type="submit">{selBranch ? "Rename" : "+ Branch"}</button>
        </form>
      </div>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={(changes) => {
          // only handle drag position + selection changes locally
          setNodes((ns) =>
            ns.map((n) => {
              const c: any = changes.find((x: any) => x.id === n.id);
              if (!c) return n;
              if (c.type === "position" && c.position) return { ...n, position: c.position };
              if (c.type === "select") return { ...n, selected: c.selected };
              return n;
            }),
          );
        }}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={(_, n) => {
          const d = n.data as Data;
          if (d.kind === "branch" && n.id !== UNSORTED) setSelected(n.id === selected ? null : n.id);
          else setSelected(null);
        }}
        onNodeDoubleClick={(_, n) => {
          const d = n.data as Data;
          if (d.topicId) go(`topic/${d.topicId}`);
        }}
        onPaneClick={() => setSelected(null)}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1.2 }}
        minZoom={0.1}
      >
        <Background gap={28} color="#2a2f3a" />
        <Controls showInteractive={false} />
      </ReactFlow>
      <p className="tree-hint muted small" hidden={nodes.length > 6}>Double-tap a topic to open it. Drag a topic or thought onto a branch to move it there. Drag a branch to move it with its children.</p>
    </div>
  );
}

export default function TreeView() {
  const count = useStore((s) => s.app!.topics.filter((t) => t.status === "liked").length + s.app!.notes.length);
  return (
    <div className="page tree-page">
      <header className="bar"><h1>Tree of Knowledge</h1></header>
      {count === 0 ? <p className="muted pad">Swipe right on topics or save quick thoughts, and your tree starts growing here.</p> : <ReactFlowProvider><Flow /></ReactFlowProvider>}
    </div>
  );
}
