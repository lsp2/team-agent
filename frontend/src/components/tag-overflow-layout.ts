export function visibleTagCount(widths: readonly number[], available: number, gap: number, counterWidth: (hidden: number) => number) {
  if (available <= 0) return 0

  const occupied = [0]
  for (const width of widths) {
    const next = occupied[occupied.length - 1] + (occupied.length > 1 ? gap : 0) + width
    if (next > available) break
    occupied.push(next)
  }

  let visible = occupied.length - 1
  if (visible === widths.length) return visible

  while (visible > 0 && occupied[visible] + gap + counterWidth(widths.length - visible) > available) {
    visible--
  }
  return visible
}
