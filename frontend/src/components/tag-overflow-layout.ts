type Placement = { row: number; width: number }

export function visibleTagCount(widths: readonly number[], available: number, gap: number, counterWidth: (hidden: number) => number) {
  if (available <= 0) return 0

  function append(previous: Placement, width: number): Placement {
    const bounded = Math.min(width, available)
    const offset = previous.width ? previous.width + gap : 0
    return offset + bounded <= available
      ? { row: previous.row, width: offset + bounded }
      : { row: previous.row + 1, width: bounded }
  }

  const placements: Placement[] = [{ row: 1, width: 0 }]
  for (const width of widths) {
    const next = append(placements[placements.length - 1], width)
    if (next.row > 2) break
    placements.push(next)
  }

  let visible = placements.length - 1
  if (visible === widths.length) return visible

  while (visible > 0 && append(placements[visible], counterWidth(widths.length - visible)).row > 2) {
    visible--
  }
  return visible
}
