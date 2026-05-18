interface ExportDocumentItem {
  title?: string;
  author?: string;
  dynasty?: string;
  version?: string;
  tags?: string;
  remarks?: string;
}

interface ExportPageItem {
  page_number: number;
  ocr_text?: string;
  corrected_text?: string;
}

export type ExportFormat = 'html' | 'markdown' | 'pdf' | 'text';

export function safeFileStem(value: unknown): string {
  return String(value || 'OCR全文')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'OCR全文';
}

function pageText(page: ExportPageItem): string {
  return String(page?.corrected_text || page?.ocr_text || '').trim();
}

function metaParts(documentItem: ExportDocumentItem): string[] {
  return [documentItem.dynasty, documentItem.author, documentItem.version, documentItem.tags, documentItem.remarks]
    .map((part) => String(part || '').trim())
    .filter(Boolean);
}

function escapeHtml(value: unknown): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildExportText(documentItem: ExportDocumentItem, pages: ExportPageItem[]): string {
  const meta = metaParts(documentItem).join(' · ');
  const lines = [documentItem.title || '未命名资料'];
  if (meta) lines.push(meta);
  lines.push('');

  for (const page of pages) {
    lines.push(`----- 第 ${page.page_number} 页 -----`);
    lines.push(pageText(page));
    lines.push('');
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function buildExportMarkdown(documentItem: ExportDocumentItem, pages: ExportPageItem[]): string {
  const lines = [`# ${documentItem.title || '未命名资料'}`];
  const meta = metaParts(documentItem);
  if (meta.length) {
    lines.push('');
    for (const item of meta) {
      lines.push(`- ${item}`);
    }
  }
  for (const page of pages) {
    lines.push('', `## 第 ${page.page_number} 页`, '', pageText(page));
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function buildExportHtml(documentItem: ExportDocumentItem, pages: ExportPageItem[]): string {
  const title = documentItem.title || '未命名资料';
  const meta = metaParts(documentItem).join(' · ');
  const pageHtml = pages.map((page) => {
    const body = escapeHtml(pageText(page)).replace(/\n/g, '<br>');
    return `<section class="page"><h2>第 ${page.page_number} 页</h2><p>${body}</p></section>`;
  }).join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 36px; color: #111827; font-family: "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; line-height: 1.75; }
    h1 { margin: 0 0 8px; font-size: 24px; }
    .meta { margin: 0 0 24px; color: #4b5563; font-size: 13px; }
    .page { break-inside: avoid; margin: 0 0 24px; }
    h2 { margin: 0 0 8px; border-bottom: 1px solid #d1d5db; padding-bottom: 4px; font-size: 16px; }
    p { margin: 0; white-space: normal; word-break: break-word; }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  ${meta ? `<p class="meta">${escapeHtml(meta)}</p>` : ''}
  ${pageHtml}
</body>
</html>
`;
}

export function resolveExportFormat(filePath: unknown): ExportFormat {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.pdf')) return 'pdf';
  return 'text';
}
