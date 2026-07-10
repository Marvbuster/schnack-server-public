// Avatar: signiertes S3-Bild (Key → auth-aufgelöste URL) oder Initialen-Kreis.
import { useEffect, useMemo, useState } from "react";
import { resolveAvatarUrl } from "../../api/avatars";

// Schnack-CI: exakt die SenderColors-Palette der Apps (Android ui/theme/Color.kt).
const COLORS = [
  "#ff9800", "#00bcd4", "#e91e63", "#4db6ac", "#3f51b5",
  "#ffeb3b", "#9c27b0", "#009688", "#f44336", "#4caf50",
];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return "?";
  const last = parts[parts.length - 1]!;
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  return ((first[0] ?? "") + (last[0] ?? "")).toUpperCase();
}

function colorFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length] ?? COLORS[0]!;
}

interface Props {
  name: string;
  url?: string | null;
  size?: number;
  online?: boolean;
}

export default function Avatar({ name, url, size = 44, online }: Props) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!url) return;
    void resolveAvatarUrl(url).then((resolved) => {
      if (!cancelled) setSrc(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);

  const fallbackColor = useMemo(() => colorFor(name), [name]);

  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }}>
      {src ? (
        <img className="avatar-img" src={src} alt={name} />
      ) : (
        <span className="avatar-fallback" style={{ background: fallbackColor }}>
          {initials(name)}
        </span>
      )}
      {online != null && <span className={`avatar-dot ${online ? "is-online" : ""}`} />}
    </span>
  );
}
