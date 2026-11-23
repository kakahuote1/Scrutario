# PDF 边界与实战能力测试记录

## 测试约束

- 不做整本 OCR，不一次性跑千页、万页识别。
- 所有测试单进程顺序执行，避免并发占用 CPU。
- 抽页测试优先覆盖首页、中间页、末页。
- 命令必须有时限：PDF 信息 15 秒、单页渲染 65 秒、扫描规则预处理 30 秒、导入前文字层探针 30 秒。

## 自动测试脚本

- 新增 `scripts/smoke-pdf-boundaries.js`。
- 新增 npm 命令：`npm run smoke:pdf-boundaries`。
- 覆盖内容：
  - `pdfinfo` 读取页数和页面信息。
  - `pdftoppm` 低 DPI 抽页渲染首页、中间页、末页。
  - 对同一批抽样页执行扫描规则预处理，验证页码映射。
  - 渲染预处理后的 PDF，检查裁剪页可显示且没有 `NaN`/坏 PDF 操作符。
  - 使用导入路径的文字层抽样探针，验证扫描型大 PDF 不会逐页提取空文字层。

## 本轮样本结果

| PDF | 页数 | 抽页渲染 | 扫描规则预处理 | 预处理页渲染 | 文字层探针 |
| --- | ---: | --- | --- | --- | --- |
| `百页_高质量横排_页面不稳飘逸.pdf` | 252 | 通过 | 通过 | 通过 | 通过 |
| `百页_简单高质量横排.pdf` | 179 | 通过 | 通过 | 通过 | 通过，检测到原生文字层 |
| `千页_竖排_不清晰_带图.pdf` | 1457 | 通过 | 通过 | 通过 | 通过，判定为扫描件 |
| `万页_竖排.pdf` | 9890 | 通过 | 通过 | 通过 | 通过，判定为扫描件 |

测试报告保存在 `tmp/pdf-boundary/report.json`，抽页图和预处理 PDF 保存在 `tmp/pdf-boundary/`。

## 实测发现与修复

1. 万页 PDF 深页随机渲染明显慢。
   - 第 4945 页约 26 秒，第 9890 页约 50 秒。
   - 结论：深页预览不能假设秒开，测试脚本保留 65 秒单页渲染时限，并记录耗时。

2. 扫描型万页 PDF 导入前全文字层提取过慢。
   - 修复前：`extractTextFromPdf` 对 `万页_竖排.pdf` 全量提取空文字层约 41 秒。
   - 修复后：导入路径先抽样 5 页判断原生文字层；扫描件直接生成空页占位，约 2 秒完成。

3. 框选扫描规则生成的预处理 PDF 曾出现空白裁剪页。
   - 原因：`pdf-lib` 的 `embedPage` 裁剪框需要 `left/bottom/right/top`，不能传 `x/y/width/height`。
   - 修复：增加坐标转换，回归测试检查预处理 PDF 不含 `NaN` 操作符，并渲染预处理页确认非空白。

## 本轮验证命令

- `node --check src\main\pdf.js`，15 秒，通过。
- `node --check src\main\main.js`，15 秒，通过。
- `node --check src\main\scan-rules.js`，15 秒，通过。
- `node --check scripts\smoke-pdf-boundaries.js`，15 秒，通过。
- `npm run smoke:scan-rules`，60 秒，通过。
- `npm run smoke:pdf-boundaries`，300 秒，通过。
- `npm run smoke:documents`，60 秒，通过。
- `npm run smoke:app`，90 秒，通过。
- `npm run build:win`，300 秒，通过，更新 `dist\古籍检索 安装程序.exe`。
- `$env:GUJI_SMOKE='1'; $env:GUJI_USER_DATA_DIR='D:\cursor\workplace\search\tmp\dist-smoke-userData-pdf'; .\dist\win-unpacked\古籍检索.exe`，90 秒，退出码 0。
