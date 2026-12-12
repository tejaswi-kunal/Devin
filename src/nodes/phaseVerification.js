import { getFileList, executeCommand, getSandboxInfo, readFile } from "../utils/sandboxManager.js";
import { assembleBackendEntry, assembleFrontendEntry } from "./assembleEntryPoints.js";

export function phaseVerificationNode(state) {
  console.log("\n[Phase Verification] Checking phase integrity...\n");

  const { currentTask, sandboxId, fileRegistry, blueprint } = state;
  const phase = currentTask?.phase;

  if (!phase) {
    console.log("   No phase info");
    return { taskStatuses: {} };
  }

  const errors = [];
  const outputs = [];

  // Check: all files from this phase exist
  const phaseTasks = phase.tasks || [];
  const allFiles = sandboxId ? getFileList(sandboxId) : [];

  for (const task of phaseTasks) {
    for (const filePath of (task.filesToCreate || [])) {
      if (allFiles.includes(filePath)) {
        outputs.push(`+ ${filePath} exists`);
      } else {
        // Fuzzy match — file might have slightly different name
        const dir = filePath.split("/").slice(0, -1).join("/");
        const base = filePath.split("/").pop().toLowerCase();
        const fuzzy = allFiles.find(f => {
          const fDir = f.split("/").slice(0, -1).join("/");
          const fBase = f.split("/").pop().toLowerCase();
          return fDir === dir && (fBase.includes(base.replace(".js", "").replace(".jsx", "")) || 
                                  base.includes(fBase.replace(".js", "").replace(".jsx", "")));
        });
        if (fuzzy) {
          outputs.push(`~ ${filePath} → found as ${fuzzy}`);
        } else {
          errors.push(`Missing: ${filePath} (from task ${task.taskId})`);
        }
      }
    }
  }

  // ─── Entry Point Assembly ──────────────────────────────
  // After backend routes phase: wire up index.js
  // After frontend pages phase: wire up App.jsx

  const phaseName = phase.phaseName?.toLowerCase() || "";

  if (phaseName.includes("backend") || phaseName.includes("route") || phaseName.includes("api")) {
    console.log("   Assembling backend entry point...");
    try {
      assembleBackendEntry(sandboxId, fileRegistry || [], blueprint);
    } catch (e) {
      console.warn(`   Assembly warning: ${e.message}`);
    }

    // Smoke-test ESM imports of backend route files in Docker when available
    try {
      if (getSandboxInfo(sandboxId)?.dockerEnabled) {
        const hasModules = executeCommand(sandboxId, "test -d /app/backend/node_modules", 5000);
        if (hasModules.exitCode === 0) {
          const esmCheck = executeCommand(
            sandboxId,
            "cd /app/backend && for f in /app/backend/src/routes/*.js; do [ -f \"$f\" ] || continue; node --input-type=module -e \"import('$f')\" 2>&1 || exit 1; done",
            20000
          );
          if (esmCheck.exitCode === 0) {
            outputs.push("+ Backend ESM route imports verified");
          } else {
            errors.push(`Backend ESM import failed: ${(esmCheck.stdout + esmCheck.stderr).slice(-300)}`);
          }
        }
      }
    } catch (e) { /* non-fatal in non-Docker environments */ }
  }

  if (phaseName.includes("frontend") || phaseName.includes("page") || phaseName.includes("ui")) {
    console.log("   Assembling frontend entry point...");
    try {
      assembleFrontendEntry(sandboxId, fileRegistry || [], blueprint);
    } catch (e) {
      console.warn(`   Assembly warning: ${e.message}`);
    }

    // Verify Vite bundle compiles cleanly in Docker when available
    try {
      if (getSandboxInfo(sandboxId)?.dockerEnabled) {
        const hasVite = executeCommand(sandboxId, "test -x /app/frontend/node_modules/.bin/vite", 5000);
        if (hasVite.exitCode === 0) {
          const buildRes = executeCommand(sandboxId, "cd /app/frontend && npm run build 2>&1", 60000);
          if (buildRes.exitCode === 0) {
            outputs.push("+ Frontend Vite build passed");
          } else {
            errors.push(`Frontend Vite build failed: ${(buildRes.stdout + buildRes.stderr).slice(-300)}`);
          }
        }
      }
    } catch (e) { /* non-fatal in non-Docker environments */ }
  }

  // Also assemble on integration or deployment phases
  if (phaseName.includes("integration") || phaseName.includes("deploy")) {
    console.log("   Final assembly of entry points...");
    try {
      assembleBackendEntry(sandboxId, fileRegistry || [], blueprint);
      assembleFrontendEntry(sandboxId, fileRegistry || [], blueprint);
    } catch (e) {
      console.warn(`   Assembly warning: ${e.message}`);
    }
  }

  // Cross-check frontend API calls against backend mounted routes
  if (sandboxId && (phaseName.includes("frontend") || phaseName.includes("page") || phaseName.includes("ui") || phaseName.includes("integration"))) {
    try {
      const backendIndex = readFile(sandboxId, "backend/src/index.js") || "";
      const mountedPrefixes = new Set(
        Array.from(backendIndex.matchAll(/app\.\w+\(\s*['"](\/api\/[a-z0-9_-]+)/gi)).map((m) => m[1].toLowerCase())
      );
      if (mountedPrefixes.size > 0) {
        const feFiles = getFileList(sandboxId).filter((f) => f.startsWith("frontend/src/") && /\.(jsx?|js)$/.test(f));
        for (const feFile of feFiles) {
          const src = readFile(sandboxId, feFile) || "";
          for (const m of src.matchAll(/\bapi\.(?:get|post|put|patch|delete)\(\s*['"`](\/[a-z0-9_-]+)/gi)) {
            const prefix = `/api/${m[1].slice(1).toLowerCase()}`;
            if (prefix !== "/api/health" && !mountedPrefixes.has(prefix)) {
              errors.push(`API contract mismatch: ${feFile} calls ${prefix} but backend/src/index.js mounts [${Array.from(mountedPrefixes).join(", ")}]`);
            }
          }
        }
      }
    } catch (e) { /* non-fatal */ }
  }

  const passed = errors.length === 0;
  console.log(`   Phase ${phase.phaseNumber} (${phase.phaseName}): ${passed ? "PASSED" : "FAILED"}`);
  outputs.forEach(o => console.log(`   ${o}`));
  errors.forEach(e => console.log(`   - ${e}`));

  return {
    taskStatuses: { [`phase-${phase.phaseNumber}-verified`]: passed ? "done" : "failed" },
  };
}

/**
 * Router: always continue to patternExtractor (even on failure — mark and move on)
 */
export function phaseVerificationRouter(state) {
  return "patternExtractor";
}
