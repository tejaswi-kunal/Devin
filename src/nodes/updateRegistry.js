import { readFile } from "../utils/sandboxManager.js";
import { parseFileExports, buildImportStatement } from "../utils/exportParser.js";

export async function updateRegistryNode(state) {
  console.log("\n📋 [Update Registry] Indexing new files...\n");

  const { coderOutput, sandboxId } = state;

  if (!coderOutput?.files?.length) {
    console.log("   ⚠️ No files to index");
    return {};
  }

  const registryEntries = [];
  for (const file of coderOutput.files) {
    if (file.error) continue; // Skip files that failed to generate
    try {
      const content = readFile(sandboxId, file.path);
      if (!content) continue;

      const parsed = parseFileExports(content, file.path);
      const importStatement = buildImportStatement(null, file.path, parsed);

      registryEntries.push({
        path: file.path,
        defaultExport: parsed.defaultExport,
        namedExports: parsed.namedExports,
        exports: parsed.exports,
        importStatement,
        interface: parsed.interface,
        updatedAt: Date.now(),
      });
    } catch (e) {
      console.warn(`   ⚠️ Could not index ${file.path}: ${e.message}`);
    }
  }

  if (registryEntries.length === 0) {
    console.log("   ⚠️ No file contents to analyze");
    return {};
  }

  console.log(`   📋 Indexed ${registryEntries.length} files:`);
  registryEntries.forEach(f => {
    console.log(`   • ${f.path} → ${f.importStatement || "no exports"}`);
  });

  return {
    fileRegistry: registryEntries,
  };
}
