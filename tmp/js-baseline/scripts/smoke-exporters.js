const {
  buildExportHtml,
  buildExportMarkdown,
  buildExportText,
  resolveExportFormat,
  safeFileStem
} = require('../src/main/exporters');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const documentItem = {
  title: '资治通鉴/测试',
  author: '司马光',
  dynasty: '宋',
  version: '影印本',
  tags: '史部',
  remarks: '校对样本'
};
const pages = [
  { page_number: 1, ocr_text: '臣光曰', corrected_text: '' },
  { page_number: 2, ocr_text: '天子之职莫大于礼', corrected_text: '天子之职莫大于礼' }
];

const text = buildExportText(documentItem, pages);
const markdown = buildExportMarkdown(documentItem, pages);
const html = buildExportHtml(documentItem, pages);

assert(safeFileStem(documentItem.title) === '资治通鉴_测试', 'unsafe file stem was not cleaned');
assert(text.includes('----- 第 2 页 -----') && text.includes('天子之职莫大于礼'), 'text export content is incomplete');
assert(markdown.includes('## 第 1 页') && markdown.includes('- 司马光'), 'markdown export content is incomplete');
assert(html.includes('<html lang="zh-CN">') && html.includes('臣光曰'), 'html export content is incomplete');
assert(resolveExportFormat('a.md') === 'markdown', 'markdown format was not detected');
assert(resolveExportFormat('a.html') === 'html', 'html format was not detected');
assert(resolveExportFormat('a.pdf') === 'pdf', 'pdf format was not detected');
assert(resolveExportFormat('a.txt') === 'text', 'text format was not detected');

console.log(JSON.stringify({
  ok: true,
  textLength: text.length,
  markdownLength: markdown.length,
  htmlLength: html.length
}));
