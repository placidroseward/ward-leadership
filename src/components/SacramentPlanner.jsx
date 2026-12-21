import { useState, useEffect, useMemo, useRef, useCallback, memo } from "react";
import {
  PLAN_FIELDS, WEEK_TYPES, groupMonths, itemsFromRow, joinSpeaker, monthDefault, openSlots, rotationChanges, samePerson, splitSpeaker, typeChanges, weekType, withIds,
} from "../lib/sacramentProgram.js";
import ProgramEditor, { useCustomProgram } from "./ProgramEditor.jsx";
import SpeakerSuggestions from "./SpeakerSuggestions.jsx";

const COLSPAN = PLAN_FIELDS.length + 1;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (key) => `${MONTHS[+key.slice(5, 7) - 1]} ${key.slice(0, 4)}`;
const shortDate = (key) => `${MONTHS[+key.slice(5, 7) - 1].slice(0, 3)} ${+key.slice(8)}`;
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const cellKey = (c) => `${c.sundayKey}|${c.col}`;

const CSS = `
  .pn-wrap { flex: 1; min-height: 0; overflow: auto; -webkit-overflow-scrolling: touch; }
  .pn { border-collapse: separate; border-spacing: 0; font-size: 12px; }
  .pn th, .pn td { min-width: 168px; padding: 0; text-align: left; vertical-align: top; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
  .pn th { position: sticky; top: 0; z-index: 3; padding: 9px 8px; font-size: 11px; font-weight: 500; color: var(--text-dim); background: var(--surface2); white-space: nowrap; }
  .pn .pn-date { position: sticky; left: 0; z-index: 2; min-width: 122px; width: 122px; background: var(--surface); border-right-color: var(--border2); }
  .pn th.pn-date { z-index: 4; background: var(--surface2); }
  .pn input { display: block; width: 100%; min-height: 36px; padding: 5px 8px; box-sizing: border-box; border: 1px solid transparent; border-radius: 0; background: transparent; color: var(--text); font: inherit; font-size: 13px; outline: none; }
  .pn input:focus { border-color: var(--gold-dim); background: var(--surface3); }
  .pn input::placeholder { color: var(--text-dim); opacity: 0.75; }
  .pn input.pn-topic { min-height: 30px; padding-top: 0; font-size: 12px; font-style: italic; color: var(--text-dim); }
  .pn select { width: 100%; min-height: 36px; padding: 0 4px; border: 1px solid transparent; background: transparent; color: var(--text); font: inherit; font-size: 13px; }
  .pn select option { color: var(--text); background: var(--surface); }
  .pn .pn-date select { font-size: 11px; color: var(--text-dim); }
  .pn td.pn-open { background: var(--gold-glow); }
  .pn td.pn-changed { box-shadow: inset 3px 0 0 var(--gold-dim); }
  .pn-mini { min-height: 32px; padding: 0 8px; border: none; background: none; color: var(--gold); font: inherit; font-size: 11px; cursor: pointer; text-decoration: underline; }
  .pn-note { padding: 0 8px 6px; font-size: 11px; color: var(--gold); }
  .pn-daybtn { display: block; padding: 8px 8px 0; border: none; background: none; color: var(--text); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; text-decoration: underline; text-decoration-color: var(--border2); }
  .pn tr.pn-month td { background: var(--surface2); border-right: none; }
  .pn tr.pn-month .pn-date { padding: 12px 8px; font-size: 13px; color: var(--gold); background: var(--surface2); }
  .pn-monthbox { position: sticky; left: 130px; display: inline-flex; flex-wrap: wrap; gap: 4px 14px; padding: 6px 8px; font-size: 11px; color: var(--text-dim); }
  .pn-monthbox label { display: flex; align-items: center; gap: 6px; }
  .pn-monthbox select { width: auto; border-color: var(--border2); border-radius: var(--radius); }
  .pn-panel { position: sticky; left: 0; box-sizing: border-box; padding: 14px; background: var(--surface); }
  .pn-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--surface); font-size: 12px; color: var(--text-dim); }
  .pn-bar select { min-height: 40px; width: auto; }
  @media (max-width: 768px) { .pn input, .pn select { font-size: 16px; } .pn input.pn-topic, .pn .pn-date select { font-size: 16px; } .pn .pn-date { min-width: 124px; width: 124px; } .pn-monthbox { left: 130px; max-width: 224px; }
    .pn-bar { padding: 6px 10px; gap: 4px 8px; } .pn-bar select { flex: 1 1 130px; min-width: 0; width: 0; } }
`;

