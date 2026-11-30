import { useState } from "react";
import { FileText, Pencil, Share2, ArrowLeft, Check } from "lucide-react";
import { shareFile, feedback, hasAndroidFileSave } from "./device";
import type { Entry } from "./data";
import { saveRecord } from "./data";
import { records } from "./manifest.mjs";
import { buildPassportHtml, PASSPORT_SECTIONS } from "../../src/components/hv/passport-report";

export function Passport({
  entry,
  rows,
  user,
  ws,
  onBack,
  onSaved,
}: {
  entry: Entry;
  rows: Entry[];
  user: string;
  ws: string | null;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false),
    [title, setTitle] = useState(entry.title),
    [subtitle, setSubtitle] = useState(entry.subtitle),
    [fields, setFields] = useState(entry.fields),
    [busy, setBusy] = useState(""),
    [err, setErr] = useState(""),
    [format, setFormat] = useState("pdf");
  const children = rows.filter((r) => r.property_id === entry.id);
  const label = records[entry.section as keyof typeof records];
  async function act(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function share(save = false) {
    const selected: Record<string, Entry[]> = {};
    for (const item of children) (selected[item.section] ??= []).push(item);
    const html = buildPassportHtml(
      entry,
      selected,
      "",
      {
        reportType: "Digital Passport",
        include: PASSPORT_SECTIONS.map((x) => x[0]),
        privacy: { prices: false, values: false, insurance: false, contacts: false },
      },
      label + " Passport",
    );
    if (format === "pdf") {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF();
      doc.setFontSize(12);
      let y = 18;
      const parsed = new DOMParser().parseFromString(html, "text/html");
      for (const el of parsed.body.querySelectorAll("h1,h2,h3,p,tr")) {
        const line =
          el.tagName === "TR"
            ? Array.from(el.children)
                .map((x) => x.textContent)
                .join(" — ")
            : (el.textContent ?? "");
        for (const text of doc.splitTextToSize(line, 175)) {
          if (y > 276) {
            doc.addPage();
            y = 18;
          }
          doc.text(text, 16, y);
          y += 6;
        }
        y += 2;
      }
      await shareFile(
        "MatrixKeep-passport.pdf",
        doc.output("datauristring").split(",")[1],
        true,
        save,
      );
    } else
      await shareFile(
        "MatrixKeep-passport." + (format === "word" ? "doc" : "html"),
        (format === "word" ? "\uFEFF" : "") + html,
        false,
        save,
      );
  }
  return (
    <section className="page">
      <button className="plain" onClick={onBack}>
        <ArrowLeft size={17} /> Passports
      </button>
      <div className="passport-hero">
        <FileText size={32} />
        <p>{label} passport</p>
        <h1>{entry.title}</h1>
        <p>{entry.subtitle}</p>
      </div>
      <div className="panel">
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act("Saving", async () => {
                await saveRecord(user, ws, { ...entry, title, subtitle, fields }, false);
                await feedback();
                setEditing(false);
                onSaved();
              });
            }}
          >
            <label>
              Title
              <input value={title} required onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              Summary
              <input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} />
            </label>
            {fields.map(([k, v], i) => (
              <label key={i}>
                {k}
                <input
                  value={v}
                  onChange={(e) =>
                    setFields(fields.map((f, j) => (i === j ? [k, e.target.value] : f)))
                  }
                />
              </label>
            ))}
            <button className="primary" disabled={!!busy}>
              <Check /> Save
            </button>
          </form>
        ) : (
          <>
            <div className="section-head">
              <h2>Record details</h2>
              <button onClick={() => setEditing(true)}>
                <Pencil size={16} />
                Edit
              </button>
            </div>
            <dl>
              {entry.fields.map(([k, v], i) => (
                <div key={i}>
                  <dt>{k}</dt>
                  <dd>{v || "—"}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
      {children.length > 0 && (
        <details className="panel">
          <summary>Linked records · {children.length}</summary>
          {children.map((c) => (
            <p key={c.id}>{c.title}</p>
          ))}
        </details>
      )}
      <div className="panel">
        <h2>Digital Passport</h2>
        <label>
          File format
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="pdf">PDF</option>
            <option value="word">Word (.doc)</option>
            <option value="html">HTML</option>
          </select>
        </label>
        <button disabled={!!busy} onClick={() => act("Preparing passport", () => share())}>
          <Share2 size={17} /> {hasAndroidFileSave ? "Share passport" : "Share or save to Files"}
        </button>
      </div>
      {hasAndroidFileSave && (
        <button disabled={!!busy} onClick={() => act("Saving passport", () => share(true))}>
          Save to Files
        </button>
      )}
      {busy && <p role="status">{busy}…</p>}
      {err && <p role="alert">{err}</p>}
    </section>
  );
}
