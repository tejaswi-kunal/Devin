import { readFile, getFileList } from "../utils/sandboxManager.js";
import { parseFileExports, buildImportStatement } from "../utils/exportParser.js";


function extractBasicInterface(content, filePath, targetFilePath = null) {
  const parsed = parseFileExports(content, filePath);
  return {
    path: filePath,
    defaultExport: parsed.defaultExport,
    namedExports: parsed.namedExports,
    exports: parsed.exports,
    importStatement: buildImportStatement(targetFilePath, filePath, parsed),
    interface: parsed.interface || "unknown exports",
  };
}

export function contextBuilderNode(state) {
  console.log("\n[Context Builder] Assembling context for Coder...\n");

  const { currentTask, blueprint, fileRegistry, projectPatterns, sandboxId, clarifiedSpec, taskStatuses } = state;

  if (!currentTask) {
    console.log("   No current task");
    return { contextPackage: null };
  }

  const context = {
    task: {
      taskId: currentTask.taskId,
      title: currentTask.title,
      description: currentTask.description,
      filesToCreate: currentTask.filesToCreate || [],
      acceptanceCriteria: currentTask.acceptanceCriteria || [],
    },
    patterns: projectPatterns || {},
    dependencyInterfaces: {},
    dbSchema: null,
    apiEndpoints: null,
    templateFile: null,
    namingMap: null,
    appName: clarifiedSpec?.appName || "app",
    authRequired: clarifiedSpec?.authRequired || false,
  };

  const registry = fileRegistry || [];
  const filesToCreate = currentTask.filesToCreate || [];

  // ─── 1. Resolve dependencies: 3-tier lookup ────────────

  const filesNeeded = currentTask.filesNeeded || [];
  
  // Also auto-detect needed files by convention
  const autoNeeded = new Set(filesNeeded);
  
  const isBackendRoute = filesToCreate.some(f => f.includes("routes") || f.includes("controllers"));
  const isBackendModel = filesToCreate.some(f => f.includes("models"));
  const isFrontendPage = filesToCreate.some(f => f.includes("pages") || f.includes("components"));
  const isIntegration = filesToCreate.some(f => 
    f.endsWith("index.js") || f.endsWith("App.jsx") || f.endsWith("server.js")
  );

  // Routes need: all models + middleware + utils
  if (isBackendRoute) {
    registry.forEach(f => {
      if (f.path?.includes("models/") || f.path?.includes("middleware/") || f.path?.includes("config/") || f.path?.includes("utils/")) {
        autoNeeded.add(f.path);
      }
    });
  }

  // Pages need: api util + auth context + hooks + components
  if (isFrontendPage) {
    registry.forEach(f => {
      if (f.path?.includes("utils/api") || f.path?.includes("context/") || f.path?.includes("hooks/") || f.path?.includes("components/")) {
        autoNeeded.add(f.path);
      }
    });
  }

  // Integration files need: everything in their domain
  if (isIntegration) {
    const isBackend = filesToCreate.some(f => f.includes("backend"));
    const isFrontend = filesToCreate.some(f => f.includes("frontend"));
    registry.forEach(f => {
      if (isBackend && f.path?.startsWith("backend/")) autoNeeded.add(f.path);
      if (isFrontend && f.path?.startsWith("frontend/")) autoNeeded.add(f.path);
    });
  }

  // Resolve each dependency with 3-tier lookup
  for (const filePath of autoNeeded) {
    // Don't include files we're about to create
    if (filesToCreate.includes(filePath)) continue;

    // Tier 1: Exact match in registry
    let entry = registry.find(f => f.path === filePath);
    
    // Tier 2: Fuzzy match — same directory, similar name
    if (!entry) {
      const dir = filePath.split("/").slice(0, -1).join("/");
      const fileName = filePath.split("/").pop().toLowerCase().replace(/\.(js|jsx)$/, "");
      entry = registry.find(f => {
        const fDir = f.path?.split("/").slice(0, -1).join("/");
        const fName = f.path?.split("/").pop().toLowerCase().replace(/\.(js|jsx)$/, "");
        return fDir === dir && (fName.includes(fileName) || fileName.includes(fName));
      });
      if (entry) {
        console.log(`   Fuzzy match: ${filePath} → ${entry.path}`);
      }
    }

    // Tier 3: Disk fallback — read the file directly
    if (!entry && sandboxId) {
      try {
        // Try exact path first
        let content = readFile(sandboxId, filePath);
        
        // If not found, scan directory for similar file
        if (!content) {
          const allFiles = getFileList(sandboxId);
          const dir = filePath.split("/").slice(0, -1).join("/");
          const baseName = filePath.split("/").pop().toLowerCase().replace(/\.(js|jsx)$/, "");
          const match = allFiles.find(f => {
            const fDir = f.split("/").slice(0, -1).join("/");
            const fName = f.split("/").pop().toLowerCase().replace(/\.(js|jsx)$/, "");
            return fDir === dir && (fName.includes(baseName) || baseName.includes(fName));
          });
          if (match) {
            content = readFile(sandboxId, match);
            if (content) console.log(`   Disk fallback: ${filePath} → ${match}`);
          }
        }

        if (content) {
          entry = extractBasicInterface(content, filePath, filesToCreate[0] || null);
          console.log(`   Disk read: ${filePath} → ${entry.exports.length} exports`);
        }
      } catch (e) { /* file truly doesn't exist */ }
    }

    if (entry) {
      const depPath = entry.path || filePath;
      const targetFile = filesToCreate.find((f) =>
        (depPath.startsWith("backend/") && f.startsWith("backend/")) ||
        (depPath.startsWith("frontend/") && f.startsWith("frontend/"))
      ) || filesToCreate[0] || null;

      // Compute exact relative import path from targetFile when possible
      const computedImport = (targetFile && (entry.defaultExport !== undefined || entry.namedExports?.length))
        ? buildImportStatement(targetFile, depPath, entry)
        : entry.importStatement;

      context.dependencyInterfaces[depPath] = {
        importStatement: computedImport || entry.importStatement,
        exports: entry.exports,
        interface: entry.interface,
      };
    }
  }

  // ─── 2. Naming map from entities ──────────────────────

  if (blueprint?.entities) {
    context.namingMap = blueprint.entities.map(e => ({
      entity: e.name,
      tableName: e.tableName,
      apiPath: e.apiPath,
      modelFile: e.modelFile,
      routeFile: e.routeFile,
    }));
  }

  // ─── 3. Filtered DB schema ────────────────────────────

  const isBackendTask = filesToCreate.some(f => f.includes("backend"));
  if (isBackendTask && blueprint?.dbSchema) {
    const taskText = `${currentTask.title} ${currentTask.description}`.toLowerCase();
    const relevantTables = blueprint.dbSchema.tables?.filter(t => {
      const tableName = t.name.toLowerCase();
      const entityName = tableName.replace(/_/g, "").replace(/s$/, "");
      return taskText.includes(tableName) || taskText.includes(entityName) ||
             taskText.includes(tableName.replace(/_/g, " "));
    });
    context.dbSchema = {
      databaseType: blueprint.dbSchema.databaseType,
      tables: relevantTables?.length > 0 ? relevantTables : blueprint.dbSchema.tables,
    };
  }

  // ─── 4. Filtered API endpoints & compact frontend schema

  const isFrontendTask = filesToCreate.some(f => f.includes("frontend"));
  if (isFrontendTask && blueprint?.dbSchema?.tables) {
    context.dbSchema = {
      databaseType: blueprint.dbSchema.databaseType,
      tables: blueprint.dbSchema.tables.map(t => ({
        name: t.name,
        fields: (t.fields || []).map(f => ({ name: f.name, type: f.type })),
      })),
    };
  }
  const isBackendRouteTask = filesToCreate.some(f => f.includes("backend/src/routes") || f.includes("controllers"));
  if ((isFrontendTask || isBackendRouteTask) && blueprint?.apiEndpoints) {
    const taskText = `${currentTask.title} ${currentTask.description}`.toLowerCase();
    const relevantEndpoints = blueprint.apiEndpoints.filter(e => {
      const pathParts = e.path?.toLowerCase().split("/") || [];
      return pathParts.some(part => part.length > 2 && taskText.includes(part));
    });
    const authEndpoints = blueprint.apiEndpoints.filter(e =>
      e.path?.includes("/auth") || e.path?.includes("/register") || e.path?.includes("/login")
    );
    const combined = isFrontendTask
      ? [...new Set([...authEndpoints, ...relevantEndpoints])]
      : [...new Set([...relevantEndpoints, ...(taskText.includes("auth") || taskText.includes("user") ? authEndpoints : [])])];
    context.apiEndpoints = combined.length > 0 ? combined : blueprint.apiEndpoints;
  }

  // ─── 5. Template file (completed similar file) ────────

  if (registry.length > 0) {
    const targetFile = filesToCreate[0] || "";
    let templateType = "";
    if (targetFile.includes("models")) templateType = "models";
    else if (targetFile.includes("routes") || targetFile.includes("controllers")) templateType = "routes";
    else if (targetFile.includes("pages")) templateType = "pages";
    else if (targetFile.includes("components")) templateType = "components";

    if (templateType) {
      const templateEntry = registry.find(f =>
        f.path?.includes(templateType) && !filesToCreate.includes(f.path)
      );
      if (templateEntry && sandboxId) {
        try {
          const content = readFile(sandboxId, templateEntry.path);
          if (content) {
            context.templateFile = {
              path: templateEntry.path,
              content: content.slice(0, 3000), // char limit instead of line limit
            };
          }
        } catch (e) { /* skip */ }
      }
    }
  }

  // ─── Log context summary ──────────────────────────────

  const contextStr = JSON.stringify(context);
  const estimatedTokens = Math.ceil(contextStr.length / 4);
  console.log(`   Context size: ~${estimatedTokens} tokens`);
  console.log(`   Files to create: ${filesToCreate.join(", ")}`);
  console.log(`   Dependencies: ${Object.keys(context.dependencyInterfaces).length} interfaces`);
  if (context.dbSchema) console.log(`   Schema: ${context.dbSchema.tables?.length} tables`);
  if (context.templateFile) console.log(`   Template: ${context.templateFile.path}`);

  return { contextPackage: context };
}
