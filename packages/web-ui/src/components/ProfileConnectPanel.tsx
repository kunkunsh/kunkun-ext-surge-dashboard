import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, Lock, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { ProfileSchema, type Profile, type ProfileScheme } from "@surge-dashboard/contract";
import {
  SessionKeyStore,
  SurgeError,
  canonicalizeHost,
  validateApiKey,
  validateProfile,
} from "@surge-dashboard/core";

function isLoopbackHost(host: string): boolean {
  try {
    return canonicalizeHost(host).addressClass === "loopback";
  } catch {
    return false;
  }
}

export const REVEAL_AUTO_MASK_MS = 12_000 as const;

export interface ProfileConnectPanelProps {
  readonly profiles: readonly Profile[];
  readonly activeProfileId: string;
  readonly connected: boolean;
  readonly keyStore: SessionKeyStore;
  readonly transportSlot?: React.ReactNode;
  readonly onSelectProfile: (profileId: string) => void;
  readonly onSaveProfile: (profile: Profile) => void;
  readonly onDeleteProfile: (profileId: string) => void;
  readonly onConnect: (profileId: string) => void;
  readonly onDisconnect: () => void;
  readonly onClearAllKeys: () => void;
}

export function ProfileConnectPanel({
  profiles,
  activeProfileId,
  connected,
  keyStore,
  transportSlot,
  onSelectProfile,
  onSaveProfile,
  onDeleteProfile,
  onConnect,
  onDisconnect,
  onClearAllKeys,
}: ProfileConnectPanelProps) {
  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;

  const keyInputRef = useRef<HTMLInputElement>(null);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [revealed, setRevealed] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  // Profile editor fields (non-secret metadata only)
  const [editId, setEditId] = useState("");
  const [editLabel, setEditLabel] = useState("");
  const [editScheme, setEditScheme] = useState<ProfileScheme>("http");
  const [editHost, setEditHost] = useState("127.0.0.1");
  const [editPort, setEditPort] = useState("6171");
  const [editAllowInsecure, setEditAllowInsecure] = useState(false);

  // Confirmation state for non-loopback http:// when connecting
  const [insecureConfirmed, setInsecureConfirmed] = useState(false);

  const clearRevealTimer = () => {
    if (revealTimerRef.current !== null) {
      clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearRevealTimer();
      if (keyInputRef.current) {
        keyInputRef.current.value = "";
      }
    };
  }, []);

  useEffect(() => {
    setErrorMsg(null);
    setInsecureConfirmed(activeProfile?.allowInsecureRemoteHttp ?? false);
  }, [activeProfileId, activeProfile?.allowInsecureRemoteHttp]);

  const toggleReveal = () => {
    clearRevealTimer();
    if (!revealed) {
      setRevealed(true);
      revealTimerRef.current = setTimeout(() => {
        setRevealed(false);
        revealTimerRef.current = null;
      }, REVEAL_AUTO_MASK_MS);
    } else {
      setRevealed(false);
    }
  };

  const openNewProfileForm = () => {
    setEditId(`remote-${Date.now()}`);
    setEditLabel("Remote Machine");
    setEditScheme("https");
    setEditHost("192.168.1.10");
    setEditPort("6171");
    setEditAllowInsecure(false);
    setEditing(true);
    setErrorMsg(null);
  };

  const openEditProfileForm = (p: Profile) => {
    setEditId(p.id);
    setEditLabel(p.label);
    setEditScheme(p.scheme);
    setEditHost(p.host);
    setEditPort(String(p.port));
    setEditAllowInsecure(p.allowInsecureRemoteHttp);
    setEditing(true);
    setErrorMsg(null);
  };

  const handleSaveProfile = (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const portNum = Number(editPort);
    const candidate = ProfileSchema.safeParse({
      id: editId.trim() || `profile-${Date.now()}`,
      label: editLabel.trim() || "Surge Profile",
      scheme: editScheme,
      host: editHost.trim(),
      port: portNum,
      allowInsecureRemoteHttp: editAllowInsecure,
    });
    if (!candidate.success) {
      setErrorMsg(candidate.error.issues[0]?.message ?? "Invalid profile");
      return;
    }
    try {
      validateProfile(candidate.data);
      onSaveProfile(candidate.data);
      setEditing(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Profile validation failed",
      );
    }
  };

  const needsInsecureOptIn =
    activeProfile !== null &&
    activeProfile.scheme === "http" &&
    !isLoopbackHost(activeProfile.host) &&
    !activeProfile.allowInsecureRemoteHttp;

  const isHttpsToLanHttp =
    typeof window !== "undefined" &&
    window.location?.protocol === "https:" &&
    activeProfile !== null &&
    activeProfile.scheme === "http" &&
    !isLoopbackHost(activeProfile.host);

  const handleConnectSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!activeProfile) return;
    setErrorMsg(null);

    if (needsInsecureOptIn && !insecureConfirmed) {
      setErrorMsg(
        "Non-loopback HTTP sends X-Key in plaintext. Check the confirmation box to proceed or switch to HTTPS.",
      );
      return;
    }

    const effectiveProfile: Profile =
      needsInsecureOptIn && insecureConfirmed
        ? { ...activeProfile, allowInsecureRemoteHttp: true }
        : activeProfile;

    try {
      validateProfile(effectiveProfile);
      const rawKey = keyInputRef.current?.value ?? "";
      validateApiKey(rawKey);
      keyStore.setKey(effectiveProfile.id, rawKey);

      // Immediately clear DOM input value & mask state so browser password managers do not persist X-Key
      if (keyInputRef.current) {
        keyInputRef.current.value = "";
      }
      clearRevealTimer();
      setRevealed(false);

      if (
        effectiveProfile.allowInsecureRemoteHttp !==
        activeProfile.allowInsecureRemoteHttp
      ) {
        onSaveProfile(effectiveProfile);
      }

      onConnect(effectiveProfile.id);
    } catch (err) {
      if (err instanceof SurgeError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("Invalid profile or API key");
      }
    }
  };

  return (
    <section className="sd-connect-panel" aria-label="Connection and Session Key">
      <div className="sd-connect-header">
        <div>
          <h2 className="sd-connect-title">Surge HTTP API Connection</h2>
          <p className="sd-muted">
            Session-only <code>X-Key</code> (volatile memory only; never saved
            to browser storage).
          </p>
        </div>
        <div className="sd-row-actions">
          <button
            type="button"
            className="sd-btn sd-btn-secondary"
            onClick={openNewProfileForm}
          >
            <Plus size={14} />
            <span>Add Profile</span>
          </button>
          <button
            type="button"
            className="sd-btn sd-btn-secondary"
            onClick={onClearAllKeys}
          >
            <Lock size={14} />
            <span>Clear All Keys</span>
          </button>
        </div>
      </div>

      {transportSlot ? <div className="sd-transport-slot">{transportSlot}</div> : null}

      <div className="sd-profile-list" role="radiogroup" aria-label="Surge profiles">
        {profiles.map((p) => {
          const isSelected = activeProfile?.id === p.id;
          return (
            <div
              key={p.id}
              className={`sd-profile-card ${isSelected ? "is-selected" : ""}`}
            >
              <button
                type="button"
                className="sd-profile-select-btn"
                onClick={() => onSelectProfile(p.id)}
                aria-pressed={isSelected}
              >
                <span className="sd-profile-label">{p.label}</span>
                <span className="sd-profile-endpoint">
                  {p.scheme}://{p.host}:{p.port}
                </span>
              </button>
              <div className="sd-profile-actions">
                <button
                  type="button"
                  className="sd-link-btn"
                  onClick={() => openEditProfileForm(p)}
                >
                  Edit
                </button>
                {profiles.length > 1 ? (
                  <button
                    type="button"
                    className="sd-icon-btn"
                    onClick={() => onDeleteProfile(p.id)}
                    aria-label={`Delete ${p.label}`}
                  >
                    <Trash2 size={14} />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {editing ? (
        <form className="sd-profile-form" onSubmit={handleSaveProfile}>
          <div className="sd-form-grid">
            <label className="sd-field">
              <span>Label</span>
              <input
                type="text"
                value={editLabel}
                onChange={(e) => setEditLabel(e.target.value)}
                required
              />
            </label>
            <label className="sd-field">
              <span>Scheme</span>
              <select
                value={editScheme}
                onChange={(e) =>
                  setEditScheme(e.target.value as ProfileScheme)
                }
              >
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
            </label>
            <label className="sd-field">
              <span>Host (IPv4, IPv6, or hostname)</span>
              <input
                type="text"
                value={editHost}
                onChange={(e) => setEditHost(e.target.value)}
                placeholder="127.0.0.1"
                required
              />
            </label>
            <label className="sd-field">
              <span>Port</span>
              <input
                type="number"
                min={1}
                max={65535}
                value={editPort}
                onChange={(e) => setEditPort(e.target.value)}
                required
              />
            </label>
          </div>
          {editScheme === "http" && !isLoopbackHost(editHost) ? (
            <label className="sd-checkbox-warn">
              <input
                type="checkbox"
                checked={editAllowInsecure}
                onChange={(e) => setEditAllowInsecure(e.target.checked)}
              />
              <span>
                Allow insecure non-loopback HTTP (sends <code>X-Key</code> in
                plaintext)
              </span>
            </label>
          ) : null}
          <div className="sd-row-actions">
            <button type="submit" className="sd-btn sd-btn-primary">
              Save Profile
            </button>
            <button
              type="button"
              className="sd-btn sd-btn-secondary"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {activeProfile ? (
        <form className="sd-key-form" onSubmit={handleConnectSubmit}>
          {needsInsecureOptIn ? (
            <div className="sd-banner sd-banner-warn" role="alert">
              <ShieldAlert size={16} />
              <div>
                <strong>Plaintext HTTP Warning:</strong>{" "}
                <code>
                  {activeProfile.scheme}://{activeProfile.host}:
                  {activeProfile.port}
                </code>{" "}
                is non-loopback HTTP. Your Surge <code>X-Key</code> will be
                transmitted unencrypted.
                <label className="sd-checkbox-inline">
                  <input
                    type="checkbox"
                    checked={insecureConfirmed}
                    onChange={(e) => setInsecureConfirmed(e.target.checked)}
                  />
                  <span>
                    I understand and explicitly allow insecure remote HTTP for
                    this profile
                  </span>
                </label>
              </div>
            </div>
          ) : null}

          {isHttpsToLanHttp ? (
            <div className="sd-banner sd-banner-info">
              <strong>Mixed Content / Private Network Access (PNA):</strong>{" "}
              This page is loaded over <code>https://</code>, so browsers block
              direct <code>http://</code> LAN requests. Use the{" "}
              <strong>Local Companion Proxy</strong> or enable{" "}
              <code>http-api-tls = true</code> on Surge.
            </div>
          ) : null}

          <div className="sd-key-row">
            <label className="sd-key-input-wrap">
              <span className="sd-sr-only">Surge HTTP API Key (X-Key)</span>
              <KeyRound size={15} className="sd-key-icon" />
              <input
                ref={keyInputRef}
                type={revealed ? "text" : "password"}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={`Enter X-Key for ${activeProfile.label} (${activeProfile.host}:${activeProfile.port})`}
                className="sd-key-input"
                aria-label="Surge HTTP API Key"
              />
              <button
                type="button"
                className="sd-icon-btn"
                onClick={toggleReveal}
                aria-label={revealed ? "Mask API key" : "Reveal API key briefly"}
                title={
                  revealed
                    ? "Mask API key"
                    : "Reveal briefly (auto-masks after 12s)"
                }
              >
                {revealed ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </label>
            <button type="submit" className="sd-btn sd-btn-primary">
              {connected ? "Reconnect" : "Connect"}
            </button>
            {connected ? (
              <button
                type="button"
                className="sd-btn sd-btn-danger"
                onClick={onDisconnect}
              >
                Disconnect / Lock Key
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {errorMsg ? (
        <div className="sd-banner sd-banner-error" role="alert">
          {errorMsg}
        </div>
      ) : null}
    </section>
  );
}
