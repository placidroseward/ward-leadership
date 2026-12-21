import { useState, useEffect, useRef, useCallback, useLayoutEffect } from "react";
import {
  ITEM_TYPES, OVERRIDE_FIELDS, HIDEABLE_SECTIONS, TEMPLATES, displayItems, formatSunday, hymnDisplay, isEmptyItem, itemsFromRow, newItemId, normalizeProgram, parsePastedProgram, withIds,
} from "../lib/sacramentProgram.js";

// ─── Saving ───────────────────────────────────────────────────────────────────
// Loads one Sunday's custom program and saves changes by itself. Each Sunday
// has its own queue, so saves go out one at a time and in order, even when the
// user moves to another Sunday before the last one has finished.
export function useCustomProgram(api, sundayKey) {
  const [program, setProgram] = useState(null);   // null = follow the spreadsheet
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState(null);     // null | saving | saved | error | conflict | loadError
  const [saved, setSaved] = useState([]);
  const slots = useRef(new Map());
  const current = useRef(null);
  current.current = sundayKey;

  const slot = (key) => {
    if (!slots.current.has(key)) slots.current.set(key, { rev: 0, pending: null, timer: null, chain: Promise.resolve() });
    return slots.current.get(key);
  };
  const url = (key) => `${api}/api/sacrament/programs/${key}`;
  const show = (key, fn) => { if (current.current === key) fn(); };

  const loadSaved = useCallback(() => {
    return fetch(`${api}/api/sacrament/programs`).then(r => (r.ok ? r.json() : [])).then(setSaved).catch(() => {});
  }, [api]);
  useEffect(() => { loadSaved(); }, [loadSaved]);

  const flush = (key) => {
    const s = slot(key);
    clearTimeout(s.timer);
    s.chain = s.chain.then(async () => {
      if (!s.pending) return;
      const body = s.pending;
      s.pending = null;
      show(key, () => setStatus("saving"));
      try {
        const res = await fetch(url(key), {
          method: "PUT", headers: { "Content-Type": "application/json" }, keepalive: true,
          body: JSON.stringify({ ...body, rev: s.rev }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 409) {
          s.pending = null;
          clearTimeout(s.timer);
          s.rev = data.current?.rev || 0;
          show(key, () => { setProgram(data.current ? normalizeProgram(data.current) : null); setStatus("conflict"); });
          return;
        }
        if (!res.ok) throw new Error(data.error || `Couldn't save (${res.status})`);
        s.rev = data.rev;
        show(key, () => { if (!s.pending) setStatus("saved"); });
        if (data.rev === 1) loadSaved();
      } catch {
        // Keep the newest version and try again shortly (e.g. weak signal).
        if (!s.pending) s.pending = body;
        clearTimeout(s.timer);
        s.timer = setTimeout(() => flush(key), 5000);
        show(key, () => setStatus("error"));
      }
    });
    return s.chain;
  };

  useEffect(() => {
    setProgram(null); setReady(false); setStatus(null);
    if (!sundayKey) return;
    let stale = false;
    const s = slot(sundayKey);
    // Let any save still on its way for this Sunday land first.
    flush(sundayKey).then(() => fetch(url(sundayKey))).then(r => {
      if (!r.ok) throw new Error();
      return r.json();
    }).then(data => {
      if (stale) return;
      s.rev = data?.rev || 0;
      setProgram(s.pending || (data ? normalizeProgram(data) : null));
      if (data?.sheetError) setStatus("sheetError");
      setReady(true);
    }).catch(() => { if (!stale) setStatus("loadError"); });
    return () => { stale = true; flush(sundayKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sundayKey, api]);

  // Switching apps or locking the phone: save right away.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden" && current.current) flush(current.current); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const change = (next) => {
    const s = slot(sundayKey);
    setProgram(next);
    setStatus("saving");
    s.pending = next;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => flush(sundayKey), 600);
  };

  const reset = async () => {
    const key = sundayKey;
    const s = slot(key);
    clearTimeout(s.timer);
    s.pending = null;
    s.chain = s.chain.then(async () => {
      clearTimeout(s.timer);
      s.pending = null;
      try {
        const res = await fetch(url(key), { method: "DELETE" });
        if (!res.ok) throw new Error();
        s.rev = 0;
        show(key, () => { setProgram(null); setStatus(null); });
        loadSaved();
      } catch { show(key, () => setStatus("resetError")); }
    });
    return s.chain;
  };

  return { program, ready, status, saved, reloadSaved: loadSaved, change, reset };
}

// ─── Read-only list (regular Sundays, previews, view-only users) ──────────────
export function ProgramItems({ items, empty }) {
  if (!items.length) return <div style={{ fontSize: 11, color: "var(--text-muted)", fontStyle: "italic" }}>{empty}</div>;
  return items.map((i, n) => (i.fromSheet ? (
    <div key={n} style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 12, fontStyle: "italic", color: "var(--text)" }}>{i.name}</div>
      <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{i.label}</div>
    </div>
  ) : (
    <div key={n} style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 9, letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--gold-dim)", marginBottom: 2 }}>{i.label}</div>
      {i.name && <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text)", overflowWrap: "anywhere" }}>{i.name}</div>}
      {i.detail && <div style={{ fontSize: 11, fontStyle: "italic", color: "var(--text-dim)", marginTop: 1, overflowWrap: "anywhere" }}>{i.detail}</div>}
    </div>
  )));
}

