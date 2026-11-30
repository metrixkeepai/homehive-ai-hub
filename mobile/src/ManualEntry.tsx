import { useState } from "react";
import { records } from "./manifest.mjs";
import { saveRecord, type Entry } from "./data";
import { feedback } from "./device";
export function ManualEntry({
  user,
  ws,
  initial,
  rows,
  done,
  cancel,
}: {
  user: string;
  ws: string | null;
  initial: string;
  rows: Entry[];
  done: () => void;
  cancel: () => void;
}) {
  const [section, setSection] = useState(initial || "assets"),
    [title, setTitle] = useState(""),
    [summary, setSummary] = useState(""),
    [property, setProperty] = useState(""),
    [fields, setFields] = useState<[string, string][]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  return (
    <section className="page">
      <h1>Create a record</h1>
      <form
        className="panel"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            await saveRecord(
              user,
              ws,
              {
                id,
                section,
                title,
                subtitle: summary,
                fields: fields.filter(([k, v]) => k.trim() && v.trim()),
                property_id: section === "my-home" ? null : property || null,
              },
              true,
            );
            await feedback();
            done();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Record type
          <select value={section} onChange={(e) => setSection(e.target.value)}>
            {Object.entries(records).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Title
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Summary
          <textarea maxLength={500} value={summary} onChange={(e) => setSummary(e.target.value)} />
        </label>
        {section !== "my-home" && rows.some((r) => r.section === "my-home") && (
          <label>
            Property
            <select value={property} onChange={(e) => setProperty(e.target.value)}>
              <option value="">Unassigned</option>
              {rows
                .filter((r) => r.section === "my-home")
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
            </select>
          </label>
        )}
        {fields.map(([k, v], i) => (
          <fieldset key={i}>
            <legend>Detail {i + 1}</legend>
            <label>
              Field name
              <input
                value={k}
                maxLength={80}
                required
                onChange={(e) =>
                  setFields(fields.map((f, j) => (j === i ? [e.target.value, v] : f)))
                }
              />
            </label>
            <label>
              Value
              <input
                value={v}
                maxLength={1200}
                required
                onChange={(e) =>
                  setFields(fields.map((f, j) => (j === i ? [k, e.target.value] : f)))
                }
              />
            </label>
            <button type="button" onClick={() => setFields(fields.filter((_, j) => i !== j))}>
              Remove detail
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          disabled={busy || fields.length >= 32}
          onClick={() => setFields([...fields, ["", ""]])}
        >
          Add detail
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "Saving…" : "Save record"}
        </button>
        <button type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
