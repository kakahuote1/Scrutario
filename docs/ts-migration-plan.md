# Scrutario TypeScript 迁移计划

目标：把 Scrutario 从 JavaScript 主导迁移为 TypeScript 主导，同时保持现有功能、界面流程、打包产物和发布流程稳定。迁移期间每完成一个阶段就在本文档打勾，未完成项不提前标记。

## 迁移原则

- 不重写产品功能，只迁移语言、类型边界和工程结构
- 现有 Electron 入口、HTML 引用和打包逻辑保持可运行
- TypeScript 源文件成为业务代码的主来源，运行所需 JavaScript 由构建脚本生成
- 前端界面和交互不做设计变更，迁移只服务于工程结构
- 完成后必须通过类型检查、核心烟测、真实 GUI 烟测和 Windows 打包验证

## 阶段清单

- [x] 1. 建立 TypeScript 工程骨架
  - [x] 加入 TypeScript、`tsconfig.json`、`tsconfig.build.json`
  - [x] 加入 `typecheck` 和 `build:ts` 脚本
  - [x] `start` 和 `build:win` 已接入 TS 构建，避免运行旧源代码

- [x] 2. 建立共享类型边界
  - [x] 用 `src/types/models.d.ts` 定义文献、页面、OCR、规则、搜索、书签、能力包、更新、训练和日志类型
  - [x] 用 `src/types/preload-api.d.ts` 定义 preload 暴露给 renderer 的 API 边界
  - [x] 类型文件只参与检查，不生成运行用 JavaScript

- [x] 3. 迁移纯逻辑模块
  - [x] `text-clean`
  - [x] `file-identity`
  - [x] `exporters`
  - [x] `library-package`
  - [x] `scan-rules`
  - [x] `document-importer`

- [x] 4. 迁移主进程服务模块
  - [x] `pdf`
  - [x] `pdf-worker-host`
  - [x] `pdf-worker`
  - [x] `text-index`
  - [x] `document-converters`
  - [x] `ocr-packages`
  - [x] `ocr`
  - [x] `database`
  - [x] `training`
  - [x] `main` 入口迁移为 TS，并保留现有窗口、日志、更新、能力包、OCR 队列和 IPC 行为

- [x] 5. 迁移 preload 与 IPC 合约
  - [x] `preload.ts` 覆盖原 preload 逻辑
  - [x] 通过共享声明文件统一 renderer/main 的调用边界
  - [x] 继续输出 `preload.js`，保证 Electron 打包和现有 HTML 引用不变

- [x] 6. 迁移 renderer UI
  - [x] `renderer.ts` 覆盖主界面逻辑
  - [x] `training-window.ts` 覆盖训练窗口逻辑
  - [x] 使用专门的 renderer 编译脚本生成浏览器脚本，避免 CommonJS 包装破坏页面运行
  - [x] 未调整 UI 功能位置、视觉样式和用户流程

- [x] 7. 清理运行产物边界
  - [x] 保留现有 `.js` 作为 Electron/HTML 运行产物
  - [x] 删除不需要的类型 JS 产物
  - [x] 新业务源码以 `.ts` 为主，构建脚本负责生成对应运行文件

- [x] 8. 测试与打包验收
  - [x] 类型检查通过
  - [x] TS 构建通过
  - [x] 核心逻辑、资料包、文档导入、OCR 分块、训练、PDF 边界和大 PDF 规则烟测通过
  - [x] Electron 启动、真实 UI 交互和截图烟测通过
  - [x] Windows setup、免安装目录、三个能力包和更新清单重新生成成功