// ─── Icons ────────────────────────────────────────────────────────────────────
const PATHS = {
  speaker: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1",
  music: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  hymn: "M12 6c-2-1.5-5-2-9-2v14c4 0 7 .5 9 2 2-1.5 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14",
  testimony: "M4 5h16v11H11l-5 4v-4H4zM8 9h8M8 12h5",
  other: "M5 12h.01M12 12h.01M19 12h.01",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
};
function Icon({ name, size = 20 }) {
  const dots = name === "grip" || name === "other";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={dots ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

const CSS = `
  .pe-row { display: flex; align-items: center; gap: 2px; min-height: 56px; border-top: 1px solid var(--border); background: transparent; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; touch-action: pan-y; }
  .pe-row.lifted { position: relative; z-index: 3; background: var(--surface3); outline: 1px solid var(--gold-dim); border-radius: var(--radius); cursor: grabbing; }
  .pe-ic { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 44px; flex-shrink: 0; padding: 0; background: none; border: none; color: var(--text-dim); cursor: pointer; }
  .pe-type { width: 44px; border: 1px solid var(--border2); border-radius: var(--radius); color: var(--gold); }
  .pe-trash:hover { color: var(--danger); }
  .pe-grip { cursor: grab; touch-action: none; }
  .pe-main { flex: 1; min-width: 0; padding: 8px; text-align: left; background: none; border: none; color: var(--text); font: inherit; cursor: pointer; }
  .pe-kind { display: block; font-size: 11px; color: var(--text-dim); }
  .pe-name { display: block; font-size: 14px; overflow-wrap: anywhere; }
  .pe-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .pe-chip { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 12px; font: inherit; font-size: 12px; color: var(--text-dim); background: transparent; border: 1px solid var(--border2); border-radius: var(--radius); cursor: pointer; }
  .pe-chip[aria-pressed=true] { background: var(--gold-glow); border-color: var(--gold-dim); color: var(--gold); }
  .pe-field { display: block; margin-bottom: 8px; font-size: 11px; color: var(--text-dim); }
  .pe-field .input { display: block; width: 100%; min-height: 44px; margin-top: 3px; box-sizing: border-box; }
  .pe-panel { padding: 4px 0 12px; }
  .pe-more { border-top: 1px solid var(--border); }
  .pe-more summary { padding: 14px 0; font-size: 12px; color: var(--gold); cursor: pointer; }
`;

const HOLD_MS = 350;
const EDGE = 70; // px from the edge of the scroll area where dragging scrolls it

function scrollParent(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement;
}

// ─── The list: press and hold (or use the handle) to drag ─────────────────────
function ItemList({ items, onChange, onDelete, open, setOpen }) {
  const listRef = useRef(null);
  const hold = useRef(null);
  const drag = useRef(null);
  const quietUntil = useRef(0);
  const [moving, setMoving] = useState(null); // { from, to, dy, h }
  const focusGrip = useRef(null);
  const latest = useRef(null);
  latest.current = { items, onChange, setOpen };

  const rowEls = () => [...listRef.current.querySelectorAll(".pe-row")];

  // Measured once the open panel has closed, so positions are the real ones.
  useLayoutEffect(() => {
    const d = drag.current;
    if (!d || d.rects) return;
    d.scroller = scrollParent(listRef.current);
    // An open panel above has just closed and pulled this row up. Scroll by the
    // same amount so it stays under the finger.
    const row = rowEls()[d.from].getBoundingClientRect();
    d.scroller.scrollTop += row.top - d.top0;
    d.scroll0 = d.scroller.scrollTop;
    d.rects = rowEls().map(el => { const r = el.getBoundingClientRect(); return { mid: r.top + r.height / 2, h: r.height }; });
    d.place();
  });

  useEffect(() => {
    const cancelHold = () => { clearTimeout(hold.current?.timer); hold.current = null; };
    const onMove = (e) => {
      if (drag.current) { if (e.pointerId === drag.current.pointerId) { drag.current.y = e.clientY; drag.current.place(); } return; }
      const h = hold.current;
      if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) cancelHold();
    };
    const finish = (e) => {
      cancelHold();
      const d = drag.current;
      if (!d || (e.pointerId !== undefined && e.pointerId !== d.pointerId)) return;
      cancelAnimationFrame(d.raf);
      drag.current = null;
      quietUntil.current = Date.now() + 300;
      setMoving(null);
      if (e.type === "pointerup" && d.to !== undefined && d.to !== d.from) {
        const next = [...latest.current.items];
        next.splice(d.to, 0, ...next.splice(d.from, 1));
        latest.current.onChange(next);
      }
    };
    // Once a drag starts, stop the page from scrolling under the finger.
    const onTouchMove = (e) => { if (drag.current) e.preventDefault(); };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      cancelHold();
      cancelAnimationFrame(drag.current?.raf);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      document.removeEventListener("touchmove", onTouchMove);
    };
  }, []);

  const start = (from, y, pointerId) => {
    const d = { from, y, startY: y, pointerId, rects: null, top0: rowEls()[from].getBoundingClientRect().top };
    d.place = () => {
      if (!d.rects) return;
      const dy = d.y - d.startY + (d.scroller.scrollTop - d.scroll0);
      const mid = d.rects[from].mid + dy;
      d.to = d.rects.filter((r, i) => i !== from && r.mid < mid).length;
      setMoving({ from, to: d.to, dy, h: d.rects[from].h });
    };
    const tick = () => {
      if (drag.current !== d) return;
      if (d.rects) {
        const isPage = d.scroller === document.scrollingElement;
        const box = isPage ? { top: 0, bottom: window.innerHeight } : d.scroller.getBoundingClientRect();
        const speed = d.y < box.top + EDGE ? -8 : d.y > box.bottom - EDGE ? 8 : 0;
        if (speed) { const before = d.scroller.scrollTop; d.scroller.scrollTop += speed; if (d.scroller.scrollTop !== before) d.place(); }
      }
      d.raf = requestAnimationFrame(tick);
    };
    drag.current = d;
    latest.current.setOpen(null);
    setMoving({ from, to: from, dy: 0, h: 0 });
    d.raf = requestAnimationFrame(tick);
  };

  const onPointerDown = (i) => (e) => {
    if (e.button || drag.current) return;
    const { clientX: x, clientY: y, pointerId } = e;
    clearTimeout(hold.current?.timer);
    if (e.target.closest(".pe-grip")) { start(i, y, pointerId); return; }
    hold.current = { x, y, timer: setTimeout(() => { hold.current = null; start(i, y, pointerId); }, HOLD_MS) };
  };

  const shift = (i) => {
    if (!moving) return undefined;
    const { from, to, dy, h } = moving;
    if (i === from) return `translateY(${Math.round(dy)}px)`;
    if (from < i && i <= to) return `translateY(${-h}px)`;
    if (to <= i && i < from) return `translateY(${h}px)`;
    return undefined;
  };

  const tap = (fn) => () => { if (Date.now() > quietUntil.current) fn(); };
  const setItem = (id, patch) => onChange(items.map(it => (it.id === id ? { ...it, ...patch } : it)));
  const nudge = (i) => (e) => {
    const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    if (!items[i + step]) return;
    const next = [...items];
    [next[i], next[i + step]] = [next[i + step], next[i]];
    focusGrip.current = i + step;
    onChange(next);
  };
  useEffect(() => {
    if (focusGrip.current === null) return;
    rowEls()[focusGrip.current]?.querySelector(".pe-grip")?.focus();
    focusGrip.current = null;
  });

  return (
    <div ref={listRef} onContextMenu={e => { if (e.target.closest(".pe-row")) e.preventDefault(); }}>
      {items.map((it, i) => {
        const t = ITEM_TYPES[it.type];
        const title = it.name || it.detail || t.label;
        const mode = open?.id === it.id ? open.mode : null;
        return (
          <div key={it.id}>
            <div className={`pe-row${moving?.from === i ? " lifted" : ""}`} onPointerDown={onPointerDown(i)}
              style={{ transform: shift(i), transition: moving && moving.from !== i ? "transform 0.15s" : undefined }}>
              <button className="pe-ic pe-type" aria-label={`Change type of ${title}`} aria-expanded={mode === "type"}
                onClick={tap(() => setOpen(mode === "type" ? null : { id: it.id, mode: "type" }))}><Icon name={it.type} /></button>
              <button className="pe-main" aria-expanded={mode === "edit"} onClick={tap(() => setOpen(mode === "edit" ? null : { id: it.id, mode: "edit" }))}>
                <span className="pe-kind">{t.label}</span>
                <span className="pe-name" style={isEmptyItem(it) ? { color: "var(--text-dim)", fontStyle: "italic" } : undefined}>
                  {isEmptyItem(it) ? "Tap to fill in" : [it.name, it.detail].filter(s => s.trim()).join(" · ")}
                </span>
              </button>
              <button className="pe-ic pe-trash" aria-label={`Delete ${title}`} onClick={tap(() => onDelete(it))}><Icon name="trash" /></button>
              <button className="pe-ic pe-grip" aria-label={`Drag ${title}, or press the up and down arrow keys`} onKeyDown={nudge(i)}><Icon name="grip" /></button>
            </div>
            {mode === "type" && (
              <div className="pe-panel pe-chips">
                {Object.entries(ITEM_TYPES).map(([k, x]) => (
                  <button key={k} className="pe-chip" aria-pressed={k === it.type} onClick={() => { setItem(it.id, { type: k }); setOpen(null); }}>
                    <Icon name={k} size={16} />{x.label}
                  </button>
                ))}
              </div>
            )}
            {mode === "edit" && (
              <form className="pe-panel" onSubmit={e => { e.preventDefault(); setOpen(null); }}>
                <label className="pe-field">{t.nameHint}
                  <input className="input" autoFocus={isEmptyItem(it)} maxLength={200} value={it.name} onChange={e => setItem(it.id, { name: e.target.value })} />
                </label>
                <label className="pe-field">{t.detailHint}
                  <input className="input" maxLength={300} value={it.detail} onChange={e => setItem(it.id, { detail: e.target.value })} />
                </label>
                <button className="btn btn-outline" style={{ minHeight: 44 }}>Done</button>
              </form>
            )}
          </div>
        );
      })}
    </div>
  );
}