// Enter moves down the column, like a spreadsheet.
function moveDown(e) {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const all = [...e.target.closest("table").querySelectorAll(`input[data-c="${e.target.dataset.c}"]`)];
  const next = all[all.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
  if (next) { next.focus(); next.select(); } else e.target.blur();
}

// Typing stays local until you leave the cell.
function TextInput({ value, onCommit, ...props }) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(value); }, [value]);
  return (
    <input {...props} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={moveDown}
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; const v = draft.replace(/\s+/g, " ").trim(); if (v !== value) onCommit(v); else setDraft(value); }} />
  );
}

function PersonSelect({ value, options, onPick, label, disabled }) {
  const match = options.find(o => samePerson(o, value));
  return (
    <select aria-label={label} disabled={disabled} value={value ? match || value : ""} onChange={e => {
      if (e.target.value !== "*") { onPick(e.target.value); return; }
      const name = window.prompt("Name:", "");
      if (name?.trim()) onPick(name.trim());
    }}>
      <option value="">Not set</option>
      {options.map(o => <option key={o} value={o}>{o}</option>)}
      {value && !match && <option value={value}>{value}</option>}
      <option value="*">Someone else...</option>
    </select>
  );
}

const Row = memo(function Row({ row, type, program, panel, usual, options, canEdit, on }) {
  const key = row.sundayKey;
  const date = shortDate(key);
  const open = openSlots(row, !!program);
  const noMeeting = type === "stake" || type === "general";
  const cells = [];
  for (const f of PLAN_FIELDS) {
    const value = row[f.col] || "";
    const label = `${f.label}, ${date}`;
    const commit = (v) => on.apply([{ sundayKey: key, col: f.col, value: v }]);
    if (f.kind === "person") {
      const changed = value && usual[f.col] && !samePerson(value, usual[f.col]);
      cells.push(
        <td key={f.key} className={changed ? "pn-changed" : undefined}>
          <PersonSelect value={value} options={options[f.col]} label={label} disabled={!canEdit} onPick={commit} />
          {changed && <div className="pn-note">Changed this week</div>}
        </td>);
      continue;
    }
    if (noMeeting && f.key === "organ") { cells.push(<td key="none" colSpan={COLSPAN - 5} style={{ padding: 10, color: "var(--text-dim)" }}>No sacrament meeting</td>); break; }
    if ((type === "fast" || type === "special") && (f.kind === "speaker" || f.kind === "slot")) {
      if (f.key !== "speaker1") continue;
      const count = (t) => program.items.filter(i => i.type === t && (i.name || i.detail)).length;
      cells.push(
        <td key="slots" colSpan={5} style={{ padding: 10, color: "var(--text-dim)" }}>
          {type === "fast" ? "Sharing of testimonies" : (
            <>
              <span style={{ color: "var(--text)" }}>{program.title || "Special program"}</span>: {count("speaker")} speaking, {count("music") + count("hymn")} musical
              <button className="pn-mini" aria-expanded={panel === "program"} onClick={() => on.setPanel(panel === "program" ? null : { key, kind: "program" })}>{panel === "program" ? "Close" : "Open program"}</button>
            </>
          )}
        </td>);
      continue;
    }
    if (f.kind === "speaker") {
      const slot = +f.key.slice(-1);
      const { name, topic } = splitSpeaker(value);
      const needs = open.includes(slot);
      cells.push(
        <td key={f.key} className={needs ? "pn-open" : undefined}>
          <TextInput data-c={f.key} aria-label={label} readOnly={!canEdit} value={name} onCommit={v => commit(joinSpeaker(v, topic))}
            placeholder={slot === 1 ? "Youth speaker" : type === "highCouncil" && slot < 4 ? "High Council speaker" : slot === 4 ? "Optional" : "Speaker"} />
          <TextInput data-c={`${f.key}t`} className="pn-topic" aria-label={`${f.label} topic, ${date}`} readOnly={!canEdit} value={topic} onCommit={v => commit(joinSpeaker(name, v))} placeholder="Topic" />
          {needs && (
            <div>
              <button className="pn-mini" aria-expanded={panel === "suggest"} onClick={() => on.setPanel(panel === "suggest" ? null : { key, kind: "suggest" })}>{panel === "suggest" ? "Close" : "Suggest"}</button>
              {slot === 1 && canEdit && <button className="pn-mini" onClick={() => commit("N/A")}>No youth</button>}
            </div>
          )}
        </td>);
      continue;
    }
    cells.push(<td key={f.key}><TextInput data-c={f.key} aria-label={label} readOnly={!canEdit} value={value} onCommit={commit} /></td>);
  }
  return (
    <tr>
      <td className="pn-date">
        <button className="pn-daybtn" title="Open this Sunday's program" onClick={() => on.open(key)}>{date}</button>
        <select aria-label={`Type of meeting, ${date}`} disabled={!canEdit} value={type} onChange={e => on.setType(row, type, e.target.value)}>
          {Object.entries(WEEK_TYPES).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
        </select>
      </td>
      {cells}
    </tr>
  );
});

function ProgramPanel({ api, row, onDone }) {
  const custom = useCustomProgram(api, row.sundayKey);
  const done = useRef(onDone);
  done.current = onDone;
  // Refresh the table's summary once the last edit has had time to save.
  useEffect(() => () => { setTimeout(() => done.current(), 900); }, []);
  return <div style={{ maxWidth: 560 }}><ProgramEditor row={row} custom={custom} /></div>;
}

export default function SacramentPlanner({ api, rows, setRows, people, canWrite, canEdit: mayEdit, programs, reloadPrograms, onOpen }) {
  const canEdit = mayEdit && canWrite;
  const [show, setShow] = useState("all");
  const [who, setWho] = useState("");
  const [past, setPast] = useState(false);
  const [panel, setPanelState] = useState(null);
  const [status, setStatus] = useState(null);        // { text, bad }
  const [undo, setUndo] = useState(null);            // { text, changes }
  const [width, setWidth] = useState(0);
  const wrapRef = useRef(null);
  const latest = useRef({});
  latest.current = { rows };
  const queue = useRef(new Map());
  const timer = useRef(null);
  const chain = useRef(Promise.resolve());
  const today = useMemo(isoToday, []);

  useEffect(() => {
    const ro = new ResizeObserver(() => setWidth(wrapRef.current?.clientWidth || 0));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const setLocal = useCallback((changes) => {
    const bySunday = new Map();
    for (const c of changes) bySunday.set(c.sundayKey, { ...(bySunday.get(c.sundayKey) || {}), [c.col]: c.value });
    const next = latest.current.rows.map(r => (bySunday.has(r.sundayKey) ? { ...r, ...bySunday.get(r.sundayKey) } : r));
    latest.current.rows = next;
    setRows(next);
  }, [setRows]);

  // One save at a time, in order. Each cell sends what the sheet said before,
  // so someone else's newer entry is never overwritten.
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    chain.current = chain.current.then(async () => {
      const batch = [...queue.current.values()];
      if (!batch.length) return true;
      queue.current = new Map();
      setStatus({ text: "Saving..." });
      let out;
      try {
        const res = await fetch(`${api}/api/sacrament/schedule`, { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ changes: batch }) });
        out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `error ${res.status}`);
      } catch (e) {
        for (const c of batch) { const newer = queue.current.get(cellKey(c)); queue.current.set(cellKey(c), newer ? { ...newer, was: c.was } : c); }
        setStatus({ text: `Not saved yet (${e.message}). Retrying...`, bad: true });
        clearTimeout(timer.current);
        timer.current = setTimeout(flush, 6000);
        return false;
      }
      const lost = out.conflicts.filter(c => !queue.current.has(cellKey(c)));
      if (lost.length) {
        setLocal(lost.map(c => ({ ...c, value: c.missing ? c.was : c.current })));
        const c = lost[0];
        setStatus({ bad: true, text: c.missing ? `The sheet has no place for ${c.col} on ${shortDate(c.sundayKey)}.`
          : `${c.col} on ${shortDate(c.sundayKey)} was changed in the sheet to "${c.current}", so your entry wasn't saved${lost.length > 1 ? ` (and ${lost.length - 1} more)` : ""}.` });
      } else if (!queue.current.size) setStatus({ text: "✓ Saved to the sheet" });
      return !lost.length;
    });
    return chain.current;
  }, [api, setLocal]);

  const apply = useCallback((changes, undoText) => {
    const byKey = new Map(latest.current.rows.map(r => [r.sundayKey, r]));
    const real = changes.map(c => ({ ...c, old: (byKey.get(c.sundayKey)?.[c.col] || "").trim() })).filter(c => c.value !== c.old);
    if (!real.length) return;
    for (const c of real) {
      const waiting = queue.current.get(cellKey(c));
      queue.current.set(cellKey(c), { sundayKey: c.sundayKey, col: c.col, value: c.value, was: waiting ? waiting.was : c.old });
    }
    setLocal(real);
    setUndo(undoText ? { text: undoText, changes: real.map(c => ({ sundayKey: c.sundayKey, col: c.col, value: c.old })) } : null);
    setStatus({ text: "Saving..." });
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  }, [flush, setLocal]);

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", onHide);
    return () => { document.removeEventListener("visibilitychange", onHide); flush(); };
  }, [flush]);

  const setPanel = useCallback((p) => setPanelState(p), []);

  const setType = async (row, from, to) => {
    const key = row.sundayKey;
    const url = `${api}/api/sacrament/programs/${key}`;
    try {
      if (to === "special") {
        const res = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rev: 0, title: "", items: withIds(itemsFromRow(row)) }) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Couldn't start the program");
        await reloadPrograms();
        setPanel({ key, kind: "program" });
        return;
      }
      if (from === "special") {
        if (!window.confirm(`Remove the special program for ${shortDate(key)}? Its list of speakers and music will be deleted.`)) return;
        const res = await fetch(url, { method: "DELETE" });
        if (!res.ok) throw new Error("Couldn't remove the program");
        setPanel(null);
        await reloadPrograms();
      }
      apply(typeChanges(row, to).map(c => ({ ...c, sundayKey: key })), `${shortDate(key)} is now ${WEEK_TYPES[to].label}`);
    } catch (e) { setStatus({ text: e.message, bad: true }); }
  };

  // Stable handlers, so typing in one cell doesn't redraw every row.
  const handlers = useRef({});
  handlers.current = { setType, onOpen };
  const on = useMemo(() => ({
    apply, setPanel,
    setType: (...a) => handlers.current.setType(...a),
    open: (k) => handlers.current.onOpen(k),
  }), [apply, setPanel]);

  // Dropdown choices, spelled the way the sheet already spells them.
  const options = useMemo(() => {
    const spelled = (col, names) => names.map(n => rows.map(r => (r[col] || "").trim()).find(v => samePerson(v, n)) || n);
    const common = (col) => {
      const n = new Map();
      rows.forEach(r => { const v = (r[col] || "").trim(); if (v && !/^n\/?a$/i.test(v)) n.set(v, (n.get(v) || 0) + 1); });
      return [...n].filter(([, c]) => c >= 3).map(([v]) => v);
    };
    const counselors = people.filter(p => p.role !== "bishop");
    return {
      Conducting: people.length ? spelled("Conducting", people.map(p => p.title)) : common("Conducting"),
      "Getting Speaker": counselors.length ? spelled("Getting Speaker", counselors.map(p => p.fullName)) : common("Getting Speaker"),
    };
  }, [rows, people]);

  const programOf = useMemo(() => new Map(programs.map(p => [p.sundayKey, p])), [programs]);
  const upcoming = rows.filter(r => r.sundayKey >= today);
  const mine = (r) => !who || samePerson(r["Getting Speaker"], who);
  const slotsOf = (r) => openSlots(r, programOf.has(r.sundayKey));
  const needing = upcoming.filter(r => mine(r) && slotsOf(r).some(n => n > 1));
  const noYouth = upcoming.filter(r => mine(r) && slotsOf(r).includes(1));
  const months = useMemo(() => groupMonths(rows).map(m => ({
    ...m, usual: { Conducting: monthDefault(m.rows, "Conducting"), "Getting Speaker": monthDefault(m.rows, "Getting Speaker") },
  })), [rows]);
  const usualRef = useRef(new Map());
  const usualFor = (m) => { // same object while nothing changed, so rows stay memoized
    const prev = usualRef.current.get(m.key);
    if (prev && Object.keys(m.usual).every(k => prev[k] === m.usual[k])) return prev;
    usualRef.current.set(m.key, m.usual);
    return m.usual;
  };
  const visible = (r) => (past || r.sundayKey >= today) && mine(r)
    && (show === "all" || panel?.key === r.sundayKey || slotsOf(r).some(n => (show === "youth" ? n === 1 : n > 1)));

  const setMonth = (m, col, value) => {
    const old = m.usual[col];
    apply(m.rows.filter(r => r.sundayKey >= today && (!(r[col] || "").trim() || samePerson(r[col], old))).map(r => ({ sundayKey: r.sundayKey, col, value })),
      `${monthName(m.key)}: ${value}`);
  };
  const rotation = canEdit ? [...rotationChanges(rows, "Conducting", options.Conducting, today), ...rotationChanges(rows, "Getting Speaker", options["Getting Speaker"], today)] : [];
  const fillRotation = () => {
    const lines = groupMonths(rows).map(m => {
      const get = (col) => rotation.find(c => c.col === col && c.sundayKey.startsWith(m.key))?.value;
      const a = get("Conducting"), b = get("Getting Speaker");
      return (a || b) && `${monthName(m.key)}: ${[a && `${a} conducting`, b && `${b} getting speakers`].filter(Boolean).join(", ")}`;
    }).filter(Boolean);
    if (window.confirm(`Fill the ${rotation.length} blank assignments? Names already there stay as they are.\n\n${lines.join("\n")}`)) apply(rotation, "Filled the rotation");
  };

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <style>{CSS}</style>
      <div className="pn-bar">
        <select className="input" aria-label="Weeks to show" value={show} onChange={e => setShow(e.target.value)}>
          <option value="all">All weeks</option>
          <option value="adult">Needs adult speakers ({needing.length})</option>
          <option value="youth">Needs a youth speaker ({noYouth.length})</option>
        </select>
        <select className="input" aria-label="Who is getting speakers" value={who} onChange={e => setWho(e.target.value)}>
          <option value="">Everyone's weeks</option>
          {options["Getting Speaker"].map(o => <option key={o} value={o}>{o}'s weeks</option>)}
        </select>
        <label style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 40 }}><input type="checkbox" checked={past} onChange={e => setPast(e.target.checked)} />Past weeks</label>
        {rotation.length > 0 && <button className="btn btn-outline" style={{ minHeight: 40 }} onClick={fillRotation}>Fill in rotation</button>}
        <span aria-live="polite" style={{ flex: "1 1 160px", color: status?.bad ? "var(--danger)" : "var(--text-dim)" }}>{undo ? undo.text : status?.text || (needing[0] ? `Next week needing speakers: ${shortDate(needing[0].sundayKey)}` : "")}</span>
        {undo && status?.bad && <span style={{ color: "var(--danger)" }}>{status.text}</span>}
        {undo && <button className="btn btn-outline" style={{ minHeight: 40 }} onClick={() => apply(undo.changes)}>Undo</button>}
        {mayEdit && !canWrite && <span style={{ color: "var(--danger)" }}>The app isn't connected to the sheet, so this table is view only.</span>}
      </div>
      <div className="pn-wrap" ref={wrapRef} tabIndex={0} role="region" aria-label="Sacrament meeting planner">
        <table className="pn">
          <thead><tr><th className="pn-date">Sunday</th>{PLAN_FIELDS.map(f => <th key={f.key}>{f.label}</th>)}</tr></thead>
          {months.map(m => {
            const list = m.rows.filter(visible);
            if (!list.length) return null;
            const usual = usualFor(m);
            return (
              <tbody key={m.key}>
                <tr className="pn-month">
                  <td className="pn-date">{monthName(m.key)}</td>
                  <td colSpan={COLSPAN - 1}><div className="pn-monthbox">
                    {[["Conducting", "Conducting"], ["Getting Speaker", "Getting speakers"]].map(([col, label]) => (
                      <label key={col}>{label}
                        <select disabled={!canEdit} value={options[col].find(o => samePerson(o, usual[col])) || usual[col]} onChange={e => setMonth(m, col, e.target.value)}>
                          {!usual[col] && <option value="">Not set</option>}
                          {options[col].map(o => <option key={o} value={o}>{o}</option>)}
                          {usual[col] && !options[col].some(o => samePerson(o, usual[col])) && <option value={usual[col]}>{usual[col]}</option>}
                        </select>
                      </label>
                    ))}
                  </div></td>
                </tr>
                {list.map(r => {
                  const program = programOf.get(r.sundayKey);
                  const kind = panel?.key === r.sundayKey ? panel.kind : null;
                  return [
                    <Row key={r.sundayKey} row={r} type={weekType(r, !!program)} program={program} panel={kind} usual={usual} options={options} canEdit={canEdit} on={on} />,
                    kind && (
                      <tr key={`${r.sundayKey}-panel`}><td colSpan={COLSPAN}><div className="pn-panel" style={{ width: Math.min(width || 900, 960) }}>
                        {kind === "program" ? (mayEdit ? <ProgramPanel api={api} row={r} onDone={reloadPrograms} /> : <button className="pn-mini" onClick={() => onOpen(r.sundayKey)}>View this program</button>)
                          : <SpeakerSuggestions api={api} sunday={r.sundayKey} canEdit={canEdit}
                              onAssign={async (col, value) => { apply([{ sundayKey: r.sundayKey, col, value }], `Added ${splitSpeaker(value).name} to ${shortDate(r.sundayKey)}`); await flush(); }} />}
                        <button className="btn btn-ghost" style={{ marginTop: 8, paddingLeft: 0 }} onClick={() => setPanel(null)}>Close</button>
                      </div></td></tr>
                    ),
                  ];
                })}
              </tbody>
            );
          })}
        </table>
        {!rows.some(visible) && <div style={{ padding: 24, color: "var(--text-dim)", fontSize: 12 }}>No weeks match.</div>}
      </div>
    </div>
  );
}
