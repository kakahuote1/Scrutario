# Scrutario

Scrutario 是一款面向古籍、地方志、影印书和个人文献库的本地桌面检索软件?它把资料导入、OCR、校对、全文检索、书签、目录、沉浸阅读和训练数据采集放在同一个工作流里，默认数据保存在软件目录下，不要求普通用户配置运行环境?

![Scrutario 阅读与校对界面](media/reader.png)

## 核心能力

- 本地资料库：支持 PDF、图片、Word、EPUB、TXT 等常见资料导入，文献、索引、模型和日志按应用数据目录统一管理
- 高速检索：正文、书名、作者和元数据统一入库，支持精确与模糊检索，跨页连续文本也能参与搜索
- OCR 与校对：PDF 原页和识别文本并排显示，支持阅读、校对、识别块视图，搜索跳转后高亮命中文本
- 扫描规则：按页码、范围、规律和自定义框选控制 OCR 区域，规则框支持缩放、拖拽、图层和右键菜单
- 能力包管理：OCR、文档转换和训练能力以离线包形式安装，也可通过 GitHub Release 检测和更新
- 训练数据采集：校对时可截图保存字形样本，训练控制台用于整理数据、备份模型和生成本地模型
- 沉浸阅读：支持单页或双文献同屏阅读，滚轮缩放、拖拽移动、方向键翻页和书签跳转
- 安全卸载与更新：安装和更新不删除用户资料，卸载只处理 Scrutario 自己创建的数据

## 界面预览

### 资料库、阅读与校对

左侧为目录、搜索和书签入口，中间保留文献预览与校对空间，常用操作保持可见，低频操作放到更多菜单或右键菜单?

![阅读与校对](media/reader.png)

### OCR 方案选择

一个模型对应一个识别能力，开始 OCR 时只选择模型和本次运行模式?模型是否可用、下载和离线导入都在当前流程内完成?

![OCR 方案选择](media/ocr-profile-dialog.png)

### OCR 扫描规则

规则界面支持翻页预览、滚轮缩放、框选识别区和排除区，适合竖排古籍、多栏页面、折痕、页眉和批注等复杂扫描资料?

![扫描规则](media/scan-rules-dialog.png)

### 沉浸阅读

沉浸模式只保留阅读行为，可拖入第二份文献形成左右或上下分屏，适合对读、查校和长时间阅读?

![沉浸阅读](media/immersive-reader.png)

### 设置与能力包

设置页按 OCR、转换、训练、模型、资料包、存储、日志和键位组织?白天和夜间模式可在侧边栏快速切换?

![设置页](media/settings.png)

![夜间模式](media/settings-dark.png)

### 训练数据采集

训练控制台可独立浮动，支持截图粘贴、手动保存、提交训练、模型备份和本地模型管理?

![训练控制台](media/training-dialog.png)

## 使用流程

1. 导入资料：拖入 PDF、图片或常见文档格式
2. 填写信息：录入书名、作者、版本、分类等元数据
3. 设置规则：选择默认规则或为特殊页配置识别范围、排除范围和文字方向
4. 选择 OCR：选择已安装模型，并按效率、平衡或精确模式运行
5. 即扫即看：后台 OCR 可暂停、继续或取消，已识别页面可立即校对和检索
6. 检索阅读：通过目录、搜索、书签或沉浸模式打开文献和页面
7. 备份迁移：资料库和能力包可导入导出，方便换机和离线分发

## 安装与能力包

首次发布的 Release 包含：

- `Scrutario_Setup.exe`：Windows 安装器
- `umi_paddle.socr`：OCR 能力包
- `doc_converter.sconv`：文档转换能力包
- `paddleocr_train.strain`：训练能力包

安装器默认可创建桌面快捷方式?用户无法访问 GitHub 时，可以手动下载或接收离线能力包，在设置页或导入流程中选择“导入离线能力包”?

## 数据位置

Scrutario 默认把资料、索引、模型、训练集、日志和缓存放在安装目录下的 `data` 目录?更新程序不会清空 `data`，卸载程序也只处理 Scrutario 标记过的程序数据，避免误删用户文件?

## 更新机制

从 `v0.1` 开始，Scrutario 使用 GitHub Release 作为唯一更新渠道?应用会定时检查安装器和能力包更新，发现新版本后弹窗展示简短说明，用户可以确认更新、取消或跳过该版本?

## 从源码运行

源码面向开发者?普通用户请使用 Release 中的安装器和能力包?

```powershell
npm install
npm run start
```

常用验证命令：

```powershell
npm run smoke:ui
npm run smoke:ui-interactions
npm run smoke:app
```

构建 Windows 安装包：

```powershell
npm run build:win
```

维护者构建 Release 时需要准备默认 OCR 资源目录，Release 中的能力包由构建脚本生成，不直接提交到源码仓库?

## Release 资产

发布 `v0.1` 时建议同时上传以下文件，GitHub 会自动生成源码 zip：

- `Scrutario_Setup.exe`
- `Scrutario_Setup.exe.blockmap`
- `latest.yml`
- `scrutario-update.json`
- `umi_paddle.socr`
- `doc_converter.sconv`
- `paddleocr_train.strain`

`latest.yml` 和 `*.blockmap` 用于安装器增量更新，`scrutario-update.json` 用于能力包更新?

## 第三方组件

项目使用 Electron、PDF.js、sql.js、7-Zip 组件以及 OCR、文档转换相关能力包?第三方许可信息保存在 `third-party-licenses/`?
