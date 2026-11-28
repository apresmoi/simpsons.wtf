import { useEffect, useRef } from "react";
import { mountAdvanced } from "../timeline/advanced.mjs";
import type { Editor } from "../types";
export function AdvancedTimeline({ editor }: { editor: Editor }) {
  const root = useRef<HTMLElement>(null),
    button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!root.current || !button.current) return;
    const view = mountAdvanced({
      root: root.current,
      button: button.current,
      state: () => editor.state,
      seek: (time: number) => editor.transport?.seek(time),
      stop: () => editor.transport?.pause(),
      trim: editor.trim,
      reset: editor.resetTrim,
      audition: (index: number) => editor.transport?.audition(index),
      isAudition: () => editor.transport?.isAudition() || false,
      setSelection: editor.selectRange,
    });
    const off = editor.subscribe(view.render),
      clockOff = editor.subscribeClock(view.update);
    return () => {
      off();
      clockOff();
      view.destroy();
    };
  }, [editor]);
  return (
    <>
      <div className="advanced-toggle">
        <button
          ref={button}
          id="advancedBtn"
          className="btn small"
          aria-expanded="false"
          aria-controls="advancedPanel"
        >
          Advanced
        </button>
      </div>
      <section
        ref={root}
        id="advancedPanel"
        className="advanced-panel"
        aria-label="Advanced timeline"
        hidden
      />
    </>
  );
}
