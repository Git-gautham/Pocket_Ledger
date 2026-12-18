"use client";

import { useState } from "react";
import { Copy, Image as ImageIcon } from "lucide-react";
import { Button } from "@/components/ui";

/** FR-REI-4: the summary as text (clipboard) and as a PNG drawn on demand. */
export function ClaimSummary({ name, text }: { name: string; text: string }) {
  const [msg, setMsg] = useState<string | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMsg("Copied");
    } catch {
      setMsg("Couldn't copy here; open \"Show the text\" and copy it from there");
    }
  };

  const image = async () => {
    const lines = text.split("\n");
    const scale = 2, pad = 28, lh = 26, width = 560;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = (pad * 2 + lh * lines.length + 20) * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, canvas.height / scale);
    ctx.fillStyle = "#047857";
    ctx.fillRect(0, 0, width, 6);
    ctx.textBaseline = "top";
    lines.forEach((line, i) => {
      const bold = i === 0 || line.startsWith("Total");
      ctx.font = `${bold ? "600 17px" : "15px"} system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.fillStyle = bold ? "#111827" : "#374151";
      ctx.fillText(line, pad, pad + 10 + i * lh, width - pad * 2);
    });
    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/png"));
    if (!blob) return setMsg("Couldn't draw the image");
    const file = new File([blob], `${name.toLowerCase().replace(/\W+/g, "-")}-owes.png`, { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `${name} owes` });
        return;
      } catch {
        /* cancelled: fall back to a download */
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    setMsg("Image saved");
  };

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={copy}>
          <Copy className="size-4" aria-hidden /> Copy summary
        </Button>
        <Button size="sm" variant="ghost" onClick={image}>
          <ImageIcon className="size-4" aria-hidden /> Save as image
        </Button>
        {msg && (
          <span role="status" className="text-xs text-muted">
            {msg}
          </span>
        )}
      </div>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-muted">Show the text</summary>
        <pre className="mt-2 whitespace-pre-wrap rounded-xl bg-surface-2 p-3 font-sans text-sm select-all">{text}</pre>
      </details>
    </div>
  );
}
