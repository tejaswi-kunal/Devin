import { Router } from "express";
import { spawn } from "child_process";
import {
  startProject,
  resumeProject,
  getRunStatus,
  getActiveRuns,
  cancelProject,
  getCachedProjectState,
} from "../services/graphRunner.js";
import { broadcastToProject } from "../ws/handler.js";
import { buildGraph, createCheckpointer } from "../../src/config/graph.js";
import { getSandboxInfo, getSandboxPath, getFileList, readFile } from "../../src/utils/sandboxManager.js";

const router = Router();

// ─── POST /api/projects ──────────────────────────────────────
// Start a new project
router.post("/", async (req, res) => {
  try {
    const { requirement, tokenBudget } = req.body;

    if (!requirement || typeof requirement !== "string" || requirement.trim().length === 0) {
      return res.status(400).json({ error: "requirement is required" });
    }

    const projectId = `project-${Date.now()}`;

    // Create an emit function that broadcasts to WebSocket clients
    const emit = (event) => broadcastToProject(projectId, event);

    const result = await startProject(projectId, requirement.trim(), emit, {
      tokenBudget: tokenBudget || 2.0,
    });

    res.status(201).json({
      projectId: result.projectId,
      threadId: result.threadId,
      status: "running",
      message: "Project started. Connect to WebSocket for real-time updates.",
      wsUrl: `/ws?projectId=${result.projectId}`,
    });
  } catch (error) {
    console.error("Error starting project:", error);
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/projects ───────────────────────────────────────
// List active runs
router.get("/", (req, res) => {
  const runs = getActiveRuns();
  res.json({ projects: runs });
});

// ─── GET /api/projects/:id ───────────────────────────────────
// Get project state from checkpoint
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    // Check if it's actively running
    const runStatus = getRunStatus(id);

    // Try to get state from checkpoint
    const checkpointer = await createCheckpointer();
    const graph = buildGraph({ checkpointer });
    const config = { configurable: { thread_id: id } };

    let state = null;
    try {
      const savedState = await graph.getState(config);
      state = savedState?.values || null;
    } catch (e) {
      // No checkpoint found
    }

    const cached = getCachedProjectState(id);
    if (cached) {
      state = state ? { ...cached, ...state,
        sandboxId: state.sandboxId || cached.sandboxId,
        clarifiedSpec: state.clarifiedSpec || cached.clarifiedSpec,
        blueprint: state.blueprint?.entities?.length ? state.blueprint : cached.blueprint,
        taskQueue: state.taskQueue?.phases?.length ? state.taskQueue : cached.taskQueue,
        taskStatuses: Object.keys(state.taskStatuses || {}).length ? state.taskStatuses : cached.taskStatuses,
        executionResult: state.executionResult?.result ? state.executionResult : cached.executionResult,
        deploymentConfig: state.deploymentConfig?.platform ? state.deploymentConfig : cached.deploymentConfig,
        tokenUsage: (state.tokenUsage?.estimatedCost || 0) > 0 ? state.tokenUsage : cached.tokenUsage,
      } : cached;
    }

    res.json({
      projectId: id,
      active: !!runStatus,
      runStatus: runStatus || null,
      state: state ? _summarizeState(state) : null,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── POST /api/projects/:id/resume ───────────────────────────
// Resume a checkpointed project
router.post("/:id/resume", async (req, res) => {
  try {
    const { id } = req.params;

    // Check if already running
    if (getRunStatus(id)) {
      return res.status(409).json({ error: "Project is already running" });
    }

    const emit = (event) => broadcastToProject(id, event);
    const result = await resumeProject(id, emit);

    res.json({
      projectId: result.projectId,
      status: "resumed",
      wsUrl: `/ws?projectId=${result.projectId}`,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── POST /api/projects/:id/cancel ──────────────────────────
// Cancel a running project
router.post("/:id/cancel", (req, res) => {
  const cancelled = cancelProject(req.params.id);
  res.json({
    cancelled,
    message: cancelled ? "Project cancelled" : "No active run found",
  });
});

// ─── GET /api/projects/:id/sandbox ──────────────────────────
// Get sandbox container info
router.get("/:id/sandbox", async (req, res) => {
  try {
    const { id } = req.params;

    // Get state to find sandboxId
    const checkpointer = await createCheckpointer();
    const graph = buildGraph({ checkpointer });
    const config = { configurable: { thread_id: id } };

    const savedState = await graph.getState(config);
    const sandboxId = savedState?.values?.sandboxId;

    if (!sandboxId) {
      return res.status(404).json({ error: "No sandbox found for this project" });
    }

    const info = getSandboxInfo(sandboxId);
    let files = [];
    try {
      files = getFileList(sandboxId);
    } catch (e) { /* sandbox may not exist locally */ }

    res.json({
      sandboxId,
      info,
      fileCount: files.length,
      files: files.slice(0, 100), // Limit to 100 files in response
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/projects/:id/files/:path ──────────────────────
// Read a file from the sandbox
router.get("/:id/files/*", async (req, res) => {
  try {
    const { id } = req.params;
    const filePath = req.params[0]; // everything after /files/

    const checkpointer = await createCheckpointer();
    const graph = buildGraph({ checkpointer });
    const config = { configurable: { thread_id: id } };

    const savedState = await graph.getState(config);
    const sandboxId = savedState?.values?.sandboxId;

    if (!sandboxId) {
      return res.status(404).json({ error: "No sandbox" });
    }

    const content = readFile(sandboxId, filePath);
    if (content === null) {
      return res.status(404).json({ error: "File not found" });
    }

    res.json({ path: filePath, content });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── GET /api/projects/:id/download ─────────────────────────
// Download generated sandbox archive (.tar.gz excluding node_modules/.git)
router.get("/:id/download", async (req, res) => {
  try {
    const { id } = req.params;
    const checkpointer = await createCheckpointer();
    const graph = buildGraph({ checkpointer });
    const config = { configurable: { thread_id: id } };

    const savedState = await graph.getState(config);
    const sandboxId = savedState?.values?.sandboxId;
    const appName = savedState?.values?.clarifiedSpec?.appName || sandboxId || id;

    if (!sandboxId) {
      return res.status(404).json({ error: "No sandbox found for this project" });
    }

    const sandboxPath = getSandboxPath(sandboxId);
    if (!sandboxPath) {
      return res.status(404).json({ error: "Sandbox directory not found on disk" });
    }

    const safeName = String(appName).replace(/[^a-zA-Z0-9_-]/g, "-") || "generated-app";
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.tar.gz"`);

    const tar = spawn("tar", [
      "-czf", "-",
      "--exclude=node_modules",
      "--exclude=.git",
      "--exclude=frontend/dist",
      "-C", sandboxPath,
      ".",
    ]);

    tar.stdout.pipe(res);
    tar.stderr.on("data", (d) => console.warn("tar stderr:", d.toString()));
    tar.on("error", (err) => {
      if (!res.headersSent) res.status(500).json({ error: err.message });
    });
  } catch (error) {
    if (!res.headersSent) res.status(500).json({ error: error.message });
  }
});

/**
 * Summarize state for REST response (strip huge fields)
 */
function _summarizeState(state) {
  return {
    userRequirement: state.userRequirement,
    currentPhase: state.currentPhase,
    pmStatus: state.pmStatus,
    pmQuestions: state.pmQuestions,
    clarifiedSpec: state.clarifiedSpec,
    hasSpec: !!state.clarifiedSpec,
    blueprint: state.blueprint,
    hasBlueprint: !!state.blueprint?.entities?.length,
    blueprintValidation: state.blueprintValidation,
    blueprintValid: state.blueprintValidation?.isValid,
    taskQueue: state.taskQueue,
    taskPhases: state.taskQueue?.phases?.length || 0,
    totalTasks: state.taskQueue?.phases?.reduce((sum, p) => sum + (p.tasks?.length || 0), 0) || 0,
    currentPhaseIndex: state.currentPhaseIndex,
    currentTaskIndex: state.currentTaskIndex,
    currentTask: state.currentTask?.title || null,
    taskStatuses: state.taskStatuses,
    sandboxId: state.sandboxId,
    sandboxHealthy: state.sandboxHealthy,
    fileRegistryCount: state.fileRegistry?.length || 0,
    tokenUsage: state.tokenUsage,
    tokenBudget: state.tokenBudget,
    executionResult: state.executionResult,
    deploymentConfig: state.deploymentConfig,
    error: state.error,
  };
}

export default router;
