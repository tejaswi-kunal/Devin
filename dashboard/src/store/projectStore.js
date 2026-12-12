import { create } from "zustand";

export const PIPELINE_PHASES = {
  pm: {
    label: "PM",
    nodes: ["pmAgent", "humanInput"],
  },
  architect: {
    label: "Architect",
    nodes: [
      "architectStep1", "architectStep2", "architectStep3",
      "architectStep4", "architectStep5", "blueprintValidator",
    ],
  },
  planner: {
    label: "Planner",
    nodes: ["plannerAgent", "setupSandbox", "sandboxHealthCheck"],
  },
  dev_loop: {
    label: "Dev Loop",
    nodes: [
      "selectNextTask", "contextBuilder", "coderAgent", "updateRegistry",
      "reviewerAgent", "executorAgent", "snapshotManager",
      "debuggerAgent", "simplifyTask", "humanEscalation",
      "phaseVerification", "patternExtractor", "stateCompactor",
    ],
  },
  deploy: {
    label: "Deploy",
    nodes: ["deploymentVerifier", "presentToUser"],
  },
};

/** Flat list of all node names */
export const ALL_NODES = Object.values(PIPELINE_PHASES).flatMap((p) => p.nodes);

/** Friendly display names for nodes */
export const NODE_LABELS = {
  pmAgent: "PM Agent",
  humanInput: "Human Input",
  architectStep1: "Entities & Models",
  architectStep2: "Database Schema",
  architectStep3: "API Endpoints",
  architectStep4: "Frontend Pages",
  architectStep5: "Folder Structure",
  blueprintValidator: "Blueprint Validator",
  plannerAgent: "Task Planner",
  setupSandbox: "Setup Sandbox",
  sandboxHealthCheck: "Health Check",
  selectNextTask: "Select Next Task",
  contextBuilder: "Build Context",
  coderAgent: "Coder Agent",
  updateRegistry: "Update Registry",
  reviewerAgent: "Code Reviewer",
  executorAgent: "Executor",
  snapshotManager: "Snapshot",
  debuggerAgent: "Debugger",
  simplifyTask: "Simplify Task",
  humanEscalation: "Human Escalation",
  phaseVerification: "Phase Verification",
  patternExtractor: "Pattern Extractor",
  stateCompactor: "State Compactor",
  deploymentVerifier: "Deployment Verifier",
  presentToUser: "Present Results",
};

const STORAGE_KEY = "aidev_active_project_id";

const PHASE_MAP = {
  sandbox: "planner",
  phase_verification: "dev_loop",
  done: "deploy",
};

const NEXT_ACTIVE_NODE = {
  pmAgent: "architectStep1",
  humanInput: "pmAgent",
  architectStep1: "architectStep2",
  architectStep2: "architectStep3",
  architectStep3: "architectStep4",
  architectStep4: "architectStep5",
  architectStep5: "blueprintValidator",
  blueprintValidator: "plannerAgent",
  plannerAgent: "setupSandbox",
  setupSandbox: "sandboxHealthCheck",
  sandboxHealthCheck: "selectNextTask",
  contextBuilder: "coderAgent",
  coderAgent: "updateRegistry",
  updateRegistry: "reviewerAgent",
  executorAgent: "snapshotManager",
  snapshotManager: "selectNextTask",
  simplifyTask: "selectNextTask",
  phaseVerification: "patternExtractor",
  patternExtractor: "stateCompactor",
  stateCompactor: "selectNextTask",
  deploymentVerifier: "presentToUser",
  presentToUser: null,
};

