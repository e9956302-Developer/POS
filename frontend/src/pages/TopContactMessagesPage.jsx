import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import { PaginationBar } from "../components/PaginationBar.jsx";
import { Eye, RefreshCw, Search, Trash2 } from "lucide-react";

// Top Admin inbox for landing contact-form messages (demo / information /
// complaint etc.). Saved only; no email is sent. Owner-approved 24 Dec 2026.

const TYPE_OPTIONS = [
  ["all", "All types"],
  ["demo", "Book a demo"],
  ["information", "Information"],
  ["complaint", "Complaint"],
  ["pricing", "Pricing / multi-branch"],
  ["other", "Other"],
];

const STATUS_OPTIONS = [
  ["all", "All statuses"],
  ["new", "New"],
  ["read", "Read"],
  ["replied", "Replied"],
  ["closed", "Closed"],
];

const STATUS_LABELS = { new: "New", read: "Read", replied: "Replied", closed: "Closed" };

function formatDate(val) {
  if (!val) return "—";
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  return (
    d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) +
    ", " +
    d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
  );
}

export function TopContactMessagesPage() {
  const [messages, setMessages] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [totalPages, setTotalPages] = useState(1);
  const [statusCounts, setStatusCounts] = useState({ new: 0, read: 0, replied: 0, closed: 0 });
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (search.trim()) params.set("search", search.trim());
      if (typeFilter !== "all") params.set("type", typeFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      const data = await api.topContactMessages(`?${params.toString()}`);
      setMessages(data.messages || []);
      setTotal(data.total || 0);
      setTotalPages(data.totalPages || 1);
      setStatusCounts(data.statusCounts || { new: 0, read: 0, replied: 0, closed: 0 });
    } catch (err) {
      setError(err?.message || "Could not load contact messages.");
    } finally {
      setLoading(false);
    }
  }, [page, limit, search, typeFilter, statusFilter]);

  useEffect(() => {
    const timer = setTimeout(load, search ? 350 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const openMessage = async (row) => {
    setError("");
    try {
      const data = await api.topContactMessage(row.id);
      setSelected(data.message);
      if (data.message.status === "new") {
        const updated = await api.topUpdateContactMessageStatus(row.id, "read");
        setSelected(updated.message);
        load();
      }
    } catch (err) {
      setError(err?.message || "Could not open message.");
    }
  };

  const changeStatus = async (status) => {
    if (!selected) return;
    setError("");
    try {
      const data = await api.topUpdateContactMessageStatus(selected.id, status);
      setSelected(data.message);
      setNotice(`Message marked ${STATUS_LABELS[status]}.`);
      load();
    } catch (err) {
      setError(err?.message || "Could not update status.");
    }
  };

  const deleteMessage = async (row) => {
    if (!window.confirm(`Delete message from ${row.name} (${row.mobile})?`)) return;
    setError("");
    try {
      await api.topDeleteContactMessage(row.id);
      if (selected?.id === row.id) setSelected(null);
      setNotice("Message deleted.");
      load();
    } catch (err) {
      setError(err?.message || "Could not delete message.");
    }
  };

  return (
    <div className="contact-messages-page">
      <div className="contact-status-counts" aria-label="Message counts by status">
        {Object.entries(STATUS_LABELS).map(([key, label]) => (
          <span key={key} className="contact-status-count">
            {label}: <strong>{statusCounts[key] || 0}</strong>
          </span>
        ))}
      </div>

      <div className="contact-messages-toolbar">
        <input
          className="contact-search"
          type="search"
          placeholder="Search name, mobile, business, city, message…"
          value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }}
          aria-label="Search contact messages"
        />
        <select
          value={typeFilter}
          onChange={(event) => { setTypeFilter(event.target.value); setPage(1); }}
          aria-label="Filter by type"
        >
          {TYPE_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}
          aria-label="Filter by status"
        >
          {STATUS_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <button type="button" className="btn btn-secondary" onClick={load} disabled={loading}>
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </button>
      </div>

      {error && <p className="contact-form-note is-error" role="alert">{error}</p>}
      {notice && !error && <p className="contact-form-note is-success" role="status">{notice}</p>}

      <div className="contact-messages-table-wrap">
        <table className="contact-messages-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Name</th>
              <th>Mobile / WhatsApp</th>
              <th>Business / City</th>
              <th>Type</th>
              <th>Message</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {messages.map((row) => (
              <tr key={row.id}>
                <td>{formatDate(row.createdAt)}</td>
                <td>{row.name}</td>
                <td>{row.mobile}</td>
                <td>{[row.businessName, row.city].filter(Boolean).join(" · ") || "—"}</td>
                <td>{row.typeLabel}</td>
                <td><div className="contact-message-preview">{row.message}</div></td>
                <td>
                  <span className={`contact-status-badge is-${row.status}`}>
                    {STATUS_LABELS[row.status] || row.status}
                  </span>
                </td>
                <td>
                  <div className="contact-row-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => openMessage(row)}>
                      <Eye size={15} aria-hidden="true" /> View
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => deleteMessage(row)}>
                      <Trash2 size={15} aria-hidden="true" /> Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {!loading && messages.length === 0 && (
              <tr>
                <td colSpan={8}>
                  <Search size={15} aria-hidden="true" /> No contact messages found.
                </td>
              </tr>
            )}
            {loading && (
              <tr><td colSpan={8}>Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <PaginationBar
        page={page}
        pageSize={limit}
        total={total}
        totalPages={totalPages}
        onPageChange={setPage}
        onPageSizeChange={(size) => { setLimit(size); setPage(1); }}
        pageSizeOptions={[10, 25, 50]}
      />

      {selected && (
        <section className="contact-detail" aria-label="Message detail">
          <h3>{selected.typeLabel} — {selected.name}</h3>
          <dl className="contact-detail-grid">
            <div><dt>Mobile / WhatsApp</dt><dd>{selected.mobile}</dd></div>
            <div><dt>Received</dt><dd>{formatDate(selected.createdAt)}</dd></div>
            <div><dt>Business</dt><dd>{selected.businessName || "—"}</dd></div>
            <div><dt>City</dt><dd>{selected.city || "—"}</dd></div>
            <div>
              <dt>Status</dt>
              <dd>
                <span className={`contact-status-badge is-${selected.status}`}>
                  {STATUS_LABELS[selected.status] || selected.status}
                </span>
              </dd>
            </div>
            <div>
              <dt>Handled by</dt>
              <dd>{selected.handledByName ? `${selected.handledByName} · ${formatDate(selected.handledAt)}` : "—"}</dd>
            </div>
          </dl>
          <p className="contact-detail-message">{selected.message}</p>
          <div className="contact-detail-actions">
            <label>
              Status{" "}
              <select
                value={selected.status}
                onChange={(event) => changeStatus(event.target.value)}
                aria-label="Change message status"
              >
                {Object.entries(STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-secondary" onClick={() => deleteMessage(selected)}>
              <Trash2 size={15} aria-hidden="true" /> Delete
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setSelected(null)}>
              Close
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
