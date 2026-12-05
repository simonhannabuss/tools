"use client";

import { useState } from "react";

/** Small "Copy" button for pasting titles, descriptions and tags into Rumble, BitChute or Substack. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn secondary"
      style={{ padding: "4px 10px", fontSize: 12 }}
      disabled={!text}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          // Older browsers / insecure context: fall back to a prompt the user can copy from.
          window.prompt("Copy this:", text);
        }
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "✓ Copied" : `Copy ${label}`}
    </button>
  );
}
