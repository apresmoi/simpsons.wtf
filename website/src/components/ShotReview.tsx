import { useEffect, useState, type ReactNode } from 'react';
import '../review/review.css';
import { AudioCutTimeline } from './AudioCutTimeline';

type Props = {
  queue: any[];
  characters: string[];
  verifiedCount: number;
  preview: ReactNode;
  playing: boolean;
  error?: string;
  head?: (index: number) => number | null;
  onPlay: (shot: any) => void;
  onStop: () => void;
  onSave: (record: any) => void;
  onClose: () => void;
};

export function ShotReview({ queue, characters, verifiedCount, preview, playing, error, head, onPlay, onStop, onSave, onClose }: Props) {
  const [index, setIndex] = useState(0);
  const [bounds, setBounds] = useState<{ start?: number; end?: number }>({});
  const [wrongChar, setWrongChar] = useState(false);
  const [actual, setActual] = useState('');
  const [localError, setLocalError] = useState('');
  const item = queue[index];

  useEffect(() => {
    setBounds({});
    setWrongChar(false);
    setActual('');
    setLocalError('');
  }, [item?.id]);

  const adjusted = () => ({
    ...item.shot,
    start: bounds.start ?? item.shot.start,
    end: bounds.end ?? item.shot.end,
  });

  function play() {
    setLocalError('');
    onPlay({ ...item, shot: adjusted() });
  }

  function move(next: number) {
    onStop();
    setIndex(Math.max(0, Math.min(next, queue.length)));
  }

  function save(verdict: 'good' | 'bad') {
    try {
      const shot: any = { ...item.shot };
      if (bounds.start != null && bounds.start !== item.shot.start) shot.proposedStart = bounds.start;
      if (bounds.end != null && bounds.end !== item.shot.end) shot.proposedEnd = bounds.end;
      if (wrongChar) {
        shot.characterCorrect = false;
        if (actual) shot.actualCharacter = actual;
      }
      onSave({
        pairId: item.id,
        mode: 'visual',
        verdict,
        shot,
        issues: [],
        notes: '',
        createdAt: new Date().toISOString(),
      });
      onStop();
    } catch (e) {
      setLocalError((e as Error).message);
    }
  }

  return <section className="pair-review" aria-label="Verify speaking shots">
    <div className="pr-top">
      <button className="btn" onClick={onClose}>← Back to editor</button>
      <span>{item ? `${index + 1} / ${queue.length}` : 'Finished'} · {verifiedCount} verified</span>
    </div>
    <h1>Speaking shots</h1>
    <p className="pr-subtitle">Watch the clip, trim to the clean speaking moment, and confirm who is talking on screen.</p>
    {!item ? <div className="pr-complete">
      <h2>{queue.length ? 'All done for now' : 'No candidate shots left'}</h2>
      <p>{verifiedCount} verified speaking shots ready for playback.</p>
    </div> : <>
      <div className="pr-listen">
        <div className="pr-caption">
          <span>{item.character}</span>
          {item.voiceConfirmed && <span> · Voice confirmed</span>}
        </div>
        <p className="pr-impact">
          {item.verifiedForCharacter} verified shot{item.verifiedForCharacter === 1 ? '' : 's'} for {item.character} · {item.duration.toFixed(1)}s
        </p>
        <h2>{item.shot.text || 'Clip'}</h2>
        {preview}
      </div>
      <div className="pr-timelines" role="group" aria-label="Shot timeline">
        <AudioCutTimeline
          key={item.id}
          clip={item.shot}
          label="Speaking shot"
          head={head ? () => head(0) : undefined}
          start={bounds.start ?? item.shot.start}
          end={bounds.end ?? item.shot.end}
          onChange={(edge, value) => { onStop(); setLocalError(''); setBounds((old) => ({ ...old, [edge]: value })); }}
        />
      </div>
      <div className="pr-identity" role="group" aria-label="Wrong character">
        <span>Wrong speaker?</span>
        <button className="btn" aria-pressed={wrongChar} onClick={() => setWrongChar((v) => !v)}>Wrong character</button>
      </div>
      {wrongChar && <div className="pr-actual" role="group" aria-label="Who is speaking">
        <label>
          Who is speaking?
          <select value={actual} onChange={(e) => setActual(e.target.value)}>
            <option value="">Don't know</option>
            {characters.filter((c) => c !== item.character).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      </div>}
      <div className="pr-verdict">
        <button className="btn accent pr-play" onClick={() => playing ? onStop() : play()}>
          {playing ? 'Stop' : '▶ Watch shot'}
        </button>
        <button className="btn accent" disabled={wrongChar && !actual} onClick={() => save('good')}>
          {wrongChar && actual ? `✓ ${actual} speaking on screen` : '✓ Speaking on screen'}
        </button>
        <button className="btn" onClick={() => save('bad')}>✗ Off-screen / skip</button>
        <button className="btn" disabled={bounds.start == null && bounds.end == null} onClick={() => { onStop(); setBounds({}); }}>
          Reset trim
        </button>
      </div>
      {(localError || error) && <p role="alert" className="pr-error">{localError || error}</p>}
      <div className="pr-nav">
        <button className="btn" disabled={!index} onClick={() => move(index - 1)}>Previous</button>
        <button className="btn" onClick={() => move(index + 1)}>Skip →</button>
      </div>
    </>}
  </section>;
}
