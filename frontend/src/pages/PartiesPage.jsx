import { useEffect, useState, useMemo, useRef } from "react";
import { isSingleBranchStaff } from "../utils/roles.js";
import { api } from "../api.js";
import { PaginationBar } from "../components/PaginationBar.jsx";
import { SortableTh, useTableSort } from "../components/SortableTh.jsx";
import { SectionCard } from "../components/SectionCard.jsx";
import { exportToCSV } from "../utils/export.js";
import { openWhatsAppReminder } from "../utils/whatsapp.js";
import { useLanguage } from "../context/LanguageContext.jsx";
import { TableActionButton } from "../components/TableActionColumn.jsx";
import { PartyPaymentModal } from "../components/PartyPaymentModal.jsx";
import { PartyLedgerModal } from "../components/PartyLedgerModal.jsx";
import { BookOpen, Download, Eye, Info, Lock, MessageCircle, Pencil, Search, Trash2, TriangleAlert, Upload, User, Users, X } from "lucide-react";

export function PartiesPage({ context, activeSubPage, onNavigateSubPage }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const { t, isRtl, language } = useLanguage();
  const firstFieldRef = useRef(null);
  const formRef = useRef(null);
  const [form, setForm] = useState({
    branchId: context.session?.branch_id || context.session?.branchId || "",
    partyType: "customer",
    name: "",
    phone: "",
    cnic: "",
    address: "",
    notes: "",
    openingBalance: "",
    openingBalanceType: "receivable",
    openingBalanceDate: new Date().toISOString().slice(0, 10)
  });
  const [list, setList] = useState(context.parties || []);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedParty, setSelectedParty] = useState(null); // Modal details view
  const [editingParty, setEditingParty] = useState(null); // Modal edit view
  const [editForm, setEditForm] = useState({});
  const [paymentModalState, setPaymentModalState] = useState({
    isOpen: false,
    partyId: null,
    direction: "in"
  });
  const [ledgerParty, setLedgerParty] = useState(null);
  const [ledgerRefreshTrigger, setLedgerRefreshTrigger] = useState(0);

  const canCreate = context.can ? context.can("parties", "create") : true;
  const canEdit = context.can ? context.can("parties", "edit") : true;
  const canDelete = context.can ? context.can("parties", "delete") : true;
  const canView = context.can ? context.can("parties", "view") : true;
  const canRecordPayment = context?.can
    ? (context.can("invoices", "payment") ||
       context.can("parties", "create") ||
       context.can("sales", "create") ||
       context.can("purchases", "create") ||
       context.can("cash_register", "create"))
    : true;
  const canDeletePayment = context?.can
    ? (context.can("parties", "delete") ||
       context.can("sales", "delete") ||
       context.can("purchases", "delete") ||
       context.can("cash_register", "delete"))
    : true;

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // Search & Pagination State
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    const nextParties = context.parties || [];
    setList(nextParties);
    setSelectedParty((prev) => (prev ? nextParties.find((p) => p.id === prev.id) || prev : null));
    setLedgerParty((prev) => (prev ? nextParties.find((p) => p.id === prev.id) || prev : null));
  }, [context.parties]);

  function resetForm() {
    setForm({
      branchId: context.session?.branch_id || context.session?.branchId || "",
      partyType: "customer",
      name: "",
      contactPerson: "",
      phone: "",
      cnic: "",
      address: "",
      notes: "",
      openingBalance: "",
      openingBalanceType: "receivable",
      openingBalanceDate: new Date().toISOString().slice(0, 10)
    });
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!canCreate) {
      setError("You do not have permission to create parties");
      return;
    }
    setError("");
    setSuccess("");
    setIsSubmitting(true);
    try {
      await api.createParty({
        ...form,
        branchId: form.branchId ? Number(form.branchId) : null,
        contactPerson: form.contactPerson ? form.contactPerson.trim() : null,
        openingBalance: Number(form.openingBalance || 0),
        openingBalanceType: form.openingBalanceType || (form.partyType === "vendor" ? "payable" : "receivable"),
        openingBalanceDate: form.openingBalanceDate || null
      });
      setSuccess(`Party "${form.name}" registered successfully.`);
      resetForm();
      context.refreshAll();
      setTimeout(() => {
        if (firstFieldRef.current?.focus) {
          firstFieldRef.current.focus();
        } else if (formRef.current) {
          const firstInput = formRef.current.querySelector(
            "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])"
          );
          firstInput?.focus();
        }
      }, 50);
      setTimeout(() => setSuccess(""), 4000);
    } catch (submitError) {
      setError(submitError.message || "Failed to create party");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleEditSubmit(e) {
    e.preventDefault();
    if (!canEdit) {
      setError("Permission denied: You do not have permission to edit parties.");
      return;
    }
    if (!editingParty) return;
    setError("");
    setSuccess("");
    setIsSubmitting(true);
    try {
      await api.updateParty(editingParty.id, {
        name: editForm.name,
        partyType: editForm.partyType,
        branchId: editForm.branchId ? Number(editForm.branchId) : null,
        contactPerson: editForm.contactPerson ? editForm.contactPerson.trim() : null,
        phone: editForm.phone,
        cnic: editForm.cnic,
        address: editForm.address,
        notes: editForm.notes,
        openingBalance: Number(editForm.openingBalance || 0),
        openingBalanceType: editForm.openingBalanceType,
        openingBalanceDate: editForm.openingBalanceDate || null
      });
      setSuccess(`Party "${editForm.name}" updated successfully.`);
      setEditingParty(null);
      context.refreshAll();
      setTimeout(() => setSuccess(""), 4000);
    } catch (err) {
      setError(err.message || "Failed to update party");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!canDelete) {
      setDeleteError("Permission denied: You do not have permission to delete parties.");
      return;
    }
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError("");
    try {
      await api.deleteParty(deleteTarget.id);
      setSuccess(`Party "${deleteTarget.name}" deleted successfully.`);
      setDeleteTarget(null);
      context.refreshAll();
      setTimeout(() => setSuccess(""), 4000);
    } catch (err) {
      setDeleteError(err.message || "Failed to delete party");
    } finally {
      setIsDeleting(false);
    }
  }

  // Filtered & Paginated list
  const filteredParties = useMemo(() => {
    return list.filter((p) => {
      if (typeFilter !== "all" && p.party_type !== typeFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.contact_person && p.contact_person.toLowerCase().includes(q)) ||
        (p.contactPerson && p.contactPerson.toLowerCase().includes(q)) ||
        (p.phone && p.phone.toLowerCase().includes(q)) ||
        (p.cnic && p.cnic.toLowerCase().includes(q)) ||
        (p.address && p.address.toLowerCase().includes(q)) ||
        (p.notes && p.notes.toLowerCase().includes(q))
      );
    });
  }, [list, searchQuery, typeFilter]);

  const partySortAccessors = useMemo(() => ({
    name: (row) => row.name || "",
    contact_person: (row) => row.contact_person || row.contactPerson || "",
    party_type: (row) => row.party_type || "",
    phone: (row) => row.phone || "",
    cnic: (row) => row.cnic || "",
    branch_name: (row) => {
      if (!row.branch_id) return "Common / All Branches";
      const branch = (context.branches || []).find((item) => String(item.id) === String(row.branch_id));
      return branch ? branch.name : `Branch #${row.branch_id}`;
    },
    opening_balance: (row) => Number(row.opening_balance || 0),
    address: (row) => row.address || ""
  }), [context.branches]);
  const { sortedRows: sortedParties, sort: partySort, toggleSort: togglePartySort } =
    useTableSort(filteredParties, partySortAccessors, () => setPage(1));

  const totalPages = Math.max(1, Math.ceil(sortedParties.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const paginatedParties = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return sortedParties.slice(start, start + pageSize);
  }, [sortedParties, currentPage, pageSize]);

  // Statistics
  const stats = useMemo(() => {
    const total = list.length;
    const customers = list.filter((p) => p.party_type === "customer").length;
    const vendors = list.filter((p) => p.party_type === "vendor").length;
    const both = list.filter((p) => p.party_type === "both").length;
    return { total, customers, vendors, both };
  }, [list]);

  function getBranchName(branchId) {
    if (!branchId) return "Common / All Branches";
    const b = (context.branches || []).find((row) => String(row.id) === String(branchId));
    return b ? b.name : `Branch #${branchId}`;
  }

  return (
    <div className="page-stack" style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      {/* TOP SECTION: PARTY CREATION */}
      {(!activeSubPage || activeSubPage === "new") && (
        <SectionCard
          title={t("parties.card_title", "Party Master & Registration")}
          subtitle={t("parties.card_subtitle", "Create vendors, customers, and hybrid trading contacts.")}
        >
        <form ref={formRef} onSubmit={handleSubmit}>
          {error && (
            <div
              className="alert error"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1rem"
              }}
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError("")}
                style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: "1.1rem" }}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
              </button>
            </div>
          )}
          {success && (
            <div
              className="alert success"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1rem"
              }}
            >
              <span>{success}</span>
              <button
                type="button"
                onClick={() => setSuccess("")}
                style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: "1.1rem" }}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
              </button>
            </div>
          )}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "1rem",
              marginBottom: "1rem"
            }}
          >
            {!isStaff && (
            <label>
              <span>{t("parties.branch_access", "Branch Access")}</span>
              <select
                ref={firstFieldRef}
                value={form.branchId}
                onChange={(event) => setForm({ ...form, branchId: event.target.value })}
              >
                <option value="">{t("parties.common_all_branches", "Common / All Branches")}</option>
                {(context.branches || []).map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
            )}

            <label>
              <span>{t("parties.party_type", "Party Type")} *</span>
              <select
                ref={isStaff ? firstFieldRef : undefined}
                value={form.partyType}
                onChange={(event) => {
                  const val = event.target.value;
                  setForm({
                    ...form,
                    partyType: val,
                    openingBalanceType: val === "vendor" ? "payable" : "receivable"
                  });
                }}
              >
                <option value="customer">{t("parties.customers", "Customer")}</option>
                <option value="vendor">{t("purchases.vendor_profile", "Vendor")}</option>
                <option value="both">{t("parties.both", "Both (Customer & Vendor)")}</option>
              </select>
            </label>

            <label>
              <span>{t("parties.party_name_label", "Party Name")} *</span>
              <input
                placeholder={t("parties.party_name_placeholder", "e.g. Ali Electronics / Ahmed Khan")}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                required
              />
            </label>

            <label>
              <span>{t("parties.contact_person", "Contact Person")}</span>
              <input
                placeholder={t("parties.contact_person_placeholder", "e.g. Muhammad Asif (Manager)")}
                value={form.contactPerson || ""}
                onChange={(event) => setForm({ ...form, contactPerson: event.target.value })}
              />
            </label>

            <label>
              <span>{t("parties.opening_balance", "Opening Balance")} (PKR)</span>
              <input
                type="number"
                min="0"
                step="any"
                placeholder="0.00"
                value={form.openingBalance}
                onChange={(event) => setForm({ ...form, openingBalance: event.target.value })}
                style={{ direction: "ltr", unicodeBidi: "isolate" }}
              />
            </label>

            <label>
              <span>{t("parties.balance_nature", "Balance Nature")}</span>
              <select
                value={form.openingBalanceType}
                onChange={(event) => setForm({ ...form, openingBalanceType: event.target.value })}
              >
                <option value="receivable">{t("parties.receivable", "Receivable (Customer owes us)")}</option>
                <option value="payable">{t("parties.payable", "Payable (We owe Vendor)")}</option>
              </select>
            </label>

            <label>
              <span>{t("parties.opening_as_of_date", "Opening As-Of Date")}</span>
              <input
                type="date"
                value={form.openingBalanceDate}
                onChange={(event) => setForm({ ...form, openingBalanceDate: event.target.value })}
              />
            </label>

            <label>
              <span>{t("parties.phone", "Phone Number")}</span>
              <input
                placeholder="e.g. 03001234567"
                value={form.phone}
                onChange={(event) => setForm({ ...form, phone: event.target.value })}
                style={{ direction: "ltr", unicodeBidi: "isolate" }}
              />
            </label>

            <label>
              <span>{t("parties.cnic", "CNIC / National ID")}</span>
              <input
                placeholder="e.g. 42101-1234567-1"
                value={form.cnic}
                onChange={(event) => setForm({ ...form, cnic: event.target.value })}
                style={{ direction: "ltr", unicodeBidi: "isolate" }}
              />
            </label>

            <label>
              <span>{t("parties.address_label", "Shop / Billing Address")}</span>
              <input
                placeholder={t("parties.address_placeholder", "Shop #, Plaza, Market, City")}
                value={form.address}
                onChange={(event) => setForm({ ...form, address: event.target.value })}
              />
            </label>

            <label style={{ gridColumn: "1 / -1" }}>
              <span>{t("parties.notes_label", "Notes & Terms")}</span>
              <input
                placeholder={t("parties.notes_placeholder", "Credit limit, repayment notes, contact person...")}
                value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })}
              />
            </label>
          </div>

          {!canCreate && (
            <div className="alert info" style={{ marginBottom: "1rem" }}>
              <Info size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> <strong>{language === "ur" ? "کھاتے دار بنانے کی اجازت نہیں ہے:" : "Creation Restricted:"}</strong> {t("parties.creation_restricted", "Your account does not have permission to add new parties.")}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.75rem" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                setError("");
                setSuccess("");
                resetForm();
              }}
            >
              {t("parties.reset_form", "Reset Form")}
            </button>
            <button className="primary-btn" disabled={!canCreate || isSubmitting}>
              {isSubmitting ? t("parties.saving", "Saving...") : `${t("parties.save_party_btn", "Save Party")}`}
            </button>
          </div>
        </form>
      </SectionCard>
      )}

      {/* BOTTOM SECTION: PARTY DETAILS & DIRECTORY */}
      {(!activeSubPage || activeSubPage === "directory") && (
      <SectionCard
        title={t("parties.directory_title", "Party Details & Directory")}
        subtitle={t("parties.directory_subtitle", "Available vendors and customers for transactions.")}
        action={
          <button
            type="button"
            className="ghost-btn btn-sm"
            onClick={() => exportToCSV("Parties_Directory", list, [], { omitBranch: isStaff })}
            title="Export all parties to CSV spreadsheet"
          >
            {t("common.export_csv", "Export CSV")}
          </button>
        }
      >
        {/* KPI Mini-Counters */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
            gap: "0.75rem",
            marginBottom: "1.25rem"
          }}
        >
          <div
            style={{
              padding: "0.75rem 0.75rem",
              background: "var(--surface-sunken)",
              borderRadius: "10px",
              border: "1px solid var(--border)"
            }}
          >
            <div className="muted small" style={{ fontSize: "0.75rem" }}>{t("parties.all_parties", "Total Parties")}</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 600 }}>{stats.total}</div>
          </div>
          <div
            style={{
              padding: "0.75rem 0.75rem",
              background: "var(--surface-sunken)",
              borderRadius: "10px",
              border: "1px solid var(--border)"
            }}
          >
            <div className="muted small" style={{ fontSize: "0.75rem" }}>{t("parties.customers", "Customers")}</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 600, color: "var(--primary)" }}>{stats.customers}</div>
          </div>
          <div
            style={{
              padding: "0.75rem 0.75rem",
              background: "var(--surface-sunken)",
              borderRadius: "10px",
              border: "1px solid var(--border)"
            }}
          >
            <div className="muted small" style={{ fontSize: "0.75rem" }}>{t("purchases.vendor_profile", "Vendors")}</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 600, color: "var(--warning)" }}>{stats.vendors}</div>
          </div>
          <div
            style={{
              padding: "0.75rem 0.75rem",
              background: "var(--surface-sunken)",
              borderRadius: "10px",
              border: "1px solid var(--border)"
            }}
          >
            <div className="muted small" style={{ fontSize: "0.75rem" }}>{t("parties.both", "Both (Dual)")}</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 600, color: "var(--primary)" }}>{stats.both}</div>
          </div>
        </div>

        {/* Search & Filter Toolbar */}
        <div className="table-filter-bar wrap" style={{ marginBottom: "1rem" }}>
          <div className="search-input-wrapper" style={{ flex: "1 1 240px" }}>
            <span className="search-icon"><Search size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder={t("parties.search_placeholder", "Search name, phone, CNIC, address...")}
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => {
                  setSearchQuery("");
                  setPage(1);
                }}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
              </button>
            )}
          </div>

          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              style={{ minWidth: "140px" }}
            >
              <option value="all">{t("parties.all_parties", "All Party Types")}</option>
              <option value="customer">{t("parties.customers", "Customers Only")}</option>
              <option value="vendor">{t("purchases.vendor_profile", "Vendors Only")}</option>
              <option value="both">{t("parties.both", "Both (Dual)")}</option>
            </select>

            {(searchQuery || typeFilter !== "all") && (
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={() => {
                  setSearchQuery("");
                  setTypeFilter("all");
                  setPage(1);
                }}
              >
                {t("common.reset_filters", "Reset Filters")}
              </button>
            )}
          </div>
        </div>

        {/* Detailed Table View */}
        <div className="table-container" style={{ overflowX: "auto" }}>
          {paginatedParties.length === 0 ? (
            <div className="empty-state" style={{ padding: "2rem 1rem", textAlign: "center" }}>
              <div style={{ fontSize: "2rem", marginBottom: "0.5rem" }}><Users size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></div>
              <p style={{ margin: 0, fontWeight: "600" }}>
                {filteredParties.length === 0 && list.length > 0
                  ? t("parties.no_match", "No parties match your filter criteria.")
                  : t("parties.no_parties", "No parties registered yet.")}
              </p>
              <small className="muted">
                {list.length === 0
                  ? t("parties.add_first", "Use the form above to add your first customer or vendor contact.")
                  : t("parties.adjust_filter", "Try adjusting your search query or type filter.")}
              </small>
            </div>
          ) : (
            <div className="table-responsive" style={{ overflowX: "auto", width: "100%" }}>
              <table className="data-table" style={{ width: "100%", minWidth: "870px", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <SortableTh label={t("parties.party_name_label", "Party Name")} sortKey="name" sort={partySort} onSort={togglePartySort} style={{ minWidth: "160px", whiteSpace: "nowrap" }} />
                    <SortableTh label={t("parties.contact_person", "Contact Person")} sortKey="contact_person" sort={partySort} onSort={togglePartySort} style={{ minWidth: "130px", whiteSpace: "nowrap" }} />
                    <SortableTh label={t("parties.party_type", "Type")} sortKey="party_type" sort={partySort} onSort={togglePartySort} style={{ minWidth: "95px", whiteSpace: "nowrap" }} />
                    <SortableTh label={t("parties.phone", "Contact Phone")} sortKey="phone" sort={partySort} onSort={togglePartySort} style={{ minWidth: "130px", whiteSpace: "nowrap" }} />
                    <SortableTh label={t("parties.cnic", "CNIC / ID")} sortKey="cnic" sort={partySort} onSort={togglePartySort} style={{ minWidth: "130px", whiteSpace: "nowrap" }} />
                    {!isStaff && <SortableTh label={t("common.branch", "Branch")} sortKey="branch_name" sort={partySort} onSort={togglePartySort} style={{ minWidth: "110px", whiteSpace: "nowrap" }} />}
                    <SortableTh label={t("parties.opening_balance", "Opening Balance")} sortKey="opening_balance" sort={partySort} onSort={togglePartySort} style={{ minWidth: "140px", whiteSpace: "nowrap" }} />
                    <SortableTh label={t("parties.address", "Address")} sortKey="address" sort={partySort} onSort={togglePartySort} style={{ minWidth: "160px" }} />
                    <th style={{ width: "90px", minWidth: "90px", maxWidth: "96px", textAlign: isRtl ? "left" : "right", whiteSpace: "nowrap" }}>{t("common.actions", "Actions")}</th>
                  </tr>
                </thead>
              <tbody>
                {paginatedParties.map((party) => {
                  const typeBadgeClass =
                    party.party_type === "customer"
                      ? "status-info"
                      : party.party_type === "vendor"
                      ? "status-warning"
                      : "status-purple";

                  return (
                    <tr key={party.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{party.name}</div>
                        {party.notes && (
                          <small className="muted" style={{ fontSize: "0.76rem" }}>
                            {party.notes}
                          </small>
                        )}
                      </td>
                      <td>
                        {party.contact_person || party.contactPerson ? (
                          <span style={{ fontWeight: 600 }}>{party.contact_person || party.contactPerson}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`status-pill ${typeBadgeClass}`}
                          style={{ textTransform: "capitalize" }}
                        >
                          {party.party_type}
                        </span>
                      </td>
                      <td>
                        {party.phone ? (
                          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                            <a
                              href={`tel:${party.phone}`}
                              style={{ color: "var(--primary)", textDecoration: "none" }}
                            >
                              {party.phone}
                            </a>
                            <button
                              type="button"
                              className="ghost-btn btn-sm"
                              style={{ padding: "2px 4px", fontSize: "0.75rem", color: "var(--positive)", borderColor: "var(--positive)" }}
                              onClick={() => {
                                const phoneNum = party.phone.replace(/[^0-9]/g, "");
                                if (phoneNum) {
                                  window.open(`https://wa.me/${phoneNum}`, "_blank", "noopener,noreferrer");
                                }
                              }}
                              title="Chat on WhatsApp"
                            >
                              <MessageCircle size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                            </button>
                          </div>
                        ) : (
                          <span className="muted small">No phone</span>
                        )}
                      </td>
                      <td>
                        <span style={{ fontFamily: "var(--font-mono, monospace)", fontSize: "0.85rem" }}>
                          {party.cnic || <span className="muted">—</span>}
                        </span>
                      </td>
                      {!isStaff && (
                      <td>
                        <span className="small">{getBranchName(party.branch_id)}</span>
                      </td>
                      )}
                      <td>
                        {Number(party.opening_balance || 0) > 0 ? (
                          <div>
                            <span
                              style={{
                                fontWeight: 600,
                                color: party.opening_balance_type === "payable" ? "var(--warning)" : "var(--positive)"
                              }}
                            >
                              PKR {Number(party.opening_balance).toLocaleString()}
                            </span>
                            <div style={{ fontSize: "0.74rem", textTransform: "capitalize", color: "var(--text-muted)" }}>
                              {party.opening_balance_type || "receivable"}{" "}
                              {party.opening_balance_date ? `(${String(party.opening_balance_date).slice(0, 10)})` : ""}
                            </div>
                          </div>
                        ) : (
                          <span className="muted small">PKR 0</span>
                        )}
                      </td>
                      <td style={{ maxWidth: "220px" }}>
                        <span
                          className="small muted"
                          style={{
                            display: "block",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis"
                          }}
                          title={party.address || "No address"}
                        >
                          {party.address || "—"}
                        </span>
                      </td>
                      <td style={{ textAlign: isRtl ? "left" : "right", verticalAlign: "middle", width: "90px", minWidth: "90px", maxWidth: "96px" }}>
                        <div
                          className="table-actions-vertical"
                          style={isRtl ? { marginLeft: 0, marginRight: "auto" } : {}}
                        >
                          {/* Edit Button - guarded by canEdit */}
                          {canEdit ? (
                            <TableActionButton
                              variant="edit"
                              icon={<Pencil size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                              label="Edit"
                              onClick={() => {
                                setEditingParty(party);
                                setEditForm({
                                  name: party.name || "",
                                  contactPerson: party.contact_person || party.contactPerson || "",
                                              partyType: party.party_type || "customer",
                                  branchId: party.branch_id || "",
                                  phone: party.phone || "",
                                  cnic: party.cnic || "",
                                  address: party.address || "",
                                  notes: party.notes || "",
                                  openingBalance: party.opening_balance ?? 0,
                                  openingBalanceType: party.opening_balance_type || (party.party_type === "vendor" ? "payable" : "receivable"),
                                  openingBalanceDate: party.opening_balance_date ? String(party.opening_balance_date).slice(0, 10) : new Date().toISOString().slice(0, 10)
                                });
                              }}
                              title="Edit party details & opening balance"
                            />
                          ) : (
                            <TableActionButton
                              variant="edit"
                              icon={<Lock size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                              label="Edit"
                              disabled
                              title="Edit permission required for your role"
                            />
                          )}

                          {/* Details Button */}
                          <TableActionButton
                            variant="details"
                            icon={<Eye size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                            label="Details"
                            onClick={() => setSelectedParty(party)}
                            title="View full party profile & contact details"
                          />

                          {/* Ledger Button */}
                          <TableActionButton
                            variant="details"
                            icon={<BookOpen size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                            label="Ledger"
                            onClick={() => setLedgerParty(party)}
                            title="View account ledger and payment allocation history"
                          />

                          {/* Receive Payment Button (Customer / Both with money due to us) */}
                          {canRecordPayment &&
                            (party.party_type === "customer" || party.party_type === "both") &&
                            Number(party.receivable_due || 0) > 0 && (
                              <TableActionButton
                                variant="details"
                                icon={<Download size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Receive"
                                onClick={() => {
                                  setPaymentModalState({
                                    isOpen: true,
                                    partyId: party.id,
                                    direction: "in"
                                  });
                                }}
                                title="Receive payment from customer against open balance/sales"
                              />
                            )}

                          {/* Make Payment Button (Vendor / Both with money due from us) */}
                          {canRecordPayment &&
                            (party.party_type === "vendor" || party.party_type === "both") &&
                            Number(party.payable_due || 0) > 0 && (
                              <TableActionButton
                                variant="details"
                                icon={<Upload size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Pay"
                                onClick={() => {
                                  setPaymentModalState({
                                    isOpen: true,
                                    partyId: party.id,
                                    direction: "out"
                                  });
                                }}
                                title="Make payment to supplier against open balance/purchases"
                              />
                            )}

                          {/* Delete Button - guarded by canDelete */}
                          {canDelete ? (
                            <TableActionButton
                              variant="delete"
                              icon={<Trash2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                              label="Delete"
                              onClick={() => {
                                setDeleteError("");
                                setDeleteTarget(party);
                              }}
                              title="Delete party profile"
                            />
                          ) : (
                            <TableActionButton
                              variant="delete"
                              icon={<Lock size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                              label="Delete"
                              disabled
                              title="Delete permission required for your role"
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          )}
        </div>

        <PaginationBar
          page={currentPage}
          pageSize={pageSize}
          total={filteredParties.length}
          totalPages={totalPages}
          onPageChange={(p) => setPage(p)}
          onPageSizeChange={(s) => {
            setPageSize(s);
            setPage(1);
          }}
        />
      </SectionCard>
      )}

      {/* PARTY DETAILS MODAL */}
      {selectedParty && (
        <div className="modal-backdrop" onClick={() => setSelectedParty(null)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "540px" }}
          >
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span style={{ fontSize: "1.4rem" }}><User size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                <h3 style={{ margin: 0 }}>Party Details</h3>
              </div>
              <button
                type="button"
                className="close-btn"
                onClick={() => setSelectedParty(null)}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
              </button>
            </div>

            <div className="modal-body" style={{ padding: "1.25rem" }}>
              <div
                style={{
                  padding: "1rem",
                  background: "var(--surface-sunken)",
                  borderRadius: "12px",
                  marginBottom: "1rem"
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div>
                    <h3 style={{ margin: "0 0 0.25rem 0" }}>{selectedParty.name}</h3>
                    <span
                      className={`status-pill ${
                        selectedParty.party_type === "customer"
                          ? "status-info"
                          : selectedParty.party_type === "vendor"
                          ? "status-warning"
                          : "status-purple"
                      }`}
                      style={{ textTransform: "capitalize" }}
                    >
                      {selectedParty.party_type} Party
                    </span>
                  </div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                    <span className="muted small">Party ID</span>
                    <div style={{ fontWeight: 600, fontFamily: "var(--font-mono, monospace)" }}>#{selectedParty.id}</div>
                  </div>
                </div>
              </div>

              {/* Opening Balance Card */}
              <div
                style={{
                  padding: "0.75rem 1rem",
                  background:
                    selectedParty.opening_balance_type === "payable"
                      ? "var(--warning-bg)"
                      : "var(--positive-bg)",
                  border: `1px solid ${
                    selectedParty.opening_balance_type === "payable"
                      ? "var(--warning-border)"
                      : "var(--positive-border)"
                  }`,
                  borderRadius: "10px",
                  marginBottom: "1rem"
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <span className="small muted">Opening Balance</span>
                    <div
                      style={{
                        fontSize: "1.25rem",
                        fontWeight: 600,
                        color:
                          selectedParty.opening_balance_type === "payable" ? "var(--warning)" : "var(--positive)"
                      }}
                    >
                      PKR {Number(selectedParty.opening_balance || 0).toLocaleString()}
                    </div>
                  </div>
                  <span
                    className={`status-pill ${
                      selectedParty.opening_balance_type === "payable"
                        ? "status-warning"
                        : "status-success"
                    }`}
                    style={{ textTransform: "capitalize" }}
                  >
                    {selectedParty.opening_balance_type || "receivable"}
                  </span>
                </div>
                {selectedParty.opening_balance_date && (
                  <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "4px" }}>
                    As of: {String(selectedParty.opening_balance_date).slice(0, 10)}
                  </div>
                )}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                <div>
                  <span className="muted small" style={{ display: "block" }}>Contact Person</span>
                  <div style={{ fontWeight: "600", marginTop: "0.25rem" }}>
                    {selectedParty.contact_person || selectedParty.contactPerson || "Not recorded"}
                  </div>
                </div>

                <div>
                  <span className="muted small" style={{ display: "block" }}>Phone Number</span>
                  <div style={{ fontWeight: "600", marginTop: "0.25rem" }}>
                    {selectedParty.phone || "Not recorded"}
                  </div>
                </div>

                <div>
                  <span className="muted small" style={{ display: "block" }}>CNIC / National ID</span>
                  <div style={{ fontWeight: "600", fontFamily: "var(--font-mono, monospace)", marginTop: "0.25rem" }}>
                    {selectedParty.cnic || "Not recorded"}
                  </div>
                </div>

                {!isStaff && (
                <div>
                  <span className="muted small" style={{ display: "block" }}>Assigned Branch</span>
                  <div style={{ fontWeight: "600", marginTop: "0.25rem" }}>
                    {getBranchName(selectedParty.branch_id)}
                  </div>
                </div>
                )}

                <div>
                  <span className="muted small" style={{ display: "block" }}>Registered Date</span>
                  <div style={{ fontWeight: "600", marginTop: "0.25rem" }}>
                    {selectedParty.created_at ? new Date(selectedParty.created_at).toLocaleDateString() : "Active"}
                  </div>
                </div>

                <div style={{ gridColumn: "1 / -1" }}>
                  <span className="muted small" style={{ display: "block" }}>Address</span>
                  <div style={{ fontWeight: "500", marginTop: "0.25rem" }}>
                    {selectedParty.address || "No address recorded."}
                  </div>
                </div>

                {selectedParty.notes && (
                  <div style={{ gridColumn: "1 / -1" }}>
                    <span className="muted small" style={{ display: "block" }}>Notes & Terms</span>
                    <div
                      style={{
                        padding: "0.5rem 0.75rem",
                        background: "var(--surface)",
                        border: "1px solid var(--border)",
                        borderRadius: "8px",
                        marginTop: "0.25rem",
                        fontSize: "0.9rem"
                      }}
                    >
                      {selectedParty.notes}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="modal-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                {selectedParty.phone && (
                  <button
                    type="button"
                    className="secondary-btn btn-sm"
                    style={{ color: "var(--positive)", borderColor: "var(--positive)" }}
                    onClick={() => {
                      const phoneNum = selectedParty.phone.replace(/[^0-9]/g, "");
                      if (phoneNum) {
                        window.open(`https://wa.me/${phoneNum}`, "_blank", "noopener,noreferrer");
                      }
                    }}
                  >
                    WhatsApp
                  </button>
                )}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="secondary-btn btn-sm"
                  onClick={() => {
                    const party = selectedParty;
                    setSelectedParty(null);
                    setLedgerParty(party);
                  }}
                  title="View full account ledger and payment allocation history"
                >
                  View Ledger
                </button>

                {canRecordPayment &&
                  (selectedParty.party_type === "customer" || selectedParty.party_type === "both") &&
                  Number(selectedParty.receivable_due || 0) > 0 && (
                    <button
                      type="button"
                      className="primary-btn btn-sm"
                      style={{ background: "var(--positive)", borderColor: "var(--positive)" }}
                      onClick={() => {
                        const pId = selectedParty.id;
                        setSelectedParty(null);
                        setPaymentModalState({
                          isOpen: true,
                          partyId: pId,
                          direction: "in"
                        });
                      }}
                      title="Receive payment from customer"
                    >
                      Receive Payment
                    </button>
                  )}

                {canRecordPayment &&
                  (selectedParty.party_type === "vendor" || selectedParty.party_type === "both") &&
                  Number(selectedParty.payable_due || 0) > 0 && (
                    <button
                      type="button"
                      className="primary-btn btn-sm"
                      style={{ background: "var(--primary)", borderColor: "var(--primary)" }}
                      onClick={() => {
                        const pId = selectedParty.id;
                        setSelectedParty(null);
                        setPaymentModalState({
                          isOpen: true,
                          partyId: pId,
                          direction: "out"
                        });
                      }}
                      title="Make payment to supplier"
                    >
                      Make Payment
                    </button>
                  )}

                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    const party = selectedParty;
                    setSelectedParty(null);
                    setEditingParty(party);
                    setEditForm({
                      name: party.name || "",
                      partyType: party.party_type || "customer",
                      branchId: party.branch_id || "",
                      phone: party.phone || "",
                      cnic: party.cnic || "",
                      address: party.address || "",
                      notes: party.notes || "",
                      openingBalance: party.opening_balance ?? 0,
                      openingBalanceType: party.opening_balance_type || (party.party_type === "vendor" ? "payable" : "receivable"),
                      openingBalanceDate: party.opening_balance_date ? String(party.opening_balance_date).slice(0, 10) : new Date().toISOString().slice(0, 10)
                    });
                  }}
                >
                  Edit Party
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => setSelectedParty(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EDIT PARTY MODAL */}
      {editingParty && (
        <div className="modal-backdrop" onClick={() => setEditingParty(null)}>
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "560px" }}
          >
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span style={{ fontSize: "1.4rem" }}><Pencil size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                <h3 style={{ margin: 0 }}>{t("common.edit", "Edit")} #{editingParty.id}</h3>
              </div>
              <button
                type="button"
                className="close-btn"
                onClick={() => setEditingParty(null)}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
              </button>
            </div>

            <form onSubmit={handleEditSubmit}>
              <div className="modal-body" style={{ padding: "1.25rem" }}>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: "1rem"
                  }}
                >
                  {!isStaff && (
                  <label>
                    <span>{t("parties.branch_access", "Branch Access")}</span>
                    <select
                      value={editForm.branchId || ""}
                      onChange={(e) => setEditForm({ ...editForm, branchId: e.target.value })}
                    >
                      <option value="">{t("parties.common_all_branches", "Common / All Branches")}</option>
                      {(context.branches || []).map((branch) => (
                        <option key={branch.id} value={branch.id}>
                          {branch.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  )}

                  <label>
                    <span>{t("parties.party_type", "Party Type")} *</span>
                    <select
                      value={editForm.partyType || "customer"}
                      onChange={(e) => setEditForm({ ...editForm, partyType: e.target.value })}
                    >
                      <option value="customer">{t("parties.customers", "Customer")}</option>
                      <option value="vendor">{t("purchases.vendor_profile", "Vendor")}</option>
                      <option value="both">{t("parties.both", "Both (Customer & Vendor)")}</option>
                    </select>
                  </label>

                  <label style={{ gridColumn: "1 / -1" }}>
                    <span>{t("parties.party_name_label", "Party Name")} *</span>
                    <input
                      value={editForm.name || ""}
                      onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                      required
                    />
                  </label>

                  <label>
                    <span>{t("parties.contact_person", "Contact Person")}</span>
                    <input
                      placeholder={t("parties.contact_person_placeholder", "e.g. Muhammad Asif (Manager)")}
                      value={editForm.contactPerson || ""}
                      onChange={(e) => setEditForm({ ...editForm, contactPerson: e.target.value })}
                    />
                  </label>

                  <label>
                    <span>{t("parties.opening_balance", "Opening Balance")} (PKR)</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={editForm.openingBalance ?? ""}
                      onChange={(e) => setEditForm({ ...editForm, openingBalance: e.target.value })}
                      style={{ direction: "ltr", unicodeBidi: "isolate" }}
                    />
                  </label>

                  <label>
                    <span>{t("parties.balance_nature", "Balance Nature")}</span>
                    <select
                      value={editForm.openingBalanceType || "receivable"}
                      onChange={(e) => setEditForm({ ...editForm, openingBalanceType: e.target.value })}
                    >
                      <option value="receivable">{t("parties.receivable", "Receivable (Customer owes us)")}</option>
                      <option value="payable">{t("parties.payable", "Payable (We owe Vendor)")}</option>
                    </select>
                  </label>

                  <label>
                    <span>{t("parties.opening_as_of_date", "Opening As-Of Date")}</span>
                    <input
                      type="date"
                      value={editForm.openingBalanceDate || ""}
                      onChange={(e) => setEditForm({ ...editForm, openingBalanceDate: e.target.value })}
                    />
                  </label>

                  <label>
                    <span>{t("parties.phone", "Phone Number")}</span>
                    <input
                      value={editForm.phone || ""}
                      onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                      style={{ direction: "ltr", unicodeBidi: "isolate" }}
                    />
                  </label>

                  <label>
                    <span>{t("parties.cnic", "CNIC / National ID")}</span>
                    <input
                      value={editForm.cnic || ""}
                      onChange={(e) => setEditForm({ ...editForm, cnic: e.target.value })}
                      style={{ direction: "ltr", unicodeBidi: "isolate" }}
                    />
                  </label>

                  <label>
                    <span>{t("parties.address_label", "Shop / Billing Address")}</span>
                    <input
                      value={editForm.address || ""}
                      onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
                    />
                  </label>

                  <label style={{ gridColumn: "1 / -1" }}>
                    <span>{t("parties.notes_label", "Notes & Terms")}</span>
                    <input
                      value={editForm.notes || ""}
                      onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                    />
                  </label>
                </div>
              </div>

              <div className="modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => setEditingParty(null)}
                >
                  {t("common.cancel", "Cancel")}
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={isSubmitting || !canEdit}
                  title={!canEdit ? "Permission denied: Cannot edit party" : ""}
                >
                  {isSubmitting ? t("parties.saving", "Saving...") : `${t("common.save_changes", "Save Changes")}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE PARTY CONFIRMATION MODAL */}
      {deleteTarget && (
        <div className="modal-backdrop" onClick={() => !isDeleting && setDeleteTarget(null)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "440px" }}>
            <div className="modal-header">
              <h3 style={{ color: "var(--danger)", margin: 0 }}><TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Delete Party</h3>
              <button
                type="button"
                className="close-btn"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
              </button>
            </div>
            <div className="modal-body" style={{ padding: "1.25rem" }}>
              {deleteError && <div className="alert error" style={{ marginBottom: "1rem" }}>{deleteError}</div>}
              <p style={{ margin: "0 0 0.5rem 0" }}>
                Are you sure you want to delete party <strong>"{deleteTarget.name}"</strong>?
              </p>
              <p className="muted small" style={{ margin: 0 }}>
                This party profile will be removed from future transactions. Past invoices and sales linked to this party remain securely archived in audit logs.
              </p>
            </div>
            <div className="modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem", padding: "1rem 1.25rem" }}>
              <button
                type="button"
                className="secondary-btn"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary-btn"
                style={{ background: "var(--danger)", borderColor: "var(--danger)" }}
                disabled={isDeleting || !canDelete}
                title={!canDelete ? "Permission denied: Cannot delete party" : ""}
                onClick={handleConfirmDelete}
              >
                {isDeleting ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PARTY LEDGER MODAL */}
      {ledgerParty && (
        <PartyLedgerModal
          hideBranch={isStaff}
          isOpen={Boolean(ledgerParty)}
          party={ledgerParty}
          onClose={() => setLedgerParty(null)}
          canCreatePayment={canRecordPayment}
          canDeletePayment={canDeletePayment}
          refreshTrigger={ledgerRefreshTrigger}
          onPaymentDeleted={() => {
            context.refreshAll();
          }}
          onOpenPaymentModal={(partyId, direction) => {
            setPaymentModalState({
              isOpen: true,
              partyId,
              direction
            });
          }}
        />
      )}

      {/* PARTY PAYMENT MODAL */}
      {paymentModalState.isOpen && (
        <PartyPaymentModal
          hideBranchSelection={isStaff}
          isOpen={paymentModalState.isOpen}
          onClose={() => setPaymentModalState({ isOpen: false, partyId: null, direction: "in" })}
          parties={list}
          branches={context.branches || []}
          defaultBranchId={context.session?.branch_id || context.session?.branchId}
          currentUserName={context.session?.full_name || ""}
          preselectedPartyId={paymentModalState.partyId}
          initialDirection={paymentModalState.direction}
          onPaymentSuccess={() => {
            setPaymentModalState({ isOpen: false, partyId: null, direction: "in" });
            context.refreshAll();
            setLedgerRefreshTrigger((prev) => prev + 1);
          }}
        />
      )}
    </div>
  );
}
