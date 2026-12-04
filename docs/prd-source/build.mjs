// Builds docs/Rample_Video_Studio_PRD.pdf from the HTML in this folder.
// Usage (from the repository root): node docs/prd-source/build.mjs
// Needs Playwright with Chromium, the Inter and DejaVu fonts, and Python 3 with pypdf.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// CommonJS require resolves a globally installed Playwright as well as a local one.
const { chromium } = createRequire(import.meta.url)("playwright");

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "..", "Rample_Video_Studio_PRD.pdf");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-prd-"));

const header = (right) => `
<div style="width:100%; font-family:Inter, sans-serif; font-size:8px; color:#5d6478; padding:0 0.8in; display:flex; justify-content:space-between; -webkit-print-color-adjust:exact;">
  <span><b style="color:#f26b2a; font-weight:700;">Rample.ai</b>&nbsp; Video Studio</span><span>${right}</span>
</div>`;
const footer = (prefix) => `
<div style="width:100%; font-family:Inter, sans-serif; font-size:8px; color:#5d6478; padding:0 0.8in; display:flex; justify-content:space-between;">
  <span>BAXA Consulting &middot; Fall 2026</span><span>${prefix}<span class="pageNumber"></span> / <span class="totalPages"></span></span>
</div>`;

const dividers = {
  A: {
    TAG: "PART A",
    TITLE: "Product Requirements Document",
    TEXT: "What Rample Video Studio does, who it is for, the rules it must keep, and the decisions still open. Written in product terms, without code.",
    WHO: "<b>For:</b> the Rample.ai owner, product leads, and anyone deciding scope, pricing or launch.",
  },
  B: {
    TAG: "PART B",
    TITLE: "Integration Guide",
    TEXT: "How to run the source, how it is built, and how to move it into the rample.ai codebase phase by phase, with acceptance checks at each step.",
    WHO: "<b>For:</b> a developer comfortable with TypeScript, Node, SQL and git who has not worked in this codebase before.",
  },
};

const browser = await chromium.launch();
const page = await browser.newPage();

async function render(file, name, opts = {}) {
  await page.goto(pathToFileURL(file).href, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const pdf = path.join(tmp, name);
  const chrome = opts.header !== undefined;
  await page.pdf({
    path: pdf,
    format: "Letter",
    printBackground: true,
    preferCSSPageSize: !chrome,
    displayHeaderFooter: chrome,
    headerTemplate: opts.header ?? "<span></span>",
    footerTemplate: opts.footer ?? "<span></span>",
    margin: chrome ? { top: "0.72in", bottom: "0.72in", left: "0.8in", right: "0.8in" } : { top: "0", bottom: "0", left: "0", right: "0" },
  });
  return pdf;
}

const parts = [];
parts.push(await render(path.join(here, "cover.html"), "0-cover.pdf"));
parts.push(await render(path.join(here, "front.html"), "1-front.pdf", { header: header("PRD and Integration Guide"), footer: footer("Front matter &middot; ") }));
for (const key of ["A", "B"]) {
  const tpl = fs.readFileSync(path.join(here, "divider.html"), "utf8").replace(/\{\{(\w+)\}\}/g, (_, k) => dividers[key][k]);
  const file = path.join(here, `.divider-${key}.html`);
  fs.writeFileSync(file, tpl);
  parts.push(await render(file, `${key}-0-divider.pdf`));
  fs.unlinkSync(file);
  const label = key === "A" ? "Part A &middot; Product Requirements" : "Part B &middot; Integration Guide";
  parts.push(await render(path.join(here, `part-${key.toLowerCase()}.html`), `${key}-1-body.pdf`, { header: header(label), footer: footer(`Part ${key} &middot; `) }));
}
await browser.close();

execFileSync("python3", ["-I", path.join(here, "merge.py"), out, ...parts], { stdio: "inherit" });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`Wrote ${out}`);
