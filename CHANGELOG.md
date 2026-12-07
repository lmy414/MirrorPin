# Changelog

格式基于 [Keep a Changelog](https://keepachangelog.com/)，版本遵循 [SemVer](https://semver.org/)。

## [0.6.0] - 2026-12-07

- 精细插画的强对比边界改用两侧材料色投票。细线按走向落格，浅色底上的发丝和机甲支架可保留单格宽度。
- 空间分离的近色材质可以共用色阶。邻格支持不足的短突刺会合入邻区，紧凑高光、受保护的亮带和连续斜线保留。
- 新增平移和水平镜像局部匹配。相似图案在统一的亚格相位上生成像素模板。闭合环可单独匹配，遮挡、尺度差异和局部颜色差异均参与校验。
- `diagnostics.structure` 增加材质合并、硬边投票、细线投影、几何清理和模板实例统计。八组真实样本验收附带三版网格比较和离线 Worker 实测。

## [0.5.0] - 2026-12-07

- 精细插画先在源图上划分区域，按板规合并小块，再把发束、亮带、五官和衣片投影到豆格。每个区域共同选择一个材料色号。
- 精细采样新增分析图尺寸、源区域数和小特征格数诊断。沿用现有场景、板规、构图参数和 Worker 协议。
- 新增曲线连通性、平坦区碎片、透明覆盖和区域色号一致性回归。真实样本验收可对照三个版本的同位置放大图。
- Q13 四种板规的默认档和 32 色档分别校验 0.4.1 网格哈希。验收报告保留孤点占全部连通块的旧统计，另按有效豆数检验孤点比例。

## [0.4.1] - 2026-12-07

- 增加精细插画采样、暗部色阶间距诊断，以及 116×116、145×145 和自定义板规。

## [0.4.0] - 2026-12-07

- 固定板规默认完整放入原图。支持居中铺满、手动像素选区和前端构图预览。
- 板规入口、Worker 和 CLI 支持人物插画、Q 版简笔画和写实照片三种场景。
- 插画采样在高对比格内选取代表色，沿相邻格恢复细线，在平坦区域合并相近色。场景色数预算优先合并用量较少、色差较小的色号。
- 诊断信息记录取景框、板内占用矩形、场景和实际采样方式。

## [0.3.0] - 2026-09-01

### Added

- 线性光、Alpha-aware 精确面积采样与统一 `GridSamples`（coverage、variance、edgeX、edgeY）。
- 每格 top-K MARD CIEDE2000 候选和确定性边缘敏感 Potts/ICM 空间优化。
- 置信度/边缘感知连通分量清理，以及能量感知 `maxColors`、空间分量级 `minBeads`。
- 统一 operation budget、阶段 timing、能量拆分与 before/after fragmentation diagnostics。
- `standard / less / minimal` 三种可序列化质量 profile。
- Webapp 与 minitool 共享 Worker 协议、requestId、真实阶段进度、取消和 algorithm version。
- IndexedDB schema v2 保存图片、参数、Grid、diagnostics 和版本。
- 可重复验收矩阵：mean/P95 CIEDE2000、碎片、flat transition、edge F1、thin-line recall、颜色数、耗时、内存和三次确定性 SHA-256。
- 完全自包含 Webapp 部署 ZIP，含根 `index.html` 与 `/generating`、`/result`、`/error` 物理路由别名，不再依赖 Tailwind/Lucide CDN 或 SPA rewrite。
- README 增加示例图片及 104×104、78×78、52×52 三种板规的拼豆图纸输出展示。

### Changed

- 产品默认切换为 `guided + area + spatial on + top-K 8`；默认预降色和抖动关闭。
- Alpha 标签域统一为 `coverage >= 0.5` / `alpha >= 128`，连续 coverage 继续用于物理颜色积分。
- 主体 mask 在裁剪和平滑之前建立；透明隐藏 RGB 不再污染边缘。
- fixed/fill 的 DPID 与 area 直接输出目标板规，不再绕过或二次 BOX。
- CLI、Webapp、minitool 和公共 board API 统一走 `generatePatternBead()` 主管线。
- 版本统一由 `ALGORITHM_VERSION = 0.3.0` 提供。

### Compatibility

- `generatePatternBead()` 旧字段继续接受。
- `box` 作为面积采样兼容名保留。
- `src/core/pipeline.ts`、`despeckle`、`limitColorsIdx`、`mergeRareIdx` 保留 legacy 导出，但不再是产品默认路径。

## [0.2.0] - 2026-08-27

### Added

- L0、Guided、高斯保边平滑与 DPID 降采样。
- CLI `--smooth`、`--smooth-sigma`、`--scale`。

## [0.1.0] - 2026-08-27

### Added

- `generatePatternBead()`、MARD 291/221、正式 PNG/CSV、材料清单、基础 CLI 与后处理。
