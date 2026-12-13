// This homepage uses ordinary anchors and has no App Router navigation.
// Render the original PageRenderer and hydrate its one HomeView directly.
// Other routes keep the default Next export. All application code, including
// analytics and the account area, mounts together as soon as the DOM is parsed.
import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import assert from "node:assert/strict";

const entry = "dist/index.html";
const html = await readFile(entry, "utf8");
const head = html.slice(0, html.indexOf("</head>"));
// The framework owns the generated CSS names and metadata tags.
const tags = head.match(/<meta charSet="utf-8"\s*\/>|<meta name="(?:description|viewport|robots)"[^>]*>|<title>.*?<\/title>|<link rel="stylesheet"[^>]*>/g);
assert.ok(tags?.some(tag => tag.startsWith("<title>")) && tags.some(tag => tag.includes('rel="stylesheet"')), "Missing home metadata or CSS");
const options = { bundle: true, jsx: "automatic", loader: {".css": "empty"} };
const dir = await mkdtemp(join(process.cwd(), ".render-home-"));
async function render() {
  const outfile = join(dir, "render.cjs");
  try {
    await build({
      ...options, platform: "node", format: "cjs", outfile,
      define: { "process.env.NODE_ENV": '"production"' },
      stdin: {resolveDir: process.cwd(), loader: "tsx", contents: `
        import { renderToString } from "react-dom/server";
        import HomePage from "./app/page";
        import { uiStringsFor } from "./lib/ui-strings";
        export async function render() {
          const page = await HomePage();
          const {content: {h1, heroText, sections, faq}, config: {language}} = page.props;
          const props = {c: {h1, heroText, sections, faq}, language, t: uiStringsFor(language)};
          return {document: renderToString(page), props};
        }`},
    });
    return await createRequire(import.meta.url)(outfile).render();
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

const {document, props} = await render();
assert.ok(document.includes('<body data-composition="native-authored"><div class="repair-site is-wide">'));
const outdir = "dist/_next/static/chunks";
const {metafile} = await build({
  ...options, outdir, platform: "browser", format: "esm", splitting: true,
  minify: true, metafile: true, target: "es2020",
  entryNames: "home-[hash]", chunkNames: "home-part-[hash]",
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.NEXT_PUBLIC_BUILD_ENV": JSON.stringify(process.env.NEXT_PUBLIC_BUILD_ENV ?? ""),
  },
  stdin: {resolveDir: process.cwd(), loader: "tsx", contents: `
    import { hydrateRoot } from "react-dom/client";
    import { HomeView } from "./components/native/Home";
    hydrateRoot(document.body, <HomeView {...${JSON.stringify(props)}} />);`},
});
const [file, bundle] = Object.entries(metafile.outputs).find(([, output]) => output.entryPoint === "<stdin>");
function url(path) {
  const route = relative("dist", path).replaceAll("\\", "/");
  assert.match(route, /^_next\/static\/chunks\/home-[\w-]+\.js$/);
  return "/" + route;
}
// Only preload synchronous dependencies. The repair review remains lazy.
const imports = bundle.imports.filter(i => i.kind === "import-statement")
  .map(i => '<link rel="modulepreload" href="' + url(i.path) + '" fetchpriority="low"/>').join("");
const start = imports + '<script type="module" fetchpriority="low" src="' + url(file) + '"></script>';
const output = "<!DOCTYPE html>" + document.replace("<head>", () => "<head>" + tags.join(""))
  .replace("</head>", () => start + "</head>");
await writeFile(entry, output);
console.log("export-home: rendered and bundled " + file);
