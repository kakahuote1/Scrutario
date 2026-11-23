"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cleanTextLine = cleanTextLine;
exports.cleanDisplayText = cleanDisplayText;
exports.cleanContinuousText = cleanContinuousText;
const HAN_OR_LATIN_RE = /[\p{Script=Han}A-Za-z]/gu;
function cleanTextLine(value) {
    const source = String(value || '').normalize('NFKC');
    const chars = source.match(HAN_OR_LATIN_RE);
    return chars ? chars.join('') : '';
}
function cleanDisplayText(value) {
    return String(value || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
        .map((line) => cleanTextLine(line))
        .filter(Boolean)
        .join('\n');
}
function cleanContinuousText(value) {
    return cleanTextLine(value);
}
