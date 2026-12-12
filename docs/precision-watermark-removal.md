# Precision watermark removal

This change targets a single difficult watermark in a photo the user is allowed to edit. The editor still uses the existing Manual inpainting engine. Batch review, optional Cloud AI and download formats retain their separate controls.

## Entering the editor

Selecting, dropping or pasting a single photo opens Manual locally. An explicit mode choice in the current tab and existing cloud task recovery still take precedence. The cover accepts file drags across the page. In the editor, replacement is limited to the workspace and preserves the current image and history until decoding succeeds. The Batch picker continues to handle groups separately.

On desktop, hold the dune comparison or use Space or Enter. Releasing restores the marked photo. On touchscreens, tap to switch and tap again to restore. The three practice photos below it open with their own selections. Blank practice images remain available under the guide.

## What changes pixels

- **Zoom to mark** centers the selected pixels, up to 4× the fitted view. It does not change the selection.
- **Fit to text** reads a local rectangle with a 10 px margin. It looks for a recurring contrasting color inside the user's mask, suppresses small isolated highlights relative to the other strokes, pads the resulting strokes and intersects them with the original mask. The user can brush, undo or repair. Faint and multicolored text may be missed. Ambiguous results and regions over 2,000,000 pixels keep the existing mask.
- **Expand 2 px** dilates the mask by two pixels on each side, clipped to the image. **Retry wider** takes the immediately preceding Manual step from the undo stack, restores the image before that repair and offers its widened mask. It leaves the previous result available via Redo. Neither control submits another repair by itself.
- **Check detail** shows normalized crops of the original and the current photo. For multiple edits, the focus tracks the latest local repair on each result canvas. A general comparison without a known mask starts at the center. The result alone cannot prove that missing original pixels have been reconstructed.

## Export and sharing

The normal file download stays independent of sharing. A user-initiated comparison renders only the two visible 600 × 600 canvases into a new PNG, with labels and any applicable example or AI disclosures. This is a visual comparison, not an archival export. Both crops may contain personal information. Review them before choosing the OS share sheet. The original file, the OS path, the filename and supplied metadata are not copied into the comparison.

The invitation is a separate action. Only `#try=text`, `#try=date` or `#try=logo` select built-in examples. No image identifier, visitor ID, query string, arbitrary URL, mask, caption or remote photo is accepted. Following a sample link does not replace work already open or start a paid task. File and loopback previews open the example locally instead of copying a private path. No new tracking or storage is required.

## Asset record

- Coast and cat are original AI-generated practice scenes, with no embedded mark in their source PNGs. A synthetic diagonal SAMPLE and a camera date were drawn locally. The bay, date and logo comparisons each use a lossless patch from a Manual download.
- The full-bleed dune scenes are AI practice images. A local fixture drew SAMPLE into each before encoding WebP. At native resolution the centres are (1352,776) on 1585 × 992 and (209,734) on 830 × 1896. Rectangle, Fit to text and Repair Selection in the free editor produced the downloaded PNGs. Both lossless 296 × 98 patches are cut from these outputs at (1204,727) and (61,685). The warm-white social preview uses the wide result with the new brand mark.
- To recreate these two practice images from the original PNGs, pass the private fixture directory with `coast.png` and `cat.png` to `node scripts/prepare-studio-examples.mjs /path/to/fixtures`. The script uses Playwright Chromium and also prepares the coffee thumbnail crop and Manual patch. Fonts and browser encoders can differ by platform. The public inputs and matching patch are committed together so the build does not need a local source directory.
- The small diamond lesson uses the existing resized and marked [Coffee cup](https://commons.wikimedia.org/wiki/File:Coffee_cup.jpg) by Egien, [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/). The lesson uses a further crop. The dialogue and comparison export include attribution.
- The two real date examples are [Views from Rechelkopf](https://commons.wikimedia.org/wiki/File:20210313_Views_from_Rechelkopf_03.jpg) and [Playa de Los Abriguitos](https://commons.wikimedia.org/wiki/File:20250703_Playa_de_Los_Abriguitos_02.jpg), both by Flocci Nivis under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Each was resized, marked for testing, edited using the running Manual tool and cropped. The photographer did not endorse the mark or the edits. Both modified examples retain the same attribution and license. Each trio is encoded as lossless WebP from aligned RGB crops.

| Scene | Source size | Rectangle, exclusive end | Crop x, y, width, height |
| --- | --- | --- | --- |
| Sky | 960 × 641 | (50,49) to (194,74) | 0,0,428,230 |
| Shore | 960 × 641 | (574,577) to (801,602) | 473,411,428,230 |

The box result is the PNG downloaded directly after a rectangle repair. For Fit to text, undo the repair, refine the same rectangle and repair again. Compare all outputs at identical coordinates. The wave example deliberately shows an imperfect rock edge.

- Self-hosted [DM Sans](https://github.com/google/fonts/tree/main/ofl/dmsans) and [Instrument Serif](https://github.com/google/fonts/tree/main/ofl/instrumentserif) include OFL texts under `public/studio/fonts`. The SVG icon subset includes the Lucide license in `public/studio/lucide-LICENSE.txt`.
- No new external script, object storage, package, schema change, authentication or billing change is needed.

## Local verification

Run `node scripts/test-noir.mjs` against the isolated loopback preview identified by `NOIR_URL` (default `http://127.0.0.1:4197`). It requires the preview's mock login landing page and noindex header. The suite exercises touch, drag and drop, keyboard interaction, file decoding, error recovery, local repair and download in Chromium and WebKit. Use `NOIR_CAPTURE` for optional screenshots.

Run the existing export and SEO checks, then `node scripts/test-editor-ux.mjs` and `node scripts/test-studio.mjs` with `PLAYWRIGHT_MODULE` pointing to the Playwright ESM entry. The latter blocks external networking and stubs the OS share sheet, clipboard and account responses. Set `STUDIO_ENGINE=webkit` for the optional second engine. Set `STUDIO_CAPTURE` to a private output directory for screenshots and test downloads. Chromium checks the bay patch against a fresh Manual result. Different browser engines need not encode an identical file.

Use authorized samples with known clean originals to evaluate the refinement. For each sample, compare two repairs from exactly the same rectangular selection. Report RGB absolute error separately for changed pixels and surrounding texture, check outside pixels and retain adverse cases. A synthetic mark benchmark does not estimate the chance of success for a customer.
