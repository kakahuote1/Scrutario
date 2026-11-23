const { cleanContinuousText, cleanDisplayText, cleanTextLine } = require('../src/main/text-clean');
const { normalizeOcrBlocks, textFromOcrBlocks } = require('../src/main/ocr');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(cleanTextLine('求，qiu2；《說文》ABC-123') === '求qiu說文ABC', 'line cleaning failed');
assert(cleanDisplayText('大學，之道。\n在明明德！') === '大學之道\n在明明德', 'display cleaning failed');
assert(cleanContinuousText('汗 han4，水也。') === '汗han水也', 'continuous cleaning failed');

const blocks = normalizeOcrBlocks([
  {
    text: '求，qiu2；',
    score: 0.9,
    end: '\n',
    box: [[0, 0], [100, 0], [100, 20], [0, 20]]
  },
  {
    text: '，！？',
    score: 0.8,
    box: [[0, 30], [100, 30], [100, 50], [0, 50]]
  }
]);

assert(blocks.length === 1, 'punctuation-only OCR block was not removed');
assert(blocks[0].text === '求qiu', 'OCR block text was not cleaned');
assert(textFromOcrBlocks(blocks) === '求qiu', 'OCR block text merge failed');

console.log(JSON.stringify({ ok: true }));
