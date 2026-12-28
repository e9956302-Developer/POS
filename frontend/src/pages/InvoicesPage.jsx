import { useEffect, useState, useMemo, useRef } from "react";
import { isSingleBranchStaff } from "../utils/roles.js";
import { api } from "../api.js";
import { PaginationBar } from "../components/PaginationBar.jsx";
import { SectionCard } from "../components/SectionCard.jsx";
import { ReturnOrderModal } from "../components/ReturnOrderModal.jsx";
import { LineItemScanner } from "../components/LineItemScanner.jsx";
import { SearchableSelect } from "../components/SearchableSelect.jsx";
import { exportToCSV } from "../utils/export.js";
import { openWhatsAppReminder } from "../utils/whatsapp.js";
import { smoothScrollTo } from "../utils/scroll.js";
import { AdaptiveTable } from "../components/AdaptiveTable.jsx";
import { useTableSort } from "../components/SortableTh.jsx";
import { ReceiptModal } from "../components/ReceiptModal.jsx";
import { PartyPaymentModal } from "../components/PartyPaymentModal.jsx";
import { PaymentDetailModal } from "../components/PaymentDetailModal.jsx";
import { TableActionButton } from "../components/TableActionColumn.jsx";
import { useLanguage } from "../context/LanguageContext.jsx";
import { Banknote, Eye, MessageCircle, Pencil, Receipt, TriangleAlert, Undo2, X } from "lucide-react";

function printInvoice() {
  window.print();
}

