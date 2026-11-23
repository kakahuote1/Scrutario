# JS 基线与 TS 当前版对照审查

## 对照范围

- JS 基线：当前仓库 `HEAD` 解压到 `tmp/js-baseline`
- TS 当前版：当前工作区 TypeScript 源码经 `npm run build:ts` 生成的运行产物
- 目标：确认架构语言迁移后，主进程、preload、renderer、真实 GUI、打包产物没有功能丢失或界面破坏

## 后端与 IPC

- 主进程 IPC 通道：JS 基线 93 个，TS 当前版 93 个
- preload 调用通道：JS 基线 99 个，TS 当前版 99 个
- 对照结果：没有缺失通道，没有新增不明通道

后端模块导出项逐项一致：

- `database`
- `document-converters`
- `document-importer`
- `exporters`
- `file-identity`
- `library-package`
- `ocr-packages`
- `ocr`
- `pdf-worker-host`
- `pdf-worker`
- `pdf`
- `scan-rules`
- `text-clean`
- `text-index`
- `training`

## 后端行为烟测

同一批脚本分别加载 JS 基线代码和 TS 当前运行产物，结果如下：

- `smoke-text-clean`：两边通过，摘要一致
- `smoke-scan-rules`：两边通过，摘要一致
- `smoke-scan-rule-template`：两边通过，摘要一致
- `smoke-search-db`：两边通过，摘要一致
- `smoke-exporters`：两边通过，摘要一致
- `smoke-documents`：两边通过，摘要一致
- `smoke-image-to-pdf`：两边通过，摘要一致
- `smoke-library-package`：两边通过，摘要一致
- `smoke-ocr-chunks`：两边通过，摘要一致
- `smoke-training`：两边通过，摘要一致
- `smoke-document-importer`：两边通过，摘要一致
- `smoke-large-pdf-rules`：两边通过，摘要一致
- `smoke-pdf-boundaries`：两边通过，摘要一致
- `smoke-default-packages`：基线补接同一份 `dist/packages` 后通过，当前版通过

结论：后端接口面和主要行为没有因 TS 迁移丢失

## 前端与 GUI

- JS 基线启动：通过，标题为 `Scrutario`
- TS 当前版启动：通过，标题为 `Scrutario`
- JS 基线截图烟测：通过，生成 22 张截图
- TS 当前版截图烟测：通过，生成 22 张截图
- 22 张截图文件名全部一致
- 22 张截图宽高全部一致
- 没有截图缺失、空图或尺寸变化

观察到的差异：

- `layout-pdf-preview.png` 的内容不同：JS 基线显示 PDF 单页预览加载失败，TS 当前版能正常显示转换后的 PDF 页面
- 该差异不是迁移回退，而是当前版保留了文档转换预览的正常渲染结果

## 交互审查

- JS 基线 `smoke:ui-interactions` 在规则 PDF 预览比例检查处失败
- TS 当前版 `smoke:ui-interactions` 通过，包含规则框右键菜单、精细框选、缩放、训练窗口等检查
- 当前版曾复现一次训练截图确认的时序失败，已增强确认/取消按钮的 `pointerup` 与 `click` 双事件处理，并加防重入
- 修复后当前版 `smoke:ui-interactions` 连续两次通过

结论：当前 TS 版前端没有发现界面缺失；相对 JS 基线，规则预览和文档转换预览表现更稳定

## 发布产物验证

- `npm run typecheck`：通过
- `npm run build:ts`：通过
- `npm run build:packages`：通过
- `npm run build:update-manifest`：通过
- `npm run release:clean`：通过
- 打包后的免安装 EXE 启动 smoke：通过

产物位置：

- `dist/Scrutario_Setup.exe`
- `dist/win-unpacked/Scrutario.exe`
- `dist/packages/umi_paddle.socr`
- `dist/packages/doc_converter.sconv`
- `dist/packages/paddleocr_train.strain`

## 结论

本轮对照没有发现 TS 迁移导致的后端接口缺失、preload 通道缺失、模块导出缺失、核心行为失败或主要界面尺寸异常。当前版相对 JS 基线存在两处正向差异：规则预览比例烟测通过、文档转换 PDF 预览正常显示。训练截图按钮做了事件稳定性增强，不改变界面和流程。
