# OCR 精英模型调研与接入门槛

更新时间：2026-05-12

## 结论

不再把 Umi-OCR 当作唯一方向。Umi 只是当前已跑通的 PaddleOCR 封装底座，后续应把识别能力抽象成“可安装、可检测、可调用、可测试”的引擎包。

用户界面只展示已经在本机真实跑通的能力。只支持下载、没有执行器、许可证风险不可控、无法后台调用、或打包后不能运行的模型，不进入普通用户的选择列表。

## 首批候选分层

1. 常规古籍 OCR：PaddleOCR PP-OCRv5 Server

   官方文档说明 PP-OCRv5 支持简体、繁体、英文、日文、竖排、罕见字等场景，并相对 PP-OCRv4 有明显提升。
   这是最适合作为主力的方向，应优先做“官方 PaddleOCR 直接调用版”，减少对 Umi 桌面壳的依赖。
   验收重点：横排、竖排、繁体、古籍样本、万页抽页、后台分块、打包后启动速度。

2. 复杂版面与阅读顺序：PP-StructureV3

   官方说明 PP-StructureV3 强化版面检测、表格、公式、图表理解和阅读顺序恢复，可输出 Markdown。
   它更适合报刊、辞书、多栏、标题和表格混排，不应替代普通 OCR，而应作为复杂版面方案。
   验收重点：分栏顺序、页眉页脚排除、标题与正文顺序、输出坐标能否映射回 PDF。

3. 高复杂兜底：PaddleOCR-VL-1.5

   官方模型卡说明它是 0.9B 文档解析 VLM，面向扫描、倾斜、拍屏、光照和复杂文档，可输出 JSON/Markdown，并支持 llama.cpp/Ollama/LM Studio 方向。
   它可能适合非常复杂页面或结构化解析，但硬件、体积和速度风险高，不能默认给普通用户启用。
   验收重点：CPU 可用性、量化体积、单页耗时、中文古籍准确度、是否能提供可校对坐标。

4. 轻量高速兼容：RapidOCR / CnOCR PP-OCRv5 ONNX

   RapidOCR 和 CnOCR 都提供 ONNX 路线，适合 CPU 兼容和较快部署；CnOCR 的检测模型列表包含 PP-OCRv5 server 检测和竖排支持。
   这类能力适合清晰横排或低配机器，但必须用我们的古籍样本实测后才能标为可选。
   验收重点：Windows 免安装、模型目录可控、竖排效果、繁体和古籍样本准确度。

5. 稳定兜底但非精英：Tesseract tessdata_best

   Tesseract 是 Apache 2.0，部署成熟，`tessdata_best` 可用更慢速度换取较好准确率。
   但它不应作为古籍高精度主力，只适合断网、极低配或英文/简单中文兜底。
   默认不放入“精英模型”首批列表，除非后续测试显示它在某些样本上有明确价值。

## 暂不纳入普通用户列表

1. Surya

   Surya 的 OCR、布局分析、阅读顺序和表格能力很强，适合研究比较。
   但代码为 GPL，模型权重是带商业限制的 modified AI Pubs OpenRAIL-M。若软件未来公开分发或商用，许可证风险需要先解决。
   可作为内部测试候选，不直接给普通用户下载。

2. GOT-OCR2.0

   模型方向先进，支持普通 OCR、格式化 OCR、区域交互等。
   官方原始实现要求 CUDA 11.8、Torch 2.0.1 和 Flash-Attention，普通 Windows 小白部署成本过高。
   可测试 HuggingFace/ONNX 路线，但未证明 CPU/免安装可用前不进入用户列表。

## 统一验收门槛

每个模型必须通过以下测试后才允许显示给用户：

1. 安装测试

   能下载到软件数据目录，支持断点续传和校验。
   普通用户不能被要求安装 Python、uv、CUDA、模型管理器或配置系统环境；如果能力需要运行时，必须由软件自动下载托管运行时并固定在软件数据目录。
   不写入系统 Python、用户 AppData 隐藏目录或 C 盘不可控位置。
   删除能力时能删净安装目录、模型缓存和不再使用的托管运行时。

2. 调用测试

   能被主程序后台调用，不弹出第三方 GUI。
   能返回文本、行块、置信度和坐标；不能只返回一段不可定位文本。
   能按指定页码、指定区域、指定规则执行。

3. 样本测试

   必须跑 `pdf/` 目录下四类样本：简单横排、高质量但页面不稳、千页竖排不清晰带图、万页竖排。
   万页样本不全量跑，采用固定页、深页、随机页和规则裁剪抽样。
   记录每页耗时、字符数、识别块数、置信度、失败原因和资源占用。

4. 产品测试

   能边扫边看、暂停继续、取消、失败页重试、搜索命中跳转。
   打包后的 `dist/win-unpacked` 必须能安装、运行、调用、删除。
   日志必须能追踪下载、安装、调用和失败原因。

## 当前本机实测结论

截至 2026-05-12，普通用户界面只保留已经能完成产品闭环的能力。

1. Umi Paddle 高精度

   已完成下载、安装、启用、真实 PDF 抽样和打包后启动测试。它仍是当前最稳的高精度本地方案，但对万页竖排深页可能达到数十秒/页，需要依赖规则裁剪、后台队列和断点落库。

2. RapidOCR ONNX 高速精英

   已完成安装、自检和四类真实 PDF 第 5 页抽样。横排清晰样本表现稳定，竖排疑难样本输出偏少，因此仅作为清晰资料和大批量任务的高速兼容能力。

3. CnOCR、PaddleOCR 顶级套件、PaddleOCR-VL

   已进入内部候选，但不默认展示给普通用户。CnOCR 真实竖排样本无输出；PaddleOCR 顶级套件真实样本验证超时；PaddleOCR-VL 能加载模型但产品级调用闭环未通过。后续必须先通过四类真实 PDF 样本和打包验证，才可解除实验状态。

## 资料来源

- PaddleOCR PP-OCRv5 / Pipeline 文档：https://www.paddleocr.ai/main/en/version3.x/pipeline_usage/OCR.html
- PaddleOCR PP-StructureV3 文档：https://www.paddleocr.ai/main/en/version3.x/algorithm/PP-StructureV3/PP-StructureV3.html
- PaddleOCR-VL-1.5 模型卡：https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.5
- RapidOCR 官方仓库：https://github.com/RapidAI/RapidOCR
- CnOCR 官方仓库：https://github.com/breezedeus/CnOCR
- Tesseract 文档：https://tesseract-ocr.github.io/tessdoc/Installation.html
- Surya 官方仓库：https://github.com/datalab-to/surya
- GOT-OCR2.0 官方仓库：https://github.com/Ucas-HaoranWei/GOT-OCR2.0
