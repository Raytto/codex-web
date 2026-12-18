// updated_at is also the optimistic revision on composer and queued edits.
// Two actions in one millisecond (or a local clock adjustment) must not
// let a stale form refer to a later edit of the same row.
export function nextDraftRevision(previous?: string | null) {
  const time = previous ? Date.parse(previous) : NaN;
  return new Date(Number.isFinite(time) ? Math.max(Date.now(), time + 1) : Date.now()).toISOString();
}
