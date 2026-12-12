import { builtinModules } from "module";
import { readFile, getFileList, executeCommand, getSandboxInfo } from "../utils/sandboxManager.js";
import { parseFileExports } from "../utils/exportParser.js";

const BUILTIN_MODULES = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);


function loadPackageDeps(sandboxId, side) {
  try {
    const raw = readFile(sandboxId, `${side}/package.json`);
    if (!raw) return null;
    const pkg = JSON.parse(raw);
    return new Set([
      ...Object.keys(pkg.dependencies || {}),
      ...Object.keys(pkg.devDependencies || {}),
    ]);
  } catch (e) {
    return null;
  }
}


function getPackageName(specifier) {
  if (specifier.startsWith("@")) {
    return specifier.split("/").slice(0, 2).join("/");
  }
  return specifier.split("/")[0];
}

export function executorAgentNode(state) {
  console.log("\n[Executor] Testing code...\n");

  const { currentTask, coderOutput, sandboxId, fileRegistry } = state;

  if (!currentTask || !sandboxId) {
    return { executionResult: { result: "pass", output: "Nothing to test", errors: "" } };
  }

  const info = getSandboxInfo(sandboxId);
  const isDocker = info?.dockerEnabled || false;
  const errors = [];
  const outputs = [];
  const files = coderOutput?.files || [];
  const registry = fileRegistry || [];
  const allFiles = getFileList(sandboxId);

  // ─── Level 1: File existence ──────────────────────────

  for (const file of files) {
    const content = readFile(sandboxId, file.path);
    if (!content) {
      errors.push(`File not found: ${file.path}`);
    } else {
      outputs.push(`+ ${file.path} exists (${content.split("\n").length} lines)`);
    }
  }

  if (errors.length > 0) return buildResult(false, outputs, errors);

  // ─── Level 2: Syntax check ───────────────────────────

  for (const file of files) {
    if (!file.path.endsWith(".js") && !file.path.endsWith(".jsx")) continue;

    if (file.path.endsWith(".jsx")) {
      const content = readFile(sandboxId, file.path);
      if (content && (content.includes("import") || content.includes("export"))) {
        outputs.push(`+ ${file.path} valid module structure`);
      }
      continue;
    }

    // .js syntax check via Docker or local
    if (isDocker) {
      const container = file.path.includes("frontend") ? "frontend" : "backend";
      const result = executeCommand(sandboxId, `cd /app/${container} && node --check /app/${file.path}`, 10000);
      if (result.exitCode === 0) {
        outputs.push(`+ ${file.path} syntax valid`);
      } else if (result.stderr?.includes("SyntaxError")) {
        errors.push(`Syntax error in ${file.path}: ${result.stderr.slice(0, 300)}`);
      } else {
        outputs.push(`~ ${file.path} unresolved imports (will resolve after npm install)`);
      }
    }
  }

  if (errors.length > 0) return buildResult(false, outputs, errors);

  // ─── Level 3: Import & package cross-reference ────────
  // Verify relative imports resolve AND bare package imports exist in package.json

  const backendDeps = loadPackageDeps(sandboxId, "backend");
  const frontendDeps = loadPackageDeps(sandboxId, "frontend");

  for (const file of files) {
    const content = readFile(sandboxId, file.path);
    if (!content) continue;

    const side = file.path.includes("frontend") ? "frontend" : file.path.includes("backend") ? "backend" : null;
    const sideDeps = side === "frontend" ? frontendDeps : side === "backend" ? backendDeps : null;
    const fileDir = file.path.split("/").slice(0, -1).join("/");
    const lines = content.split("\n");

    for (const line of lines) {
      // Check bare package imports: static import or dynamic import('pkg')
      const pkgSpecifiers = [];
      const staticMatch = line.match(/^\s*import\s+(?:.*?\s+from\s+)?['"]([^'"]+)['"]/);
      if (staticMatch) pkgSpecifiers.push(staticMatch[1]);
      for (const dynMatch of line.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        pkgSpecifiers.push(dynMatch[1]);
      }

      if (sideDeps && sideDeps.size > 0) {
        for (const spec of pkgSpecifiers) {
          if (spec.startsWith(".") || spec.startsWith("/") || BUILTIN_MODULES.has(spec)) continue;
          const pkgName = getPackageName(spec);
          if (BUILTIN_MODULES.has(pkgName)) continue;
          if (!sideDeps.has(pkgName)) {
            const hint = pkgName === "bcrypt" && sideDeps.has("bcryptjs")
              ? " Use 'bcryptjs' instead of 'bcrypt'."
              : "";
            errors.push(`${file.path}: imports package "${pkgName}" which is not in ${side}/package.json.${hint}`);
          }
        }
      }

      // Match: import ... from './path' or import ... from '../path'
      const importMatch = line.match(/import\s+.*\s+from\s+['"]([.][^'"]+)['"]/);
      if (!importMatch) continue;

      const importPath = importMatch[1];
      // Resolve relative path
      const resolvedParts = [...fileDir.split("/")];
      for (const part of importPath.split("/")) {
        if (part === "..") resolvedParts.pop();
        else if (part !== ".") resolvedParts.push(part);
      }
      let resolved = resolvedParts.join("/");

      // Add .js/.jsx extension if missing
      const extensions = ["", ".js", ".jsx", "/index.js", "/index.jsx"];
      let found = false;
      for (const ext of extensions) {
        const targetPath = resolved + ext;
        if (allFiles.includes(targetPath)) {
          found = true;

          const targetContent = (targetPath.endsWith(".js") || targetPath.endsWith(".jsx"))
            ? readFile(sandboxId, targetPath)
            : null;
          const diskExports = targetContent ? parseFileExports(targetContent, targetPath) : null;

          // Level 4: Check named imports against actual target file on disk (falling back to registry)
          const namedMatch = line.match(/import\s+(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]+)\}\s+from/);
          if (namedMatch) {
            const importedNames = namedMatch[1].split(",").map(n => n.trim().split(" as ")[0].trim());
            const regEntry = registry.find(r => r.path === targetPath || r.path === resolved);
            const availableExports = diskExports?.exports?.length ? diskExports.exports : regEntry?.exports;
            if (availableExports) {
              for (const name of importedNames) {
                if (!availableExports.includes(name)) {
                  errors.push(`${file.path}: imports "${name}" from ${targetPath} but that file doesn't export it. Available: [${availableExports.join(", ")}]`);
                }
              }
            }
          }

          // Check default import against actual target file on disk (prevents ESM default export crashes)
          const defaultMatch = line.match(/^\s*import\s+([A-Za-z_$][\w$]*)(?:\s*,\s*\{[^}]*\})?\s+from\s+['"]/);
          if (defaultMatch && targetContent) {
            if (!diskExports?.defaultExport && !/export\s+default\b|export\s*\{[^}]*\bas\s+default\b/.test(targetContent)) {
              errors.push(`${file.path}: uses default import "${defaultMatch[1]}" from ${targetPath}, but ${targetPath} has no default export (use named import { ... })`);
            }
          }
          break;
        }
      }

      if (!found) {
        // Check if it's a node_modules import (no relative prefix) — skip those
        if (!importPath.startsWith(".")) continue;
        errors.push(`${file.path}: imports from "${importPath}" but resolved path "${resolved}" not found on disk`);
      }
    }
  }

  // ─── Level 5: Convention checks ───────────────────────

  for (const file of files) {
    const content = readFile(sandboxId, file.path);
    if (!content) continue;

    // Frontend files should NOT use process.env
    if (file.path.includes("frontend") && content.includes("process.env")) {
      errors.push(`${file.path}: uses process.env — frontend must use import.meta.env`);
    }

    // Backend files should NOT use import.meta.env
    if (file.path.includes("backend") && content.includes("import.meta.env")) {
      errors.push(`${file.path}: uses import.meta.env — backend must use process.env`);
    }
  }

  // ─── npm install if Docker available ──────────────────

  if (isDocker && errors.length === 0) {
    const hasBackendFiles = files.some(f => f.path?.includes("backend"));
    const hasFrontendFiles = files.some(f => f.path?.includes("frontend"));

    if (hasBackendFiles) {
      const result = executeCommand(sandboxId, "cd /app/backend && npm install 2>&1", 60000);
      outputs.push(result.exitCode === 0 ? "+ Backend npm install ok" : `~ Backend npm: ${result.stderr.slice(0, 100)}`);
    }
    if (hasFrontendFiles) {
      const result = executeCommand(sandboxId, "cd /app/frontend && npm install 2>&1", 60000);
      outputs.push(result.exitCode === 0 ? "+ Frontend npm install ok" : `~ Frontend npm: ${result.stderr.slice(0, 100)}`);
    }
  }

  return buildResult(errors.length === 0, outputs, errors);
}

function buildResult(passed, outputs, errors) {
  console.log(`\n   ${passed ? "PASSED" : "FAILED"}`);
  outputs.forEach(o => console.log(`   ${o}`));
  if (errors.length) errors.forEach(e => console.log(`   - ${e}`));
  return {
    executionResult: {
      result: passed ? "pass" : "fail",
      output: outputs.join("\n"),
      errors: errors.join("\n"),
    },
  };
}

export function executorRouter(state) {
  if (state.executionResult?.result === "pass") return "snapshotManager";
  return "debuggerAgent";
}
