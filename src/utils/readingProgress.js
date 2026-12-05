export const readingRatio = (entry) => {
  const page = entry?.page;
  const total = entry?.total;
  if (typeof page !== "number" || typeof total !== "number" || total <= 0) return null;
  return Math.min(1, Math.max(0, (page + 1) / total));
};
