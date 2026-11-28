import { useEffect, useRef, useState } from "react";
import { attachSuggestions } from "../catalog/suggestions.mjs";
import { faceSvg } from "./avatars.mjs";
import { displayLabel } from "../catalog/labels";
import { Icon } from "./Icons";
import type { Editor, Step, Result, Clip, Visual } from "../types";
export function Avatar({ name }: { name: string }) {
  return (
    <span
      className="avatar"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: faceSvg(name) }}
    />
  );
}
function words(text: string) {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)];
}
export function ScriptRow({
  editor,
  step,
  result,
  index,
  characters,
  onTrim,
}: {
  editor: Editor;
  step: Step;
  result: Result;
  index: number;
  characters: string[];
  onTrim: (clip: Clip) => void;
}) {
  const ta = useRef<HTMLTextAreaElement>(null),
    li = useRef<HTMLLIElement>(null),
    latest = useRef(step),
    [editing, setEditing] = useState(false),
    [menu, setMenu] = useState(false),
    [takes, setTakes] = useState(false);
  latest.current = step;
  useEffect(() => {
    if (!ta.current) return;
    return attachSuggestions(ta.current, () => ({
      segments: editor.state.real.segments,
      character: latest.current.character,
    }));
  }, [editor]);
  useEffect(() => {
    if (ta.current) {
      ta.current.style.height = "0px";
      ta.current.style.height = `${ta.current.scrollHeight}px`;
    }
  }, [step.text, editing]);
  const patch = (value: Partial<Step>, slow = false) =>
    editor.patch(step.id, value, slow);
  const type = step.type;
  const visuals = editor.state.real.visuals as Visual[];
  const clips = (result?.clips || []).map(
    (i) => editor.state.comp!.clips[i],
  ) as Clip[];
  const error = result?.error
    ? "This line needs a character or a valid clip."
    : result?.missing?.length
      ? `${result.missing.length} word(s) unavailable for ${displayLabel(step.character)}. Try another word.`
      : "";
  function drag(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const node = event.currentTarget;
    node.setPointerCapture(event.pointerId);
    const origin = event.clientY;
    let target = index;
    const move = (e: PointerEvent) => {
      if (li.current)
        li.current.style.transform = `translateY(${e.clientY - origin}px)`;
      const rows = [...document.querySelectorAll<HTMLElement>("#steps > li")];
      target = rows.filter(
        (row) =>
          row.dataset.id !== step.id &&
          e.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2,
      ).length;
    };
    const end = (e: PointerEvent) => {
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", end);
      node.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      if (li.current) li.current.style.transform = "";
      if (e.type === "pointerup") editor.move(step.id, target);
    };
    const cancel = (e: PointerEvent) => end(e);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (node.hasPointerCapture(event.pointerId))
          node.releasePointerCapture(event.pointerId);
        end(new PointerEvent("pointercancel"));
      }
    };
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
  }
  const tokens = words(step.text);
  let pos = 0;
  const highlighted = tokens.map((word, n) => {
    const start = word.index!,
      before = step.text.slice(pos, start);
    pos = start + word[0].length;
    const clip = clips.find(
      (c) => n >= (c.tokenFrom ?? -1) && n < (c.tokenTo ?? -1),
    );
    const missing = result?.missing?.some((m) => m.token === n);
    return (
      <span key={start}>
        {before}
        <span
          className={missing ? "miss" : clip ? "src" : ""}
          title={
            clip
              ? `${clip.videoId} · ${clip.start.toFixed(3)}–${clip.end.toFixed(3)} s`
              : missing
                ? "No matching clip"
                : undefined
          }
          onDoubleClick={(e) => {
            if (clip) {
              e.stopPropagation();
              onTrim(clip);
            }
          }}
        >
          {word[0]}
        </span>
      </span>
    );
  });
  return (
    <li
      ref={li}
      className={`step${editing ? " is-editing" : ""}`}
      data-id={step.id}
      data-type={type}
      aria-label={`Line ${index + 1}`}
    >
      <button
        className="grip"
        onPointerDown={drag}
        aria-label={`Move line ${index + 1}`}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            editor.move(step.id, index + (e.key === "ArrowUp" ? -1 : 1));
          }
        }}
      >
        ⠿
      </button>
      {type === "dialogue" ? (
        <>
          <Avatar name={step.character} />
          <select
            className="step-char"
            aria-label={`Character for line ${index + 1}`}
            value={step.character}
            onChange={(e) =>
              patch({ character: e.target.value, take: null, prevTake: null })
            }
          >
            {characters.map((c) => (
              <option key={c} value={c}>{displayLabel(c)}</option>
            ))}
          </select>
          <div className="f-dialogue">
            <div
              className="step-view"
              aria-hidden="true"
              onClick={() => {
                setEditing(true);
                ta.current?.focus();
              }}
            >
              {step.text ? (
                <>
                  {highlighted}
                  {step.text.slice(pos)}
                </>
              ) : (
                <span className="ph">Write their line…</span>
              )}
            </div>
            <textarea
              ref={ta}
              className="step-text"
              rows={1}
              lang="es"
              value={step.text}
              placeholder="Write their line…"
              aria-label={`Text for line ${index + 1}`}
              onInput={(e) =>
                patch(
                  { text: e.currentTarget.value, take: null, prevTake: null },
                  true,
                )
              }
              onChange={() => {}}
              onFocus={() => setEditing(true)}
              onBlur={() => {
                setEditing(false);
                editor.flush();
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") ta.current?.blur();
              }}
            />
          </div>
        </>
      ) : (
        <>
          <span className="avatar">{type === "pause" ? "Ⅱ" : "▶"}</span>
          <span className="step-kind">
            {type === "pause" ? "Pause" : "Action"}
          </span>
          <div className="step-fields">
            {type === "pause" && (
              <label className="mini">
                <input
                  className="pause-dur"
                  aria-label="Pause duration"
                  type="number"
                  min=".1"
                  max="30"
                  step=".1"
                  value={Number.isFinite(step.duration) ? step.duration : ""}
                  onChange={(e) =>
                    patch({ duration: e.target.valueAsNumber }, true)
                  }
                />
                s
              </label>
            )}
            <select
              aria-label="Visual clip"
              value={step.visualId || ""}
              onChange={(e) => patch({ visualId: e.target.value || null })}
            >
              <option value="">
                {type === "pause" ? "Hold frame" : "Choose a visual clip"}
              </option>
              {visuals.map((v) => (
                <option key={v.id} value={v.id}>
                  {displayLabel(v.label)}
                </option>
              ))}
            </select>
            {type === "action" && (
              <label className="mini check">
                <input
                  type="checkbox"
                  checked={step.sound}
                  onChange={(e) => patch({ sound: e.target.checked })}
                />
                Sound
              </label>
            )}
          </div>
        </>
      )}
      <button
        className="icon-btn row-btn"
        aria-label={`Delete line ${index + 1}`}
        onClick={() => editor.remove(step.id)}
      >
        <Icon name="trash" />
      </button>
      <button
        className="icon-btn row-btn"
        aria-label={`More options for line ${index + 1}`}
        aria-expanded={menu}
        onClick={() => setMenu(!menu)}
      >
        ⋮
      </button>
      {error && (
        <p className="step-note" data-level="err">
          {error}
        </p>
      )}
      {menu && (
        <div className="react-row-menu" role="group" aria-label="Line options">
          <button
            onClick={() => editor.move(step.id, index - 1)}
            disabled={index === 0}
          >
            Move up
          </button>
          <button onClick={() => editor.move(step.id, index + 1)}>
            Move down
          </button>
          {type === "dialogue" && (
            <>
              <button onClick={() => setTakes(!takes)}>Choose take</button>
              <button onClick={() => editor.shuffle(step.id)}>Shuffle</button>
              <button
                disabled={!step.prevTake}
                onClick={() => editor.take(step.id, step.prevTake)}
              >
                Previous take
              </button>
            </>
          )}
          {(["dialogue", "pause", "action"] as const)
            .filter((t) => t !== type)
            .map((t) => (
              <button
                key={t}
                onClick={() => {
                  patch({ type: t });
                  setMenu(false);
                }}
              >
                Convert to {t}
              </button>
            ))}
          {clips.map((c, i) => (
            <button key={c.key} onClick={() => onTrim(c)}>
              Trim “{c.text}”
            </button>
          ))}
        </div>
      )}
      {menu && takes && (
        <div className="react-takes" role="radiogroup" aria-label="Takes">
          {result?.plans.map((p, i) => (
            <button
              key={p.id}
              role="radio"
              aria-checked={p.id === result.planId}
              onClick={() => editor.take(step.id, p.id)}
            >
              Take {i + 1}: {p.clips.map((c) => c.text).join(" · ")}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
