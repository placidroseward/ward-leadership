import { useState, useEffect, useCallback } from "react";
import { joinSpeaker, splitSpeaker } from "../lib/sacramentProgram.js";

const SLOT_COL = { 1: "Speaker1", 2: "Speaker2", 3: "Speaker 3" };
const digits = (p) => String(p || "").replace(/[^\d+]/g, "");

// Who to ask to speak on one Sunday: a youth, then two adults.
//   onAssign(slot, value): the planner saves through its own queue; without it
//   the name is written straight to the sheet.
export default function SpeakerSuggestions({ api, sunday, canEdit, onAssign, onChanged }) {
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);

  const call = useCallback(async (path, method, body) => {
    const res = await fetch(`${api}${path}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }, [api]);

  useEffect(() => {
    let stale = false;
    setS(null); setError(null);
    call(`/api/prayer-list/speaker-suggestions?sunday=${sunday}`, "GET").then(d => { if (!stale) setS(d); }, e => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [call, sunday]);

  const act = async (fn) => {
    setBusy(true); setError(null);
    try { await fn(); setS(await call(`/api/prayer-list/speaker-suggestions?sunday=${sunday}`, "GET")); onChanged?.(); }
    catch (e) { setError(e.message); }
    setBusy(false);
  };
  const assign = (p, slot) => act(async () => {
    const was = s.slots[slot].raw;
    const value = joinSpeaker(p.fullName, splitSpeaker(was).topic);
    if (onAssign) return onAssign(SLOT_COL[slot], value);
    const out = await call("/api/sacrament/schedule", "PUT", { changes: [{ sundayKey: sunday, col: SLOT_COL[slot], value, was }] });
    if (out.conflicts.length) throw new Error(out.conflicts[0].missing ? "There's no row for that Sunday in the sheet yet." : `The sheet now says "${out.conflicts[0].current}" there. Refresh and try again.`);
  });
  const patch = (p, body) => act(() => call(`/api/prayer-list/members/${p.id}`, "PATCH", body));
  const decline = (p) => act(() => call(`/api/prayer-list/members/${p.id}/decline`, "POST", { sunday, kind: "speak" }));

  if (error && !s) return <div style={{ color: "var(--danger)", fontSize: 12 }}>{error}</div>;
  if (!s) return <div style={{ color: "var(--text-dim)", fontSize: 12 }}><span className="spinner" /> Working it out…</div>;
  if (["fast", "stake", "general"].includes(s.type)) return <div style={{ color: "var(--text-dim)", fontSize: 12 }}>No speakers needed this Sunday.</div>;

  const special = s.type === "special";
  const openAdults = [2, 3].filter(n => s.slots[n].open);
  const Person = ({ p, slot }) => (
    <div className="ss-person">
      <div style={{ flex: "1 1 200px", minWidth: 0 }}>
        <div style={{ fontSize: 13, color: "var(--text)" }}>{p.name} <span style={{ color: "var(--text-dim)", fontSize: 11 }}>{p.gender}{p.age != null ? ` · ${p.age}` : ""}</span></div>
        <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{p.reason}</div>
        {p.phone && <div style={{ fontSize: 11 }}><a style={{ color: "var(--gold)" }} href={`sms:${digits(p.phone)}`}>Text {p.phone}</a> · <a style={{ color: "var(--gold)" }} href={`tel:${digits(p.phone)}`}>Call</a></div>}
      </div>
      {canEdit && (
        <div className="ss-actions">
          {!special && slot && <button className="btn btn-gold" disabled={busy} onClick={() => assign(p, slot)}>✓ Said yes</button>}
          <button className="btn btn-outline" disabled={busy} onClick={() => decline(p)} title="Skip them for this Sunday only">Decline</button>
          <button className="btn btn-outline" disabled={busy} onClick={() => patch(p, { activity: "inactive" })}>Not active</button>
          <button className="btn btn-outline" disabled={busy} onClick={() => patch(p, { unableSpeak: true })} title="Stop suggesting them as a speaker. They can still be asked to pray.">Won't speak</button>
        </div>
      )}
    </div>
  );
  const Unknown = ({ list }) => list.length > 0 && (
    <div style={{ marginTop: 10 }}>
      <div className="label">Next in line, if they're active</div>
      {list.slice(0, more ? 10 : 3).map(p => (
        <div key={p.id} className="ss-person">
          <div style={{ flex: "1 1 200px" }}><span style={{ fontSize: 13, color: "var(--text)" }}>{p.name}</span> <span style={{ fontSize: 11, color: "var(--text-dim)" }}>{p.gender}{p.age != null ? ` · ${p.age}` : ""}</span></div>
          {canEdit && <div className="ss-actions">
            <button className="btn btn-outline" disabled={busy} onClick={() => patch(p, { activity: "active" })}>Active</button>
            <button className="btn btn-outline" disabled={busy} onClick={() => patch(p, { activity: "inactive" })}>Not active</button>
          </div>}
        </div>
      ))}
    </div>
  );
  const filled = (n) => <div style={{ fontSize: 12, color: "var(--success)", marginBottom: 6 }}>✓ Speaker {n}: {s.slots[n].raw}</div>;

  return (
    <div style={{ whiteSpace: "normal" }}>
      <style>{`
        .ss-person { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 10px; margin-bottom: 6px; background: var(--surface2); border: 1px solid var(--border); border-radius: var(--radius); }
        .ss-actions { display: flex; flex-wrap: wrap; gap: 4px; }
        .ss-actions .btn { padding: 6px 8px; font-size: 10px; min-height: 36px; }
        .ss-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 16px; }
      `}</style>
      {!s.meetingFound && <div style={{ fontSize: 12, color: "var(--danger)", marginBottom: 8 }}>This Sunday isn't in the sheet yet, so names can't be added.</div>}
      {special && <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8 }}>This Sunday has a special program. Add speakers in its own list.</div>}
      {s.day && <div style={{ fontSize: 12, color: "var(--gold)", marginBottom: 8 }}>{s.day === "mothers" ? "Mother's Day: only men are suggested as adult speakers." : "Father's Day: only women are suggested as adult speakers."}</div>}
      <div className="ss-cols">
        <div>
          <div className="label">Speaker 1: youth</div>
          {!special && !s.slots[1].open ? filled(1) : (
            <>
              {s.youth.slice(0, more ? 10 : 3).map(p => <Person key={p.id} p={p} slot={1} />)}
              {!s.youth.length && <div style={{ fontSize: 12, color: "var(--text-dim)" }}>No active youth left to suggest.</div>}
              <Unknown list={s.unknown.youth} />
            </>
          )}
        </div>
        <div>
          <div className="label">Speakers 2 and 3: adults</div>
          {!special && [2, 3].filter(n => !s.slots[n].open).map(n => <div key={n}>{filled(n)}</div>)}
          {s.highCouncil && openAdults.length > 0 && <div style={{ fontSize: 12, color: "var(--text-dim)" }}>The Stake High Council is sending these speakers. Type their names once you have them.</div>}
          {!s.highCouncil && openAdults.length > 0 && (
            <>
              {s.pairs.map((pair, i) => (
                <div key={i} style={{ borderLeft: `3px solid ${i ? "var(--border2)" : "var(--gold-dim)"}`, paddingLeft: 8, marginBottom: 10 }}>
                  <div style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 4 }}>{i ? `Option ${i + 1}` : "Best match"} · {pair.reason}</div>
                  {pair.people.map((p, j) => <Person key={p.id} p={p} slot={openAdults[j]} />)}
                </div>
              ))}
              {!s.pairs.length && <div style={{ fontSize: 12, color: "var(--text-dim)" }}>No active adults left to suggest.</div>}
              {more && s.adults.length > 0 && <><div className="label" style={{ marginTop: 10 }}>Next in line</div>{s.adults.map(p => <Person key={p.id} p={p} slot={openAdults[0]} />)}</>}
              <Unknown list={s.unknown.adults} />
            </>
          )}
        </div>
      </div>
      <button className="btn btn-ghost" style={{ marginTop: 8, paddingLeft: 0 }} onClick={() => setMore(m => !m)}>{more ? "Show fewer" : "Show more people"}</button>
      {error && <div aria-live="polite" style={{ color: "var(--danger)", fontSize: 12 }}>{error}</div>}
      {s.declined.length > 0 && (
        <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 6 }}>Declined this week: {s.declined.map(d => (
          <span key={d.id} style={{ marginRight: 8 }}>{d.name} {canEdit && <button className="btn btn-ghost" style={{ padding: "2px 6px", fontSize: 10 }} onClick={() => act(() => call(`/api/prayer-list/members/${d.id}/decline?sunday=${sunday}&kind=speak`, "DELETE"))}>Undo</button>}</span>
        ))}</div>
      )}
      <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 6 }}>
        Not suggested: {Object.entries(s.counts).map(([k, v]) => `${k} (${v})`).join(", ") || "none"}{s.unknownCount ? `. Activity not set: ${s.unknownCount}` : ""}.
      </div>
    </div>
  );
}
