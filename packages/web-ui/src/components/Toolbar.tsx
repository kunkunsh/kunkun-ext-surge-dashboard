import { Lock, Menu, Moon, Search, SlidersHorizontal, Sun } from "lucide-react";
import type { Profile } from "@surge-dashboard/contract";
import { DASHBOARD_VIEWS, type DashboardViewId } from "../types.js";

export interface ToolbarProps {
  readonly activeView: DashboardViewId;
  readonly activeProfile: Profile | null;
  readonly connected: boolean;
  readonly searchQuery: string;
  readonly theme: "dark" | "light";
  readonly onSelectView: (view: DashboardViewId) => void;
  readonly onSearchChange: (value: string) => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleTheme: () => void;
  readonly onOpenSecondaryModal: () => void;
  readonly onDisconnect: () => void;
}

export function Toolbar({
  activeView,
  activeProfile,
  connected,
  searchQuery,
  theme,
  onSelectView,
  onSearchChange,
  onToggleSidebar,
  onToggleTheme,
  onOpenSecondaryModal,
  onDisconnect,
}: ToolbarProps) {
  return (
    <header className="sd-toolbar">
      <div className="sd-toolbar-left">
        <button
          type="button"
          className="sd-icon-btn sd-hamburger-btn"
          onClick={onToggleSidebar}
          aria-label="Toggle navigation sidebar"
        >
          <Menu size={18} />
        </button>
        <span className="sd-brand">Surge Dashboard</span>
      </div>

      <nav className="sd-segmented" aria-label="Dashboard views">
        {DASHBOARD_VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            className={`sd-segment-btn ${activeView === v.id ? "is-active" : ""}`}
            onClick={() => onSelectView(v.id)}
            aria-current={activeView === v.id ? "page" : undefined}
          >
            {v.label}
          </button>
        ))}
      </nav>

      <div className="sd-toolbar-right">
        {activeProfile ? (
          <span
            className={`sd-host-pill ${connected ? "is-connected" : ""}`}
            title={`${activeProfile.scheme}://${activeProfile.host}:${activeProfile.port}`}
          >
            <span className="sd-status-dot" />
            <span>
              {activeProfile.label} ({activeProfile.host}:{activeProfile.port})
            </span>
          </span>
        ) : null}

        <label className="sd-search-box">
          <Search size={14} />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter"
            aria-label="Filter current view"
          />
        </label>

        {connected ? (
          <>
            <button
              type="button"
              className="sd-btn sd-btn-secondary"
              onClick={onOpenSecondaryModal}
              title="Policies, Rules & Capture Sessions (Read-Only)"
            >
              <SlidersHorizontal size={14} />
              <span className="sd-hide-sm">Policies &amp; Rules</span>
            </button>
            <button
              type="button"
              className="sd-btn sd-btn-danger"
              onClick={onDisconnect}
              title="Disconnect and clear session X-Key"
            >
              <Lock size={14} />
              <span className="sd-hide-sm">Disconnect</span>
            </button>
          </>
        ) : null}

        <button
          type="button"
          className="sd-icon-btn"
          onClick={onToggleTheme}
          aria-label={
            theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
          }
        >
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
    </header>
  );
}
