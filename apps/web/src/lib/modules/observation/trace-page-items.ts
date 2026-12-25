export function tracePageItems(page: number, last: number): (number | 'left-gap' | 'right-gap')[] {
  if (last <= 7) return Array.from({ length: last }, (_, index) => index + 1);
  if (page <= 3) return [1, 2, 3, 4, 'right-gap', last];
  if (page >= last - 2) return [1, 'left-gap', last - 3, last - 2, last - 1, last];
  return [1, 'left-gap', page - 1, page, page + 1, 'right-gap', last];
}
