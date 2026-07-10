// Vollbild-Lightbox für ein entschlüsseltes Bild (Object-URL). Klick auf das Bild zoomt
// zwischen „einpassen" und 1:1 (scrollbar). Backdrop-Klick / ESC / ✕ schließt. Download-Button
// speichert den bereits entschlüsselten Blob lokal. Wird per Portal an <body> gehängt, damit
// das Overlay über der gesamten App liegt (unabhängig vom Chat-Scrollcontainer).
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { downloadObjectUrl } from "./download";

interface Props {
  url: string;
  filename: string;
  onClose: () => void;
}

export default function Lightbox({ url, filename, onClose }: Props) {
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <button
          className="lightbox-btn"
          title="Herunterladen"
          aria-label="Herunterladen"
          onClick={() => downloadObjectUrl(url, filename)}
        >
          ⤓
        </button>
        <button className="lightbox-btn" title="Schließen" aria-label="Schließen" onClick={onClose}>
          ✕
        </button>
      </div>
      <img
        className={`lightbox-img${zoomed ? " zoomed" : ""}`}
        src={url}
        alt=""
        onClick={(e) => {
          e.stopPropagation();
          setZoomed((z) => !z);
        }}
      />
    </div>,
    document.body,
  );
}
