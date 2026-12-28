import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const DIST_DIR = resolve(import.meta.dirname, "../dist");
const RELATIVE_TS_EXT = /\.(c|m)?tsx?$/;

function rewriteSpecifier(specifier) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return specifier;
  }
  return specifier.replace(RELATIVE_TS_EXT, (_, prefix = "") => `.${prefix}js`);
}

function collectDtsFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDtsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

function findRelativeTsSpecifiers(filePath, text) {
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const hits = [];

  function inspectLiteral(node) {
    if (!node || !ts.isStringLiteral(node)) return;
    const next = rewriteSpecifier(node.text);
    if (next === node.text) return;
    const start = node.getStart(sf);
    const end = node.getEnd();
    const quote = text[start];
    hits.push({ start, end, from: node.text, value: `${quote}${next}${quote}` });
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      inspectLiteral(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      inspectLiteral(node.argument.literal);
    } else if (ts.isExternalModuleReference(node)) {
      inspectLiteral(node.expression);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return hits;
}

const files = collectDtsFiles(DIST_DIR);
if (files.length === 0) {
  throw new Error(`No .d.ts files found under ${DIST_DIR}`);
}

let filesChanged = 0;
let specifiersRewritten = 0;

for (const filePath of files) {
  const original = readFileSync(filePath, "utf8");
  const hits = findRelativeTsSpecifiers(filePath, original);
  if (hits.length === 0) continue;

  hits.sort((a, b) => b.start - a.start);
  let updated = original;
  for (const { start, end, value } of hits) {
    updated = updated.slice(0, start) + value + updated.slice(end);
  }

  const remaining = findRelativeTsSpecifiers(filePath, updated);
  if (remaining.length > 0) {
    throw new Error(`Unrewritten .ts specifiers remain in ${filePath}`);
  }

  writeFileSync(filePath, updated, "utf8");
  filesChanged += 1;
  specifiersRewritten += hits.length;
}

console.log(`fix-dts: rewrote ${specifiersRewritten} specifiers across ${filesChanged}/${files.length} .d.ts files`);
