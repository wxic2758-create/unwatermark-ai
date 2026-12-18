# 平铺水印示例：实拍素材来源发现

基线：`main` 的 `7bceec1249840f9204f51df738ecce4664c9dff6`。范围仅为该快照的仓库证据，不采纳未合并改动。

**阻塞：没有候选同时具备可核验的自有实拍依据和可读取、已确认无水印的文件。** 下列四张图有明确的衍生路径，但没有找到可对应到具体文件的摄影者、拍摄来源和站主摄影所有权记录。已知为 AI 生成或第三方授权的练习素材不符合本次要求。未请求读取超过 600000 字节限制的 `public/images/leather-seam.jpg`，也未重跑会扫描并读取原件的优化脚本。

## 候选逐项判定

| 原图仓库路径（清单显示尺寸） | 固定基线证据 | 可供确认后使用的仓库内小图（尺寸） | 判定 |
| --- | --- | --- | --- |
| `public/images/leather-seam.jpg`（1880 × 1259） | `public/images/vision-manifest.json` 的 `/images/leather-seam.jpg` 条目是 VLM 纹理注释；`lib/image-manifest.json` 同键列出衍生文件。两处都没有摄影来源或所有权声明。 | `public/images/derived/leather-seam.w480.webp`（480 × 321）；`public/images/derived/leather-seam.w960.webp`（960 × 643） | 来源未确认。若站主能证明所有权，优先复核 960 宽版本：清单描述的皮纹和缝线可用于检查纹理及边缘，但不构成来源证据。 |
| `public/images/catalog-bag.jpg`（1880 × 1251） | `public/images/vision-manifest.json` 的 `/images/catalog-bag.jpg` 条目是 VLM 静物注释；`lib/image-manifest.json` 同键列出衍生文件。两处都没有摄影来源或所有权声明。 | `public/images/derived/catalog-bag.w480.webp`（480 × 319） | 来源未确认。若获确认，复核能否裁出足够大的连续纹理，避开原有文字及商品标识。 |
| `public/images/pottery-series.jpg`（1880 × 1253） | `public/images/vision-manifest.json` 的 `/images/pottery-series.jpg` 条目是 VLM 杯具场景注释；`lib/image-manifest.json` 同键列出衍生文件。两处都没有摄影来源或所有权声明。 | `public/images/derived/pottery-series.w480.webp`（480 × 320） | 来源未确认。若获确认，复核是否有连续材质可裁，避免把原有杯身图案误作加印水印。 |
| `public/images/paper-backdrop.jpg`（919 × 1300） | `public/images/vision-manifest.json` 的 `/images/paper-backdrop.jpg` 条目是 VLM 纸张纹理注释；`lib/image-manifest.json` 同键列出衍生文件。两处都没有摄影来源或所有权声明。 | `public/images/derived/paper-backdrop.w480.webp`（480 × 679） | 来源未确认。若获确认，可复核明暗褶皱是否足以检查修补边缘。 |

上表 WebP 路径均见于仓库文件索引，并在本任务的读取白名单内；本次提供的快照未附这些文件的二进制内容。衍生图宽度来自清单，高度按生成规则和原图显示比例推算，并非解码实测。使用前应解码拟采用的小图，记录实际尺寸，确认画面无水印且在目标裁切内有足够细节。`annotator: vlm`、`sourceEtag`、场景标签、`textDensity`、文件名、文件在库或没有版权声明，都不能证明摄影来源或所有权。`content/about.json` 的编辑授权政策也并非对这四个文件的权属声明。

## 衍生关系与排除项

- `scripts/optimize-images.mjs` 从 `public/images` 下的 PNG/JPG/JPEG 生成响应式衍生文件，跳过 `derived/` 源目录，不改写原件。Sharp 先按 EXIF 旋转，再等比缩到目标宽度且不放大；输出 WebP（质量 78）及 AVIF（质量 55），原相对路径去扩展名后加 `.w<宽度>.<格式>`。`lib/image-manifest.json` 用原图公开 URL 关联显示尺寸与各变体。三个 1880 像素宽候选均登记了 480、960、1440 两种格式；纸张仅登记 480 两种格式。AVIF 与 WebP 是从同一原件分别生成，不是相互转码；AVIF 路径仅据清单，未读取字节。此链路证明路径对应，不证明拍摄来源，也不去除已有水印。脚本的本地缓存用原件 SHA-256 判断复用；公开清单不含该摘要，本报告未重新核验字节对应。`lib/share-images.json` 记录的是单独的社交分享卡，不是四个候选的来源证明。
- **AI 生成，排除。** `content/home.json` 的 `watermark-types` 披露练习照片为 AI 生成；对应 `components/native/samplePhoto.ts` 和 `components/native/practice-gallery.json` 的 `portrait`、`product`、`travel`、`social`。当前平铺输入 `public/studio/practice/travel.webp` 不可当作自有实拍，`product` 也不可因主题相似而与 `catalog-bag` 或 `leather-seam` 认作同源。`docs/precision-watermark-removal.md` 的 Asset record 明确记载 coast、cat 的无印底图以及全幅沙丘为 AI 练习图；`design-qa.md` 的图片记录佐证沙丘使用 AI 练习图。
- **第三方授权，排除。** `docs/precision-watermark-removal.md` 的 Asset record 明确归属：`public/images/coffee-example.jpg`（`scripts/prepare-studio-examples.mjs` 读取的 1200 × 646 已加印输入）来自 Egien 的 *Coffee cup*，CC BY 2.5；Sky、Shore 的来源分别为 Flocci Nivis 的 *Views from Rechelkopf* 和 *Playa de Los Abriguitos*，CC BY 4.0，记录尺寸均为 960 × 641。它们可作为授权或制作链路的参考，不是站主自有摄影。
- **自有实拍：没有已核实项。** 上表的四个来源未确认项不应归为 AI、第三方或自有中的任何一类，直至取得具体证据。

