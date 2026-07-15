// Zeigt die (entschlüsselten) Medien einer Nachricht. Der Media-Key wird EINMAL aus dem
// encMediaKey der Nachricht abgeleitet, dann jedes Medium geladen + entschlüsselt (Object-URL).
// Bilder → <img>, Videos → <video controls>. Ohne Media-Items/Key → dezenter Platzhalter.
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { loadDecryptedMedia } from "../../api/media";
import { decryptIncomingMediaKey } from "../../crypto/messages";
import { useAuthStore } from "../../store/authStore";
import type { ChatMessage } from "../../store/chatHelpers";
import { mediaPlaceholderKey } from "../../store/chatHelpers";
import Lightbox from "./Lightbox";
import { downloadObjectUrl, mediaFilename } from "./download";

function isVideo(mime: string | null): boolean {
  return !!mime && mime.startsWith("video/");
}

export default function MediaView({ msg }: { msg: ChatMessage }) {
  const { t } = useI18n();
  const identityPriv = useAuthStore((s) => s.identityPriv);
  const [urls, setUrls] = useState<Record<string, string | null>>({});
  const [failed, setFailed] = useState(false);
  // Offene Lightbox: { url, filename } oder null. Nur für Bilder (Videos haben Inline-Controls).
  const [lightbox, setLightbox] = useState<{ url: string; filename: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!identityPriv || !msg.encMediaKey || msg.media.length === 0) return;

    void (async () => {
      const mediaKey = await decryptIncomingMediaKey(msg, identityPriv);
      if (!mediaKey) {
        if (!cancelled) setFailed(true);
        return;
      }
      for (const item of msg.media) {
        const url = await loadDecryptedMedia(item.imageId, "original", mediaKey, item.mimeType);
        if (cancelled) return;
        setUrls((prev) => ({ ...prev, [item.id]: url }));
      }
    })();

    return () => {
      cancelled = true;
    };
    // msg.id genügt als Identität; media/encMediaKey ändern sich pro Nachricht nicht.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msg.id, identityPriv]);

  // Eigenes gerade gesendetes Medium: lokalen Preview direkt zeigen (kein Decrypt/Download).
  if (msg.localPreviewUrl) {
    const mime = msg.media[0]?.mimeType ?? null;
    const filename = mediaFilename(msg.media[0]?.imageId ?? msg.id, mime);
    return (
      <div className="bubble-media-grid">
        <div className={`bubble-media-wrap${msg.pending ? " sending" : ""}`}>
          {isVideo(mime) ? (
            <video className="bubble-media-item" src={msg.localPreviewUrl} controls preload="metadata" />
          ) : (
            <img
              className="bubble-media-item bubble-media-clickable"
              src={msg.localPreviewUrl}
              alt=""
              onClick={() => setLightbox({ url: msg.localPreviewUrl!, filename })}
            />
          )}
          {msg.pending && <div className="bubble-media-sending" />}
        </div>
        {lightbox && (
          <Lightbox url={lightbox.url} filename={lightbox.filename} onClose={() => setLightbox(null)} />
        )}
      </div>
    );
  }

  if (msg.media.length === 0 || failed) {
    return <div className="bubble-media">{t(mediaPlaceholderKey(msg.type))}</div>;
  }

  return (
    <>
      <div className="bubble-media-grid">
        {msg.media.map((item) => {
          const url = urls[item.id];
          if (url === undefined) {
            return <div key={item.id} className="bubble-media-loading" />;
          }
          if (url === null) {
            return (
              <div key={item.id} className="bubble-media">
                {t(mediaPlaceholderKey(msg.type))}
              </div>
            );
          }
          const filename = mediaFilename(item.imageId, item.mimeType);
          return (
            <div key={item.id} className="bubble-media-wrap">
              {isVideo(item.mimeType) ? (
                <video className="bubble-media-item" src={url} controls preload="metadata" />
              ) : (
                <img
                  className="bubble-media-item bubble-media-clickable"
                  src={url}
                  alt=""
                  loading="lazy"
                  onClick={() => setLightbox({ url, filename })}
                />
              )}
              <button
                className="bubble-media-download"
                title={t("media.download")}
                aria-label={t("media.download")}
                onClick={(e) => {
                  e.stopPropagation();
                  downloadObjectUrl(url, filename);
                }}
              >
                ⤓
              </button>
            </div>
          );
        })}
      </div>
      {lightbox && (
        <Lightbox url={lightbox.url} filename={lightbox.filename} onClose={() => setLightbox(null)} />
      )}
    </>
  );
}
