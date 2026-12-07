# MirrorPin API 0.6.0

本文档面向 `mirrorpin-core` 使用者。产品入口统一为 `generatePatternBead()` 或板规封装 `generateForBoard()`。

## 包入口

浏览器和 Web Worker 从 `mirrorpin-core/browser` 导入算法、色卡、质量档、RGBA 渲染和材料统计。浏览器打包时不会引入 `sharp` 或 Node.js 内置模块。

```ts
import { generateForBoard, renderPatternImage } from 'mirrorpin-core/browser';
```

Node.js 项目可继续从 `mirrorpin-core` 导入全部 API，包括 `renderPatternSvg()` 和 `renderPatternPng()`。也可以通过 `mirrorpin-core/render-node` 单独导入 Node 渲染器。

## 数据类型

```ts
interface RgbaImage { width: number; height: number; data: Uint8ClampedArray }
interface Swatch { code: string; hex: string }
interface Cell { code: string; hex: string; external: boolean }
interface Grid { rows: number; cols: number; cells: Cell[][]; colorCount: number }
```

Alpha 契约：连续 coverage 用于采样；`coverage >= 0.5`（源 Alpha 128）才是有效拼豆格。透明隐藏 RGB 不参与平滑、面积积分或 DPID。

## 色卡

```ts
import { MARD291, MARD221 } from 'mirrorpin-core';
MARD291.length; // 291
MARD221.length; // 221，A-H/M 标准子集
```

## generatePatternBead

```ts
const grid = generatePatternBead(image, {
  palette: MARD221,
  fixed: { w: 78, h: 78 },
  scene: 'illustration',
  composition: { mode: 'contain' },
});
```

### 主要 BeadOptions

下表中的算法默认值适用于省略 `scene` 的底层调用。板规入口和 CLI 默认选择人物插画场景。

| 字段 | 类型 | clean 默认 | 说明 |
|---|---|---|---|
| `palette` | `readonly Swatch[]` | MARD291 | 色卡 |
| `maxSide` | number | 50 | auto 网格最大边长 |
| `fixed` | `{w,h}` | — | 固定板规 |
| `fill` | boolean | false | fixed 时按比例裁铺满 |
| `cropToSubject` | boolean | false | 按 source foreground mask 裁主体 |
| `removeBg` | `none\|flood` | none | 源图安全置信度背景 flood |
| `backgroundTolerance` | number | 12 | flood 的 CIEDE2000 阈值 |
| `smooth` | `none\|gauss\|guided\|l0` | guided | mask-aware 平滑 |
| `scale` | `adaptive\|detail\|contour\|area\|box\|dpid` | area | `adaptive` 在选区内选择采样器，`box` 是 `area` 的兼容名 |
| `colorQuantize` | `{colors,...}` | — | 可选确定性预降色，默认关闭 |
| `spatial` | `Partial<SpatialQuantizeOptions>` | 开启 | top-K + Potts/ICM + cleanup |
| `maxColors` | number | — | 能量感知最终色号预算 |
| `minBeads` | number | 0 | 空间分量级稀有色合并 |
| `dither` | boolean | false | legacy 风格分支；不能与 spatial 同开 |
| `maxOperations` | number | 自动 | cleanup/color-budget 共享实时预算 |
| `diagnostics` | `BeadDiagnostics` | — | 写入 timing、energy、fragmentation 等 |
| `onProgress` | `(event)=>void` | — | `prepare/resample/candidates/optimize/cleanup/done` |
| `shouldCancel` | `()=>boolean` | — | 阶段边界取消检查 |
| `onDetailedResult` | `(details)=>void` | — | library-only 验收 hook，不序列化到 Worker |

### SpatialQuantizeOptions

```ts
interface SpatialQuantizeOptions {
  enabled?: boolean;          // true
  topK?: number;              // 8
  smoothness?: number;        // 0.35
  edgeSigma?: number;         // 0.12
  maxIterations?: number;     // 6
  cleanupMaxSize?: number;    // 2
  cleanupConfidence?: number; // 0.25
}
```

