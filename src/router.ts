import { useEffect, useState } from "react";

export type Route =
  | { name: "discover" }
  | { name: "saved" }
  | { name: "library" }
  | { name: "tree" }
  | { name: "settings" }
  | { name: "topic"; id: string; ask?: string };

export function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === "topic" && parts[1]) return { name: "topic", id: parts[1] };
  if (["saved", "library", "tree", "settings"].includes(parts[0])) return { name: parts[0] as any };
  return { name: "discover" };
}

export function go(path: string) {
  location.hash = "#/" + path;
}

export function useRoute(): Route {
  const [r, setR] = useState(() => parse(location.hash));
  useEffect(() => {
    const h = () => {
      setR(parse(location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  return r;
}
