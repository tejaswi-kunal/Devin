

import path from "path";


function fallbackNameFromPath(filePath) {
  const base = path.posix.basename(filePath || "Module").replace(/\.(jsx?|mjs|cjs)$/, "");
  const clean = base.replace(/[^a-zA-Z0-9_$]/g, "");
  return clean || "Module";
}


function extractSignatures(content, namedExports, defaultExport) {
  const sigs = [];
  const seen = new Set();

  // Top-level exported functions: export [async] function name(a, b)
  for (const m of content.matchAll(/export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g)) {
    const sig = `${m[1]}(${m[2].trim()})`;
    if (!seen.has(sig)) { seen.add(sig); sigs.push(sig); }
  }

  // Top-level exported arrow functions: export const name = [async] (a, b) =>
  for (const m of content.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g)) {
    const sig = `${m[1]}(${m[2].trim()})`;
    if (!seen.has(sig)) { seen.add(sig); sigs.push(sig); }
  }

  // Object/class async or regular methods: async create(userId, data) { ... }
  for (const m of content.matchAll(/^\s{2,}(?:static\s+)?(async\s+)?([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/gm)) {
    const name = m[2];
    if (["if", "for", "while", "switch", "catch", "constructor"].includes(name)) continue;
    const prefix = m[1] ? "async " : "";
    const sig = `${prefix}${name}(${m[3].trim()})`;
    if (!seen.has(sig)) { seen.add(sig); sigs.push(sig); }
  }

  // React Context Provider value={{ ... }} + internal arrow function signatures
  const ctxMatch = content.match(/\.Provider[^>]*value=\{\{([^}]+)\}\}/s);
  if (ctxMatch) {
    const ctxKeys = ctxMatch[1]
      .split(",")
      .map((s) => s.trim().split(":")[0].trim())
      .filter((k) => /^[A-Za-z_$][\w$]*$/.test(k));
    const fnParams = new Map();
    for (const fm of content.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g)) {
      fnParams.set(fm[1], fm[2].trim());
    }
    if (ctxKeys.length > 0) {
      const ctxDesc = ctxKeys.map((k) => (fnParams.has(k) ? `${k}(${fnParams.get(k)})` : k)).join(", ");
      sigs.push(`Context value: { ${ctxDesc} }`);
    }
  }

  if (sigs.length > 0) return sigs.slice(0, 12).join("; ");

  const all = [...namedExports, ...(defaultExport ? [defaultExport] : [])];
  return all.length > 0 ? `Exports: ${all.join(", ")}` : "module";
}

/**
 * Parse default and named exports from a JS/JSX source string.
 * @param {string} content
 * @param {string} filePath
 */
export function parseFileExports(content, filePath = "") {
  if (!content || typeof content !== "string") {
    return { defaultExport: null, namedExports: [], exports: [], interface: "" };
  }

  let defaultExport = null;
  const namedSet = new Set();

  // 1. Direct declarations: export [async] function|const|let|var|class Name
  for (const m of content.matchAll(/^\s*export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    namedSet.add(m[1]);
  }

  // 2. Named export lists: export { a, b as c } (not re-exports from other files unless simple)
  for (const m of content.matchAll(/^\s*export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const asMatch = trimmed.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      if (asMatch) {
        if (asMatch[2] === "default") {
          defaultExport = defaultExport || asMatch[1];
        } else {
          namedSet.add(asMatch[2]);
        }
      } else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
        namedSet.add(trimmed);
      }
    }
  }

  // 3. Default exports:
  //    export default function Name / export default class Name
  const defDeclMatch = content.match(/^\s*export\s+default\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/m);
  if (defDeclMatch) {
    defaultExport = defDeclMatch[1];
  } else {
    // export default Identifier;
    const defIdMatch = content.match(/^\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*;?/m);
    if (defIdMatch && !["function", "class", "async", "new"].includes(defIdMatch[1])) {
      defaultExport = defIdMatch[1];
    } else if (/^\s*export\s+default\b/m.test(content)) {
      defaultExport = fallbackNameFromPath(filePath);
    }
  }

  const namedExports = Array.from(namedSet);
  const exportsList = Array.from(new Set([...namedExports, ...(defaultExport ? [defaultExport] : [])]));

  return {
    defaultExport,
    namedExports,
    exports: exportsList,
    interface: extractSignatures(content, namedExports, defaultExport),
  };
}

/**
 * Compute an exact relative ES module import statement from `fromFilePath` to `targetFilePath`.
 */
export function buildImportStatement(fromFilePath, targetFilePath, exportsInfo = {}) {
  const { defaultExport = null, namedExports = [] } = exportsInfo;
  if (!defaultExport && namedExports.length === 0) return "";

  let relPath;
  if (fromFilePath && targetFilePath) {
    const fromDir = path.posix.dirname(fromFilePath);
    relPath = path.posix.relative(fromDir, targetFilePath);
    if (!relPath.startsWith(".")) relPath = `./${relPath}`;
  } else {
    relPath = `../${path.posix.basename(targetFilePath || "")}`;
  }

  if (defaultExport && namedExports.length > 0) {
    return `import ${defaultExport}, { ${namedExports.join(", ")} } from '${relPath}'`;
  }
  if (defaultExport) {
    return `import ${defaultExport} from '${relPath}'`;
  }
  return `import { ${namedExports.join(", ")} } from '${relPath}'`;
}
