import { useState, useEffect, useCallback } from "react";
import useProjectStore from "../store/projectStore";
import { getSandbox, readFile, getDownloadUrl } from "../lib/api";

const TABS = [
  { key: "spec", label: "Spec" },
  { key: "blueprint", label: "Blueprint" },
  { key: "tasks", label: "Tasks" },
  { key: "code", label: "Code" },
  { key: "final", label: "Result" },
];

export default function OutputPanel() {
  const [activeTab, setActiveTab] = useState("spec");
  const projectId = useProjectStore((s) => s.projectId);
  const sandboxId = useProjectStore((s) => s.sandboxId);
  const spec = useProjectStore((s) => s.spec);
  const blueprint = useProjectStore((s) => s.blueprint);
  const validation = useProjectStore((s) => s.validation);
  const taskQueue = useProjectStore((s) => s.taskQueue);
  const taskStatuses = useProjectStore((s) => s.taskStatuses);
  const coderOutput = useProjectStore((s) => s.coderOutput);
  const finalState = useProjectStore((s) => s.finalState);

  return (
    <div className="panel output-panel">
      <div className="panel-head">
        <span className="panel-tag">OUT</span>
        <span className="panel-title">Output</span>
      </div>

      <div className="tab-row">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            className={`tab-btn ${activeTab === tab.key ? "tab-btn--active" : ""}`}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="output-body">
        {activeTab === "spec" && <SpecView spec={spec} />}
        {activeTab === "blueprint" && (
          <BlueprintView blueprint={blueprint} validation={validation} />
        )}
        {activeTab === "tasks" && (
          <TasksView taskQueue={taskQueue} taskStatuses={taskStatuses} />
        )}
        {activeTab === "code" && (
          <CodeView projectId={projectId} sandboxId={sandboxId} coderOutput={coderOutput} />
        )}
        {activeTab === "final" && (
          <FinalView projectId={projectId} finalState={finalState} />
        )}
      </div>
    </div>
  );
}

function SpecView({ spec }) {
  if (!spec) return <Empty text="Spec appears after PM completes" />;
  return <pre className="code-block">{JSON.stringify(spec, null, 2)}</pre>;
}

