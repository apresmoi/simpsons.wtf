import { useEffect, useRef, useSyncExternalStore } from "react";
import { createTransport } from "../playback/transport.mjs";
import { Icon } from "./Icons";
import { subtitleAt } from "../editor/scene.mjs";
import type { Editor } from "../types";
export const clock = (t: number) =>
  `${Math.floor(Math.max(0, t) / 60)}:${(Math.max(0, t) % 60).toFixed(1).padStart(4, "0")}`;
export function Player({ editor }: { editor: Editor }) {
  useSyncExternalStore(editor.subscribeClock, editor.clockSnapshot);
  useSyncExternalStore(editor.subscribe, editor.snapshot);
  const host = useRef<HTMLDivElement>(null),
    stage = useRef<HTMLDivElement>(null);
  const s = editor.state,
    comp = s.comp;
  useEffect(() => {
    const transport = createTransport({
      host: host.current,
      state: s,
      changed: editor.tick,
      message: editor.message,
      flush: editor.flush,
    });
    editor.transport = transport;
    transport.prepare();
    const observer = new ResizeObserver(([entry]) =>
      document.documentElement.style.setProperty(
        "--video-height",
        `${entry.contentRect.height}px`,
      ),
    );
    if (stage.current) observer.observe(stage.current);
    return () => {
      observer.disconnect();
      transport.destroy();
      editor.transport = null;
    };
  }, [editor]);
  const play = () => editor.transport?.toggle();
  const subtitle = s.playing || s.t > 0 ? subtitleAt(comp, s.t) : null;
  return (
    <section className="preview" aria-label="Preview">
      <div className="stage" ref={stage}>
        <div className="frame" id="frame">
          <div id="ytStack" className="view yt-stack" ref={host} />
          {!comp?.clips.length && (
            <div className="view empty-view">
              <p className="empty-title">Write your scene</p>
              <p className="empty-text">
                Choose a character and write a line in Latin American Spanish.
              </p>
            </div>
          )}
          {subtitle && (
            <p className="subtitle" aria-live="polite">
              <span>{subtitle.text}</span>
            </p>
          )}
          <div id="notice" className="notice" role="status" hidden={!s.message}>
            {s.message}
          </div>
          {!s.playing && !!comp?.clips.length && (
            <button
              id="centerPlay"
              className="center-play"
              onClick={play}
              aria-label="Play scene"
            >
              <Icon name="play" />
            </button>
          )}
          <div className="controls" id="controls">
            <div className="scrub-wrap">
              <input
                id="scrub"
                className="scrub"
                type="range"
                min="0"
                max={comp?.duration || 0}
                step=".01"
                value={s.t}
                aria-label="Scene position"
                onChange={(e) => editor.transport?.seek(Number(e.target.value))}
              />
            </div>
            <div className="ctl-row">
              <button
                id="playBtn"
                className="ctl ctl-main"
                onClick={play}
                aria-label={s.playing ? "Pause" : "Play"}
              >
                <Icon name={s.playing ? "pause" : "play"} />
              </button>
              <button
                className="ctl"
                id="restartBtn"
                aria-label="Return to start"
                onClick={() => editor.transport?.restart()}
              >
                <Icon name="restart" />
              </button>
              <span id="timeLabel" className="time">
                {clock(s.t)} / {clock(comp?.duration || 0)}
              </span>
              <span className="ctl-spacer" />
              {s.loading && <span>Loading…</span>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
