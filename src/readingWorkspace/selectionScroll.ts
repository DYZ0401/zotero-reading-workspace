/** Leave visible text still; reveal an offscreen selection near the upper quarter. */
export function selectionScrollTarget(
  current: number,
  height: number,
  start: number,
  end: number,
  maximum: number,
): number {
  if (
    ![current, height, start, end, maximum].every(Number.isFinite) ||
    height <= 0
  )
    return current;
  const margin = Math.min(36, height * 0.1),
    visibleStart = current + margin,
    visibleEnd = current + height - margin;
  if (start >= visibleStart && end <= visibleEnd) return current;
  // A selection taller than the viewport stays still while its beginning is visible.
  if (
    end - start > height - margin * 2 &&
    start >= visibleStart &&
    start < visibleEnd
  )
    return current;
  return Math.max(0, Math.min(maximum, start - height * 0.22));
}
