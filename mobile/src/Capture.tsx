import { finishCapture } from "./evidence";
import { readDraft, saveDraft } from "./drafts";
import { App } from "@capacitor/app";
import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Images,
  Mail,
  ScanLine,
  FileUp,
  Mic,
  Check,
  RotateCcw,
  StopCircle,
  DoorOpen,
} from "lucide-react";
import {
  photograph,
  pickDocument,
  beginSpeech,
  endSpeech,
  cancelSpeech,
  feedback,
  type Media,
} from "./device";
import { saveRecord, type Proposal } from "./data";
import { recordSection } from "./manifest.mjs";
import { invoke } from "./transport";
export const modes = [
  "Take photo",
  "Scan room",
  "Scan receipt",
  "Upload document",
  "Speak",
  "Import email",
] as const;
export type Mode = (typeof modes)[number];
const icons = [Camera, DoorOpen, ScanLine, FileUp, Mic, Mail];
type Review = Proposal & { id: string; keep: boolean; saved: boolean };
export function Capture({
  user,
  ws,
  initial,
  onSaved,
}: {
  user: string;
  ws: string | null;
  initial?: Mode;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState<Mode>(initial ?? "Take photo"),
    [media, setMedia] = useState<Media[]>([]),
    [audio, setAudio] = useState(""),
    [original, setOriginal] = useState(""),
    [english, setEnglish] = useState("");
  const [recording, setRecording] = useState(false),
    [seconds, setSeconds] = useState(0),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [consent, setConsent] = useState(false),
    [review, setReview] = useState<Review[]>([]);
  const [draftReady, setDraftReady] = useState(false),
    [draftNotice, setDraftNotice] = useState("");
  const latest = useRef<string | null | undefined>(undefined),
    last = useRef<string | null | undefined>(undefined),
    discarded = useRef(false);
  useEffect(() => {
    let mounted = true;
    readDraft(user, ws)
      .then((raw) => {
        if (!mounted) return;
        if (raw) {
          const d = JSON.parse(raw);
          if (!modes.includes(d.mode) || !Array.isArray(d.media) || !Array.isArray(d.review))
            throw Error();
          setMode(d.mode);
          setMedia(d.media);
          setAudio(d.audio);
          setOriginal(d.original);
          setEnglish(d.english);
          setReview(d.review);
          last.current = raw;
          setDraftNotice("Restored your draft on this device. Review it before sending.");
        }
        setDraftReady(true);
      })
      .catch(() => {
        if (mounted) {
          setDraftReady(true);
          setDraftNotice("This device could not restore the last draft.");
        }
      });
    async function flush() {
      if (discarded.current || latest.current === undefined || latest.current === last.current)
        return;
      const snapshot = latest.current;
      last.current = snapshot;
      try {
        await saveDraft(user, ws, snapshot);
      } catch {
        if (last.current === snapshot) last.current = undefined;
        if (mounted)
          setDraftNotice("Draft storage is unavailable. Keep this screen open until you save.");
      }
    }
    const persist = () => {
      void flush();
    };
    window.addEventListener("matrixkeep-save-draft", persist);
    const listener = App.addListener("appStateChange", (s) => {
      if (!s.isActive) persist();
    });
    return () => {
      mounted = false;
      persist();
      window.removeEventListener("matrixkeep-save-draft", persist);
      void listener.then((h) => h.remove());
    };
  }, [user, ws]);
  useEffect(() => {
    if (!draftReady || discarded.current) return;
    latest.current =
      media.length || audio || original || review.length
        ? JSON.stringify({ mode, media, audio, original, english, review })
        : null;
    const t = setTimeout(() => window.dispatchEvent(new Event("matrixkeep-save-draft")), 250);
    return () => clearTimeout(t);
  }, [draftReady, mode, media, audio, original, english, review]);
  const alive = useRef(true),
    active = useRef(false),
    working = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (active.current) void cancelSpeech().catch(() => {});
    };
  }, []);
  async function task(label: string, fn: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : "Please try again.");
    } finally {
      working.current = false;
      if (alive.current) setBusy("");
    }
  }
  const stop = () =>
    task("Preparing recording", async () => {
      active.current = false;
      setRecording(false);
      setAudio(await endSpeech());
    });
  useEffect(() => {
    if (!recording) return;
    const start = Date.now();
    const t = setInterval(() => {
      const n = Math.floor((Date.now() - start) / 1000);
      setSeconds(n);
      if (n >= 115) void stop();
    }, 250);
    return () => clearInterval(t);
  }, [recording]);
  function reset(next: Mode) {
    if (
      (media.length || audio || review.length) &&
      !window.confirm("Discard this capture and start again?")
    )
      return;
    setMode(next);
    setMedia([]);
    setAudio("");
    setOriginal("");
    setEnglish("");
    setReview([]);
    setError("");
  }
  async function extract() {
    if (!consent) throw Error("Confirm AI processing before continuing.");
    const result = await invoke<{ records: Proposal[] }>("extractRecords", {
      workspaceId: ws,
      mode,
      referenceDate: new Date().toLocaleDateString("en-CA"),
      text: english || original,
      ...(media.length ? { image: media[0].url, fileName: media[0].name } : {}),
      ...(media.length > 1 ? { images: media.map((m) => m.url) } : {}),
    });
    if (!result.records?.length)
      throw Error("No records found. Retake the image or try a clearer document.");
    if (result.records.some((r) => !recordSection(r.section)))
      throw Error("This result contains a record type unavailable on mobile.");
    setReview(
      result.records.map((r) => ({ ...r, id: crypto.randomUUID(), keep: true, saved: false })),
    );
  }
  async function save() {
    for (const r of review.filter((x) => x.keep && !x.saved)) {
      await saveRecord(user, ws, { ...r, fields: r.fields.map((f) => [f.label, f.value]) }, true);
      setReview((prev) => prev.map((x) => (x.id === r.id ? { ...x, saved: true } : x)));
    }
    await finishCapture(
      user,
      ws,
      review.filter((x) => x.keep),
      media,
      mode,
    );
    discarded.current = true;
    await saveDraft(user, ws, null);
    await feedback();
    onSaved();
  }
  if (!draftReady)
    return (
      <p className="page" role="status">
        Opening capture…
      </p>
    );
  return (
    <section className="page">
      <p className="kicker">Capture</p>
      <h1>Add anything</h1>
      {draftNotice && <p role="status">{draftNotice}</p>}
      <div className="mode-grid">
        {modes.map((m, i) => {
          const Icon = icons[i];
          return (
            <button
              key={m}
              disabled={!!busy || recording || !!review.length}
              aria-pressed={m === mode}
              onClick={() => reset(m)}
            >
              <Icon size={21} />
              {m}
            </button>
          );
        })}
      </div>
      <div className="panel">
        <h2>{review.length ? "Review records" : mode}</h2>
        {!review.length && (
          <>
            {mode === "Import email" ? (
              <label>
                Order confirmation or e-receipt
                <textarea
                  value={original}
                  maxLength={16000}
                  onChange={(e) => setOriginal(e.target.value)}
                />
              </label>
            ) : mode === "Speak" ? (
              <>
                <p>Describe your item in your own language.</p>
                {recording ? (
                  <>
                    <p role="status" className="recording">
                      ● Recording · {seconds}s
                    </p>
                    <button onClick={stop}>
                      <StopCircle /> Stop
                    </button>
                    <button
                      onClick={() =>
                        task("Cancelling", async () => {
                          await cancelSpeech();
                          active.current = false;
                          setRecording(false);
                        })
                      }
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      task("Starting microphone", async () => {
                        await beginSpeech();
                        active.current = true;
                        setSeconds(0);
                        setAudio("");
                        setOriginal("");
                        setEnglish("");
                        setRecording(true);
                      })
                    }
                  >
                    <Mic />
                    {audio ? "Record again" : "Record"}
                  </button>
                )}
                {audio && !original && <p>Recording ready for transcription.</p>}
                {original && (
                  <>
                    <label>
                      Original transcript
                      <textarea value={original} onChange={(e) => setOriginal(e.target.value)} />
                    </label>
                    <label>
                      English result
                      <textarea value={english} onChange={(e) => setEnglish(e.target.value)} />
                    </label>
                  </>
                )}
              </>
            ) : (
              <>
                {media.map((m, i) =>
                  m.url.startsWith("data:image") ? (
                    <img
                      key={i}
                      className="capture-preview"
                      src={m.url}
                      alt={"Capture preview " + (i + 1)}
                    />
                  ) : (
                    <p key={i}>{m.name}</p>
                  ),
                )}
                <div className="actions">
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      task("Opening camera", async () => setMedia(await photograph(false)))
                    }
                  >
                    <Camera />
                    {media.length ? "Retake" : "Camera"}
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      task("Choosing photos", async () =>
                        setMedia(await photograph(true, mode === "Scan room")),
                      )
                    }
                  >
                    <Images /> Photos
                  </button>
                  {mode === "Upload document" && (
                    <button
                      disabled={!!busy}
                      onClick={() =>
                        task("Opening Files", async () => setMedia([await pickDocument()]))
                      }
                    >
                      <FileUp /> Files
                    </button>
                  )}
                </div>
              </>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              Send this capture to OpenAI for transcription or extraction.
            </label>
            {mode === "Speak" && !original ? (
              <button
                className="primary"
                disabled={!audio || !consent || !!busy || recording}
                onClick={() =>
                  task("Transcribing and translating", async () => {
                    const r = await invoke<{
                      original: string;
                      english?: string;
                      warning?: string;
                    }>("transcribeToEnglish", { workspaceId: ws, mime: "audio/wav", audio });
                    setOriginal(r.original);
                    setEnglish(r.english ?? "");
                    if (r.warning) setError(r.warning);
                  })
                }
              >
                Transcribe recording
              </button>
            ) : (
              <button
                className="primary"
                disabled={(!media.length && !original) || !consent || !!busy}
                onClick={() => task("Extracting records", extract)}
              >
                Review with AI
              </button>
            )}
          </>
        )}
        {review.map((r, i) => (
          <fieldset key={r.id} disabled={!!busy || r.saved}>
            <legend>{r.section}</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={r.keep}
                onChange={(e) =>
                  setReview(review.map((x, j) => (i === j ? { ...x, keep: e.target.checked } : x)))
                }
              />
              {r.saved ? "Saved" : "Include this record"}
            </label>
            <label>
              Title
              <input
                value={r.title}
                onChange={(e) =>
                  setReview(review.map((x, j) => (i === j ? { ...x, title: e.target.value } : x)))
                }
              />
            </label>
            {r.fields.map((f, k) => (
              <label key={k}>
                {f.label}
                <input
                  value={f.value}
                  onChange={(e) =>
                    setReview(
                      review.map((x, j) =>
                        i === j
                          ? {
                              ...x,
                              fields: x.fields.map((v, l) =>
                                l === k ? { ...v, value: e.target.value } : v,
                              ),
                            }
                          : x,
                      ),
                    )
                  }
                />
              </label>
            ))}
          </fieldset>
        ))}
        {review.length > 0 && (
          <div className="actions">
            <button
              className="primary"
              disabled={!!busy || !review.some((x) => x.keep)}
              onClick={() => task("Saving records", save)}
            >
              <Check /> Save selected
            </button>
            <button disabled={!!busy} onClick={() => setReview([])}>
              <RotateCcw /> Back
            </button>
          </div>
        )}
        {busy && (
          <p role="status">
            <progress /> {busy}…
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
