import { useState, useCallback, useEffect } from "react";
import useProjectStore from "./store/projectStore";
import useWebSocket from "./hooks/useWebSocket";
import { createProject, resumeProject, getProject } from "./lib/api";
import PipelineVisualizer from "./components/PipelineVisualizer";
import LogStream from "./components/LogStream";
import OutputPanel from "./components/OutputPanel";
import HumanInputPanel from "./components/HumanInputPanel";
import TokenBudgetBar from "./components/TokenBudgetBar";

export default function App() {
  const [requirementInput, setRequirementInput] = useState("");
  const [budgetInput, setBudgetInput] = useState(2.0);
  const [isStarting, setIsStarting] = useState(false);

  const projectId = useProjectStore((s) => s.projectId);
  const requirement = useProjectStore((s) => s.requirement);
  const status = useProjectStore((s) => s.status);
  const wsConnected = useProjectStore((s) => s.wsConnected);
  const humanInputRequest = useProjectStore((s) => s.humanInputRequest);
  const error = useProjectStore((s) => s.error);
  const errorRecoverable = useProjectStore((s) => s.errorRecoverable);
  const setProject = useProjectStore((s) => s.setProject);
  const hydrateFromServer = useProjectStore((s) => s.hydrateFromServer);
  const reset = useProjectStore((s) => s.reset);

  const { sendMessage, disconnect } = useWebSocket(projectId);

  // Restore active or last viewed project on page refresh
  useEffect(() => {
    if (projectId) return;
    let savedId = null;
    try {
      const params = new URLSearchParams(window.location.search);
      savedId = params.get("projectId") || localStorage.getItem("aidev_active_project_id");
    } catch (e) {}
    if (!savedId) return;

    getProject(savedId)
      .then((data) => {
        if (!hydrateFromServer(data)) {
          try { localStorage.removeItem("aidev_active_project_id"); } catch (e) {}
        }
      })
      .catch(() => {
        try { localStorage.removeItem("aidev_active_project_id"); } catch (e) {}
      });
  }, [projectId, hydrateFromServer]);

  const handleStart = useCallback(async () => {
    if (!requirementInput.trim()) return;
    setIsStarting(true);
    try {
      const result = await createProject(requirementInput.trim(), budgetInput);
      setProject(result.projectId, requirementInput.trim(), budgetInput);
      setRequirementInput("");
    } catch (e) {
      alert(`Failed to start project: ${e.message}`);
    } finally {
      setIsStarting(false);
    }
  }, [requirementInput, budgetInput, setProject]);

  const handleHumanResponse = useCallback(
    (data) => {
      sendMessage({ type: "human_response", data });
      useProjectStore.setState({ status: "running", humanInputRequest: null });
    },
    [sendMessage]
  );

  const handleCancel = useCallback(() => {
    sendMessage({ type: "cancel" });
  }, [sendMessage]);

  const handleResume = useCallback(async () => {
    if (!projectId) return;
    try {
      useProjectStore.setState({ status: "running", error: null, errorRecoverable: false });
      await resumeProject(projectId);
    } catch (e) {
      useProjectStore.setState({ status: "error", error: `Resume failed: ${e.message}` });
    }
  }, [projectId]);

  const handleNewProject = useCallback(() => {
    disconnect();
    reset();
  }, [disconnect, reset]);

  return (
    <div className="app">
      <header className="header">
        <div className="header-left">
          <div className="logo">
            <span className="logo-mark">//</span>
            <span className="logo-text">DEVIN</span>
          </div>
          <span className="header-divider" />
          <span className="header-label">mission control</span>
        </div>
        <div className="header-right">
          <div className="conn-indicator">
            <span className={`conn-dot ${wsConnected ? "live" : ""}`} />
            <span className="conn-label">{wsConnected ? "CONNECTED" : "OFFLINE"}</span>
          </div>
          {projectId && (
            <button className="btn btn-text" onClick={handleNewProject}>
              NEW PROJECT
            </button>
          )}
        </div>
      </header>

      <main className="main">
        {!projectId ? (
          <div className="landing">
            <div className="landing-inner">
              <div className="landing-left">
                <p className="landing-pre">MULTI-AGENT AI SYSTEM</p>
                <h1 className="landing-title">
                  Describe it.<br />
                  We build it.
                </h1>
                <p className="landing-desc">
                  27 specialized agents — PM, Architect, Planner, Coder, 
                  Reviewer, Executor, Debugger — working in concert. 
                  From a single sentence to a deployed application.
                </p>
              </div>
              <div className="landing-right">
                <div className="input-block">
                  <label className="input-label">PROJECT REQUIREMENT</label>
                  <textarea
                    value={requirementInput}
                    onChange={(e) => setRequirementInput(e.target.value)}
                    placeholder="Build a todo app with categories, due dates, and user authentication..."
                    rows={5}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleStart();
                    }}
                  />
                  <div className="input-actions">
                    <button
                      className="btn btn-accent"
                      onClick={handleStart}
                      disabled={!requirementInput.trim() || isStarting}
                    >
                      {isStarting ? "INITIALIZING..." : "LAUNCH"}
                    </button>
                    <div className="budget-pills" aria-label="Token budget">
                      <span className="budget-label">BUDGET</span>
                      {[0.5, 1.0, 2.0, 5.0].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          className={`budget-pill ${budgetInput === amt ? "budget-pill--active" : ""}`}
                          onClick={() => setBudgetInput(amt)}
                        >
                          ${amt.toFixed(2)}
                        </button>
                      ))}
                    </div>
                    <span className="input-shortcut">Ctrl+Enter</span>
                  </div>
                </div>
                <div className="templates">
                  <span className="templates-label">TEMPLATES</span>
                  {[
                    "Blog platform with comments and tags",
                    "E-commerce store with admin panel",
                    "Real-time chat app with rooms",
                  ].map((ex) => (
                    <button
                      key={ex}
                      className="template-btn"
                      onClick={() => setRequirementInput(ex)}
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="dashboard">
            <div className="req-bar">
              <div className="req-bar-left">
                <span className="req-label">TARGET</span>
                <span className="req-text">{requirement}</span>
              </div>
              <div className="req-bar-right">
                <span className={`status-pill status--${status}`}>
                  {status === "running" && "RUNNING"}
                  {status === "waiting_input" && "AWAITING INPUT"}
                  {status === "complete" && "COMPLETE"}
                  {status === "error" && "ERROR"}
                  {status === "cancelled" && "CANCELLED"}
                  {status === "idle" && "IDLE"}
                </span>
                {(status === "running" || status === "waiting_input") && (
                  <button className="btn btn-text btn-sm" onClick={handleCancel}>
                    ABORT
                  </button>
                )}
                {status === "error" && errorRecoverable && (
                  <button className="btn btn-accent btn-sm" onClick={handleResume}>
                    RETRY
                  </button>
                )}
              </div>
            </div>

            {status === "error" && error && (
              <div className="error-bar">
                <span className="error-bar-label">ERROR</span>
                <span className="error-bar-msg">{error}</span>
                {errorRecoverable && (
                  <span className="error-bar-hint">Checkpointed. Click RETRY to resume from last good state.</span>
                )}
              </div>
            )}

            <PipelineVisualizer />

            <div className="dashboard-grid">
              <div className="dashboard-col">
                <LogStream />
              </div>
              <div className="dashboard-col">
                <OutputPanel />
              </div>
            </div>

            {humanInputRequest && (
              <HumanInputPanel
                request={humanInputRequest}
                onSubmit={handleHumanResponse}
              />
            )}

            <TokenBudgetBar />
          </div>
        )}
      </main>
    </div>
  );
}
