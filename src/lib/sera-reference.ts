// A printed document identifier is a literal value, not independent search words.
export function explicitReceiptReference(question: string): string | null {
  const match = question.match(
    /\b(?:receipt|invoice|transaction|order)\s+(?:reference|number|id|ref)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9/_-]{2,63})\b/i,
  );
  const value = match?.[1];
  return value && /\d/.test(value) ? value : null;
}