能量：

```text
E = Σ CIEDE2000_data_cost(cell, label)
  + λ Σ exp(-0.5 * (sourceEdge / edgeSigma)^2) * [neighbor labels differ]
```

相同能量使用确定性 tie-break；同输入与参数生成相同 Grid。

### 管线顺序

```text
resolve source rectangle
→ foreground/background mask
→ hidden-RGB extension
→ optional smooth
→ optional pre-quantize
→ detail: project source regions, fit thin strokes, cluster material tones, clean unsupported tips
  contour/area/DPID: sample to GridSamples
→ detail/contour: verify repeated source motifs and fit their shared pixel template
→ transparent padding
→ top-K CIEDE2000 candidates
→ optional scene palette reduction
→ deterministic Potts/ICM over source regions (detail) or grid cells
→ confidence-aware region cleanup
→ energy-aware maxColors/minBeads
→ Grid + diagnostics
```

## Diagnostics

`PipelineDiagnostics` 包含：

- before/after `colorCount`、singleton/small-component ratio；
- `fragmentationBefore/After`（component、boundary、adjacency、valid cells）；
- optimizer/cleanup/color-budget/total energy；
- optimizer iterations；
- stage order 和 stage timings；
- resample/integration passes；
- operation budget 和各阶段操作数；
- total time。

## 板规、构图与场景

板规入口和 Worker 接收相同的参数。默认使用 MARD 221、人物插画场景和完整放入模式。

```ts
const params = {
  board: '78x78',
  palette: 'mard221',
  scene: 'illustration',
  composition: { mode: 'contain' },
} as const;
const preview = resolveComposition(image.width, image.height, 78, 78, params.composition);
const result = generateForBoard(image, params);
```

| 场景 | 适用画面 | 采样 | 默认色号上限 |
|---|---|---|---:|
| `illustration` | 默认。按选区内连续明暗过渡与色块的占比自动选择 | `adaptive` → `detail` 或 `contour` | 96 |
| `detailed` | 精细二次元、半厚涂立绘，保留发丝明暗和瞳孔反光 | `detail` | 96 |
| `cartoon` | 粗描边 Q 版、大块纯色，邻格合色更强 | `contour` | 32 |
| `photo` | 写实照片和连续渐变 | `area` | 80 |