const useProjectStore = create((set, get) => ({
  // ─── Connection ────────────────────────────────────────
  wsConnected: false,
  setWsConnected: (connected) => set({ wsConnected: connected }),

  // ─── Project ───────────────────────────────────────────
  projectId: null,
  requirement: "",
  status: "idle", // idle | running | waiting_input | complete | error | cancelled

  setProject: (projectId, requirement, tokenBudget = 2.0) => {
    try { localStorage.setItem(STORAGE_KEY, projectId); } catch (e) {}
    return set({
      projectId,
      requirement,
      status: "running",
      events: [],
      completedNodes: [],
      activeNode: "pmAgent",
      currentPhase: "pm",
      spec: null,
      blueprint: null,
      validation: null,
      taskQueue: null,
      sandboxId: null,
      sandboxHealthy: false,
      currentTask: null,
      taskStatuses: {},
      coderOutput: null,
      reviewResult: null,
      executionResult: null,
      tokenUsage: { calls: [], totalInput: 0, totalOutput: 0, estimatedCost: 0 },
      tokenBudget,
      fileRegistry: [],
      humanInputRequest: null,
      error: null,
      errorRecoverable: false,
    });
  },

  hydrateFromServer: (projectData) => {
    const s = projectData?.state;
    if (!s) return false;
    const isRunning = !!projectData.active;
    const waiting = projectData.runStatus?.waitingForInput;
    const mappedPhase = PHASE_MAP[s.currentPhase] || s.currentPhase || "pm";
    const status = waiting
      ? "waiting_input"
      : isRunning
      ? "running"
      : s.error
      ? "error"
      : s.currentPhase === "done"
      ? "complete"
      : "idle";

    set({
      projectId: projectData.projectId,
      requirement: s.userRequirement || "",
      status,
      currentPhase: mappedPhase,
      spec: s.clarifiedSpec || null,
      blueprint: s.blueprint || null,
      validation: s.blueprintValidation || null,
      taskQueue: s.taskQueue || null,
      taskStatuses: s.taskStatuses || {},
      sandboxId: s.sandboxId || null,
      sandboxHealthy: !!s.sandboxHealthy,
      tokenUsage: s.tokenUsage || { calls: [], totalInput: 0, totalOutput: 0, estimatedCost: 0 },
      tokenBudget: s.tokenBudget || 2.0,
      error: s.error || null,
      errorRecoverable: !!s.error,
      finalState: s.currentPhase === "done" ? s : null,
      humanInputRequest: waiting
        ? {
            type: projectData.runStatus.inputType,
            questions: projectData.runStatus.pendingPayload?.questions || s.pmQuestions || [],
            task: projectData.runStatus.pendingPayload?.task || null,
            error: projectData.runStatus.pendingPayload?.error || null,
          }
        : null,
    });
    return true;
  },

  // ─── Pipeline State ────────────────────────────────────
  activeNode: null,
  completedNodes: [],
  currentPhase: "pm",

  // ─── Event Log ─────────────────────────────────────────
  events: [],
  maxEvents: 500, // cap to prevent memory issues

  addEvent: (event) =>
    set((state) => {
      const events = [...state.events, event];
      // Trim if over max
      if (events.length > state.maxEvents) {
        return { events: events.slice(-state.maxEvents) };
      }
      return { events };
    }),

  // ─── Outputs ───────────────────────────────────────────
  spec: null,
  blueprint: null,
  validation: null,
  taskQueue: null,
  sandboxId: null,
  sandboxHealthy: false,
  currentTask: null,
  taskStatuses: {},
  coderOutput: null,
  reviewResult: null,
  executionResult: null,
  fileRegistry: [],
  finalState: null,

  // ─── Token Usage ───────────────────────────────────────
  tokenUsage: {
    calls: [],
    totalInput: 0,
    totalOutput: 0,
    estimatedCost: 0,
  },
  tokenBudget: 2.0,

  // ─── Human Input ───────────────────────────────────────
  humanInputRequest: null, // { type, questions, task, error }

  // ─── Error ─────────────────────────────────────────────
  error: null,
  errorRecoverable: false,

  // ─── Process WebSocket events ──────────────────────────

  processEvent: (event) => {
    const { addEvent } = get();

    // Add to log
    addEvent(event);

    switch (event.type) {
      case "node_complete":
        set((state) => ({
          activeNode: NEXT_ACTIVE_NODE[event.node] ?? null,
          completedNodes: state.completedNodes.includes(event.node)
            ? state.completedNodes
            : [...state.completedNodes, event.node],
        }));
        break;

      case "phase_change":
        set({ currentPhase: PHASE_MAP[event.phase] || event.phase });
        break;

      case "spec_ready":
        set({ spec: event.spec });
        break;

      case "blueprint_update":
        set((state) => ({
          blueprint: { ...(state.blueprint || {}), ...(event.blueprint || {}) },
        }));
        break;

      case "validation_result":
        set({ validation: event.validation });
        break;

      case "taskqueue_ready":
        set({ taskQueue: event.taskQueue });
        break;

      case "sandbox_created":
        set({ sandboxId: event.sandboxId, sandboxHealthy: event.healthy });
        break;

      case "task_started":
        set({ currentTask: event.task, activeNode: "contextBuilder" });
        break;

      case "task_progress":
        set((state) => ({
          taskStatuses: { ...state.taskStatuses, ...event.statuses },
        }));
        break;

      case "code_written":
        set({ coderOutput: event.files });
        break;

      case "review_result":
        set({ reviewResult: event.review });
        break;

      case "execution_result":
        set({ executionResult: event.execution });
        break;

      case "token_update":
        set((state) => {
          const u = event.usage;
          if (!u) return {};
          // Support both cumulative snapshot and per-node LangGraph delta
          if (typeof u.estimatedCost === "number") {
            return { tokenUsage: u };
          }
          const prev = state.tokenUsage || { calls: [], totalInput: 0, totalOutput: 0, estimatedCost: 0 };
          return {
            tokenUsage: {
              calls: [...(prev.calls || []), ...(u.newCalls || [])],
              totalInput: (prev.totalInput || 0) + (u.addedInput || 0),
              totalOutput: (prev.totalOutput || 0) + (u.addedOutput || 0),
              estimatedCost: (prev.estimatedCost || 0) + (u.addedCost || 0),
            },
          };
        });
        break;

      case "human_input_needed":
        set({
          status: "waiting_input",
          humanInputRequest: {
            type: event.inputType,
            questions: event.questions || [],
            task: event.task || null,
            error: event.error || null,
          },
        });
        break;

      case "run_complete":
        set((state) => {
          const fs = event.finalState || {};
          const mergedSpec = fs.clarifiedSpec || state.spec;
          const mergedBlueprint = fs.blueprint?.entities?.length ? fs.blueprint : state.blueprint;
          const mergedValidation = fs.blueprintValidation?.isValid || fs.blueprintValidation?.validationCycles
            ? fs.blueprintValidation
            : state.validation;
          const mergedTaskQueue = fs.taskQueue?.phases?.length ? fs.taskQueue : state.taskQueue;
          const mergedTaskStatuses = Object.keys(fs.taskStatuses || {}).length ? fs.taskStatuses : state.taskStatuses;
          const mergedSandboxId = fs.sandboxId || state.sandboxId;
          const mergedExecution = fs.executionResult?.result ? fs.executionResult : state.executionResult;
          const mergedTokens =
            (fs.tokenUsage?.estimatedCost || 0) > 0 || (fs.tokenUsage?.calls?.length || 0) > 0
              ? fs.tokenUsage
              : state.tokenUsage;

          return {
            status: "complete",
            currentPhase: "deploy",
            finalState: {
              ...fs,
              clarifiedSpec: mergedSpec,
              blueprint: mergedBlueprint,
              blueprintValidation: mergedValidation,
              taskQueue: mergedTaskQueue,
              taskStatuses: mergedTaskStatuses,
              sandboxId: mergedSandboxId,
              executionResult: mergedExecution,
              tokenUsage: mergedTokens,
            },
            spec: mergedSpec,
            blueprint: mergedBlueprint,
            validation: mergedValidation,
            taskQueue: mergedTaskQueue,
            taskStatuses: mergedTaskStatuses,
            sandboxId: mergedSandboxId,
            executionResult: mergedExecution,
            tokenUsage: mergedTokens,
            activeNode: null,
          };
        });
        break;

      case "run_cancelled":
        set({ status: "cancelled", activeNode: null });
        break;

      case "error":
        set({
          status: "error",
          error: event.message,
          errorRecoverable: event.recoverable ?? false,
        });
        break;

      case "error_state":
        // Extra context about where the error happened
        set((state) => ({
          error: state.error
            ? `${state.error} [at ${event.currentPhase || "unknown"}: ${event.currentTask || "unknown task"}]`
            : event.currentTask || "Unknown error location",
        }));
        break;

      case "run_started":
        set({ status: "running" });
        break;

      default:
        // Unknown event — just logged
        break;
    }
  },

  // ─── Reset ─────────────────────────────────────────────
  reset: () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    return set({
      projectId: null,
      requirement: "",
      status: "idle",
      wsConnected: false,
      events: [],
      completedNodes: [],
      activeNode: null,
      currentPhase: "pm",
      spec: null,
      blueprint: null,
      validation: null,
      taskQueue: null,
      sandboxId: null,
      sandboxHealthy: false,
      currentTask: null,
      taskStatuses: {},
      coderOutput: null,
      reviewResult: null,
      executionResult: null,
      tokenUsage: { calls: [], totalInput: 0, totalOutput: 0, estimatedCost: 0 },
      tokenBudget: 2.0,
      fileRegistry: [],
      humanInputRequest: null,
      error: null,
      errorRecoverable: false,
      finalState: null,
    });
  },
}));

export default useProjectStore;