const STATUS = {
  saving: ["Saving...", "var(--text-dim)"],
  saved: ["✓ Saved", "var(--success)"],
  error: ["Not saved yet. Retrying...", "var(--danger)"],
  conflict: ["Someone else changed this program. Showing their version; please redo your last change.", "var(--danger)"],
  loadError: ["Couldn't load this Sunday's program. Refresh to try again.", "var(--danger)"],
  resetError: ["Couldn't reset. Please try again.", "var(--danger)"],
  sheetError: ["Saved here, but the last copy to the spreadsheet failed.", "var(--danger)"],
};

export default function ProgramEditor({ row, custom }) {
  const { program, ready, status, saved, change, reset } = custom;
  const [open, setOpen] = useState(null);       // { id, mode: "type" | "edit" }
  const [undo, setUndo] = useState(null);       // { text, program }
  const [preview, setPreview] = useState(false);
  const [paste, setPaste] = useState("");
  const [pasteNote, setPasteNote] = useState("");

  const [statusText, statusColor] = STATUS[status] || [];
  const statusLine = <div aria-live="polite" style={{ fontSize: 12, color: statusColor, minHeight: 18 }}>{statusText}</div>;

  if (!program) {
    return (
      <div style={{ marginTop: 12 }}>
        <style>{CSS}</style>
        {ready && (
          <button className="btn btn-outline" style={{ minHeight: 44 }}
            onClick={() => change({ title: "", items: withIds(itemsFromRow(row)), overrides: {}, hidden: [] })}>
            Customize program
          </button>
        )}
        {statusLine}
      </div>
    );
  }

  const { items } = program;
  // Any ordinary edit makes an older "Undo" unsafe, so it goes away.
  const edit = (patch) => { setUndo(null); change({ ...program, ...patch }); };
  const editUndoable = (patch, text) => { setOpen(null); change({ ...program, ...patch }); setUndo({ text, program }); };

  const applyTemplate = (label, title, source) => {
    const patch = { title, items: withIds(source) };
    if (items.some(i => !isEmptyItem(i))) editUndoable(patch, `Replaced with ${label}`);
    else { setOpen(null); edit(patch); }
  };
  const add = (type) => {
    const item = { id: newItemId(), type, name: "", detail: "" };
    edit({ items: [...items, item] });
    setOpen({ id: item.id, mode: "edit" });
  };
  const addPasted = () => {
    const found = parsePastedProgram(paste);
    if (!found.length) { setPasteNote("Paste at least one line first."); return; }
    editUndoable({ items: [...items.filter(i => !isEmptyItem(i)), ...withIds(found)] }, `Added ${found.length} item${found.length === 1 ? "" : "s"}`);
    setPaste("");
    setPasteNote("Added. Check the types and order above.");
  };
  const past = saved.filter(p => p.sundayKey !== row.sundayKey && p.items.length);
  const blanks = items.filter(isEmptyItem).length;

  return (
    <div>
      <style>{CSS}</style>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ flex: 1 }}>{statusLine}</div>
        <button className="btn btn-outline" style={{ minHeight: 44 }} onClick={() => { setOpen(null); setPreview(p => !p); }}>{preview ? "Edit" : "Preview"}</button>
      </div>

      {preview ? <div style={{ marginTop: 10 }}><ProgramItems items={displayItems(items)} empty="Nothing on this program yet" /></div> : (
        <>
          <div style={{ fontSize: 12, color: "var(--text-dim)", margin: "6px 0" }}>Start from</div>
          <div className="pe-chips" style={{ marginBottom: 12 }}>
            <button className="pe-chip" onClick={() => applyTemplate("the spreadsheet", "", itemsFromRow(row))}>Spreadsheet</button>
            {Object.entries(TEMPLATES).map(([k, t]) => (
              <button key={k} className="pe-chip" onClick={() => applyTemplate(t.label, t.title, t.items)}>{t.label}</button>
            ))}
            {past.length > 0 && (
              <select className="input" aria-label="Copy a past program" style={{ minHeight: 44, maxWidth: "100%" }} value=""
                onChange={e => { const p = past.find(x => x.sundayKey === e.target.value); if (p) applyTemplate(`${formatSunday(p.sundayKey)}`, p.title, p.items); }}>
                <option value="">Copy a past program...</option>
                {past.map(p => <option key={p.sundayKey} value={p.sundayKey}>{p.sundayKey} {p.title}</option>)}
              </select>
            )}
          </div>

          <ItemList items={items} open={open} setOpen={setOpen}
            onChange={next => edit({ items: next })}
            onDelete={it => editUndoable({ items: items.filter(x => x.id !== it.id) }, `Deleted ${it.name || ITEM_TYPES[it.type].label}`)} />

          <div aria-live="polite" style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 48, borderTop: items.length ? "1px solid var(--border)" : undefined }}>
            <span style={{ flex: 1, fontSize: 12, color: "var(--text-dim)", overflowWrap: "anywhere" }}>
              {undo ? undo.text : blanks ? `${blanks} blank item${blanks === 1 ? "" : "s"} won't print` : ""}
            </span>
            {undo && <button className="btn btn-outline" style={{ minHeight: 44 }} onClick={() => { change(undo.program); setUndo(null); setOpen(null); }}>Undo</button>}
          </div>

          <div className="pe-chips" style={{ marginBottom: 14 }}>
            {Object.entries(ITEM_TYPES).map(([k, t]) => <button key={k} className="pe-chip" onClick={() => add(k)}>+ {t.label}</button>)}
          </div>

          <details className="pe-more">
            <summary>Paste a whole program</summary>
            <textarea className="input" rows={6} style={{ width: "100%", boxSizing: "border-box" }} aria-label="Program to paste, one item per line"
              placeholder={"One item per line, for example:\nSpeaker: Ann Lee - Hope\nWard choir: O Holy Night\nHymn: 204. Silent Night"}
              value={paste} onChange={e => { setPaste(e.target.value); setPasteNote(""); }} />
            <div aria-live="polite" style={{ fontSize: 12, color: "var(--text-dim)", minHeight: 18 }}>{pasteNote}</div>
            <button className="btn btn-outline" style={{ minHeight: 44, margin: "4px 0 14px" }} onClick={addPasted}>Turn into program items</button>
          </details>

          <details className="pe-more">
            <summary>Title, hymns, people and sections</summary>
            <label className="pe-field">Program title
              <input className="input" maxLength={120} placeholder="Sacrament Meeting" value={program.title} onChange={e => edit({ title: e.target.value })} />
            </label>
            <div style={{ fontSize: 11, color: "var(--text-dim)", margin: "4px 0 8px" }}>Changes below apply to this Sunday only. Leave a box empty to use the spreadsheet.</div>
            {OVERRIDE_FIELDS.map(f => (
              <label key={f.key} className="pe-field">{f.label}
                <input className="input" maxLength={200} placeholder={(f.hymn ? hymnDisplay(row[f.col]) : row[f.col]) || "Not set in the spreadsheet"}
                  value={program.overrides[f.key] || ""} onChange={e => edit({ overrides: { ...program.overrides, [f.key]: e.target.value } })} />
              </label>
            ))}
            <div style={{ fontSize: 12, color: "var(--text-dim)", margin: "10px 0 6px" }}>Sections to show</div>
            <div className="pe-chips" style={{ marginBottom: 14 }}>
              {Object.entries(HIDEABLE_SECTIONS).map(([k, label]) => {
                const on = !program.hidden.includes(k);
                return (
                  <button key={k} className="pe-chip" aria-pressed={on}
                    onClick={() => edit({ hidden: on ? [...program.hidden, k] : program.hidden.filter(x => x !== k) })}>{on ? "✓ " : ""}{label}</button>
                );
              })}
            </div>
          </details>

          <div className="pe-more" style={{ paddingTop: 10 }}>
            <button className="btn btn-ghost" style={{ minHeight: 44, paddingLeft: 0 }}
              onClick={() => { if (window.confirm("Remove this custom program and go back to the spreadsheet?")) { setUndo(null); setOpen(null); reset(); } }}>
              Reset to spreadsheet
            </button>
          </div>
        </>
      )}
    </div>
  );
}