精细采样（`detail`）在高于板面分辨率的分析图上工作。目标板规决定子采样尺度。算法按 Lab 色差排序相邻像素间的边，再根据区域面积、内部色差和亮带走向合并。小而弱的纹理并入邻区，连续的发束、衣片各自使用区域代表色。[Felzenszwalb 与 Huttenlocher 的图分割研究](https://www.cs.cornell.edu/~dph/papers/seg-ijcv.pdf)

**边缘与材质。** 强对比边缘按两侧源区域的覆盖面积和格心位置投票。浅色底上的细线沿主方向落格。全图分离的区域按 Lab 明度和色度就近共用代表色。精细插画的场景色卡还会合并 ΔE00 小于 2.6 的低用量近色，保留纯白和纯黑端点。几何清理按邻格支持度修剪突刺，并保留紧凑高光、亮带和连续斜线。

**重复结构。** 算法在分析图的多个明暗阈值上寻找紧凑连通块，分别比较平移和水平镜像。完整模板须通过尺寸、色相、局部相关性和四个象限的误差检查。两处外轮廓有差异时，精细采样还会单独验证内部的闭合环。环心向外的八条射线都要穿过环边并回到周围底色。

匹配成功后，各实例在同一亚格相位上投票，得到一个像素模板。缩小到一格的亮环可保留一颗高光豆。空间优化和材料预算按共享归属一起选色。局部覆盖或颜色不符时，保留各自的采样。平涂轮廓采样只接受高度匹配的完整结构。

### 结构诊断

包入口和浏览器入口均导出 `StructureDiagnostics`。精细采样返回 `diagnostics.structure`。平涂轮廓采样在实际共享模板后也返回此字段。读取旧版持久化记录时，新增字段可缺省。

| 字段 | 含义 |
|---|---|
| `analysisWidth`、`analysisHeight` | 分析图的像素宽高 |
| `sourceRegions`、`accentCells` | 精细采样分割出的前景区域数、紧凑特征选中的格数。平涂模板路径上两项均为 0 |
| `hardEdgeCells` | 高对比边界上采用两侧区域投票的格数 |
| `fittedStrokeCells` | 按源图细线走向和线段代表色重新投影的格数 |
| `materialTones`、`mergedRegions` | 区域聚类后保留的代表色数、合入其他代表色的区域标识数。最终采购色号数见 `grid.colorCount` |
| `cleanedCells` | 两轮几何清理中实际换过归属的次数 |
| `canonicalGroups`、`alignedInstances` | 共享像素模板的组数、这些组包含的实例总数，含每组的参考实例 |
| `canonicalCells` | 模板覆盖的格数，按所有实例合计 |
| `motifs` | 每组的 `kind` 为完整局部图案 `patch` 或闭合环 `ring`。`instances` 记录各实例中心 `x`、`y` 和相对参考方向的 `mirrored` |

实例坐标以分析图左上角为原点，单位为像素，像素中心偏移半个像素。将坐标分别除以分析图宽高，再乘以 `composition.content` 的宽高并加上其起点，即得到板内位置。`onDetailedResult` 的 `samples.regionIds` 表示每格的量化归属。分离材质和模板对应格可以共用标识。空格使用 -1，有效用豆格仍由 `coverage >= 0.5` 决定。

`contain` 将整个选区等比居中放入板内。留白格标记为 `external`，材料清单自动排除这些格。`cover` 从选区中央取与板规同比例的矩形，铺满板面。目标尺寸按整数格取整。

手动选区写作 `composition: { mode: 'contain', crop: { x, y, width, height } }`。坐标以当前解码位图的左上角为原点，单位为整数像素，右、下边界取开区间。预览缩放后要先把选区换算回位图坐标。空框或越界会报错。`cover` 会在手动选区内继续居中取景。显式传入 `composition` 时，旧参数 `cropToSubject` 和 `fill` 失效。

`resolveComposition()` 返回取景框 `source`（原图像素）和板内位置 `content`（豆格）。小红书主线程可从入口导入此函数、`SCENE_PROFILES` 和 `resolveSceneProfile()`。

板规结果的 `diagnostics` 和 Worker 的 `done.diagnostics` 都返回 `composition`、请求场景 `scene`、实际采用的场景参数 `resolvedScene` 和采样方法 `resampleMethod`。例如默认人物档遇到连续阴影时返回 `illustration / detailed / detail`。手动指定采样器时以 `resampleMethod` 为准。

精细采样发现暗部占据多个明度、且相邻近中性色亮度差达到 32 时，会返回 `neutralToneGap`。其中 `sampleCells` 是参与估计的暗部格数，`sourceMedian` 是这些格的源亮度中位数。`darkerCode`、`pivotCode`、`lighterCode` 是三个实际色号，`lowerGap` 和 `upperGap` 是相邻两档的亮度差。亮度取 0～255 的 sRGB 加权值。前端可以据此提示用户裁近面部或比较两张色卡。

`advanced` 中显式传入的值优先于场景默认值。前端只需发送用户手动修改的字段。旧界面若总是发送 `scale: 'area'`，会覆盖插画采样。`advanced.maxColors: 0` 可取消场景色数上限。`minBeads` 默认为 0，可以保留只用一颗豆的高光。

## 质量档

板规入口可直接传 `quality`。在每个场景内，`standard`、`less` 和 `minimal` 分别保留该场景色号上限的 100%、75% 和 50%。人物插画档分别为 96、72 和 48 色。实际用色数取决于原图和色卡。`less` 和 `minimal` 分别使用 5 和 10 颗的稀有色阈值。显式的 `minBeads` 和 `advanced` 字段优先。

```ts
const result = generateForBoard(image, {
  board: '78x78',
  palette: 'mard221',
  scene: 'illustration',
  quality: 'less',
});
```

支持 `52x52`、`78x78`、`104x104`、`78x52`、`116x116` 和 `145x145`。导入 `BOARD_PRESETS` 可取得每个预设的宽、高和显示名称。

`customBoard` 可单独使用，同时传入 `board` 时优先采用自定义宽高。宽高均为正整数，总格数上限为 `MAX_CUSTOM_BOARD_CELLS`（262,144 格）。可用 `resolveBoardSize(board, customBoard)` 做预览校验。Worker 将非法尺寸返回到 `error` 消息。

```ts
const params = { customBoard: { w: 87, h: 116 }, scene: 'detailed' } as const;
const result = generateForBoard(image, params);
worker.postMessage({ type: 'generate', requestId, img: image, params });
```

CLI 可运行 `mirrorpin portrait.png -o pattern.png --board-size 87x116 --scene detailed --quality standard --palette mard221`。自定义尺寸与预设使用同一个参数。

`resolveQualityProfile(quality, scene)` 返回场景对应的参数。仅传一个参数时沿用旧界面的设置。

- `standard`：`minBeads=0`，spatial 0.35。
- `less`：`minBeads=5`，spatial 0.48，提高 cleanup confidence。
- `minimal`：`minBeads=10`，spatial 0.62，`maxColors=48`。

`generateForBoard(image, options, runtime)` 的 runtime 可传 diagnostics、progress 和 cancellation hook。

## Worker 协议

输入：

```ts
{ type: 'generate', requestId, img, params }
{ type: 'cancel', requestId }
```

输出：

```ts
{ type: 'progress', requestId, stage, progress, elapsedMs, algorithmVersion }
{ type: 'done', requestId, grid, diagnostics, elapsedMs, algorithmVersion }
{ type: 'cancelled', requestId, algorithmVersion }
{ type: 'error', requestId, message, algorithmVersion }
```

图片 `Uint8ClampedArray.buffer` 可作为 transferable 发送。消费端必须按 `requestId` 丢弃 stale result。

## 渲染与材料

```ts
const png = await renderPatternPng(grid, { legend: true, paletteName: 'MARD 221' });
const rgba = renderPatternImage(grid, { cell: 40, board: 29 });
const materials = countGridMaterials(grid);
```

`countGridMaterials()` 返回 `{code,hex,count}[]`，按用量降序、同量按 code 升序；Node 与浏览器渲染器共同使用。

## 验收 API

```ts
const fixture = createAcceptanceFixture('text-lines', 78, 52);
const metrics = computeAcceptanceMetrics(samples, labels, fixture.palette, fixture.truth);
const canonical = canonicalGridString(grid);
```

指标包括 mean/P95 CIEDE2000、碎片数量、平坦区换色率、边缘精确率和召回率、细线色号召回率、颜色数与低用量色数。

验收矩阵对仓库自带 Q13 的四种尺寸逐格校验 0.4.1 参考哈希。默认档和 32 色档还分别核对有效豆格中的孤点降幅及平均色差。报告保留旧的连通分量口径 `q13Checks.defaultComponentMixTargets`。该口径把孤立分量除以全部分量，大片合并会同时改变分母。

## Legacy

`generatePattern*` 四套旧入口、`despeckle`、`limitColorsIdx`、`mergeRareIdx` 继续导出以兼容旧代码。新产品应只使用 `generatePatternBead()` / `generateForBoard()`。
