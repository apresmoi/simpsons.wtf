import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createEditor, stories } from "./editor/store.mjs";
import { Icons, Icon } from "./components/Icons";
import { Player } from "./components/Player";
import { ScriptRow, Avatar } from "./components/ScriptRow";
import { AdvancedTimeline } from "./components/AdvancedTimeline";
import type { Step, Result, Clip } from "./types";

function TrimDialog({
  clip,
  onClose,
  onApply,
  onReset,
}: {
  clip: Clip;
  onClose: () => void;
  onApply: (value: {
    start: number;
    end: number;
    srcStart: number;
    srcEnd: number;
  }) => void;
  onReset: () => void;
}) {
  const [start, setStart] = useState(clip.start),
    [end, setEnd] = useState(clip.end);
  return (
    <div className="react-modal-backdrop" onClick={onClose}>
      <section
        className="pop react-trim"
        role="dialog"
        aria-modal="true"
        aria-label="Trim clip"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="pop-head">
          <strong>
            {clip.character} · {clip.text}
          </strong>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <p>
          {clip.videoId} · {clip.srcStart.toFixed(3)}–{clip.srcEnd.toFixed(3)} s
        </p>
        <div className="pop-fields">
          <label>
            Start (s)
            <input
              autoFocus
              type="number"
              min="0"
              step=".01"
              value={start}
              onChange={(e) => setStart(e.target.valueAsNumber)}
            />
          </label>
          <label>
            End (s)
            <input
              type="number"
              min="0"
              step=".01"
              value={end}
              onChange={(e) => setEnd(e.target.valueAsNumber)}
            />
          </label>
        </div>
        <div className="pop-actions">
          <button className="btn" onClick={onReset}>
            Reset
          </button>
          <button
            className="btn accent"
            disabled={
              !Number.isFinite(start) ||
              !Number.isFinite(end) ||
              start < 0 ||
              end <= start
            }
            onClick={() =>
              onApply({
                start,
                end,
                srcStart: clip.srcStart,
                srcEnd: clip.srcEnd,
              })
            }
          >
            Apply
          </button>
        </div>
      </section>
    </div>
  );
}
// Labeling tools are dev-only: in production builds this is false and the whole review bundle is dropped.
const labeling = import.meta.env.DEV;
const ReviewWorkspace = labeling ? lazy(() => import("./components/ReviewWorkspace").then((m) => ({ default: m.ReviewWorkspace }))) : null;
export function App() {
  const editor = useMemo(() => createEditor(), []);
  useSyncExternalStore(editor.subscribe, editor.snapshot);
  const readReviewRoute = () => {
    if (!labeling) return null;
    const path = location.pathname.replace(/\/$/, '');
    if (path === '/label/audio') return 'audio' as const;
    if (path === '/label/video') return 'audiovisual' as const;
    return null;
  };
  const [reviewRoute, setReviewRoute] = useState(readReviewRoute);
  const reviewPage = reviewRoute !== null;
  const reviewMode = reviewRoute || 'audio';
  function navigateReview(open: boolean, mode: 'audio'|'audiovisual' = 'audio') {
    editor.transport?.pause();
    const url = new URL(location.href);
    url.pathname = open ? `/label/${mode === 'audio' ? 'audio' : 'video'}` : '/';
    url.searchParams.delete('view');
    history.pushState(null,'',url);
    setReviewRoute(open ? mode : null);
    window.scrollTo(0,0);
  }
  useEffect(() => {
    const sync = () => { editor.transport?.pause(); setReviewRoute(readReviewRoute()); };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [editor]);
  const [library, setLibrary] = useState(false),
    [trim, setTrim] = useState<Clip | null>(null),
    [mobileVideo, setMobileVideo] = useState(false);
  const s = editor.state;
  useEffect(() => {
    void editor.init();
    const hash = () => void editor.loadURL();
    window.addEventListener("hashchange", hash);
    Object.assign(window, {
      __builder: s,
      __builderApi: {
        storyJSON: () => JSON.stringify(editor.exactStory()),
        openStory: editor.open,
        playbackSnapshot: () => editor.transport?.snapshot(),
        setRandom: (fn: () => number) => {
          s.random = fn;
        },
      },
    });
    return () => {
      window.removeEventListener("hashchange", hash);
      editor.destroy();
    };
  }, [editor]);
  useEffect(() => {
    document.body.dataset.mode = "real";
    document.body.dataset.view = mobileVideo ? "video" : "story";
  }, [mobileVideo]);
  const characters = [
    ...new Set([
      "Homero",
      "Marge",
      "Bart",
      "Lisa",
      ...s.real.segments.map((x: { character: string }) => x.character),
      ...s.steps.real.map((x: Step) => x.character),
    ]),
  ];
  async function share() {
    try {
      const url = await editor.url();
      history.replaceState(null, "", url);
      try {
        await navigator.clipboard.writeText(url);
        editor.message("Link copied.");
      } catch {
        window.prompt("Copy your scene link:", url);
      }
    } catch (e) {
      editor.message((e as Error).message);
    }
  }
  return (
    <>
      <Icons />
      <header className="top">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 40 30">
              <rect
                x="1"
                y="2"
                width="38"
                height="26"
                rx="8"
                fill="currentColor"
              />
              <path d="m16 9 11 6-11 6z" fill="#0f0f0f" />
            </svg>
          </span>
          <span className="brand-name">
            simpsons<span className="brand-domain">.wtf</span>
          </span>
          <span className="brand-tagline">Make the Simpsons say anything</span>
        </div>
        <div className="top-actions">
          {labeling && <button className="btn" id="reviewPairsBtn"
            onClick={() => navigateReview(!reviewPage)}>
            {reviewPage ? "Editor" : "Label audio"}
          </button>}
          {labeling && !reviewPage && <button className="btn" onClick={() => navigateReview(true,'audiovisual')}>Label video + audio</button>}
          <button
            id="shareBtn"
            className="btn accent share-btn"
            onClick={share}
            disabled={!s.steps.real.length}
          >
            <Icon name="share" />
            <span className="share-txt">Share</span>
          </button>
        </div>
      </header>
      <div hidden={reviewPage}><main className="work">
        <Player editor={editor} />
        <section
          className="timeline"
          id="timeline"
          aria-label="Editor and stories"
        >
          <div className="sidebar-tabs" role="tablist" aria-label="Your scene">
            <button
              id="editorTab"
              className="sidebar-tab"
              role="tab"
              aria-selected={!library}
              onClick={() => setLibrary(false)}
            >
              Editor
            </button>
            <button
              id="storiesBtn"
              className="sidebar-tab"
              role="tab"
              aria-selected={library}
              onClick={() => setLibrary(true)}
            >
              Stories
            </button>
          </div>
          {library ? (
            <div id="storiesMenu" className="story-library">
              <p className="library-title">Pick a story to get started</p>
              <p className="library-description">
                Choose a scene. Make it yours.
              </p>
              {stories.map((story) => (
                <button
                  className="story-card"
                  key={story.id}
                  onClick={() => {
                    editor
                      .openNamed(story.id)
                      .then(() => setLibrary(false))
                      .catch((e: Error) => editor.message(e.message));
                  }}
                >
                  <span className="story-art">
                    {story.characters.map((c) => (
                      <Avatar key={c} name={c} />
                    ))}
                  </span>
                  <span className="story-copy">
                    <strong>{story.title}</strong>
                    <span className="menu-sub">{story.description}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div id="editorPanel" className="editor-panel">
              <div className="tl-head">
                <h2>Script</h2>
                <button
                  id="paceBtn"
                  className="btn ghost small"
                  title="Add editable pauses between lines"
                  onClick={() => editor.pace()}
                >
                  Pacing
                </button>
                <button
                  id="randomBtn"
                  className="btn ghost small"
                  onClick={() => editor.shuffle()}
                  title="Shuffle clips without changing the words"
                >
                  ⇄<span className="random-label"> Random</span>
                </button>
                <button
                  className="btn phone-only"
                  onClick={() => setMobileVideo(true)}
                >
                  Watch video
                </button>
              </div>
              <ol id="steps" className="steps">
                {(s.steps.real as Step[]).map((step, index) => (
                  <ScriptRow
                    key={step.id}
                    editor={editor}
                    step={step}
                    index={index}
                    result={
                      s.comp?.steps.find(
                        (r: Result) => r.id === step.id,
                      ) as Result
                    }
                    characters={characters}
                    onTrim={setTrim}
                  />
                ))}
              </ol>
              {!s.steps.real.length && (
                <p className="steps-empty">
                  Add your first line to start the scene.
                </p>
              )}
              <div className="tl-foot" role="group" aria-label="Add to script">
                {(["dialogue", "pause", "action"] as const).map((type) => (
                  <button
                    key={type}
                    id={
                      type === "dialogue"
                        ? "addStep"
                        : type === "pause"
                          ? "addPause"
                          : "addAction"
                    }
                    className="add-pill"
                    onClick={() => editor.add(type)}
                  >
                    <Icon name="plus" />
                    {type[0].toUpperCase() + type.slice(1)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
        <AdvancedTimeline editor={editor} />
      </main>
      {mobileVideo && (
        <button
          className="btn mobile-script-toggle"
          onClick={() => setMobileVideo(false)}
        >
          Edit script
        </button>
      )}
      </div>
      {ReviewWorkspace && reviewPage && <Suspense fallback={null}><ReviewWorkspace key={reviewMode} mode={reviewMode} onClose={() => navigateReview(false)} /></Suspense>}
      {trim && (
        <TrimDialog
          key={trim.key}
          clip={trim}
          onClose={() => setTrim(null)}
          onApply={(value) => {
            editor.trim(trim, value);
            setTrim(null);
          }}
          onReset={() => {
            editor.resetTrim(trim);
            setTrim(null);
          }}
        />
      )}
    </>
  );
}