function BlueprintView({ blueprint, validation }) {
  if (!blueprint?.entities?.length)
    return <Empty text="Blueprint appears after Architect completes" />;

  return (
    <div className="output-section">
      {validation && (
        <div className={`inline-badge ${validation.isValid ? "badge--ok" : "badge--fail"}`}>
          {validation.isValid ? "VALIDATED" : "VALIDATION FAILED"}
          {validation.validationCycles > 0 && ` // ${validation.validationCycles} cycles`}
        </div>
      )}

      <h4 className="section-heading">Entities [{blueprint.entities.length}]</h4>
      {blueprint.entities.map((e, i) => (
        <div key={i} className="list-item">
          <span className="list-key">{e.name}</span>
          {e.description && <span className="list-val">{e.description}</span>}
        </div>
      ))}

      {blueprint.dbSchema?.tables?.length > 0 && (
        <>
          <h4 className="section-heading">
            Tables [{blueprint.dbSchema.tables.length}] — {blueprint.dbSchema.databaseType || "DB"}
          </h4>
          {blueprint.dbSchema.tables.map((t, i) => (
            <div key={i} className="list-item">
              <span className="list-key">{t.name}</span>
              <span className="list-val">{t.fields?.length || 0} fields</span>
            </div>
          ))}
        </>
      )}

      {blueprint.apiEndpoints?.length > 0 && (
        <>
          <h4 className="section-heading">Endpoints [{blueprint.apiEndpoints.length}]</h4>
          {blueprint.apiEndpoints.map((ep, i) => (
            <div key={i} className="endpoint-row">
              <span className={`http-method m-${(ep.method || "GET").toLowerCase()}`}>
                {ep.method || "GET"}
              </span>
              <code className="endpoint-path">{ep.path}</code>
              {ep.requiresAuth && <span className="auth-tag">AUTH</span>}
            </div>
          ))}
        </>
      )}

      {blueprint.frontendPages?.length > 0 && (
        <>
          <h4 className="section-heading">Pages [{blueprint.frontendPages.length}]</h4>
          {blueprint.frontendPages.map((p, i) => (
            <div key={i} className="list-item">
              <code className="list-key">{p.route}</code>
              <span className="list-val">{p.name}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function TasksView({ taskQueue, taskStatuses }) {
  if (!taskQueue?.phases?.length)
    return <Empty text="Tasks appear after Planner completes" />;

  const taskIds = taskQueue.phases.flatMap((p) => (p.tasks || []).map((t) => t.taskId));
  const total = taskIds.length;
  const done = taskIds.filter((id) => taskStatuses[id] === "done").length;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

  return (
    <div className="output-section">
      <div className="progress-header">
        <span className="progress-label">{done}/{total} tasks</span>
        <span className="progress-pct">{pct}%</span>
      </div>
      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      {taskQueue.phases.map((phase, pi) => (
        <div key={pi} className="task-group">
          <h4 className="section-heading">
            Phase {phase.phaseNumber}: {phase.phaseName}
          </h4>
          {phase.tasks?.map((task, ti) => {
            const s = taskStatuses[task.taskId] || "pending";
            return (
              <div key={ti} className={`task-row task-row--${s}`}>
                <span className="task-indicator">
                  {s === "done" ? "[x]" : s === "in_progress" ? "[~]" : "[ ]"}
                </span>
                <span className="task-id">{task.taskId}</span>
                <span className="task-name">{task.title}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function CodeView({ projectId, sandboxId, coderOutput }) {
  const [files, setFiles] = useState([]);
  const [selectedFile, setSelectedFile] = useState(null);
  const [fileContent, setFileContent] = useState("");
  const [loadingFile, setLoadingFile] = useState(false);

  const loadFiles = useCallback(async () => {
    if (!projectId || !sandboxId) return;
    try {
      const res = await getSandbox(projectId);
      const list = (res.files || []).filter(
        (f) => !f.includes("package-lock.json") && !f.startsWith("frontend/dist/")
      );
      setFiles(list);
      if (list.length > 0 && !selectedFile) {
        const preferred = list.find((f) => f.includes("src/")) || list[0];
        setSelectedFile(preferred);
      }
    } catch (e) {
      // Sandbox may not be ready yet
    }
  }, [projectId, sandboxId, selectedFile]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles, coderOutput]);

  useEffect(() => {
    if (!projectId || !sandboxId || !selectedFile) return;
    let cancelled = false;
    setLoadingFile(true);
    readFile(projectId, selectedFile)
      .then((res) => {
        if (!cancelled) setFileContent(res.content || "");
      })
      .catch(() => {
        if (!cancelled) setFileContent("// Could not load file");
      })
      .finally(() => {
        if (!cancelled) setLoadingFile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, sandboxId, selectedFile]);

  if (!sandboxId && !coderOutput) {
    return <Empty text="Code output appears during dev loop" />;
  }

  if (files.length === 0) {
    return <pre className="code-block">{JSON.stringify(coderOutput, null, 2)}</pre>;
  }

  return (
    <div className="code-explorer">
      <div className="file-sidebar">
        <div className="file-sidebar-head">
          <span>FILES [{files.length}]</span>
          <button className="btn btn-text btn-sm" onClick={loadFiles}>
            REFRESH
          </button>
        </div>
        <div className="file-list">
          {files.map((f) => (
            <button
              key={f}
              className={`file-item ${selectedFile === f ? "file-item--active" : ""}`}
              onClick={() => setSelectedFile(f)}
              title={f}
            >
              {f}
            </button>
          ))}
        </div>
      </div>
      <div className="code-viewer">
        <div className="code-viewer-head">{selectedFile || "Select a file"}</div>
        <pre className="code-block">
          {loadingFile ? "// Loading..." : fileContent}
        </pre>
      </div>
    </div>
  );
}

function FinalView({ projectId, finalState }) {
  if (!finalState) return <Empty text="Final result appears on completion" />;

  const fileCount =
    finalState.fileRegistry?.length || finalState.fileRegistryCount || 0;
  const deployPassed = finalState.executionResult?.result === "pass";

  return (
    <div className="output-section">
      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-label">SANDBOX</span>
          <span className="stat-value">{finalState.sandboxId || "—"}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">FILES</span>
          <span className="stat-value">{fileCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">COST</span>
          <span className="stat-value">
            ${(finalState.tokenUsage?.estimatedCost || 0).toFixed(4)}
          </span>
        </div>
      </div>

      {finalState.sandboxId && (
        <div className="deploy-card">
          <div className="deploy-card-head">
            <span className={`inline-badge ${deployPassed ? "badge--ok" : "badge--fail"}`}>
              {deployPassed ? "DEPLOYMENT VERIFIED" : "GENERATED WORKSPACE"}
            </span>
            <div className="deploy-actions">
              <a
                className="btn btn-accent btn-sm"
                href="http://localhost:15173"
                target="_blank"
                rel="noreferrer"
              >
                OPEN APP
              </a>
              <a
                className="btn btn-sm"
                href="http://localhost:15000/api/health"
                target="_blank"
                rel="noreferrer"
              >
                API HEALTH
              </a>
              {projectId && (
                <a
                  className="btn btn-sm"
                  href={getDownloadUrl(projectId)}
                  download
                >
                  DOWNLOAD
                </a>
              )}
            </div>
          </div>
          <div className="deploy-cmd">
            cd sandboxes/{finalState.sandboxId} &amp;&amp; docker compose up
          </div>
        </div>
      )}

      <details className="raw-details">
        <summary className="raw-summary">RAW FINAL STATE</summary>
        <pre className="code-block">{JSON.stringify(finalState, null, 2)}</pre>
      </details>
    </div>
  );
}

function Empty({ text }) {
  return <div className="empty-state">{text}</div>;
}
