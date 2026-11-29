import { labelProgress } from '../review/progress.mjs';

const SLICES = [['good', 'Sounds good', 'var(--accent)'], ['bad', 'Sounds bad', '#e5675a'], ['skipped', 'Skipped (other voice)', '#7a7f87'], ['left', 'Still to label', 'var(--raised)']] as const;

/** Donut of the current queue plus how much of each voice has been heard and fixed. */
export function LabelProgress(props: { segments: any[]; reviews: any[]; queue: any[]; memory: any; mode: string; characters: string[]; phrases?: {total: number; ready: number} }) {
  const p = labelProgress(props);
  // Phrases whose every join is approved: ready at load, plus those each good label here finished.
  const good = new Set(props.reviews.filter(r => r.mode === props.mode && r.verdict === 'good').map(r => r.pairId));
  const ready = props.phrases && Math.min(props.phrases.total, props.phrases.ready + props.queue.reduce((n, q) => n + (good.has(q.id) ? q.completes || 0 : 0), 0));
  const { total } = p.queue, done = total - p.queue.left;
  const r = 42, c = 2 * Math.PI * r;
  let offset = 0;
  return <aside className="label-progress" aria-label="Labeling progress">
    <h2>Progress</h2>
    <figure className="lp-donut">
      <svg viewBox="0 0 100 100" role="img" aria-label={`${done} of ${total} pairs in this queue labeled`}>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--raised)" strokeWidth="12" />
        {total > 0 && SLICES.slice(0, 3).map(([key, , color]) => {
          const len = (p.queue[key] / total) * c, el = <circle key={key} cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="12"
            strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 50 50)" />;
          offset += len; return el;
        })}
        <text x="50" y="49" textAnchor="middle" className="lp-big">{total ? Math.round((done / total) * 100) : 0}%</text>
        <text x="50" y="63" textAnchor="middle" className="lp-small">{done} / {total}</text>
      </svg>
      <figcaption>This queue</figcaption>
    </figure>
    <ul className="lp-legend">{SLICES.map(([key, label, color]) => <li key={key}><i style={{ background: color }} />{label}<b>{p.queue[key]}</b></li>)}</ul>
    {props.phrases && <><h3>Phrases ready to play</h3>
      <p className="lp-phrases"><b>{ready}</b> of {props.phrases.total} phrases have every join checked</p>
      <div className="lp-bar"><div style={{ width: `${props.phrases.total ? (ready! / props.phrases.total) * 100 : 0}%` }} /></div></>}
    <h3>All labels</h3>
    <ul className="lp-stats">
      <li>Joins judged<b>{p.joins.good + p.joins.bad}</b></li>
      <li>Good joins<b>{p.joins.good}</b></li>
      <li>Edges fixed<b>{p.edges}</b></li>
      <li>Wrong voice flagged<b>{p.speakers}</b></li>
    </ul>
    <h3>Words heard per voice</h3>
    <ul className="lp-voices">{p.voices.map(v => {
      const pct = v.words ? (v.heard / v.words) * 100 : 0;
      return <li key={v.character}><span>{v.character}</span><span className="lp-pct">{pct < 1 && v.heard ? '<1' : Math.round(pct)}%</span>
        <div className="lp-bar"><div style={{ width: `${Math.max(pct, v.heard ? 1 : 0)}%` }} /></div></li>;
    })}</ul>
  </aside>;
}
