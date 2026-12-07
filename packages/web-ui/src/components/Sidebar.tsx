import { X } from "lucide-react";
import type { DashboardViewId } from "../types.js";

export interface SidebarProps {
  readonly open: boolean;
  readonly activeView: DashboardViewId;
  readonly sidebarFilter: string;
  readonly connected: boolean;
  readonly onSelectFilter: (filter: string) => void;
  readonly onShowConnectionPanel: () => void;
  readonly onClose: () => void;
}

const FILTER_OPTIONS_BY_VIEW: Record<
  DashboardViewId,
  readonly { readonly id: string; readonly label: string }[]
> = {
  requests: [
    { id: "all", label: "All Clients" },
  ],
  active: [
    { id: "all", label: "All Active" },
  ],
  dns: [
    { id: "all", label: "All" },
    { id: "static", label: "Static" },
    { id: "system", label: "System" },
    { id: "dynamic", label: "Dynamic" },
  ],
  devices: [
    { id: "all", label: "All" },
    { id: "active", label: "Active" },
    { id: "inactive", label: "Inactive" },
  ],
  traffic: [
    { id: "all", label: "All" },
    { id: "policy", label: "Policy" },
    { id: "interface", label: "Interface" },
  ],
  events: [
    { id: "all", label: "All" },
    { id: "general", label: "General" },
    { id: "network", label: "Network Switching" },
    { id: "dhcp", label: "DHCP" },
    { id: "script", label: "Script" },
  ],
};

export function Sidebar({
  open,
  activeView,
  sidebarFilter,
  connected,
  onSelectFilter,
  onShowConnectionPanel,
  onClose,
}: SidebarProps) {
  const options = FILTER_OPTIONS_BY_VIEW[activeView];

  return (
    <>
      {open ? (
        <div
          className="sd-sidebar-backdrop"
          onClick={onClose}
          aria-hidden="true"
        />
      ) : null}
      <aside
        className={`sd-sidebar ${open ? "is-open" : ""}`}
        aria-label="Sidebar filters"
      >
        <div className="sd-sidebar-mobile-head">
          <span>Filters</span>
          <button
            type="button"
            className="sd-icon-btn"
            onClick={onClose}
            aria-label="Close sidebar"
          >
            <X size={16} />
          </button>
        </div>

        <div className="sd-sidebar-section">
          <div className="sd-sidebar-heading">Filter</div>
          <ul className="sd-sidebar-list">
            {options.map((opt) => (
              <li key={opt.id}>
                <button
                  type="button"
                  className={`sd-sidebar-item ${
                    sidebarFilter === opt.id ? "is-active" : ""
                  }`}
                  onClick={() => {
                    onSelectFilter(opt.id);
                    onClose();
                  }}
                >
                  {opt.label}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="sd-sidebar-section">
          <div className="sd-sidebar-heading">Connection</div>
          <button
            type="button"
            className="sd-sidebar-item"
            onClick={() => {
              onShowConnectionPanel();
              onClose();
            }}
          >
            {connected ? "Manage Profiles & Key" : "Connect to Surge"}
          </button>
        </div>

        <div className="sd-sidebar-footer">
          <span className="sd-muted-xs">Read-only v1 · DEC-03 Memory Key</span>
        </div>
      </aside>
    </>
  );
}
