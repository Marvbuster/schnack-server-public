// Nachrichten-Eingabe. Enter = Senden (Shift+Enter = Zeilenumbruch). Typing-Signale.
import { type ChangeEvent, useEffect, useRef, useState } from "react";

interface Props {
  onSend: (text: string) => void;
  onSendMedia: (file: File) => void;
  onTyping: (isTyping: boolean) => void;
}

export default function Composer({ onSend, onSendMedia, onTyping }: Props) {
  const [text, setText] = useState("");
  const typingRef = useRef(false);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const pickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onSendMedia(file);
    e.target.value = ""; // gleiche Datei erneut wählbar
  };

  const setTyping = (on: boolean) => {
    if (typingRef.current === on) return;
    typingRef.current = on;
    onTyping(on);
  };

  useEffect(() => {
    return () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      if (typingRef.current) onTyping(false);
    };
  }, [onTyping]);

  const handleChange = (v: string) => {
    setText(v);
    if (v.trim()) {
      setTyping(true);
      if (stopTimer.current) clearTimeout(stopTimer.current);
      stopTimer.current = setTimeout(() => setTyping(false), 2500);
    } else {
      setTyping(false);
    }
  };

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    onSend(body);
    setText("");
    setTyping(false);
  };

  return (
    <div className="composer">
      <input
        ref={fileRef}
        type="file"
        accept="image/*,video/*"
        hidden
        onChange={pickFile}
      />
      <button
        className="composer-attach"
        onClick={() => fileRef.current?.click()}
        aria-label="Bild oder Video anhängen"
        title="Bild oder Video anhängen"
      >
        +
      </button>
      <textarea
        className="composer-input"
        placeholder="Nachricht"
        rows={1}
        value={text}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <button className="composer-send" onClick={submit} disabled={!text.trim()} aria-label="Senden">
        ➤
      </button>
    </div>
  );
}
