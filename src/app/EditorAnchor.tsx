import { useEffect } from "react";

export function EditorAnchor({ anchor }: { anchor?: string }) {
  useEffect(() => {
    if (!anchor) return;
    const element = document.getElementById(anchor);
    element?.scrollIntoView({ block: "start" });
    element?.focus({ preventScroll: true });
  }, [anchor]);
  return null;
}
