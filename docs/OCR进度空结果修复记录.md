# OCR 进度与空结果修复记录

## 用户问题

- Kraken 识别 `test\千页_竖排_不清晰_带图.pdf` 时，界面显示已处理大量页面，但阅读文本为空
- 进度条、分段信息和页面结果不同步，出现“已处理 1456/1457 页但当前页无结果”的状态
- 部分页面识别结果会先出现，随后被空结果覆盖，置信度变成 0
- 修复后必须用真实前端、真实离线能力包和真实样本验证，不能依赖本机开发环境

## 根因

- Python OCR runner 的流式 `page_done` 会先写入页面结果，最终 chunk payload 为空时又覆盖已写入内容
- 已安装能力包内的 `python-ocr-runner.py` 可能停留在旧版本，应用更新后没有自动同步
- Kraken 当前基底模型对低清中文竖排样本不适配，会输出拉丁噪声，不能当作可用中文识别结果
- 渲染端进度合并会保留最大 processed，却混用旧 chunk/message，导致界面状态错乱

## 修复

- 页面落库保留 `status` 与 `ocr_error`，支持 `low_quality` 状态，避免把不可用结果当成完成
- Python 分块 OCR 改为先汇总流式页，再按最终结果、fallback 与质量策略统一提交页面
- 新增中文质量闸门：连续低质量页会提前中止 OCR，并提示模型不适合当前资料
- 能力包加载、自检和取引擎描述时自动同步应用内最新 runner，避免旧包沿用旧逻辑
- Kraken 默认传入文字方向，并改用更适合竖排试探的 boxes 分割器，缩短单页超时
- 前端 OCR 进度合并丢弃过期低进度事件，避免分段、页数和消息互相污染

## 验证

- `npm run verify:ocr-models` 通过，四个 OCR 能力模型矩阵有效
- `npm run verify:release-readiness` 通过，发布产物结构有效
- `npm run build:win` 通过，已重新生成安装包、免安装目录、源码包和更新清单
- `npm run smoke:first-launch` 通过，首次启动 1221ms 内进入可见主界面
- `npm run smoke:ui-interactions` 通过，规则右键菜单、缩放精度、训练窗口均可用
- `npm run smoke:chunks` 通过，覆盖流式结果不被空 payload 覆盖、低质量页中止、页码映射等回归
- 真实 `kraken_htr.socr` 离线包导入后识别低清竖排样本第 1 页，结果被标记为 `low_quality`，错误为“中文字符过少：0/52”

## 结论

- 进度和空结果覆盖问题已修复
- Kraken 基底模型仍不适合该中文低清竖排样本，后续应优先使用更适配中文的模型或完成 Kraken 中文古籍微调
