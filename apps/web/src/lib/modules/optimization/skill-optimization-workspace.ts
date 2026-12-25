export function optimizationNameFromSegment(segment: string) {
  try {
    const name = decodeURIComponent(segment).trim();
    return /^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,127}$/u.test(name) ? name : undefined;
  } catch {
    return undefined;
  }
}