function formatCnic(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 13);
  if (digits.length <= 5) return digits;
  if (digits.length <= 12) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12, 13)}`;
}
const CNIC_REGEX = /^(\d{5}-\d{7}-\d{1}|\d{13})$/;

export function InvoicesPage({ context }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const { t, isRtl, formatCurrency } = useLanguage();
  const [type, setType] = useState("sale");
  const [id, setId] = useState("");
  const [invoice, setInvoice] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  // Invoice directory list state
  const [filteredInvoicesList, setFilteredInvoicesList] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const invoiceSortAccessors = useMemo(() => ({
    invoice_number: (row) => row.invoice_number || `#${row.id}`,
    party: (row) => row.customer_name || row.vendor_name || row.purchaser_name || row.party_name || "Walk-in / N/A",
    total_amount: (row) => Number(row.total_amount || 0),
    payment_status: (row) => row.payment_status || "",
    balance_amount: (row) => Number(row.balance_amount || 0),
    date: (row) => row.sale_date || row.purchase_date || "",
    branch_name: (row) => row.branch_name || `Branch #${row.branch_id}`,
    paid_amount: (row) => Number(row.paid_amount || 0)
  }), []);
  const { sortedRows: sortedInvoices, sort: invoiceSort, toggleSort: toggleInvoiceSort } =
    useTableSort(filteredInvoicesList, invoiceSortAccessors, () => setPage(1));
  const invoiceTotalPages = Math.max(1, Math.ceil(sortedInvoices.length / limit));
  const invoiceCurrentPage = Math.min(page, invoiceTotalPages);
  const paginatedInvoices = sortedInvoices.slice(
    (invoiceCurrentPage - 1) * limit,
    invoiceCurrentPage * limit
  );
  const isFirstSearchMount = useRef(true);

  // Return modal state
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [orderForReturn, setOrderForReturn] = useState(null);

  // Receipt Modal State
  const [receiptModal, setReceiptModal] = useState({
    isOpen: false,
    data: null,
    type: "sale",
    defaultMode: "thermal"
  });
  const [partyPaymentState, setPartyPaymentState] = useState({
    isOpen: false,
    partyId: null,
    direction: "in",
    initialTransaction: null
  });
  const [detailPaymentId, setDetailPaymentId] = useState(null);

  async function handleOpenInvoiceReceipt(ord, targetType = type, mode = "thermal") {
    try {
      const full = targetType === "sale" ? await api.getSale(ord.id) : await api.getPurchase(ord.id);
      setReceiptModal({
        isOpen: true,
        data: full,
        type: targetType,
        defaultMode: mode
      });
    } catch {
      setReceiptModal({
        isOpen: true,
        data: ord,
        type: targetType,
        defaultMode: mode
      });
    }
  }

  const shopName = context?.companyName || context?.session?.business_name || context?.session?.businessName || "DigitalMarkaz360";
  const companyLogo = context?.companyLogo || context?.session?.business_logo || context?.session?.logo_url || context?.session?.businessLogo || (typeof window !== "undefined" && window.__POS_COMPANY_LOGO__) || null;

  // Deletion Confirmation Modal State
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletionReason, setDeletionReason] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  // Edit Order Modal State
  const [showEditModal, setShowEditModal] = useState(false);
  const [editForm, setEditForm] = useState(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState("");
  const [hasAttemptedEditSubmit, setHasAttemptedEditSubmit] = useState(false);

  // Edit Form Computed Values
  const editSubtotal = useMemo(() => {
    if (!editForm?.items) return 0;
    return editForm.items.reduce((sum, item) => {
      const isProduct = item.itemType === "product" || Boolean(item.productId);
      const qty = isProduct ? Number(item.quantity || 1) : 1;
      const rate = Number(type === "sale" ? item.unitPrice : item.unitCost) || 0;
      return sum + (qty * rate);
    }, 0);
  }, [editForm?.items, type]);

  const editDiscountVal = Number(editForm?.discountAmount || 0);
  const editTaxVal = Number(editForm?.taxAmount || 0);
  const editNetAmount = editSubtotal - (type === "purchase" ? editDiscountVal : 0) + editTaxVal;
  const editPaidVal = Number(editForm?.paidAmount || 0);
  const editBalanceAmount = editNetAmount - editPaidVal;
  const todayStr = new Date().toISOString().slice(0, 10);

  useEffect(() => {
    if (type === "purchase" && editForm && editBalanceAmount <= 0 && editForm.dueDate) {
      setEditForm((prev) => (prev ? { ...prev, dueDate: "" } : prev));
    }
  }, [type, editBalanceAmount, editForm?.dueDate]);

  const editDiscountError = type === "purchase"
    ? (editDiscountVal < 0
      ? "Discount cannot be negative"
      : (editDiscountVal > editSubtotal ? "Discount cannot be more than Subtotal" : ""))
    : "";

  const editPaidError = type === "purchase"
    ? (editPaidVal < 0
      ? "Paid Amount cannot be negative"
      : (editPaidVal > editNetAmount ? "Paid Amount cannot be more than Net Amount" : ""))
    : "";

  const editDueDateError = type === "purchase" && editBalanceAmount > 0
    ? (!editForm?.dueDate
      ? (hasAttemptedEditSubmit ? "Due Date is required when a balance is due" : "")
      : (editForm.dueDate < todayStr ? "Due Date cannot be in the past" : ""))
    : "";

  const editPurchaserNameError = type === "purchase" && editForm && !editForm.vendorId
    ? (!editForm.purchaserName?.trim() && hasAttemptedEditSubmit ? "Purchaser Name is required" : "")
    : "";

  const editPurchaserCnicError = type === "purchase" && editForm && !editForm.vendorId
    ? (!editForm.purchaserCnic?.trim()
      ? (hasAttemptedEditSubmit ? "Purchaser CNIC is required" : "")
      : (!CNIC_REGEX.test(editForm.purchaserCnic.trim()) ? "Invalid CNIC format. Expected format: 12345-1234567-1 or 13 digits" : ""))
    : "";

  const canPostPayment = context?.can
    ? (context.can("invoices", "payment") ||
       context.can("parties", "create") ||
       context.can("cash_register", "create"))
    : true;
  const canEdit = context?.can ? context.can(type === "sale" ? "sales" : "purchases", "edit") : true;
  const canDelete = context?.can ? context.can(type === "sale" ? "sales" : "purchases", "delete") : true;

  const customerOptions = useMemo(
    () => (context?.parties || []).filter((party) => party.party_type === "customer" || party.party_type === "both"),
    [context?.parties]
  );
  const vendorOptions = useMemo(
    () => (context?.parties || []).filter((party) => party.party_type === "vendor" || party.party_type === "both"),
    [context?.parties]
  );

  const [productsList, setProductsList] = useState(context?.products || []);
  const availableProducts = useMemo(() => {
    if (Array.isArray(productsList) && productsList.length > 0) return productsList;
    if (Array.isArray(context?.products) && context?.products.length > 0) return context?.products;
    return [];
  }, [context?.products, productsList]);

  useEffect(() => {
    if (Array.isArray(context?.products) && context?.products.length > 0) {
      setProductsList(context.products);
    }
  }, [context?.products]);

  useEffect(() => {
    let isMounted = true;
    api.products()
      .then((rows) => {
        if (isMounted && Array.isArray(rows)) {
          setProductsList(rows);
          if (context?.setProducts) context.setProducts(rows);
        }
      })
      .catch(() => { });
    return () => { isMounted = false; };
  }, [context?.session?.branch_id]);

  async function fetchInvoiceDirectory(searchOverride = null, pageOverride = null, statusOverride = null) {
    setLoadingList(true);
    try {
      const effectiveSearch = (searchOverride !== null ? searchOverride : search).trim();
      const effectiveStatus = statusOverride !== null ? statusOverride : statusFilter;

      const qParams = new URLSearchParams();
      if (effectiveSearch) qParams.append("search", effectiveSearch);
      const queryStr = qParams.toString() ? `?${qParams.toString()}` : "";

      const res = type === "sale"
        ? await api.sales(queryStr)
        : await api.purchases(queryStr);

      const rawRows = Array.isArray(res) ? res : (res?.data || []);
      const normalizedRows = rawRows.map((row) => {
        if (row.payment_status) return row;
        const total = Number(row.total_amount || 0);
        const paid = Number(row.paid_amount || 0);
        const bal = Math.max(0, Number(row.balance_amount ?? (total - paid)));
        const computedStatus = bal <= 0.01 ? "paid" : paid > 0 ? "partial" : "unpaid";
        return { ...row, payment_status: computedStatus };
      });

      const qLower = effectiveSearch.toLowerCase();
      const searchMatchedRows = qLower
        ? normalizedRows.filter((row) => {
            const fields = [
              row.id != null ? String(row.id) : "",
              row.invoice_number,
              row.customer_name,
              row.vendor_name,
              row.purchaser_name,
              row.party_name,
              row.customer_phone,
              row.vendor_phone,
              row.phone,
              row.customer_cnic,
              row.vendor_cnic,
              row.purchaser_cnic,
              row.branch_name,
              row.payment_method,
              row.notes
            ];
            return fields.some((f) => f && String(f).toLowerCase().includes(qLower));
          })
        : normalizedRows;

      // Full filtered set stays in memory; sorting and pagination are
      // client-side, so page changes never refetch.
      const filtered = effectiveStatus && effectiveStatus !== "all"
        ? searchMatchedRows.filter((row) => row.payment_status === effectiveStatus)
        : searchMatchedRows;
      setFilteredInvoicesList(filtered);
    } catch (e) {
      console.error("Failed to load invoice directory:", e);
      setError(e.message || "Failed to load invoice directory");
    } finally {
      setLoadingList(false);
    }
  }

  useEffect(() => {
    fetchInvoiceDirectory();
  }, [type, statusFilter]);

  useEffect(() => {
    if (isFirstSearchMount.current) {
      isFirstSearchMount.current = false;
      return;
    }
    const timer = setTimeout(() => {
      setPage(1);
      fetchInvoiceDirectory(search, 1, statusFilter);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  async function handleSearchSubmit(e) {
    if (e) e.preventDefault();
    setPage(1);
    fetchInvoiceDirectory(search, 1, statusFilter);
  }

  async function loadInvoiceById(targetId) {
    const cleanTarget = String(targetId || "").trim().replace(/^#/, "");
    if (!cleanTarget) return;
    setError("");
    setMessage("");
    try {
      const encoded = encodeURIComponent(cleanTarget);
      const result = type === "sale" ? await api.getSale(encoded) : await api.getPurchase(encoded);
      setInvoice(result);
      setId(String(result.id));
      smoothScrollTo("invoice-details-view", { offset: 85, delay: 70 });
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  async function loadInvoice(event) {
    if (event) event.preventDefault();
    if (!String(id || "").trim()) return;
    loadInvoiceById(id);
  }

  function openRecordPaymentModal(ord, targetType = type) {
    if (!ord) return;
    const pId = targetType === "sale" ? ord.customer_id : ord.vendor_id;
    setPartyPaymentState({
      isOpen: true,
      partyId: pId || null,
      direction: targetType === "sale" ? "in" : "out",
      initialTransaction: {
        referenceType: targetType,
        referenceId: ord.id,
        transactionNumber: ord.invoice_number || `${targetType === "sale" ? "Sale" : "Purchase"} #${ord.id}`,
        balanceDue: Number(ord.balance_amount || 0)
      }
    });
  }

  function openEditModal(targetOrder = null) {
    const ord = targetOrder || invoice;
    if (!ord) return;
    setEditError("");
    setHasAttemptedEditSubmit(false);

    const initialItems = (ord.items || []).map((it) => {
      if (it.product_id) {
        return {
          itemType: "product",
          productId: it.product_id,
          quantity: it.quantity || 1,
          unitPrice: it.unit_price,
          unitCost: it.unit_cost
        };
      }
      return {
        itemType: "handset",
        imei: it.imei || "",
        modelId: it.model_id,
        unitPrice: it.unit_price,
        unitCost: it.unit_cost,
        quantity: 1
      };
    });

    if (initialItems.length === 0) {
      initialItems.push({
        itemType: "handset",
        imei: "",
        modelId: "",
        unitPrice: "",
        unitCost: "",
        quantity: 1
      });
    }

    if (type === "sale") {
      setEditForm({
        customerId: ord.customer_id ? String(ord.customer_id) : "",
        saleDate: ord.sale_date ? ord.sale_date.slice(0, 10) : new Date().toISOString().slice(0, 10),
        paymentMethod: ord.payment_method || "cash",
        taxAmount: ord.tax_amount || "",
        paidAmount: ord.paid_amount || "",
        dueDate: ord.due_date ? ord.due_date.slice(0, 10) : "",
        notes: ord.notes || "",
        items: initialItems
      });
    } else {
      setEditForm({
        vendorId: ord.vendor_id ? String(ord.vendor_id) : "",
        purchaserName: ord.purchaser_name || "",
        purchaserCnic: ord.purchaser_cnic || "",
        purchaseDate: ord.purchase_date ? ord.purchase_date.slice(0, 10) : new Date().toISOString().slice(0, 10),
        paymentMethod: ord.payment_method || "cash",
        discountAmount: Number(ord.discount_amount || 0),
        taxAmount: Number(ord.tax_amount || 0),
        paidAmount: Number(ord.paid_amount || 0),
        dueDate: ord.due_date ? ord.due_date.slice(0, 10) : "",
        notes: ord.notes || "",
        items: initialItems
      });
    }

    setShowEditModal(true);
  }

  async function handleSaveEdit(e) {
    e.preventDefault();
    if (!canEdit) {
      setEditError("Permission denied: You do not have permission to edit this transaction.");
      return;
    }
    setHasAttemptedEditSubmit(true);
    if (!invoice || !editForm) return;

    if (type === "purchase") {
      if (!editForm.vendorId) {
        if (!editForm.purchaserName || !editForm.purchaserName.trim()) {
          setEditError("Purchaser Name is required when no vendor is selected");
          return;
        }
        if (!editForm.purchaserCnic || !editForm.purchaserCnic.trim()) {
          setEditError("Purchaser CNIC is required when no vendor is selected");
          return;
        }
        if (!CNIC_REGEX.test(editForm.purchaserCnic.trim())) {
          setEditError("Invalid CNIC format. Expected format: 12345-1234567-1 or 13 digits");
          return;
        }
      }
      if (editDiscountVal < 0) {
        setEditError("Discount amount cannot be negative");
        return;
      }
      if (editDiscountVal > editSubtotal) {
        setEditError("Discount cannot be more than Subtotal");
        return;
      }
      if (editTaxVal < 0) {
        setEditError("Tax amount cannot be negative");
        return;
      }
      if (editPaidVal < 0) {
        setEditError("Paid amount cannot be negative");
        return;
      }
      if (editPaidVal > editNetAmount) {
        setEditError("Paid Amount cannot be more than Net Amount");
        return;
      }
      if (editBalanceAmount > 0) {
        if (!editForm.dueDate) {
          setEditError("Due Date is required when a balance is due");
          return;
        }
        if (editForm.dueDate < todayStr) {
          setEditError("Due Date cannot be in the past");
          return;
        }
      }
    }

    const validItems = editForm.items
      .filter((item) => {
        if (item.itemType === "product" || item.productId) {
          return item.productId && (type === "sale" ? item.unitPrice : item.unitCost);
        }
        return item.imei && (type === "sale" ? item.unitPrice : (item.modelId && item.unitCost));
      })
      .map((item) => {
        if (item.itemType === "product" || item.productId) {
          return {
            productId: Number(item.productId),
            quantity: Number(item.quantity || 1),
            ...(type === "sale"
              ? { unitPrice: Number(item.unitPrice) }
              : { unitCost: Number(item.unitCost) })
          };
        }
        return {
          imei: item.imei.trim(),
          ...(item.modelId ? { modelId: Number(item.modelId) } : {}),
          ...(type === "sale"
            ? { unitPrice: Number(item.unitPrice) }
            : { unitCost: Number(item.unitCost) })
        };
      });

    if (validItems.length === 0) {
      setEditError("Please ensure at least one handset or accessory item is entered with a valid price/cost.");
      return;
    }

    setIsSavingEdit(true);
    setEditError("");
    setError("");

    try {
      let updated;
      if (type === "sale") {
        const payload = {
          customerId: editForm.customerId ? Number(editForm.customerId) : null,
          saleDate: editForm.saleDate,
          paymentMethod: editForm.paymentMethod,
          taxAmount: Number(editForm.taxAmount || 0),
          paidAmount: Number(editForm.paidAmount || 0),
          dueDate: editForm.dueDate || null,
          notes: editForm.notes,
          items: validItems
        };
        updated = await api.updateSale(invoice.id, payload);
      } else {
        const payload = {
          vendorId: editForm.vendorId ? Number(editForm.vendorId) : null,
          purchaserName: editForm.vendorId ? null : (editForm.purchaserName ? editForm.purchaserName.trim() : null),
          purchaserCnic: editForm.vendorId ? null : (editForm.purchaserCnic ? editForm.purchaserCnic.trim() : null),
          purchaseDate: editForm.purchaseDate,
          paymentMethod: editForm.paymentMethod,
          discountAmount: editDiscountVal,
          taxAmount: editTaxVal,
          paidAmount: editPaidVal,
          dueDate: editBalanceAmount > 0 ? (editForm.dueDate || null) : null,
          notes: editForm.notes,
          items: validItems
        };
        updated = await api.updatePurchase(invoice.id, payload);
      }

      setInvoice(updated);
      setShowEditModal(false);
      setMessage(`Transaction #${invoice.invoice_number} products and details updated successfully.`);
      fetchInvoiceDirectory();
      context?.refreshAll?.();
    } catch (err) {
      setEditError(err.message || "Failed to update transaction");
    } finally {
      setIsSavingEdit(false);
    }
  }

  async function handleConfirmDelete(e) {
    e.preventDefault();
    if (!canDelete) {
      setError("Permission denied: You do not have permission to delete this transaction.");
      return;
    }
    if (!invoice) return;
    if (!deletionReason.trim()) {
      setError("Please provide a reason for deleting this transaction.");
      return;
    }

    setIsDeleting(true);
    setError("");
    setMessage("");
    try {
      if (type === "sale") {
        await api.deleteSale(invoice.id, deletionReason.trim());
      } else {
        await api.deletePurchase(invoice.id, deletionReason.trim());
      }

      setShowDeleteModal(false);
      setDeletionReason("");
      setMessage(`Transaction #${invoice.invoice_number} voided successfully.`);

      // Refresh invoice to show updated deletion status
      const refreshed = type === "sale" ? await api.getSale(invoice.id) : await api.getPurchase(invoice.id);
      setInvoice(refreshed);
      fetchInvoiceDirectory();
    } catch (err) {
      setError(err.message || "Failed to delete transaction");
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div className="page-grid">
      {/* Searchable, Paginated Invoices List */}
      <SectionCard
        title={type === "sale" ? t("invoices.sales_invoices", "Sale Invoices Directory") : t("invoices.purchase_bills", "Purchase Bills Directory")}
        subtitle={t("invoices.subtitle", "Search, filter, and select invoices to inspect, print, or record payments.")}
        action={
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button
              type="button"
              className={type === "sale" ? "primary-btn btn-sm" : "secondary-btn btn-sm"}
              onClick={() => {
                setType("sale");
                setPage(1);
                setInvoice(null);
                setId("");
                setError("");
                setMessage("");
              }}
            >
              {t("invoices.sales_invoices", "Sale Invoices")}
            </button>
            <button
              type="button"
              className={type === "purchase" ? "primary-btn btn-sm" : "secondary-btn btn-sm"}
              onClick={() => {
                setType("purchase");
                setPage(1);
                setInvoice(null);
                setId("");
                setError("");
                setMessage("");
              }}
            >
              {t("invoices.purchase_bills", "Purchase Bills")}
            </button>
          </div>
        }
      >
        <div
          className="toolbar wrap"
          style={{ marginBottom: "1rem", alignItems: "center", gap: "0.75rem" }}
        >
          <form
            onSubmit={handleSearchSubmit}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "0.5rem",
              flex: "1 1 560px",
              minWidth: 0
            }}
          >
            <input
              style={{ flex: "1 1 220px", minWidth: "180px", width: "auto" }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("invoices.search_placeholder", `Search ${type} by invoice #, party name, phone...`)}
            />
            <select
              style={{ flex: "0 0 auto", width: "auto", minWidth: "175px" }}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">{t("invoices.all_payment_statuses", "All Payment Statuses")}</option>
              <option value="paid">{t("invoices.status_paid", "Paid")}</option>
              <option value="partial">{t("invoices.status_partial", "Partial")}</option>
              <option value="unpaid">{t("invoices.status_unpaid", "Unpaid")}</option>
            </select>
            <button className="primary-btn" type="submit">
              {t("invoices.search_btn", "Search")}
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => exportToCSV(`${type}_invoices`, sortedInvoices, [], { omitBranch: isStaff })}
            >
              {t("invoices.export_csv", "Export CSV")}
            </button>
            {(search || statusFilter !== "all") && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                  setPage(1);
                  fetchInvoiceDirectory("", 1, "all");
                }}
              >
                {t("invoices.reset_btn", "Reset")}
              </button>
            )}
          </form>

          {/* Quick manual ID / Invoice # lookup */}
          <form
            onSubmit={loadInvoice}
            style={{
              display: "flex",
              gap: "0.5rem",
              marginLeft: "auto",
              alignItems: "center",
              flex: "0 0 auto"
            }}
          >
            <span className="muted small" style={{ whiteSpace: "nowrap" }}>
              {t("invoices.quick_id", "Quick ID:")}
            </span>
            <input
              style={{ width: "120px", direction: "ltr", unicodeBidi: "isolate" }}
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="ID or Inv #"
            />
            <button className="secondary-btn btn-sm" type="submit">
              {t("invoices.load_btn", "Load")}
            </button>
          </form>
        </div>

        {error ? <div className="alert error">{error}</div> : null}
        {message ? <div className="alert success">{message}</div> : null}

        {loadingList ? (
          <div className="empty-state" style={{ padding: "1.5rem" }}>Loading invoices...</div>
        ) : filteredInvoicesList.length === 0 ? (
          <div className="empty-state" style={{ padding: "1.5rem" }}>
            No {type === "sale" ? "sale invoices" : "purchase bills"} found matching your filters.
          </div>
        ) : (
          <AdaptiveTable
            columns={[
              {
                key: "invoice_number",
                label: "Invoice #",
                sortable: true,
                priority: 1,
                truncate: true,
                tooltip: (row) => row.invoice_number || `#${row.id}`,
                render: (_, row) => (
                  <span>
                    <strong>{row.invoice_number || `#${row.id}`}</strong>
                    {Boolean(row.is_deleted) && (
                      <span className="badge" style={{ marginLeft: "0.5rem", background: "var(--danger-bg)", color: "var(--danger)" }}>
                        Voided
                      </span>
                    )}
                  </span>
                )
              },
              {
                key: "party",
                label: "Party",
                sortable: true,
                priority: 2,
                truncate: true,
                tooltip: (row) => row.customer_name || row.vendor_name || row.purchaser_name || row.party_name || "Walk-in / N/A",
                render: (_, row) => row.customer_name || row.vendor_name || row.purchaser_name || row.party_name || "Walk-in / N/A"
              },
              {
                key: "total_amount",
                label: "Total",
                sortable: true,
                priority: 1,
                align: "right",
                render: (val) => <strong>PKR {Number(val || 0).toLocaleString()}</strong>
              },
              {
                key: "payment_status",
                label: "Status",
                sortable: true,
                priority: 2,
                width: "1%",
                render: (val) => (
                  <span
                    className="badge"
                    style={{
                      background:
                        val === "paid"
                          ? "var(--positive-bg)"
                          : val === "partial"
                            ? "var(--warning-bg)"
                            : "var(--danger-bg)",
                      color:
                        val === "paid"
                          ? "var(--positive)"
                          : val === "partial"
                            ? "var(--warning)"
                            : "var(--danger)"
                    }}
                  >
                    {val === "paid" ? "Paid" : val === "partial" ? "Partially Paid" : "Unpaid"}
                  </span>
                )
              },
              {
                key: "balance_amount",
                label: "Balance",
                sortable: true,
                priority: 2,
                align: "right",
                render: (val) => (
                  <span style={{ color: Number(val) > 0 ? "var(--warning)" : "var(--text-muted)" }}>
                    PKR {Number(val || 0).toLocaleString()}
                  </span>
                )
              },
              {
                key: "date",
                label: "Date",
                sortable: true,
                priority: 3,
                render: (_, row) => (
                  <span className="muted small">
                    {row.sale_date || row.purchase_date ? String(row.sale_date || row.purchase_date).slice(0, 10) : "—"}
                  </span>
                )
              },
              ...(!isStaff ? [{
                key: "branch_name",
                label: "Branch",
                sortable: true,
                priority: 3,
                truncate: true,
                render: (val, row) => val || `Branch #${row.branch_id}`
              }] : []),
              {
                key: "paid_amount",
                label: "Paid",
                sortable: true,
                priority: 4,
                align: "right",
                render: (val) => <span style={{ color: "var(--positive)" }}>PKR {Number(val || 0).toLocaleString()}</span>
              }
            ]}
            data={paginatedInvoices}
            sort={invoiceSort}
            onSort={toggleInvoiceSort}
            keyField="id"
            selectedId={invoice?.id}
            onRowClick={(row) => loadInvoiceById(row.id)}
            emptyMessage={`No ${type} invoices found matching your filters.`}
            actionsWidth="95px"
            actions={(row) => {
              const isSelected = invoice && invoice.id === row.id;
              return (
                <div className="table-actions-vertical">
                  <TableActionButton
                    variant="receipt"
                    icon={<Receipt size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                    label="Slip"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenInvoiceReceipt(row, type, "thermal");
                    }}
                    title="Print 80mm thermal receipt slip"
                  />
                  <TableActionButton
                    variant={isSelected ? "primary" : "view"}
                    icon={<Eye size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                    label={isSelected ? "Viewing" : "View"}
                    onClick={(e) => {
                      e.stopPropagation();
                      loadInvoiceById(row.id);
                    }}
                    title="View invoice details"
                  />
                  {!row.is_deleted && Number(row.balance_amount || 0) > 0 && (row.customer_id || row.vendor_id) && canPostPayment && (
                    <TableActionButton
                      variant="details"
                      icon={<Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Record Payment"
                      onClick={(e) => {
                        e.stopPropagation();
                        openRecordPaymentModal(row, type);
                      }}
                      title="Record payment against this transaction"
                    />
                  )}
                  {!row.is_deleted && canEdit && (
                    <TableActionButton
                      variant="edit"
                      icon={<Pencil size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Edit"
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          const full = type === "sale" ? await api.getSale(row.id) : await api.getPurchase(row.id);
                          setInvoice(full);
                          setId(String(full.id));
                          openEditModal(full);
                        } catch (loadErr) {
                          setError(loadErr.message || "Failed to load transaction for editing");
                        }
                      }}
                      title={`Edit ${type === "sale" ? "Sale" : "Purchase"} Products & Amounts`}
                    />
                  )}
                  <TableActionButton
                    variant="return"
                    icon={<Undo2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                    label="Return"
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        const full = type === "sale" ? await api.getSale(row.id) : await api.getPurchase(row.id);
                        setOrderForReturn(full);
                        setShowReturnModal(true);
                      } catch (loadErr) {
                        setError(loadErr.message || "Failed to load transaction for return");
                      }
                    }}
                    title={`Create ${type === "sale" ? "Sale" : "Purchase"} Return`}
                  />
                  {Number(row.balance_amount) > 0 && (row.customer_phone || row.vendor_phone || row.phone) && (
                    <TableActionButton
                      variant="whatsapp"
                      icon={<MessageCircle size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="WhatsApp"
                      onClick={(e) => {
                        e.stopPropagation();
                        openWhatsAppReminder({
                          phone: row.customer_phone || row.vendor_phone || row.phone,
                          customerName: row.customer_name || row.vendor_name || row.purchaser_name || row.party_name,
                          invoiceNumber: row.invoice_number,
                          balance: row.balance_amount,
                          dueDate: row.due_date,
                          shopName
                        });
                      }}
                      title="Send WhatsApp Payment Reminder"
                    />
                  )}
                </div>
              );
            }}
            actionsHeader="Actions"
          />
        )}

        <PaginationBar
          page={invoiceCurrentPage}
          pageSize={limit}
          total={sortedInvoices.length}
          totalPages={invoiceTotalPages}
          onPageChange={(p) => setPage(p)}
          onPageSizeChange={(s) => {
            setLimit(s);
            setPage(1);
          }}
        />
      </SectionCard>

      {invoice ? (
        <div className="page-grid two-column" id="invoice-details-view" style={{ scrollMarginTop: "90px" }}>
          <SectionCard title={`${type === "sale" ? "Sale" : "Purchase"} Bill`} subtitle="Short print format with totals and party details.">
            {invoice.is_deleted ? (
              <div
                style={{
                  background: "var(--danger-bg)",
                  border: "1px solid var(--danger)",
                  borderRadius: "10px",
                  padding: "1rem",
                  marginBottom: "1rem"
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--danger)", fontWeight: 600 }}>
                  <span style={{ fontSize: "1.2rem" }}><TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                  <span>THIS TRANSACTION IS VOIDED / DELETED</span>
                </div>
                <div style={{ marginTop: "0.25rem", fontSize: "0.9rem" }}>
                  <strong>Reason:</strong> {invoice.deletion_reason || "Transaction voided by staff"}
                </div>
                {invoice.deleted_at && (
                  <div className="muted small" style={{ marginTop: "0.25rem" }}>
                    Deleted on: {new Date(invoice.deleted_at).toLocaleString()}
                  </div>
                )}
              </div>
            ) : null}

            <div className="invoice-sheet">
              <div className="invoice-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  {(context?.session?.business_logo || context?.session?.businessLogo) && (
                    <img
                      src={context?.session?.business_logo || context?.session?.businessLogo}
                      alt="Logo"
                      style={{ height: "50px", width: "auto", maxWidth: "90px", objectFit: "contain", borderRadius: "6px", background: "#ffffff", padding: "2px" }}
                    />
                  )}
                  <div>
                    <h2 style={{ margin: "0 0 2px" }}>{context?.session?.business_name || invoice.business_name || "DigitalMarkaz360"}</h2>
                    <div style={{ fontSize: "0.85rem", color: "var(--primary)", fontWeight: "600" }}>
                      {invoice.branch_name || context?.session?.branch_name || "Main Outlet"}
                    </div>
                    <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                      Software: {context?.session?.business_software_name || context?.session?.software_name || "DigitalMarkaz360"}
                    </div>
                    <p style={{ margin: "4px 0 0", fontWeight: 600 }}>{type === "sale" ? "Sale Bill / Cash Memo" : "Purchase Bill"}</p>
                  </div>
                </div>
                <div className="right" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  <p><strong>Invoice:</strong> {invoice.invoice_number}</p>
                  <p><strong>Date:</strong> {invoice.sale_date || invoice.purchase_date ? String(invoice.sale_date || invoice.purchase_date).slice(0, 10) : "—"}</p>
                </div>
              </div>

              <div className="invoice-grid">
                <p>
                  <strong>Party:</strong>{" "}
                  {invoice.customer_name ||
                    invoice.vendor_name ||
                    (invoice.purchaser_name
                      ? `${invoice.purchaser_name}${invoice.purchaser_cnic ? ` (CNIC: ${invoice.purchaser_cnic})` : ""}`
                      : "Walk-in / N/A")}
                </p>
                <p><strong>Payment:</strong> {invoice.payment_method || "N/A"}</p>
                {Number(invoice.discount_amount || 0) > 0 && (
                  <p><strong>Discount:</strong> PKR {Number(invoice.discount_amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                )}
                <p><strong>Total:</strong> PKR {Number(invoice.total_amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                <p><strong>Paid:</strong> PKR {Number(invoice.paid_amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                <p><strong>Balance:</strong> PKR {Number(invoice.balance_amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                <p><strong>Due Date:</strong> {invoice.due_date ? String(invoice.due_date).slice(0, 10) : "N/A"}</p>
              </div>

              <div className="table-wrap" style={{ overflowX: "auto", width: "100%", margin: "1rem 0" }}>
                <table style={{ minWidth: "540px", width: "100%" }}>
                  <thead>
                    <tr>
                      <th style={{ width: "45px", minWidth: "45px", whiteSpace: "nowrap" }}>#</th>
                      <th style={{ minWidth: "180px", whiteSpace: "nowrap" }}>Item Description</th>
                      <th style={{ width: "70px", minWidth: "70px", textAlign: "center", whiteSpace: "nowrap" }}>Qty</th>
                      <th style={{ width: "120px", minWidth: "120px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Rate</th>
                      <th style={{ width: "125px", minWidth: "125px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.items?.map((item, index) => {
                      const itemName = item.company
                        ? `${item.company} ${item.model_name}`
                        : (item.product_name || "Accessory");
                      const rate = Number(item.unit_price || item.unit_cost || 0);
                      const qty = Number(item.quantity || 1);
                      return (
                        <tr key={item.id || index}>
                          <td style={{ width: "45px", minWidth: "45px" }}>{index + 1}</td>
                          <td>
                            <strong>{itemName}</strong>
                            {item.imei ? <div className="muted" style={{ fontSize: "0.85rem" }}>IMEI: {item.imei}</div> : null}
                            {item.product_sku ? <div className="muted" style={{ fontSize: "0.85rem" }}>SKU: {item.product_sku}</div> : null}
                          </td>
                          <td style={{ textAlign: "center", width: "70px", minWidth: "70px" }}>{qty}</td>
                          <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>PKR {rate.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                          <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", fontWeight: "600" }}>PKR {(rate * qty).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div style={{ marginTop: "1rem", display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => handleOpenInvoiceReceipt(invoice, type, "standard")}
                >
                  {t("invoices.print_a4", "Print A4 Invoice")}
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => handleOpenInvoiceReceipt(invoice, type, "thermal")}
                >
                  {t("invoices.print_thermal", "58mm/80mm Thermal Receipt")}
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    setOrderForReturn(invoice);
                    setShowReturnModal(true);
                  }}
                >
                  {t("invoices.return_items_btn", "Return Items from this Bill")}
                </button>
                {!invoice.is_deleted && canEdit && (
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => openEditModal()}
                    title="Edit products, prices, quantities, or party details if wrong entry was made"
                  >
                    {t("invoices.edit_bill_btn", "Edit Bill & Products")}
                  </button>
                )}
                {!invoice.is_deleted && canDelete && (
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ color: "var(--danger)", borderColor: "var(--danger)" }}
                    onClick={() => setShowDeleteModal(true)}
                  >
                    {t("invoices.void_bill_btn", "Void Bill")}
                  </button>
                )}
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title={t("invoices.payment_history_title", "Payment History & Recording")}
            subtitle={t("invoices.post_payment_subtitle", "Initial checkout payment and subsequent allocated payments against this transaction.")}
            action={
              !invoice.is_deleted &&
              Number(invoice.balance_amount || 0) > 0 &&
              (invoice.customer_id || invoice.vendor_id) &&
              canPostPayment ? (
                <button
                  type="button"
                  className="primary-btn btn-sm"
                  onClick={() => openRecordPaymentModal(invoice, type)}
                >
                  {t("invoices.record_payment_btn", "Record Payment")}
                </button>
              ) : null
            }
          >
            {invoice.is_deleted ? (
              <div className="alert error">
                Cannot record payments on a voided transaction.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                {/* Summary Bar */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
                    gap: "0.5rem",
                    padding: "0.75rem",
                    borderRadius: "8px",
                    background: "var(--surface)",
                    border: "1px solid var(--border)"
                  }}
                >
                  <div>
                    <span className="muted small" style={{ display: "block" }}>Total</span>
                    <strong>PKR {Number(invoice.total_amount || 0).toLocaleString()}</strong>
                  </div>
                  <div>
                    <span className="muted small" style={{ display: "block" }}>Paid</span>
                    <strong style={{ color: "var(--positive)" }}>PKR {Number(invoice.paid_amount || 0).toLocaleString()}</strong>
                  </div>
                  <div>
                    <span className="muted small" style={{ display: "block" }}>Balance Due</span>
                    <strong style={{ color: Number(invoice.balance_amount || 0) > 0 ? "var(--warning)" : "var(--positive)" }}>
                      PKR {Number(invoice.balance_amount || 0).toLocaleString()}
                    </strong>
                  </div>
                  <div>
                    <span className="muted small" style={{ display: "block" }}>Status</span>
                    <strong>
                      {Number(invoice.balance_amount || 0) <= 0
                        ? "Paid"
                        : Number(invoice.paid_amount || 0) > 0
                        ? "Partially Paid"
                        : "Unpaid"}
                    </strong>
                  </div>
                </div>

                {/* Payment History List */}
                {(() => {
                  const verb = type === "sale" ? "received" : "paid";
                  const initAmt = Number(invoice.initial_payment?.amount || 0);
                  const allocs = Array.isArray(invoice.payment_allocations) ? invoice.payment_allocations : [];
                  if (initAmt <= 0 && allocs.length === 0) {
                    return (
                      <div className="muted small" style={{ padding: "0.75rem 0" }}>
                        No payments recorded yet for this {type === "sale" ? "sale" : "purchase"}.
                      </div>
                    );
                  }
                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                      {initAmt > 0 && (
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            padding: "0.5rem 0.75rem",
                            borderRadius: "8px",
                            border: "1px solid var(--border)",
                            background: "var(--surface)"
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 600, fontSize: "0.88rem" }}>
                              Initial Payment (at {type === "sale" ? "sale" : "purchase"})
                            </div>
                            <div className="muted small">
                              {String(invoice.initial_payment.payment_date || invoice.sale_date || invoice.purchase_date || "").slice(0, 10)} •{" "}
                              {invoice.initial_payment.payment_method || invoice.payment_method || "cash"}
                            </div>
                          </div>
                          <strong style={{ color: "var(--positive)" }}>
                            PKR {initAmt.toLocaleString()} {verb}
                          </strong>
                        </div>
                      )}

                      {allocs.map((alloc) => (
                        <div
                          key={alloc.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            padding: "0.5rem 0.75rem",
                            borderRadius: "8px",
                            border: "1px solid var(--border)",
                            background: "var(--surface)"
                          }}
                        >
                          <div>
                            <button
                              type="button"
                              className="ghost-btn btn-sm"
                              onClick={() => setDetailPaymentId(alloc.payment_id)}
                              title="Open payment detail & print receipt"
                              style={{ padding: 0, fontWeight: 600, fontSize: "0.88rem", color: "var(--primary)", textDecoration: "underline" }}
                            >
                              {alloc.payment_number || `Payment #${alloc.payment_id}`}
                            </button>
                            <div className="muted small">
                              {String(alloc.payment_date || alloc.created_at || "").slice(0, 10)} •{" "}
                              {alloc.account || alloc.payment_method || "cash"}
                              {alloc.created_by_name ? ` • by ${alloc.created_by_name}` : ""}
                            </div>
                            {alloc.notes && (
                              <div className="muted small" style={{ fontStyle: "italic" }}>"{alloc.notes}"</div>
                            )}
                          </div>
                          <strong style={{ color: "var(--positive)" }}>
                            PKR {Number(alloc.applied_amount || 0).toLocaleString()} {verb}
                          </strong>
                        </div>
                      ))}
                    </div>
                  );
                })()}

                {Number(invoice.balance_amount || 0) > 0 && (invoice.customer_id || invoice.vendor_id) && canPostPayment && (
                  <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: "0.25rem" }}>
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => openRecordPaymentModal(invoice, type)}
                    >
                      {t("invoices.record_payment_btn", "Record Payment")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </SectionCard>
        </div>
      ) : null}

      {/* CONFIRMATION MODAL ON DELETING / VOIDING INVOICE */}
      {showDeleteModal && invoice && (
        <div className="modal-backdrop" onClick={() => !isDeleting && setShowDeleteModal(false)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
            <form onSubmit={handleConfirmDelete}>
              <div className="modal-header">
                <h3>Confirm Transaction Deletion</h3>
                <button
                  type="button"
                  className="close-btn"
                  disabled={isDeleting}
                  onClick={() => setShowDeleteModal(false)}
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                </button>
              </div>

              <div className="modal-body">
                <div
                  style={{
                    background: "var(--danger-bg)",
                    border: "1px solid var(--danger-border)",
                    borderRadius: "8px",
                    padding: "1rem",
                    marginBottom: "1rem"
                  }}
                >
                  <h4 style={{ color: "var(--danger)", margin: "0 0 0.5rem 0" }}>Do you want to perform this?</h4>
                  <p style={{ margin: 0, fontSize: "0.92rem" }}>
                    Are you sure you want to void / delete <strong>{type.toUpperCase()} #{invoice.invoice_number}</strong>?
                  </p>
                  <ul style={{ margin: "0.5rem 0 0 1.25rem", padding: 0, fontSize: "0.85rem", color: "var(--muted)" }}>
                    <li>This will remove the transaction from active sales and revenue figures.</li>
                    <li>Associated mobile inventory / IMEIs will be released and returned to stock.</li>
                    <li>The transaction will be recorded in the SaaS Top Admin Deleted Transactions audit log.</li>
                  </ul>
                </div>

                <label className="full-span" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                  <span>Reason for Deletion / Voiding *</span>
                  <textarea
                    rows={2}
                    required
                    placeholder="e.g. Mistaken entry, customer cancelled, wrong billing items..."
                    value={deletionReason}
                    onChange={(e) => setDeletionReason(e.target.value)}
                  />
                </label>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={isDeleting}
                  onClick={() => setShowDeleteModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  style={{ background: "var(--danger)", borderColor: "var(--danger)" }}
                  disabled={isDeleting || !deletionReason.trim() || !canDelete}
                  title={!canDelete ? "Permission denied: Cannot void transaction" : ""}
                >
                  {isDeleting ? "Voiding..." : "Yes, Void Transaction"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ReturnOrderModal
        isOpen={showReturnModal}
        onClose={() => setShowReturnModal(false)}
        defaultType={type === "sale" ? "customer_return" : "vendor_return"}
        referenceOrder={orderForReturn}
        onReturnCreated={() => {
          fetchInvoiceDirectory();
          if (invoice && orderForReturn && invoice.id === orderForReturn.id) {
            loadInvoiceById(invoice.id);
          }
        }}
      />

      {/* MODAL: EDIT SALE OR PURCHASE TRANSACTION */}
      {showEditModal && editForm && invoice && (
        <div className="modal-backdrop" onClick={() => !isSavingEdit && setShowEditModal(false)}>
          <div className="modal-dialog" style={{ maxWidth: "920px", width: "95vw" }} onClick={(e) => e.stopPropagation()}>
            <form onSubmit={handleSaveEdit}>
              <div className="modal-header">
                <h3>
                  Edit {type === "sale" ? "Sale Order" : "Purchase Bill"}: #{invoice.invoice_number}
                </h3>
                <button
                  type="button"
                  className="close-btn"
                  disabled={isSavingEdit}
                  onClick={() => setShowEditModal(false)}
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                </button>
              </div>

              <div className="modal-body">
                {editError && <div className="alert error" style={{ marginBottom: "1rem" }}>{editError}</div>}

                {type === "sale" ? (
                  <>
                    <div className="form-grid" style={{ marginBottom: "1.25rem" }}>
                      <label>
                        <span>Customer</span>
                        <SearchableSelect
                          value={editForm.customerId}
                          onChange={(e) => setEditForm({ ...editForm, customerId: e.target.value })}
                          placeholder="Search customer by name or phone..."
                        >
                          <option value="">Walk in / Unassigned</option>
                          {customerOptions.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} {c.phone ? `(${c.phone})` : ""}
                            </option>
                          ))}
                        </SearchableSelect>
                      </label>

                      <label>
                        <span>Date</span>
                        <input
                          type="date"
                          value={editForm.saleDate}
                          onChange={(e) => setEditForm({ ...editForm, saleDate: e.target.value })}
                          required
                        />
                      </label>

                      <label>
                        <span>Payment Method</span>
                        <select
                          value={editForm.paymentMethod}
                          onChange={(e) => setEditForm({ ...editForm, paymentMethod: e.target.value })}
                        >
                          <option value="cash">Cash</option>
                          <option value="bank_transfer">Bank Transfer</option>
                          <option value="mobile_wallet">Mobile Wallet</option>
                        </select>
                      </label>

                      <label>
                        <span>Tax Amount (PKR)</span>
                        <input
                          type="number"
                          value={editForm.taxAmount}
                          onChange={(e) => setEditForm({ ...editForm, taxAmount: e.target.value })}
                          placeholder="0"
                        />
                      </label>

                      <label>
                        <span>Paid Amount (PKR)</span>
                        <input
                          type="number"
                          value={editForm.paidAmount}
                          onChange={(e) => setEditForm({ ...editForm, paidAmount: e.target.value })}
                          placeholder="0"
                        />
                      </label>

                      <label>
                        <span>Due Date</span>
                        <input
                          type="date"
                          value={editForm.dueDate}
                          onChange={(e) => setEditForm({ ...editForm, dueDate: e.target.value })}
                        />
                      </label>
                    </div>

                    <div style={{ marginBottom: "1rem" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                        <h4 style={{ margin: 0 }}>Sold Handsets & Products</h4>
                        <span className="muted small">Edit IMEIs, models, accessories, quantities, or prices</span>
                      </div>

                      <LineItemScanner
                        models={context?.models || []}
                        products={availableProducts}
                        mode="sale"
                        hideTypeColumn
                        items={editForm.items}
                        onChange={(items) => setEditForm((prev) => ({ ...prev, items }))}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    {/* 1. VENDOR / PURCHASER HEADER */}
                    <div className="form-grid" style={{ marginBottom: "1rem" }}>
                      <label>
                        <span>Purchase Date</span>
                        <input
                          type="date"
                          value={editForm.purchaseDate}
                          onChange={(e) => setEditForm({ ...editForm, purchaseDate: e.target.value })}
                          required
                        />
                      </label>

                      <label className={!editForm.vendorId ? "" : "full-span"}>
                        <span>Vendor / Supplier</span>
                        <SearchableSelect
                          value={editForm.vendorId}
                          onChange={(e) => {
                            const selectedVendorId = e.target.value;
                            setEditForm((prev) => ({
                              ...prev,
                              vendorId: selectedVendorId,
                              purchaserName: selectedVendorId ? "" : prev.purchaserName,
                              purchaserCnic: selectedVendorId ? "" : prev.purchaserCnic
                            }));
                          }}
                          placeholder="Search vendor..."
                        >
                          <option value="">Walk in / new vendor</option>
                          {vendorOptions.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} {v.phone ? `(${v.phone})` : ""}
                            </option>
                          ))}
                        </SearchableSelect>
                      </label>

                      {/* CHANGE 1: Purchaser Name & CNIC only when NO vendor is selected */}
                      {!editForm.vendorId && (
                        <>
                          <label>
                            <span>
                              Purchaser Name <span style={{ color: "var(--danger)" }}>*</span>
                            </span>
                            <input
                              type="text"
                              value={editForm.purchaserName}
                              onChange={(e) => setEditForm({ ...editForm, purchaserName: e.target.value })}
                              placeholder="e.g. Muhammad Ali"
                              required
                            />
                            {editPurchaserNameError && (
                              <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.8rem", marginTop: "4px", display: "block" }}>
                                {editPurchaserNameError}
                              </span>
                            )}
                          </label>

                          <label>
                            <span>
                              Purchaser CNIC <span style={{ color: "var(--danger)" }}>*</span>
                            </span>
                            <input
                              type="text"
                              value={editForm.purchaserCnic}
                              onChange={(e) => setEditForm({ ...editForm, purchaserCnic: formatCnic(e.target.value) })}
                              placeholder="e.g. 42101-1234567-1"
                              required
                            />
                            {editPurchaserCnicError && (
                              <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.8rem", marginTop: "4px", display: "block" }}>
                                {editPurchaserCnicError}
                              </span>
                            )}
                          </label>
                        </>
                      )}
                    </div>

                    {/* 2 & 3. PRODUCT SEARCH & ADDED PRODUCTS TABLE */}
                    <div style={{ marginBottom: "1.25rem" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                        <h4 style={{ margin: 0 }}>Purchased Handsets & Products</h4>
                        <span className="muted small">Edit IMEIs, models, accessories, quantities, or costs</span>
                      </div>

                      <LineItemScanner
                        models={context?.models || []}
                        products={availableProducts}
                        mode="purchase"
                        items={editForm.items}
                        onChange={(items) => setEditForm((prev) => ({ ...prev, items }))}
                      />
                    </div>

                    {/* 4. PAYMENT SUMMARY BLOCK */}
                    <div className="payment-summary-block" style={{
                      marginBottom: "1.25rem"
                    }}>
                      <h4 style={{ margin: "0 0 1rem 0", fontSize: "1rem", fontWeight: "600" }}>
                        Payment Summary
                      </h4>
                      <div className="form-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "1rem" }}>
                        {/* 1. Subtotal */}
                        <label>
                          <span>Subtotal (PKR)</span>
                          <input
                            type="text"
                            readOnly
                            disabled
                            value={`PKR ${editSubtotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`}
                            style={{ fontWeight: "600", cursor: "not-allowed" }}
                          />
                        </label>

                        {/* 2. Discount Amount */}
                        <label>
                          <span>Discount Amount (PKR)</span>
                          <input
                            type="number"
                            min="0"
                            max={editSubtotal}
                            step="any"
                            value={editForm.discountAmount === 0 ? 0 : editForm.discountAmount}
                            onChange={(e) => setEditForm({ ...editForm, discountAmount: e.target.value })}
                            placeholder="0"
                          />
                          {editDiscountError && (
                            <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.8rem", marginTop: "4px", display: "block" }}>
                              {editDiscountError}
                            </span>
                          )}
                        </label>

                        {/* 3. Tax Amount */}
                        <label>
                          <span>Tax Amount (PKR)</span>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editForm.taxAmount === 0 ? 0 : editForm.taxAmount}
                            onChange={(e) => setEditForm({ ...editForm, taxAmount: e.target.value })}
                            placeholder="0"
                          />
                        </label>

                        {/* 4. Net Amount */}
                        <label>
                          <span>Net Amount (PKR)</span>
                          <input
                            type="text"
                            readOnly
                            disabled
                            value={`PKR ${editNetAmount.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`}
                            style={{ fontWeight: 600, color: "var(--primary)", cursor: "not-allowed" }}
                          />
                        </label>

                        {/* 5. Paid Amount */}
                        <label>
                          <span>Paid Amount (PKR)</span>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editForm.paidAmount === 0 ? 0 : editForm.paidAmount}
                            onChange={(e) => setEditForm({ ...editForm, paidAmount: e.target.value })}
                            placeholder="0"
                          />
                          {editPaidError && (
                            <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.8rem", marginTop: "4px", display: "block" }}>
                              {editPaidError}
                            </span>
                          )}
                        </label>

                        {/* 6. Balance Amount */}
                        <label>
                          <span>Balance Amount (PKR)</span>
                          <input
                            type="text"
                            readOnly
                            disabled
                            value={`PKR ${editBalanceAmount.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`}
                            style={{
                              fontWeight: 600,
                              color: editBalanceAmount > 0 ? "var(--danger)" : "var(--positive)",
                              cursor: "not-allowed"
                            }}
                          />
                        </label>

                        {/* 7. Payment Method */}
                        <label>
                          <span>Payment Method</span>
                          <select
                            value={editForm.paymentMethod}
                            onChange={(e) => setEditForm({ ...editForm, paymentMethod: e.target.value })}
                          >
                            <option value="cash">Cash</option>
                            <option value="bank_transfer">Bank Transfer</option>
                            <option value="mobile_wallet">Mobile Wallet</option>
                            <option value="cheque">Cheque</option>
                          </select>
                        </label>

                        {/* 8. Due Date */}
                        <label>
                          <span>
                            Due Date {editBalanceAmount > 0 && <span style={{ color: "var(--danger)" }}>*</span>}
                          </span>
                          <input
                            type="date"
                            disabled={editBalanceAmount <= 0}
                            min={todayStr}
                            value={editBalanceAmount <= 0 ? "" : editForm.dueDate}
                            onChange={(e) => setEditForm({ ...editForm, dueDate: e.target.value })}
                            style={{
                              opacity: editBalanceAmount <= 0 ? 0.6 : 1,
                              cursor: editBalanceAmount <= 0 ? "not-allowed" : "pointer"
                            }}
                          />
                          {editDueDateError && (
                            <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.8rem", marginTop: "4px", display: "block" }}>
                              {editDueDateError}
                            </span>
                          )}
                        </label>
                      </div>
                    </div>
                  </>
                )}

                <label className="full-span" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                  <span>Notes / Remarks</span>
                  <textarea
                    rows={2}
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                    placeholder="Enter reason for edit or corrections..."
                  />
                </label>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={isSavingEdit}
                  onClick={() => setShowEditModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={isSavingEdit || !canEdit}
                  title={!canEdit ? "Permission denied: Cannot edit transaction" : ""}
                >
                  {isSavingEdit ? "Saving Corrections..." : "Save Changes & Reconcile Stock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* INVOICE / PURCHASE BILL RECEIPT MODAL */}
      <ReceiptModal
        isOpen={receiptModal.isOpen}
        onClose={() => setReceiptModal((prev) => ({ ...prev, isOpen: false }))}
        type={receiptModal.type}
        data={receiptModal.data}
        defaultMode={receiptModal.defaultMode}
        shopName={shopName}
        companyLogo={companyLogo}
        onRecordPayment={
          canPostPayment && (receiptModal.data?.customer_id || receiptModal.data?.vendor_id)
            ? (ord) => {
                const targetType = receiptModal.type;
                setReceiptModal((prev) => ({ ...prev, isOpen: false }));
                openRecordPaymentModal(ord, targetType);
              }
            : null
        }
      />

      {/* SHARED PARTY PAYMENT MODAL */}
      {partyPaymentState.isOpen && (
        <PartyPaymentModal
          hideBranchSelection={isStaff}
          isOpen={partyPaymentState.isOpen}
          onClose={() => setPartyPaymentState({ isOpen: false, partyId: null, direction: "in", initialTransaction: null })}
          parties={context?.parties || []}
          branches={context?.branches || []}
          defaultBranchId={invoice?.branch_id || context?.session?.branch_id || context?.session?.branchId}
          currentUserName={context?.session?.full_name || ""}
          preselectedPartyId={partyPaymentState.partyId}
          initialDirection={partyPaymentState.direction}
          initialTransaction={partyPaymentState.initialTransaction}
          onPaymentSuccess={async () => {
            setPartyPaymentState({ isOpen: false, partyId: null, direction: "in", initialTransaction: null });
            setMessage("Payment recorded successfully.");
            fetchInvoiceDirectory();
            if (invoice?.id) {
              await loadInvoiceById(invoice.id);
            }
            context?.refreshAll?.();
          }}
        />
      )}

      <PaymentDetailModal
        hideBranch={isStaff}
        isOpen={Boolean(detailPaymentId)}
        paymentId={detailPaymentId}
        onClose={() => setDetailPaymentId(null)}
        canDeletePayment={canDelete}
        onPaymentDeleted={async () => {
          fetchInvoiceDirectory();
          if (invoice?.id) await loadInvoiceById(invoice.id);
          context?.refreshAll?.();
        }}
      />
    </div>
  );
}
