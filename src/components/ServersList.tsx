"use client";

import { useEffect, useState } from "react";
import { createServerSchema } from "@/lib/validations/server";
import Icon from "@/components/Icon";

interface Server {
  id: string;
  name: string;
  inviteCode: string;
  isRestricted: boolean;
  memberCount: number;
  role: string;
}

interface ServersListProps {
  initialServers: Server[];
}

const ROLE_LABEL: Record<string, string> = { OWNER: "Owner", MODERATOR: "Moderator", GUEST: "Guest" };

function plural(count: number) {
  return `${count} ${count === 1 ? "member" : "members"}`;
}

export default function ServersList({ initialServers }: ServersListProps) {
  const [servers, setServers] = useState<Server[]>(initialServers);
  const [showCreate, setShowCreate] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createRestricted, setCreateRestricted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Escape closes the create dialog
  useEffect(() => {
    if (!showCreate) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowCreate(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showCreate]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);

    const validation = createServerSchema.safeParse({
      name: createName,
      isRestricted: createRestricted,
    });

    if (!validation.success) {
      setCreateError(validation.error.issues[0].message);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name: createName, isRestricted: createRestricted }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to create server");
      }

      const created = await res.json();
      setServers((prev) => [
        {
          id: created.id,
          name: created.name,
          inviteCode: created.inviteCode,
          isRestricted: created.isRestricted,
          memberCount: created.members.length,
          role: "OWNER",
        },
        ...prev,
      ]);
      setCreateName("");
      setCreateRestricted(false);
      setShowCreate(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRestriction = async (serverId: string, currentValue: boolean) => {
    setBusy(true);
    setListError(null);
    try {
      const res = await fetch(`/api/servers/${serverId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ isRestricted: !currentValue }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to update server");
      }

      setServers((prev) =>
        prev.map((s) => (s.id === serverId ? { ...s, isRestricted: !currentValue } : s))
      );
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Failed to update server");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (serverId: string) => {
    setBusy(true);
    setListError(null);
    try {
      const res = await fetch(`/api/servers/${serverId}`, {
        method: "DELETE",
        credentials: "include",
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to delete server");
      }

      setServers((prev) => prev.filter((s) => s.id !== serverId));
      setConfirmDeleteId(null);
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Failed to delete server");
    } finally {
      setBusy(false);
    }
  };

  const copyInviteLink = (inviteCode: string) => {
    const inviteUrl = `${window.location.origin}/invite/${inviteCode}`;
    navigator.clipboard.writeText(inviteUrl).then(() => {
      setCopiedInvite(inviteCode);
      setTimeout(() => setCopiedInvite(null), 2000);
    });
  };

  // Servers the person owns come first
  const ordered = [...servers.filter((s) => s.role === "OWNER"), ...servers.filter((s) => s.role !== "OWNER")];

  return (
    <>
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">Servers</h1>
          {servers.length > 0 && (
            <p className="page-lede">Open a server to chat, or copy its invite link to bring someone in.</p>
          )}
        </div>
        <button className="btn" onClick={() => setShowCreate(true)} disabled={busy}>
          Create server
        </button>
      </div>

      {listError && (
        <p className="inline-error" role="alert">
          {listError}
        </p>
      )}

      {servers.length === 0 ? (
        <div className="state-card state-card-inline">
          <span className="state-icon">
            <Icon name="message" size={24} />
          </span>
          <h2 className="state-title">No servers yet</h2>
          <p className="state-text">Create one, then share its invite link. Anyone who opens the link joins as a guest.</p>
          <button className="btn" onClick={() => setShowCreate(true)} disabled={busy}>
            Create your first server
          </button>
        </div>
      ) : (
        <ul className="server-rows">
          {ordered.map((server) => {
            const isOwner = server.role === "OWNER";
            const confirming = confirmDeleteId === server.id;
            return (
              <li key={server.id} className="server-row">
                <div className="server-row-main">
                  <span className={`server-mark server-mark-${server.role.toLowerCase()}`} aria-hidden="true">
                    {server.name[0].toUpperCase()}
                  </span>
                  <div className="server-row-text">
                    <h2 className="server-row-name">{server.name}</h2>
                    <p className="server-row-meta">
                      <span className={`role-label role-${server.role.toLowerCase()}`}>
                        {ROLE_LABEL[server.role] ?? server.role}
                      </span>
                      <span>{plural(server.memberCount)}</span>
                      {server.isRestricted && (
                        <span className="chip">
                          <Icon name="lock" size={12} /> Guests read only
                        </span>
                      )}
                    </p>
                  </div>
                </div>

                {confirming ? (
                  <div className="server-row-confirm" role="alert">
                    <p>
                      Delete {server.name}? Its members and messages are deleted with it.
                    </p>
                    <div className="server-row-actions">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => setConfirmDeleteId(null)}
                        disabled={busy}
                      >
                        Keep it
                      </button>
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() => handleDelete(server.id)}
                        disabled={busy}
                      >
                        Delete server
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="server-row-side">
                    {isOwner && (
                      <label className="switch-field">
                        <span>Guests read only</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={server.isRestricted}
                          aria-label={`Guests read only in ${server.name}`}
                          className={`switch ${server.isRestricted ? "active" : ""}`}
                          onClick={() => handleToggleRestriction(server.id, server.isRestricted)}
                          disabled={busy}
                        >
                          <span className="switch-knob" />
                        </button>
                      </label>
                    )}
                    <div className="server-row-actions">
                      {isOwner && (
                        <button
                          className="btn btn-ghost btn-sm btn-danger-quiet"
                          onClick={() => setConfirmDeleteId(server.id)}
                          disabled={busy}
                        >
                          Delete
                        </button>
                      )}
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => copyInviteLink(server.inviteCode)}
                        disabled={busy}
                      >
                        {copiedInvite === server.inviteCode ? (
                          <>
                            <Icon name="check" /> Link copied
                          </>
                        ) : (
                          "Copy invite link"
                        )}
                      </button>
                      <a href={`/servers/${server.id}`} className="btn btn-sm">
                        Open
                      </a>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <div
            className="modal modal-form"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="create-title" className="modal-title">Create a server</h2>

            {createError && (
              <p className="inline-error" role="alert">
                {createError}
              </p>
            )}

            <form onSubmit={handleCreate}>
              <div className="form-field">
                <label htmlFor="server-name">Name</label>
                <input
                  id="server-name"
                  type="text"
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="Design Review"
                  required
                  maxLength={100}
                  disabled={busy}
                  autoFocus
                />
              </div>

              <label className="check-field">
                <input
                  type="checkbox"
                  checked={createRestricted}
                  onChange={(e) => setCreateRestricted(e.target.checked)}
                  disabled={busy}
                />
                <span>Guests read only. Owners and moderators post.</span>
              </label>

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowCreate(false)}
                  disabled={busy}
                >
                  Cancel
                </button>
                <button type="submit" className="btn" disabled={busy}>
                  {busy ? "Creating..." : "Create server"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
