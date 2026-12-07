/**
 * Voice input for the feedback bar — the browser's built-in Web Speech API
 * (SpeechRecognition). Client-side only, free, no server or model call.
 *
 * Continuous dictation: final results are appended to the bar, interim results
 * are shown as they come. Submitting stays a manual action (Enter / Go), so a
 * mishear can never fire a line. Hidden when the browser has no recogniser.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type RecognitionAlternative = { transcript: string };
type RecognitionResult = { isFinal: boolean; 0: RecognitionAlternative; length: number };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type RecognitionCtor = new () => Recognition;

export function speechRecognitionCtor(win: Window = window): RecognitionCtor | null {
  const w = win as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/** Joins dictated text onto what is already in the bar with a single space. */
export function appendDictation(current: string, finalText: string): string {
  const addition = finalText.replace(/\s+/g, " ").trim();
  if (!addition) return current;
  const base = current.replace(/\s+$/, "");
  return base ? `${base} ${addition}` : addition;
}

export function MicButton(props: {
  /** Current bar text, so dictation appends rather than replaces. */
  value: string;
  /** Called with the committed bar text (final results only). */
  onCommit: (next: string) => void;
  /** Called with the interim (not yet final) phrase, or "" when none. */
  onInterim: (interim: string) => void;
  disabled?: boolean;
  lang?: string;
}) {
  const Ctor = speechRecognitionCtor();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string>("");
  const recogniser = useRef<Recognition | null>(null);
  const valueRef = useRef(props.value);
  valueRef.current = props.value;
  const wantListening = useRef(false);

  useEffect(() => () => {
    wantListening.current = false;
    recogniser.current?.abort();
  }, []);

  if (!Ctor) return null;

  const stop = () => {
    wantListening.current = false;
    recogniser.current?.stop();
    setListening(false);
    props.onInterim("");
  };

  const start = () => {
    setError("");
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = props.lang || navigator.language || "en-AU";
    rec.onresult = (event) => {
      let interim = "";
      let finals = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript || "";
        if (result.isFinal) finals += ` ${transcript}`;
        else interim += ` ${transcript}`;
      }
      if (finals.trim()) {
        const next = appendDictation(valueRef.current, finals);
        valueRef.current = next;
        props.onCommit(next);
      }
      props.onInterim(interim.trim());
    };
    rec.onerror = (event) => {
      const code = event?.error || "error";
      if (code === "no-speech" || code === "aborted") return;
      setError(code === "not-allowed" ? "Microphone blocked — allow it in the browser." : `Mic: ${code}`);
      wantListening.current = false;
      setListening(false);
    };
    // Browsers end a continuous session after silence; restart while the operator still wants it on.
    rec.onend = () => {
      if (wantListening.current) {
        try { rec.start(); } catch { setListening(false); wantListening.current = false; }
      } else {
        setListening(false);
      }
    };
    recogniser.current = rec;
    wantListening.current = true;
    try {
      rec.start();
      setListening(true);
    } catch {
      setError("Could not start the microphone.");
      wantListening.current = false;
    }
  };

  return (
    <span className="flex items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant={listening ? "destructive" : "outline"}
        onClick={() => (listening ? stop() : start())}
        disabled={props.disabled}
        aria-pressed={listening}
        aria-label={listening ? "Stop dictation" : "Dictate into the feedback bar"}
        title={listening ? "Listening — click to stop. Nothing is sent until you press Go." : "Dictate (browser speech recognition, free). Nothing is sent until you press Go."}
        data-testid="concept-board-mic"
      >
        {listening ? "■ Listening" : "🎤"}
      </Button>
      {error ? <span className="text-xs text-destructive">{error}</span> : null}
    </span>
  );
}
