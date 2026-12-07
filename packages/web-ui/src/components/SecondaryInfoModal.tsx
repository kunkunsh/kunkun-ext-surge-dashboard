import { useEffect, useState } from "react";
import { X, RefreshCw } from "lucide-react";
import type { SurgeClient } from "@surge-dashboard/client";
import type {
  CaptureSessionsResponse,
  PoliciesResponse,
  PolicyGroupsResponse,
  RulesResponse,
} from "@surge-dashboard/contract";
import { SurgeError } from "@surge-dashboard/core";

export interface SecondaryInfoModalProps {
  readonly open: boolean;
  readonly client: SurgeClient | null;
  readonly onClose: () => void;
}

export function SecondaryInfoModal({
  open,
  client,
  onClose,
}: SecondaryInfoModalProps) {
  const [tab, setTab] = useState<"policies" | "rules" | "captures">("policies");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [policies, setPolicies] = useState<PoliciesResponse | null>(null);
  const [groups, setGroups] = useState<PolicyGroupsResponse | null>(null);
  const [rules, setRules] = useState<RulesResponse | null>(null);
  const [captures, setCaptures] = useState<CaptureSessionsResponse | null>(null);
  const [capturesUnsupported, setCapturesUnsupported] = useState(false);

  const loadData = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    setCapturesUnsupported(false);
    try {
      const [polRes, grpRes, rulRes] = await Promise.all([
        client.getPolicies(),
        client.getPolicyGroups(),
        client.getRules(),
      ]);
      setPolicies(polRes);
      setGroups(grpRes);
      setRules(rulRes);

      try {
        const capRes = await client.getCaptureSessions();
        setCaptures(capRes);
      } catch (capErr) {
        if (
          capErr instanceof SurgeError &&
          capErr.code === "UNSUPPORTED_ENDPOINT"
        ) {
          setCapturesUnsupported(true);
          setCaptures(null);
        } else {
          throw capErr;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load metadata");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && client) {
      void loadData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client]);

  if (!open) return null;

  return (
    <div
      className="sd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Policies, Rules, and Capture Sessions"
    >
      <div className="sd-modal">
        <div className="sd-modal-header">
          <div>
            <h2 className="sd-modal-title">
              Policies, Rules &amp; Capture Sessions (Read-Only)
            </h2>
            <p className="sd-muted">
              GET-only inspection. Policy switching and capture controls are
              excluded in v1.
            </p>
          </div>
          <div className="sd-row-actions">
            <button
              type="button"
              className="sd-btn sd-btn-secondary"
              onClick={() => void loadData()}
              disabled={loading || !client}
            >
              <RefreshCw size={14} />
              <span>Reload</span>
            </button>
            <button
              type="button"
              className="sd-icon-btn"
              onClick={onClose}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="sd-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "policies"}
            className={`sd-tab ${tab === "policies" ? "is-active" : ""}`}
            onClick={() => setTab("policies")}
          >
            Policies &amp; Groups
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "rules"}
            className={`sd-tab ${tab === "rules" ? "is-active" : ""}`}
            onClick={() => setTab("rules")}
          >
            Rules ({rules?.rules?.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "captures"}
            className={`sd-tab ${tab === "captures" ? "is-active" : ""}`}
            onClick={() => setTab("captures")}
          >
            Capture Sessions
          </button>
        </div>

        <div className="sd-modal-body">
          {error ? <div className="sd-banner sd-banner-error">{error}</div> : null}
          {loading ? <p className="sd-muted">Loading read-only metadata…</p> : null}

          {!loading && tab === "policies" && policies ? (
            <div className="sd-stack">
              <div>
                <h4>Proxies ({policies.proxies.length})</h4>
                <div className="sd-chip-list">
                  {policies.proxies.map((p) => (
                    <span key={p} className="sd-chip">
                      {p}
                    </span>
                  ))}
                </div>
              </div>
              <div>
                <h4>Policy Groups ({policies["policy-groups"].length})</h4>
                <div className="sd-chip-list">
                  {policies["policy-groups"].map((g) => (
                    <span key={g} className="sd-chip">
                      {g}
                    </span>
                  ))}
                </div>
              </div>
              {groups ? (
                <div>
                  <h4>Group Details</h4>
                  <pre className="sd-json-pre">
                    {JSON.stringify(groups, null, 2)}
                  </pre>
                </div>
              ) : null}
            </div>
          ) : null}

          {!loading && tab === "rules" && rules ? (
            <div className="sd-stack">
              {rules.available === false ? (
                <div className="sd-banner sd-banner-info">
                  Rules list is not available on this Surge profile.
                </div>
              ) : null}
              <ul className="sd-rule-list">
                {(rules.rules ?? []).map((r, idx) => (
                  <li key={idx} className="sd-rule-item">
                    <code>{typeof r === "string" ? r : JSON.stringify(r)}</code>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {!loading && tab === "captures" ? (
            capturesUnsupported ? (
              <div className="sd-banner sd-banner-info">
                Saved HTTP capture sessions require Surge iOS 6.0.0+ or Surge
                Mac 6.11.0+ (endpoint returned 404).
              </div>
            ) : captures ? (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Requests</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {captures.sessions.map((s) => (
                    <tr key={s.name}>
                      <td>{s.name}</td>
                      <td>{s.active ? "Active" : "Saved"}</td>
                      <td>{s.requestCount}</td>
                      <td>{String(s.createdDate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null
          ) : null}
        </div>
      </div>
    </div>
  );
}
