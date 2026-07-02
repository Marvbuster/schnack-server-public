import { API_VERSION } from "@/lib/version";

// Mini-Status-Page für Self-Hoster: Das Installer-Banner verlinkt auf die
// Server-URL — vorher landete man hier auf einem 404. Bewusst schlicht und
// self-contained (keine Styles-Abhängigkeit, kein Client-JS): nur Orientierung,
// wo es weitergeht. Die App selbst spricht ausschließlich /api/*.
export const metadata = { title: "Schnack-Server" };

const box: React.CSSProperties = {
  minHeight: "100vh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "#0a0e1a",
  color: "#e8ecf4",
  fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
  padding: 24,
};

export default function Home() {
  return (
    <main style={box}>
      <div style={{ maxWidth: 520, textAlign: "center", lineHeight: 1.6 }}>
        <div style={{ fontSize: 48, marginBottom: 8 }}>✅</div>
        <h1 style={{ fontSize: 26, margin: "0 0 4px" }}>Schnack-Server läuft</h1>
        <p style={{ color: "#8b93a7", margin: "0 0 24px" }}>Version {API_VERSION}</p>
        <p style={{ margin: "0 0 8px" }}>
          Trage <strong>diese URL</strong> in der Schnack-App als Server-URL ein —
          mehr braucht es nicht.
        </p>
        <p style={{ color: "#8b93a7", fontSize: 14, margin: "0 0 28px" }}>
          Die App kommuniziert über <code>/api</code>; diese Seite ist nur die Standortbestimmung.
        </p>
        <p style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
          <a
            href="/admin"
            style={{
              background: "#2dd4bf",
              color: "#06281f",
              padding: "10px 22px",
              borderRadius: 10,
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            Admin-Console
          </a>
          <a
            href="https://github.com/Marvbuster/schnack-server-public"
            style={{
              border: "1px solid rgba(255,255,255,0.2)",
              color: "#e8ecf4",
              padding: "10px 22px",
              borderRadius: 10,
              textDecoration: "none",
            }}
          >
            Quellcode
          </a>
        </p>
      </div>
    </main>
  );
}
