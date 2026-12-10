/**
 * Normalize answer for comparison: trim, collapse whitespace, lowercase for text.
 * Numbers: accept comma or dot as decimal separator.
 */
function normalizeAnswer(value) {
  if (value == null) return '';
  let s = String(value).trim().replace(/\s+/g, ' ');
  return s;
}

function parseNumber(s) {
  const normalized = s.replace(',', '.');
  if (/^-?\d+(\.\d+)?$/.test(normalized)) {
    return parseFloat(normalized);
  }
  return null;
}

function answersMatch(studentRaw, correctRaw) {
  const a = normalizeAnswer(studentRaw);
  const b = normalizeAnswer(correctRaw);
  const numA = parseNumber(a);
  const numB = parseNumber(b);
  if (numA !== null && numB !== null) {
    return numA === numB;
  }
  return a.toLowerCase() === b.toLowerCase();
}

module.exports = { normalizeAnswer, answersMatch, parseNumber };
