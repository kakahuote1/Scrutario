const HAN_OR_LATIN_RE = /[\p{Script=Han}A-Za-z]/gu;

export function cleanTextLine(value: unknown): string {
  const source = String(value || '').normalize('NFKC');
  const chars = source.match(HAN_OR_LATIN_RE);
  return chars ? chars.join('') : '';
}

export function cleanDisplayText(value: unknown): string {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => cleanTextLine(line))
    .filter(Boolean)
    .join('\n');
}

export function cleanContinuousText(value: unknown): string {
  return cleanTextLine(value);
}