## 下一轮接入依据（取得合格素材后）

1. **同处三图。** 从一份解码后的、朝向已确定的无水印工作底图出发，保留无印对照，并在同一坐标系内绘制自制平铺标记，保留每个标记笔画、抗锯齿和阴影的选区依据。选取有连续可辨纹理、可同时看到标记和未遮挡上下文的区域；保留足够的未遮挡邻域供修补。对无印、加印、修补输出使用相同整数裁切矩形和相同展示比例，记录裁切坐标，不分别选焦点或重定尺寸。若先裁切再加印，编辑器和遮罩应全部以该裁后画布为坐标系。现阶段无实测裁切坐标。未来说明应先指向授权来源取得无水印图库原件，并说明修补只是估算，不能恢复被遮挡的像素。
2. **真实修补。** `scripts/prepare-studio-examples.mjs` 展示了实际调用：在 Chromium 中解码用户会打开的加印 WebP，取画布 RGBA，调用 `components/native/inpaint.ts` 的 `inpaintImageDataAsync(rgba, width, height, mask)`，将返回的 RGBA 写回画布并导出。现有脚本以 `boxToMask` 为 coast/cat/coffee 生成矩形遮罩，不是 `travel` 平铺遮罩的生成器，不应直接套用其矩形参数。平铺应改用下述同一二值选区，或用现有编辑器在该输入及选区上手动执行 **Repair Selection** 后直接取输出。`components/native/manualRepair.ts` 的 `repairRectangle` 是单个未经修改的矩形拟合路径，可返回 `null`，不可将它当成多块预选的替代。无损对照片或补片只从实际修补输出裁取；无印图只用于对照，不得将其像素回填、混入结果或拿来代替实际输出。建议沿用脚本记录工作源、加印输入和修补输出摘要的做法，以便复现。
3. **保持 `travel` 的试用契约。** `components/native/samplePhoto.ts` 中 `practicePhotos` 的 `travel` 项使用 `/studio/practice/travel.webp`（加印输入）、`/studio/practice/travel-mask.png`（裁切二值选区）与 `/studio/practice/travel-patch.webp`（对照补片，不是编辑器输入）。`components/native/practice-gallery.json` 当前 `travel` 为 `width: 1536, height: 1024, x: 145, y: 124, w: 1260, h: 767, count: 60250, split: 61`；这些是旧图数据，不得套到新图。`components/native/selection.ts` 将现有 `/#try=travel` 映射到 `travel`；`openPracticePhoto(sample, true)` 保留 `area` 和 `mask`，传 `false` 去掉两者，保留无预选练习方式。`HomeStudio.tsx` 将属性传给 `Editor`；`StudioExamples.tsx` 的通用 `OpenStudio` 只发打开事件，并非具体样片选区入口。
4. **选区数据和核验。** `width`、`height` 是加印 WebP 的实际解码像素尺寸；`x`、`y` 是完整加印图左上为原点的选区包围盒偏移；`w`、`h` 是该盒和裁切 PNG 的实际尺寸。坐标取整数，盒须位于图内：`x + w <= width`、`y + h <= height`。PNG 用不透明黑白像素，无缩放：白色表示选中，黑色表示未选，平铺字样之间保留黑色空隙。`practiceSelection` 检查 PNG 自然尺寸为 `w × h`，按红通道 `> 127` 把非零位写入 `Uint8Array(width * height)` 的 `(y + row) * width + x + col`。`count` 是阈值解码后实际选中像素数，不是包围盒面积；该解码函数不核对 `count` 或完整加印图尺寸，生成时应把两者与实际解码结果分别核对，并叠在实际加印图上检查每处标记及边缘。`split` 是现有记录中的额外字段，不参与遮罩解码。不得把缺失或损坏的遮罩降级成整盒选中。试用只加载加印副本和正确预选区，不自动修补；继续允许框选或涂选，再用 **Repair Selection** 和 **Check detail** 检查效果。`selection.ts` 提供选区边界、归一化焦点及细节裁切计算，操作说明见 `docs/precision-watermark-removal.md`。

## 最小站主确认请求

只需确认一张：优先 `public/images/leather-seam.jpg`（对应拟读取的 `public/images/derived/leather-seam.w960.webp`），也可从 `public/images/catalog-bag.jpg`、`public/images/pottery-series.jpg`、`public/images/paper-backdrop.jpg` 中任选其一。请注明该**具体文件**由谁实拍、何时或出自哪次拍摄、站主如何取得摄影版权（本人拍摄或可核验的权利转让），并提供一项能把该文件连回拍摄或权属的来源记录，同时确认对应小图是无水印版本。若四张均无法确认，请提供一张在读取上限内（不超过 600000 字节）、有可用连续纹理的无水印自有实拍 JPEG/WebP/PNG，并附同样的来源说明；若给的是衍生图，请标明它由哪份无水印原件如何生成。不需要重新提供超限的 `leather-seam.jpg`。在来源及小图均核实前，不制作替代样片，不修改首页、示例、业务代码或部署配置。
