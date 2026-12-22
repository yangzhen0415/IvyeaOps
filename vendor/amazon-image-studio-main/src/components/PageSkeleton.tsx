/** Neutral placeholder shown while a heavy view chunk is loading. */
export function PageSkeleton() {
  return (
    <div className="studio-skeleton" role="status" aria-label="正在加载">
      <div className="studio-skeleton__bar" style={{ width: '38%' }} />
      <div className="studio-skeleton__row">
        <div className="studio-skeleton__block" />
        <div className="studio-skeleton__block studio-skeleton__block--wide" />
      </div>
      <div className="studio-skeleton__grid">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="studio-skeleton__card" />)}
      </div>
    </div>
  )
}
