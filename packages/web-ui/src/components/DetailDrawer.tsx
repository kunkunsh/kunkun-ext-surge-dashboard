import { X } from "lucide-react";

export interface DetailDrawerProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly data: Record<string, unknown> | null;
  readonly onClose: () => void;
}

export function DetailDrawer({
  title,
  subtitle,
  data,
  onClose,
}: DetailDrawerProps) {
  if (!data) return null;

  const entries = Object.entries(data);

  return (
    <aside className="sd-drawer" aria-label="Detail inspector">
      <div className="sd-drawer-header">
        <div>
          <h3 className="sd-drawer-title">{title}</h3>
          {subtitle ? <p className="sd-drawer-subtitle">{subtitle}</p> : null}
        </div>
        <button
          type="button"
          className="sd-icon-btn"
          onClick={onClose}
          aria-label="Close detail inspector"
        >
          <X size={16} />
        </button>
      </div>
      <div className="sd-drawer-body">
        <dl className="sd-kv-list">
          {entries.map(([key, value]) => (
            <div key={key} className="sd-kv-row">
              <dt className="sd-kv-key">{key}</dt>
              <dd className="sd-kv-val">
                {typeof value === "object" && value !== null ? (
                  <pre className="sd-json-pre">
                    {JSON.stringify(value, null, 2)}
                  </pre>
                ) : (
                  String(value ?? "—")
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </aside>
  );
}
