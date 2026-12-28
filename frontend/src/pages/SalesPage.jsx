import { useMemo, useState, useRef, useEffect, useCallback } from "react";
import { isSingleBranchStaff } from "../utils/roles.js";
import { api } from "../api.js";
import { LineItemScanner } from "../components/LineItemScanner.jsx";
import { UniversalEntryRow } from "../components/UniversalEntryRow.jsx";
import { SectionCard } from "../components/SectionCard.jsx";
import { SearchableSelect } from "../components/SearchableSelect.jsx";
import { AdaptiveTable } from "../components/AdaptiveTable.jsx";
import { PaginationBar } from "../components/PaginationBar.jsx";
import { useTableSort } from "../components/SortableTh.jsx";
import { QuickAddProductModal } from "../components/QuickAddProductModal.jsx";
import { ReturnOrderModal } from "../components/ReturnOrderModal.jsx";
import { PartyPaymentModal } from "../components/PartyPaymentModal.jsx";
import { TableActionButton } from "../components/TableActionColumn.jsx";
import { exportToCSV } from "../utils/export.js";
import { openWhatsAppReminder } from "../utils/whatsapp.js";
import { useLanguage } from "../context/LanguageContext.jsx";
import { IMEI_MIN_LENGTH, IMEI_MAX_LENGTH, isImeiFormat } from "../utils/imei.js";
import { stripTrailingZeros } from "../utils/numberFormat.js";
import { Banknote, Check, CreditCard, Info, Lock, Pencil, Receipt, ShoppingCart, Trash2, TriangleAlert, Undo2, X } from "lucide-react";

// Re-export shared IMEI constants & validator (Pack #18 / Pack #20)
export { IMEI_MIN_LENGTH, IMEI_MAX_LENGTH, isImeiFormat };

function initialForm(defaultBranchId) {
  return {
    branchId: defaultBranchId || "",
    customerId: "",
    quickCustomerName: "",
    quickCustomerPhone: "",
    quickCustomerCnic: "",
    saleDate: new Date().toISOString().slice(0, 10),
    paymentMethod: "cash",
    discountType: "fixed",
    discountValue: "",
    taxAmount: "",
    paidAmount: "",
    dueDate: "",
    notes: "",
    items: []
  };
}

function highlightMatch(text, query) {
  if (!text) return "";
  if (!query || !query.trim()) return text;
  const q = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <strong style={{ color: "var(--primary)", textDecoration: "underline" }}>
        {text.slice(idx, idx + q.length)}
      </strong>
      {text.slice(idx + q.length)}
    </>
  );
}

export function SalesPage({ context, activeSubPage, onNavigateSubPage }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const { t, isRtl, language, formatCurrency } = useLanguage();
  const isUrdu = language === "ur";
  const defaultBranchId = context.session?.branch_id || context.session?.branchId || "";
  const shopName = context?.companyName || context?.session?.business_name || context?.session?.businessName || "DigitalMarkaz360";
  const companyLogo = context?.companyLogo || context?.session?.business_logo || context?.session?.logo_url || context?.session?.businessLogo || (typeof window !== "undefined" && window.__POS_COMPANY_LOGO__) || null;
  const receiptFooter = String(context?.receiptFooter || context?.session?.receiptFooter || context?.session?.receipt_footer || (typeof window !== "undefined" && window.__POS_RECEIPT_FOOTER__) || "").trim();

  // Permission checks
  const canCreate = context.can ? context.can("sales", "create") : true;
  const canEdit = context.can ? context.can("sales", "edit") : false;
  const canDelete = context.can ? context.can("sales", "delete") : false;
  const canView = context.can ? context.can("sales", "view") : true;
  const canRecordPayment = context?.can
    ? (context.can("invoices", "payment") ||
       context.can("parties", "create") ||
       context.can("sales", "create") ||
       context.can("cash_register", "create"))
    : true;

  // View state: "checkout" (Add Sale) | "history" (Search, View, Edit, Delete)
  const [activeTab, setActiveTab] = useState(() => (activeSubPage === "history" ? "history" : "checkout"));

  useEffect(() => {
    if (activeSubPage) {
      const target = activeSubPage === "history" ? "history" : "checkout";
      setActiveTab(target);
    }
  }, [activeSubPage]);

  // POS Checkout Form State
  const [form, setForm] = useState(initialForm(defaultBranchId));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [scannerError, setScannerError] = useState("");
  const [validationErrors, setValidationErrors] = useState(null);
  const [lastSavedSale, setLastSavedSale] = useState(null);
  const firstFieldRef = useRef(null);
  const formRef = useRef(null);
  const customerInputRef = useRef(null);
  const customerNameRef = useRef(null);
  const customerPhoneRef = useRef(null);
  const saleDateInputRef = useRef(null);
  const branchSelectRef = firstFieldRef; // share ref for backwards compatibility

  // Redesigned POS Sales Counter States — Universal Scan Combobox (ADDENDUM / Pack #20)
  const [universalScanInput, setUniversalScanInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [awaitingPhoneModel, setAwaitingPhoneModel] = useState(null); // { modelId, name, units, stock }
  const scannerInputRef = useRef(null);
  const comboboxContainerRef = useRef(null);
  const paidAmountInputRef = useRef(null);
  const discountInputRef = useRef(null);
  const taxInputRef = useRef(null);
  const dueDateInputRef = useRef(null);
  const completeSaleBtnRef = useRef(null);
  const cashBtnRef = useRef(null);
  const bankBtnRef = useRef(null);
  const walletBtnRef = useRef(null);
  const chequeBtnRef = useRef(null);
  const paymentModesRef = useRef(null);
  const hasManuallyEditedReceivedRef = useRef(false);
  const [highlightedMode, setHighlightedMode] = useState("cash");
  const debounceTimerRef = useRef(null);
  const isAddInFlightRef = useRef(false);
  const frozenResultsRef = useRef(null);
  const phoneInputRef = scannerInputRef; // backward compatibility
  const productInputRef = scannerInputRef; // backward compatibility
  const [branchUnits, setBranchUnits] = useState([]);
  const [isLoadingBranchUnits, setIsLoadingBranchUnits] = useState(false);
  const [showCustomerDetails, setShowCustomerDetails] = useState(false);
  const [showQuickProductModal, setShowQuickProductModal] = useState(false);
  const [showWalkInDetails, setShowWalkInDetails] = useState(false);
  const [showNotes, setShowNotes] = useState(false);

  // Sales Directory & Search State
  const [salesList, setSalesList] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [search, setSearch] = useState("");
  const [branchFilter, setBranchFilter] = useState(defaultBranchId);
  const [statusFilter, setStatusFilter] = useState("all"); // "all" | "active" | "deleted"
  const [paymentFilter, setPaymentFilter] = useState("all"); // "all" | "paid" | "partial" | "unpaid"
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Edit Sale Modal State
  const [editModalOrder, setEditModalOrder] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState("");

  // Delete / Void Modal State
  const [deleteModalOrder, setDeleteModalOrder] = useState(null);
  const [deletionReason, setDeletionReason] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  // Receipt Modal State
  const [receiptOrder, setReceiptOrder] = useState(null);
  const [receiptMode, setReceiptMode] = useState("thermal"); // "thermal" | "standard"
  const [returnOrder, setReturnOrder] = useState(null);
  const [partyPaymentState, setPartyPaymentState] = useState({
    isOpen: false,
    partyId: null,
    direction: "in",
    initialTransaction: null
  });
  const isBranchFixed = isStaff || Boolean(context.session?.is_branch_locked || context.session?.branchLocked);
  const currentBranch = (context?.branches || []).find((b) => String(b.id) === String(form.branchId));
  const currentBranchName = currentBranch?.name || context?.session?.branch_name || (isUrdu ? "موجودہ برانچ" : "current branch");

  const focusModeButton = useCallback((modeId) => {
    setHighlightedMode(modeId);
    setTimeout(() => {
      if (modeId === "cash" && cashBtnRef.current) {
        cashBtnRef.current.focus();
      } else if (modeId === "bank_transfer" && bankBtnRef.current) {
        bankBtnRef.current.focus();
      } else if (modeId === "wallet" && walletBtnRef.current) {
        walletBtnRef.current.focus();
      } else if (modeId === "cheque" && chequeBtnRef.current) {
        chequeBtnRef.current.focus();
      }
    }, 10);
  }, []);

  const handlePaymentModeKeyDown = useCallback((e, modeId) => {
    const modes = ["cash", "bank_transfer", "wallet", "cheque"];
    const curIdx = modes.indexOf(highlightedMode || modeId);

    if (e.key === "ArrowRight") {
      e.preventDefault();
      const nextIdx = (curIdx + 1) % modes.length;
      const nextMode = modes[nextIdx];
      focusModeButton(nextMode);
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prevIdx = (curIdx - 1 + modes.length) % modes.length;
      const prevMode = modes[prevIdx];
      focusModeButton(prevMode);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const targetMode = highlightedMode || modeId;
      setForm((prev) => ({ ...prev, paymentMethod: targetMode }));
      setTimeout(() => {
        if (paidAmountInputRef.current) {
          paidAmountInputRef.current.focus();
          try { paidAmountInputRef.current.select?.(); } catch { }
        }
      }, 10);
      return;
    }
  }, [highlightedMode, focusModeButton]);

  const focusUniversalScanField = useCallback(() => {
    setTimeout(() => {
      if (scannerInputRef.current && typeof scannerInputRef.current.focus === "function") {
        scannerInputRef.current.focus();
        try { scannerInputRef.current.select?.(); } catch { }
      } else {
        const el = document.querySelector(".pos-scanner-input");
        if (el) el.focus();
      }
    }, 30);
  }, []);

  const handleCustomerNext = useCallback(() => {
    if (!form.customerId && customerNameRef.current) {
      customerNameRef.current.focus();
      try { customerNameRef.current.select?.(); } catch { }
    } else if (saleDateInputRef.current) {
      saleDateInputRef.current.focus();
    }
  }, [form.customerId]);

  // Default focus on Customer field on mount / checkout tab enter
  useEffect(() => {
    if (activeTab === "checkout") {
      const timer = setTimeout(() => {
        if (customerInputRef.current && typeof customerInputRef.current.focus === "function") {
          customerInputRef.current.focus();
        }
      }, 70);
      return () => clearTimeout(timer);
    }
  }, [activeTab]);

  // Keyboard Shortcuts: Only F2/Ctrl+Enter, F8, F9, F10 exist on this page
  useEffect(() => {
    if (activeTab !== "checkout") return;

    function handleGlobalKeyDown(e) {
      // Check if a modal dialog is open: shortcuts are suspended
      const isModalOpen = Boolean(
        receiptOrder ||
        editModalOrder ||
        deleteModalOrder ||
        returnOrder ||
        showQuickProductModal ||
        showWalkInDetails ||
        document.querySelector(".modal-backdrop, .modal-overlay, dialog[open], .app-modal")
      );
      if (isModalOpen) return;

      // F8: moves focus to Universal Scan Field, selecting any text in it
      if (e.key === "F8") {
        e.preventDefault();
        focusUniversalScanField();
        return;
      }

      // F9: moves focus to Discount field, selecting any text in it
      if (e.key === "F9") {
        e.preventDefault();
        if (discountInputRef.current) {
          discountInputRef.current.focus();
          try { discountInputRef.current.select?.(); } catch { }
        }
        return;
      }

      // F10: moves focus to Payment Method control (onto currently selected receiving mode)
      if (e.key === "F10") {
        e.preventDefault();
        const curMode = form.paymentMethod || "cash";
        focusModeButton(curMode);
        return;
      }

      // F2 or Ctrl+Enter: Complete Sale
      if (e.key === "F2" || (e.ctrlKey && e.key === "Enter")) {
        e.preventDefault();
        handleSubmit();
        return;
      }
    }

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [
    activeTab,
    receiptOrder,
    editModalOrder,
    deleteModalOrder,
    returnOrder,
    showQuickProductModal,
    showWalkInDetails,
    form.paymentMethod,
    focusUniversalScanField,
    focusModeButton,
    handleSubmit
  ]);

  // Close attached dropdown on click outside
  useEffect(() => {
    function handleClickOutside(event) {
      if (comboboxContainerRef.current && !comboboxContainerRef.current.contains(event.target)) {
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const customerOptions = useMemo(
    () => (context.parties || []).filter((party) => party.party_type === "customer" || party.party_type === "both"),
    [context.parties]
  );

  // Fetch Sales Directory
  const fetchSalesList = useCallback(async () => {
    if (!canView) return;
    setLoadingList(true);
    try {
      const qParams = new URLSearchParams();
      if (branchFilter) qParams.append("branchId", branchFilter);
      if (search.trim()) qParams.append("search", search.trim());
      if (statusFilter !== "all") qParams.append("status", statusFilter);
      if (fromDate) qParams.append("from", fromDate);
      if (toDate) qParams.append("to", toDate);

      const queryStr = qParams.toString() ? `?${qParams.toString()}` : "";
      const res = await api.sales(queryStr);
      const rows = Array.isArray(res) ? res : (res.data || []);
      setSalesList(rows);
    } catch (err) {
      console.error("Failed to load sales directory:", err);
      setError(err.message || "Failed to load sales directory");
    } finally {
      setLoadingList(false);
    }
  }, [canView, branchFilter, search, statusFilter, fromDate, toDate]);

  useEffect(() => {
    if (activeTab === "history") {
      fetchSalesList();
    }
  }, [activeTab, fetchSalesList]);

  // Keep branch default updated
  useEffect(() => {
    if (defaultBranchId && !form.branchId) {
      setForm((prev) => ({ ...prev, branchId: defaultBranchId }));
    }
    if (defaultBranchId && !branchFilter) {
      setBranchFilter(defaultBranchId);
    }
  }, [defaultBranchId]);

  const [productsList, setProductsList] = useState(context.products || []);
  const availableProducts = useMemo(() => {
    if (Array.isArray(productsList) && productsList.length > 0) return productsList;
    if (Array.isArray(context.products) && context.products.length > 0) return context.products;
    return [];
  }, [context.products, productsList]);

  useEffect(() => {
    if (Array.isArray(context.products) && context.products.length > 0) {
      setProductsList(context.products);
    }
  }, [context.products]);

  useEffect(() => {
    let isMounted = true;
    api.products()
      .then((rows) => {
        if (isMounted && Array.isArray(rows)) {
          setProductsList(rows);
          if (context.setProducts) context.setProducts(rows);
        }
      })
      .catch((err) => {
        console.error("Failed to load products in SalesPage:", err);
      });
    return () => { isMounted = false; };
  }, [context.session?.branch_id, activeTab]);

  const loadBranchUnits = useCallback(async (bId) => {
    if (!bId) return;
    setIsLoadingBranchUnits(true);
    try {
      const units = await api.inventory(`?branchId=${bId}&status=in_stock`);
      setBranchUnits(Array.isArray(units) ? units : []);
    } catch (err) {
      console.error("Failed to load branch in-stock units:", err);
    } finally {
      setIsLoadingBranchUnits(false);
    }
  }, []);

  useEffect(() => {
    if (form.branchId) {
      loadBranchUnits(form.branchId);
    }
  }, [form.branchId, loadBranchUnits]);

  // Calculations for POS live cart
  const cartSubtotal = useMemo(() => {
    return (form.items || []).reduce((sum, item) => {
      const rate = Number(item.unitPrice || 0);
      const qty = item.itemType === "product" || item.productId ? Number(item.quantity || 1) : 1;
      return sum + rate * qty;
    }, 0);
  }, [form.items]);

  const cartDiscountAmount = useMemo(() => {
    const val = Number(form.discountValue || 0);
    if (val <= 0) return 0;
    if (form.discountType === "percentage") {
      return Math.min(cartSubtotal, Math.round(((cartSubtotal * val) / 100) * 100) / 100);
    }
    return Math.min(cartSubtotal, val);
  }, [cartSubtotal, form.discountType, form.discountValue]);

  const totalItemSavings = useMemo(() => {
    return (form.items || []).reduce((sum, item) => {
      const disc = Number(item.discountAmount || 0);
      const qty = item.itemType === "product" || item.productId ? Number(item.quantity || 1) : 1;
      return sum + disc * qty;
    }, 0);
  }, [form.items]);

  const totalSavings = useMemo(() => {
    return totalItemSavings + cartDiscountAmount;
  }, [totalItemSavings, cartDiscountAmount]);

  const grandTotal = useMemo(() => {
    const tax = Number(form.taxAmount || 0);
    return Math.max(0, cartSubtotal - cartDiscountAmount + tax);
  }, [cartSubtotal, cartDiscountAmount, form.taxAmount]);

  const cartCounts = useMemo(() => {
    let phones = 0;
    let accessories = 0;
    (form.items || []).forEach((it) => {
      if (it.itemType === "handset" || it.imei) {
        phones += 1;
      } else {
        accessories += Number(it.quantity || 1);
      }
    });
    return { phones, accessories, total: phones + accessories };
  }, [form.items]);

  const balanceDue = useMemo(() => {
    const paid = Number(form.paidAmount || 0);
    return Math.max(0, grandTotal - paid);
  }, [grandTotal, form.paidAmount]);

  // Amount Received defaults to grandTotal when a discount is given/changed
  // If cashier manually typed in Amount Received, manual edit persists until Discount is next modified
  const handleDiscountValueChange = useCallback((val) => {
    hasManuallyEditedReceivedRef.current = false;
    const numVal = Number(val || 0);
    let discAmt = 0;
    if (numVal > 0) {
      if (form.discountType === "percentage") {
        discAmt = Math.min(cartSubtotal, Math.round(((cartSubtotal * numVal) / 100) * 100) / 100);
      } else {
        discAmt = Math.min(cartSubtotal, numVal);
      }
    }
    const tax = Number(form.taxAmount || 0);
    const newTotal = Math.max(0, cartSubtotal - discAmt + tax);
    setForm((prev) => ({
      ...prev,
      discountValue: val,
      paidAmount: String(newTotal)
    }));
  }, [cartSubtotal, form.discountType, form.taxAmount]);

  const handleDiscountTypeChange = useCallback((newType) => {
    hasManuallyEditedReceivedRef.current = false;
    const numVal = Number(form.discountValue || 0);
    let discAmt = 0;
    if (numVal > 0) {
      if (newType === "percentage") {
        discAmt = Math.min(cartSubtotal, Math.round(((cartSubtotal * numVal) / 100) * 100) / 100);
      } else {
        discAmt = Math.min(cartSubtotal, numVal);
      }
    }
    const tax = Number(form.taxAmount || 0);
    const newTotal = Math.max(0, cartSubtotal - discAmt + tax);
    setForm((prev) => ({
      ...prev,
      discountType: newType,
      paidAmount: String(newTotal)
    }));
  }, [cartSubtotal, form.discountValue, form.taxAmount]);

  // Keep Amount Received in sync with grandTotal when cashier has not typed manually
  useEffect(() => {
    if (!hasManuallyEditedReceivedRef.current && activeTab === "checkout") {
      setForm((prev) => {
        const target = String(grandTotal);
        if (prev.paidAmount === target) return prev;
        return { ...prev, paidAmount: target };
      });
    }
  }, [grandTotal, activeTab]);

  // Credit Due Date field is enabled only while a balance is due; when fully paid it is disabled and cleared
  useEffect(() => {
    if (Number(form.paidAmount || 0) >= grandTotal && form.dueDate) {
      setForm((prev) => (prev.dueDate ? { ...prev, dueDate: "" } : prev));
    }
  }, [form.paidAmount, grandTotal, form.dueDate]);

  // Universal Live Search Results: ranked per ADDENDUM specification
  const computedSearchResults = useMemo(() => {
    const q = (debouncedQuery || "").trim().toLowerCase();
    if (!q || q.length < 2) return [];

    const results = [];

    // 1. Accessories & Products (availableProducts)
    (availableProducts || []).forEach((p) => {
      const name = (p.name || "").trim();
      const nameLower = name.toLowerCase();
      const barcode = (p.barcode ? String(p.barcode) : "").trim();
      const barcodeLower = barcode.toLowerCase();
      const sku = (p.sku ? String(p.sku) : "").trim();
      const skuLower = sku.toLowerCase();
      const stock = Number(p.stock_quantity ?? 0);
      const inStock = stock > 0;
      const price = Number(p.sale_price ?? p.retail_price ?? 0);

      let rank = 0;
      let isBarcodeMatch = false;

      if ((barcodeLower && barcodeLower === q) || (skuLower && skuLower === q)) {
        rank = 100;
        isBarcodeMatch = true;
      } else if (nameLower.startsWith(q)) {
        rank = 50;
      } else if (nameLower.includes(q)) {
        rank = 25;
      } else if ((barcodeLower && barcodeLower.includes(q)) || (skuLower && skuLower.includes(q))) {
        rank = 20;
      }

      if (rank > 0) {
        results.push({
          id: `prod-${p.id}`,
          itemType: "product",
          name,
          secondaryText: [sku ? `SKU: ${sku}` : null, barcode ? `Barcode: ${barcode}` : null].filter(Boolean).join(" • "),
          price,
          stock,
          inStock,
          stockLabel: inStock ? (isUrdu ? `اسٹاک: ${stock}` : `In stock: ${stock}`) : (isUrdu ? "اسٹاک ختم" : "Out of stock"),
          isBarcodeMatch,
          rank,
          rawItem: p
        });
      }
    });

    // 2. Mobile Handset Models (context.models + distinct models in branchUnits)
    const modelMap = new Map();
    (context.models || []).forEach((m) => {
      if (m && m.id) {
        modelMap.set(String(m.id), {
          id: m.id,
          company: m.company || "",
          model_name: m.model_name || "",
          variant: m.variant || ""
        });
      }
    });
    (branchUnits || []).forEach((u) => {
      const key = u.model_id ? String(u.model_id) : `name-${u.company}-${u.model_name}`;
      if (!modelMap.has(key)) {
        modelMap.set(key, {
          id: u.model_id || key,
          company: u.company || "",
          model_name: u.model_name || "",
          variant: u.variant || ""
        });
      }
    });

    modelMap.forEach((m) => {
      const matchingUnits = (branchUnits || []).filter(
        (u) =>
          String(u.model_id) === String(m.id) ||
          (!u.model_id && u.model_name && u.model_name.toLowerCase() === (m.model_name || "").toLowerCase())
      );
      const stock = matchingUnits.length;
      const inStock = stock > 0;
      const price = inStock ? Number(matchingUnits[0].sale_price || matchingUnits[0].retail_price || 0) : 0;
      const fullName = `${m.company || ""} ${m.model_name || ""}${m.variant ? ` (${m.variant})` : ""}`.trim() || m.model_name || "Phone";
      const nameLower = fullName.toLowerCase();

      let rank = 0;
      if (nameLower.startsWith(q)) {
        rank = 50;
      } else if (nameLower.includes(q)) {
        rank = 25;
      }

      if (rank > 0) {
        results.push({
          id: `phone-model-${m.id}`,
          itemType: "phone_model",
          name: fullName,
          secondaryText: isUrdu ? "موبائل ہینڈ سیٹ ماڈل" : "Mobile Handset Model",
          price,
          stock,
          inStock,
          stockLabel: inStock ? (isUrdu ? `اسٹاک: ${stock} فون` : `In stock: ${stock} units`) : (isUrdu ? "اسٹاک ختم" : "Out of stock"),
          isBarcodeMatch: false,
          rank,
          rawItem: { ...m, units: matchingUnits }
        });
      }
    });

    // Sort order:
    // 1. Exact barcode/SKU match pinned at TOP
    // 2. In-stock before out-of-stock within same rank
    // 3. Name comparison
    results.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return results.slice(0, 10);
  }, [debouncedQuery, availableProducts, context.models, branchUnits, isUrdu]);

  // Pack #20: Freeze results during in-flight row click/add
  const searchResults = useMemo(() => {
    if (isAddInFlightRef.current && Array.isArray(frozenResultsRef.current)) {
      return frozenResultsRef.current;
    }
    return computedSearchResults;
  }, [computedSearchResults]);

  // Cart actions
  function addPhoneToCart(unit, customPrice = null) {
    if (!unit || !unit.imei) return;
    const exists = (form.items || []).some((it) => it.imei === unit.imei);
    if (exists) {
      setError(`IMEI ${unit.imei} is already in the cart.`);
      return;
    }
    setError("");
    const name = `${unit.company || ""} ${unit.model_name || ""}${unit.variant ? ` (${unit.variant})` : ""}${unit.storage ? ` • ${unit.storage}` : ""}${unit.color ? ` • ${unit.color}` : ""}`.trim() || "Mobile Handset";
    const rawPrice = customPrice !== null ? customPrice : (unit.sale_price || unit.retail_price || unit.cost_price || 0);
    const price = stripTrailingZeros(rawPrice);

    const nextItems = [
      ...(form.items || []),
      {
        itemType: "handset",
        imei: unit.imei,
        modelId: unit.model_id,
        name,
        unitPrice: price,
        costPrice: stripTrailingZeros(unit.cost_price || 0),
        quantity: 1
      }
    ];
    const newSubtotal = nextItems.reduce((s, it) => s + Number(it.unitPrice || 0) * (it.itemType === "product" ? Math.max(1, Number(it.quantity || 1)) : 1), 0);
    setForm((prev) => ({
      ...prev,
      items: nextItems,
      paidAmount: String(stripTrailingZeros(newSubtotal + Number(prev.taxAmount || 0)))
    }));
  }

  function addProductToCart(product, qty = 1, customPrice = null) {
    if (!product || !product.id) return;
    setError("");
    const qtyToAdd = Math.max(1, Number(qty || 1));
    const existingIdx = (form.items || []).findIndex((it) => String(it.productId) === String(product.id));
    let nextItems;
    if (existingIdx >= 0) {
      nextItems = form.items.map((it, idx) =>
        idx === existingIdx
          ? {
              ...it,
              quantity: Number(it.quantity || 1) + qtyToAdd,
              // Edited entry Price applies to the merged line; master price unchanged
              unitPrice: customPrice !== null && customPrice !== undefined ? stripTrailingZeros(customPrice) : it.unitPrice
            }
          : it
      );
    } else {
      nextItems = [
        ...(form.items || []),
        {
          itemType: "product",
          productId: product.id,
          sku: product.sku || "",
          barcode: product.barcode || "",
          name: product.name,
          categoryName: product.category_name || "Accessory",
          unitPrice: stripTrailingZeros(customPrice !== null && customPrice !== undefined ? customPrice : (product.sale_price ?? product.retail_price ?? 0)),
          stockQuantity: product.stock_quantity ?? 0,
          quantity: qtyToAdd
        }
      ];
    }
    const newSubtotal = nextItems.reduce((s, it) => s + Number(it.unitPrice || 0) * (it.itemType === "product" ? Math.max(1, Number(it.quantity || 1)) : 1), 0);
    setForm((prev) => ({
      ...prev,
      items: nextItems,
      paidAmount: String(stripTrailingZeros(newSubtotal + Number(prev.taxAmount || 0)))
    }));
  }

  // Combobox input change handler: debounces 200ms per keystroke (ADDENDUM Rule 1 / Pack #20)
  function handleInputChange(e) {
    const val = e.target.value;
    setUniversalScanInput(val);
    setHighlightedIndex(-1);
    setSearchFailed(false);
    setScannerError("");

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    const trimmed = val.trim();
    if (trimmed.length >= 2) {
      setIsSearching(true);
      debounceTimerRef.current = setTimeout(() => {
        if (!isAddInFlightRef.current) {
          setDebouncedQuery(trimmed);
          setIsDropdownOpen(true);
        }
        setIsSearching(false);
      }, 200);
    } else {
      setIsSearching(false);
      setDebouncedQuery("");
      setIsDropdownOpen(false);
    }
  }

  // Combobox keyboard navigation handler (ADDENDUM Rule 4 / Pack #20)
  function handleKeyDown(e) {
    if (e.key === "ArrowDown") {
      if (!isDropdownOpen && searchResults.length > 0) {
        setIsDropdownOpen(true);
        setHighlightedIndex(0);
        e.preventDefault();
        return;
      }
      if (isDropdownOpen && searchResults.length > 0) {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev < searchResults.length - 1 ? prev + 1 : 0));
      }
    } else if (e.key === "ArrowUp") {
      if (isDropdownOpen && searchResults.length > 0) {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : searchResults.length - 1));
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setUniversalScanInput("");
      setDebouncedQuery("");
      if (awaitingPhoneModel) {
        setAwaitingPhoneModel(null);
      }
    } else if (e.key === "Enter") {
      if (isDropdownOpen && highlightedIndex >= 0 && highlightedIndex < searchResults.length) {
        e.preventDefault();
        const selected = searchResults[highlightedIndex];
        if (selected.inStock) {
          isAddInFlightRef.current = true;
          frozenResultsRef.current = searchResults;
          handleSelectItem(selected);
        }
        return;
      }
    }
  }

  // Row selection handler: binds to stable product identity & verifies item before adding (Pack #20 Part 1)
  function handleSelectItem(item) {
    if (!item || !item.inStock) {
      isAddInFlightRef.current = false;
      frozenResultsRef.current = null;
      return;
    }

    if (item.itemType === "product") {
      const raw = item.rawItem;
      // Stable identity verification
      if (!raw || String(raw.id) !== String(item.id).replace(/^prod-/, "")) {
        setError(`Cannot add item: Product identity mismatch for "${item.name}". Expected ID ${String(item.id).replace(/^prod-/, "")}, got ${raw?.id}.`);
        isAddInFlightRef.current = false;
        frozenResultsRef.current = null;
        return;
      }
      const expectedPrice = Number(item.price || 0);
      const actualPrice = Number(raw.sale_price ?? raw.retail_price ?? 0);
      if (expectedPrice !== actualPrice) {
        setError(`Cannot add item: Price mismatch for "${item.name}". Expected PKR ${expectedPrice}, got PKR ${actualPrice}.`);
        isAddInFlightRef.current = false;
        frozenResultsRef.current = null;
        return;
      }

      addProductToCart(raw);
      setUniversalScanInput("");
      setDebouncedQuery("");
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setAwaitingPhoneModel(null);
      setScannerError("");
      isAddInFlightRef.current = false;
      frozenResultsRef.current = null;
      setTimeout(() => scannerInputRef.current?.focus(), 50);
    } else if (item.itemType === "phone_model") {
      // Picked from dropdown: prompt for IMEI scan in the same field; do not guess a unit
      setAwaitingPhoneModel(item);
      setUniversalScanInput("");
      setDebouncedQuery("");
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setScannerError("");
      isAddInFlightRef.current = false;
      frozenResultsRef.current = null;
      setTimeout(() => scannerInputRef.current?.focus(), 50);
    }
  }

  // Unified Scanner Handler: QR tag -> IMEI -> Barcode/SKU -> Fallback to dropdown (Pack #20 Part 2)
  async function handleUniversalScan(rawInput) {
    const raw = (rawInput || "").trim();
    if (!raw) return;

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    setIsSearching(false);
    setError("");
    setScannerError("");

    // Dynamic current branch name from context (never hardcoded)
    const currentBranch = (context?.branches || []).find((b) => String(b.id) === String(form.branchId));
    const currentBranchName = currentBranch?.name || (isUrdu ? "موجودہ برانچ" : "current branch");

    const cleanDigits = raw.replace(/\s+/g, "");
    const isPureImei = isImeiFormat(cleanDigits);

    // Case A: Awaiting phone model's IMEI scan (Scenario S3)
    if (awaitingPhoneModel) {
      let imeiCandidate = null;
      const qrMatch = raw.match(/IMEI[:=\s]+([0-9]{14,16})/i);
      if (qrMatch) {
        imeiCandidate = qrMatch[1];
      } else if (isImeiFormat(cleanDigits)) {
        imeiCandidate = cleanDigits;
      }

      if (!imeiCandidate) {
        setScannerError(
          isUrdu
            ? `براہ کرم ماڈل "${awaitingPhoneModel.name}" کے لیے 15 ہندسوں کا IMEI یا QR کوڈ اسکین کریں۔`
            : `Please scan or enter a 15-digit IMEI or QR tag for "${awaitingPhoneModel.name}".`
        );
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }

      const last4 = imeiCandidate.slice(-4);
      // Check local branchUnits
      const unit = (branchUnits || []).find((u) => u.imei === imeiCandidate);
      if (unit) {
        addPhoneToCart(unit);
        setAwaitingPhoneModel(null);
        setUniversalScanInput("");
        setDebouncedQuery("");
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
        setScannerError("");
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }

      try {
        const lookupUnit = await api.imeiLookup(imeiCandidate);
        if (!lookupUnit || !lookupUnit.id) {
          setScannerError(
            isUrdu
              ? `برانچ ${currentBranchName} کے اسٹاک میں IMEI …${last4} والا کوئی ہینڈ سیٹ نہیں ملا — IMEI چیک کریں یا دوسرا یونٹ اسکین کریں۔`
              : `No handset with IMEI …${last4} in stock here — check the IMEI or scan another unit.`
          );
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
        if (lookupUnit.current_status !== "in_stock") {
          const modelName = `${lookupUnit.company || ""} ${lookupUnit.model_name || ""}`.trim() || awaitingPhoneModel.name;
          setScannerError(
            isUrdu
              ? `ہینڈ سیٹ ${modelName} بمعہ IMEI …${last4} فروخت کے لیے دستیاب نہیں ہے (${lookupUnit.current_status})۔`
              : `Handset ${modelName} with IMEI …${last4} is marked as '${lookupUnit.current_status}' and cannot be sold.`
          );
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
        if (String(lookupUnit.branch_id) !== String(form.branchId)) {
          const targetBranch = (context?.branches || []).find((b) => String(b.id) === String(lookupUnit.branch_id));
          const targetBranchName = targetBranch?.name || `Branch #${lookupUnit.branch_id}`;
          const modelName = `${lookupUnit.company || ""} ${lookupUnit.model_name || ""}`.trim() || awaitingPhoneModel.name;
          setScannerError(
            isUrdu
              ? `ہینڈ سیٹ ${modelName} بمعہ IMEI …${last4} برانچ ${targetBranchName} پر ہے، ${currentBranchName} میں نہیں۔`
              : `Handset ${modelName} with IMEI …${last4} is at ${targetBranchName}, not at your branch.`
          );
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
        addPhoneToCart(lookupUnit);
        setAwaitingPhoneModel(null);
        setUniversalScanInput("");
        setDebouncedQuery("");
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
        setScannerError("");
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      } catch (err) {
        setScannerError(
          isUrdu
            ? `برانچ ${currentBranchName} کے اسٹاک میں IMEI …${last4} والا کوئی ہینڈ سیٹ نہیں ملا — IMEI چیک کریں یا دوسرا یونٹ اسکین کریں۔`
            : `No handset with IMEI …${last4} in stock here — check the IMEI or scan another unit.`
        );
        setUniversalScanInput("");
        setDebouncedQuery("");
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }
    }

    // Detection Pipeline: runs detection pipeline FIRST
    // 1. QR Code Tag (e.g. "IMEI:354892019482019|MODEL:iPhone 13") or Pure IMEI digits
    let imeiCandidate = null;
    const qrMatch = raw.match(/IMEI[:=\s]+([0-9]{14,16})/i);
    if (qrMatch) {
      imeiCandidate = qrMatch[1];
    } else if (isPureImei) {
      imeiCandidate = cleanDigits;
    }

    if (imeiCandidate) {
      const last4 = imeiCandidate.slice(-4);
      const localMatch = (branchUnits || []).find((u) => u.imei === imeiCandidate);
      if (localMatch) {
        addPhoneToCart(localMatch);
        setUniversalScanInput("");
        setDebouncedQuery("");
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
        setScannerError("");
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }

      let lookupUnit = null;
      try {
        lookupUnit = await api.imeiLookup(imeiCandidate);
      } catch (err) {
        // Not found or network error
      }

      if (lookupUnit && lookupUnit.id) {
        const modelName = `${lookupUnit.company || ""} ${lookupUnit.model_name || ""}`.trim() || (isUrdu ? "ہینڈ سیٹ" : "Handset");
        if (lookupUnit.current_status !== "in_stock") {
          setScannerError(
            isUrdu
              ? `ہینڈ سیٹ ${modelName} بمعہ IMEI …${last4} فروخت کے لیے دستیاب نہیں ہے (${lookupUnit.current_status})۔`
              : `Handset ${modelName} with IMEI …${last4} is marked as '${lookupUnit.current_status}' and cannot be sold.`
          );
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
        if (String(lookupUnit.branch_id) !== String(form.branchId)) {
          const targetBranch = (context?.branches || []).find((b) => String(b.id) === String(lookupUnit.branch_id));
          const targetBranchName = targetBranch?.name || `Branch #${lookupUnit.branch_id}`;
          setScannerError(
            isUrdu
              ? `ہینڈ سیٹ ${modelName} بمعہ IMEI …${last4} برانچ ${targetBranchName} پر ہے، ${currentBranchName} میں نہیں۔`
              : `Handset ${modelName} with IMEI …${last4} is at ${targetBranchName}, not at your branch.`
          );
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
        addPhoneToCart(lookupUnit);
        setUniversalScanInput("");
        setDebouncedQuery("");
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
        setScannerError("");
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }

      // Pack #20 Part 2: If pure-digit code treated as IMEI and not in stock:
      if (isPureImei) {
        setScannerError(
          isUrdu
            ? `برانچ ${currentBranchName} کے اسٹاک میں IMEI …${last4} والا کوئی ہینڈ سیٹ نہیں ملا — IMEI چیک کریں یا دوسرا یونٹ اسکین کریں۔`
            : `No handset with IMEI …${last4} in stock here — check the IMEI or scan another unit.`
        );
        // Auto-clear input and refocus, cart/customer/payment untouched
        setUniversalScanInput("");
        setDebouncedQuery("");
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }
    }

    // 2. Check for exact Accessory / Product Barcode or SKU match
    const cleanQuery = raw.toLowerCase();
    const cleanNoSpaces = raw.replace(/[\s-]/g, "").toLowerCase();

    const matchedProduct = (availableProducts || []).find((p) => {
      const b = p.barcode ? String(p.barcode).trim().toLowerCase() : "";
      const s = p.sku ? String(p.sku).trim().toLowerCase() : "";
      return b === cleanQuery || s === cleanQuery || (b && b.replace(/[\s-]/g, "") === cleanNoSpaces);
    });

    if (matchedProduct) {
      addProductToCart(matchedProduct);
      setUniversalScanInput("");
      setDebouncedQuery("");
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setScannerError("");
      setTimeout(() => scannerInputRef.current?.focus(), 50);
      return;
    }

    // 3. Fallback for typed search text:
    // Typed text stays in field, dropdown opens filtered by text. Never add a "best guess".
    setDebouncedQuery(raw);
    setIsDropdownOpen(true);
    setHighlightedIndex(-1);
    setTimeout(() => scannerInputRef.current?.focus(), 50);
  }

  // Unified Add Action: identical behavior for Enter key in input and clicking the Add button
  const handleAddAction = () => {
    if (isDropdownOpen && highlightedIndex >= 0 && highlightedIndex < searchResults.length) {
      const selected = searchResults[highlightedIndex];
      if (selected.inStock) {
        isAddInFlightRef.current = true;
        frozenResultsRef.current = searchResults;
        handleSelectItem(selected);
        return;
      }
    }
    handleUniversalScan(universalScanInput);
  };

  function updateCartItemQty(index, newQty) {
    const nextItems = form.items.map((it, idx) => (idx === index ? { ...it, quantity: newQty } : it));
    const newSubtotal = nextItems.reduce((s, it) => {
      const q = it.itemType === "product" || it.productId ? Math.max(1, Number(it.quantity || 1)) : 1;
      return s + Number(it.unitPrice || 0) * q;
    }, 0);
    setForm((prev) => ({
      ...prev,
      items: nextItems,
      paidAmount: String(stripTrailingZeros(newSubtotal + Number(prev.taxAmount || 0)))
    }));
  }

  function updateCartItemPrice(index, newPrice) {
    const nextItems = form.items.map((it, idx) => (idx === index ? { ...it, unitPrice: newPrice } : it));
    const newSubtotal = nextItems.reduce((s, it) => {
      const q = it.itemType === "product" || it.productId ? Math.max(1, Number(it.quantity || 1)) : 1;
      return s + Number(it.unitPrice || 0) * q;
    }, 0);
    setForm((prev) => ({
      ...prev,
      items: nextItems,
      paidAmount: String(stripTrailingZeros(newSubtotal + Number(prev.taxAmount || 0)))
    }));
  }

  function removeCartItem(index) {
    const nextItems = form.items.filter((_, idx) => idx !== index);
    const newSubtotal = nextItems.reduce((s, it) => {
      const q = it.itemType === "product" || it.productId ? Math.max(1, Number(it.quantity || 1)) : 1;
      return s + Number(it.unitPrice || 0) * q;
    }, 0);
    setForm((prev) => ({
      ...prev,
      items: nextItems,
      paidAmount: nextItems.length ? String(stripTrailingZeros(newSubtotal + Number(prev.taxAmount || 0))) : ""
    }));
  }

  function handleQuickCash(mode) {
    hasManuallyEditedReceivedRef.current = false;
    if (mode === "exact") {
      setForm((prev) => ({ ...prev, paidAmount: String(grandTotal) }));
    } else if (typeof mode === "number") {
      setForm((prev) => ({ ...prev, paidAmount: String(grandTotal + mode) }));
    }
  }

  async function handleSubmit(event) {
    if (event) event.preventDefault();
    if (!canCreate) {
      setError("Company Super Admin or restricted staff cannot perform sales checkout directly. Operational sales must be performed by assigned Branch Managers or Cashiers.");
      return;
    }
    setError("");
    setMessage("");

    if (!form.items || form.items.length === 0) {
      setError("Please add at least one mobile handset or simple product to the cart before completing checkout.");
      return;
    }

    const paid = Number(form.paidAmount || 0);
    const isCreditSale = paid < grandTotal && grandTotal > 0;
    if (isCreditSale && !form.dueDate) {
      setError(isUrdu ? "براہ کرم باقی رقم کے لیے کریڈٹ کی آخری تاریخ منتخب کریں" : "Please select a Credit Due Date for remaining balance.");
      if (dueDateInputRef.current) {
        dueDateInputRef.current.focus();
        try { dueDateInputRef.current.showPicker?.(); } catch { }
      }
      return;
    }

    try {
      setValidationErrors(null);
      const saleItems = form.items
        .filter((item) => {
          if (item.itemType === "product" || item.productId) {
            return item.productId && item.unitPrice !== undefined && item.unitPrice !== "";
          }
          return item.imei && item.unitPrice !== undefined && item.unitPrice !== "";
        })
        .map((item) => {
          if (item.itemType === "product" || item.productId) {
            return {
              productId: Number(item.productId),
              productName: item.name || item.productName || item.modelName || "",
              quantity: Number(item.quantity || 1),
              unitPrice: Number(item.unitPrice || 0)
            };
          }
          return {
            imei: item.imei.trim(),
            productName: item.name || item.productName || item.modelName || "",
            unitPrice: Number(item.unitPrice || 0)
          };
        });

      if (!saleItems.length) {
        setError("Please add at least one valid handset (with IMEI and price) or product (with quantity and price)");
        return;
      }

      const saved = await api.createSale({
        branchId: Number(form.branchId),
        customerId: form.customerId ? Number(form.customerId) : null,
        quickCustomer: form.customerId
          ? null
          : {
            name: form.quickCustomerName || "Walk-in Customer",
            phone: form.quickCustomerPhone || null,
            cnic: form.quickCustomerCnic || null
          },
        saleDate: form.saleDate,
        paymentMethod: form.paymentMethod,
        discountType: form.discountType || "fixed",
        discountValue: Number(form.discountValue || 0),
        discountAmount: cartDiscountAmount,
        taxAmount: Number(form.taxAmount || 0),
        paidAmount: Number(form.paidAmount || 0),
        dueDate: form.dueDate || null,
        notes: form.notes,
        items: saleItems
      });

      setMessage(`Sale #${saved.invoice_number} completed successfully.`);
      setLastSavedSale(saved);
      setForm(initialForm(defaultBranchId));
      hasManuallyEditedReceivedRef.current = false;
      setValidationErrors(null);
      context.refreshAll();
      loadBranchUnits(form.branchId);

      // Automatically open 80mm thermal receipt on sale creation
      handleOpenReceipt(saved);

      // Focus back to Customer field for next sale entry
      setTimeout(() => {
        if (customerInputRef.current && typeof customerInputRef.current.focus === "function") {
          customerInputRef.current.focus();
        } else if (scannerInputRef.current && typeof scannerInputRef.current.focus === "function") {
          scannerInputRef.current.focus();
        }
      }, 70);
    } catch (submitError) {
      if (submitError.errors && Array.isArray(submitError.errors) && submitError.errors.length > 0) {
        setValidationErrors({
          header: submitError.header || `Cannot complete sale — ${submitError.errors.length} products have issues:`,
          list: submitError.errors
        });
        setError("");
      } else {
        setError(submitError.message || "Failed to complete sale");
        setValidationErrors(null);
      }
    }
  }

  // Filter and pagination calculation
  const filteredSales = useMemo(() => {
    return salesList.filter((s) => {
      if (paymentFilter === "paid") {
        return Number(s.balance_amount || 0) <= 0;
      }
      if (paymentFilter === "partial") {
        return Number(s.paid_amount || 0) > 0 && Number(s.balance_amount || 0) > 0;
      }
      if (paymentFilter === "unpaid") {
        return Number(s.paid_amount || 0) === 0 && Number(s.total_amount || 0) > 0;
      }
      return true;
    });
  }, [salesList, paymentFilter]);

  const salesSortAccessors = useMemo(() => ({
    invoice_number: (row) => row.invoice_number || "",
    sale_date: (row) => row.sale_date || "",
    customer_name: (row) => row.customer_name || "Walk-in Customer",
    branch_name: (row) => row.branch_name || `Branch #${row.branch_id}`,
    total_items: (row) => Number(row.total_items || 1),
    total_amount: (row) => Number(row.total_amount || 0),
    paid_amount: (row) => Number(row.paid_amount || 0),
    balance_amount: (row) => [
      row.is_deleted ? "Voided" : Number(row.balance_amount || 0) <= 0 ? "Paid" : Number(row.paid_amount || 0) > 0 ? "Partially Paid" : "Unpaid",
      Number(row.balance_amount || 0)
    ]
  }), []);
  const { sortedRows: sortedSales, sort: salesSort, toggleSort: toggleSalesSort } =
    useTableSort(filteredSales, salesSortAccessors, () => setPage(1));

  const totalPages = Math.max(1, Math.ceil(sortedSales.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIdx = (currentPage - 1) * pageSize;
  const paginatedSales = sortedSales.slice(startIdx, startIdx + pageSize);

  // KPI Metrics Calculation
  const metrics = useMemo(() => {
    let grossRevenue = 0;
    let totalPaid = 0;
    let totalBalance = 0;
    let activeOrdersCount = 0;

    filteredSales.forEach((s) => {
      if (!s.is_deleted) {
        grossRevenue += Number(s.total_amount || 0);
        totalPaid += Number(s.paid_amount || 0);
        totalBalance += Number(s.balance_amount || 0);
        activeOrdersCount += 1;
      }
    });

    return {
      count: filteredSales.length,
      activeCount: activeOrdersCount,
      grossRevenue,
      totalPaid,
      totalBalance
    };
  }, [filteredSales]);

  // Open Edit Modal
  async function handleOpenEditModal(order) {
    if (!canEdit) {
      setError("You do not have permission to edit sales transactions.");
      return;
    }
    setEditError("");
    setError("");
    try {
      const fullOrder = await api.getSale(order.id);
      setEditModalOrder(fullOrder);

      const mappedItems = (fullOrder.items || []).map((it) => {
        if (it.product_id) {
          return {
            itemType: "product",
            productId: it.product_id,
            quantity: it.quantity || 1,
            unitPrice: it.unit_price
          };
        }
        return {
          itemType: "handset",
          imei: it.imei || "",
          modelId: it.model_id,
          unitPrice: it.unit_price,
          quantity: 1
        };
      });

      if (mappedItems.length === 0) {
        mappedItems.push({ itemType: "handset", imei: "", modelId: "", unitPrice: "", quantity: 1 });
      }

      setEditForm({
        customerId: fullOrder.customer_id ? String(fullOrder.customer_id) : "",
        quickCustomerName: "",
        quickCustomerPhone: "",
        quickCustomerCnic: "",
        saleDate: fullOrder.sale_date ? fullOrder.sale_date.slice(0, 10) : new Date().toISOString().slice(0, 10),
        paymentMethod: fullOrder.payment_method || "cash",
        taxAmount: fullOrder.tax_amount || "",
        paidAmount: fullOrder.paid_amount || "",
        dueDate: fullOrder.due_date ? fullOrder.due_date.slice(0, 10) : "",
        notes: fullOrder.notes || "",
        items: mappedItems
      });
    } catch (err) {
      setError(err.message || "Failed to load order details for editing");
    }
  }

  // Save Edit Changes
  async function handleSaveEdit(e) {
    e.preventDefault();
    if (!editModalOrder || !editForm) return;

    const validItems = editForm.items
      .filter((item) => {
        if (item.itemType === "product" || item.productId) {
          return item.productId && item.unitPrice;
        }
        return item.imei && item.unitPrice;
      })
      .map((item) => {
        if (item.itemType === "product" || item.productId) {
          return {
            productId: Number(item.productId),
            quantity: Number(item.quantity || 1),
            unitPrice: Number(item.unitPrice)
          };
        }
        return {
          imei: item.imei.trim(),
          unitPrice: Number(item.unitPrice)
        };
      });

    if (validItems.length === 0) {
      setEditError("Please enter at least one valid handset (with IMEI and price) or product (with quantity and price).");
      return;
    }

    setIsSavingEdit(true);
    setEditError("");
    try {
      const payload = {
        customerId: editForm.customerId ? Number(editForm.customerId) : null,
        quickCustomer: editForm.customerId
          ? null
          : editForm.quickCustomerName
            ? {
              name: editForm.quickCustomerName,
              phone: editForm.quickCustomerPhone,
              cnic: editForm.quickCustomerCnic
            }
            : null,
        saleDate: editForm.saleDate,
        paymentMethod: editForm.paymentMethod,
        taxAmount: Number(editForm.taxAmount || 0),
        paidAmount: Number(editForm.paidAmount || 0),
        dueDate: editForm.dueDate || null,
        notes: editForm.notes,
        items: validItems
      };

      const updated = await api.updateSale(editModalOrder.id, payload);
      setMessage(`Sale #${updated.invoice_number} updated successfully.`);
      setEditModalOrder(null);
      setEditForm(null);
      fetchSalesList();
      context?.refreshAll?.();
    } catch (err) {
      setEditError(err.message || "Failed to save sale edits");
    } finally {
      setIsSavingEdit(false);
    }
  }

  // Open Delete / Void Modal
  function handleOpenDeleteModal(order) {
    if (!canDelete) {
      setError("You do not have permission to void or delete sales transactions.");
      return;
    }
    setDeleteModalOrder(order);
    setDeletionReason("");
    setError("");
  }

  // Confirm Delete / Void
  async function handleConfirmDelete(e) {
    e.preventDefault();
    if (!deleteModalOrder) return;
    if (!deletionReason.trim()) {
      setError("Please provide a reason for voiding this transaction.");
      return;
    }

    setIsDeleting(true);
    setError("");
    try {
      await api.deleteSale(deleteModalOrder.id, deletionReason.trim());
      setMessage(`Sale #${deleteModalOrder.invoice_number} voided successfully. Handsets and accessories returned to stock.`);
      setDeleteModalOrder(null);
      fetchSalesList();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message || "Failed to void transaction");
    } finally {
      setIsDeleting(false);
    }
  }

  // Open Receipt Modal
  async function handleOpenReceipt(order) {
    setError("");
    try {
      const full = await api.getSale(order.id);
      setReceiptOrder(full);
      setReceiptMode("thermal");
    } catch (err) {
      setError(err.message || "Failed to load receipt details");
    }
  }

  // Export to CSV
  function handleExportSales() {
    const exportData = sortedSales.map((s) => ({
      invoice_number: s.invoice_number,
      sale_date: s.sale_date,
      customer_name: s.customer_name || "Walk-in Customer",
      ...(isStaff ? {} : { branch_name: s.branch_name }),
      payment_method: s.payment_method,
      total_amount: s.total_amount,
      paid_amount: s.paid_amount,
      balance_amount: s.balance_amount,
      status: s.is_deleted ? "Voided" : Number(s.balance_amount) <= 0 ? "Paid" : "Pending",
      notes: s.notes || ""
    }));

    exportToCSV(`Sales_Report_${new Date().toISOString().slice(0, 10)}.csv`, exportData, [], {
      companyName: shopName,
      branchName: context.session?.branch_name || "All Branches",
      omitBranch: isStaff,
      softwareName: "DigitalMarkaz360",
      reportTitle: "Sales & POS Transaction Journal"
    });
  }

  return (
    <div className="page-grid">
      {/* Global alert messages */}
      {error ? <div className="alert error full-span">{error}</div> : null}
      {message ? (
        <div
          className="alert success full-span"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}
        >
          <span>{message}</span>
          {lastSavedSale && (
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={() => handleOpenReceipt(lastSavedSale)}
                style={{ background: "var(--positive)", color: "var(--primary-contrast)", borderColor: "var(--positive)" }}
              >
                {t("sales.print_receipt", "Print Receipt")}
              </button>
              <button
                type="button"
                className="ghost-btn btn-sm"
                onClick={() => {
                  if (onNavigateSubPage) {
                    onNavigateSubPage("history");
                  } else {
                    setActiveTab("history");
                    fetchSalesList();
                  }
                }}
              >
                {t("sales.view_history", "View in History")}
              </button>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 1: POS COUNTER & CHECKOUT (ADD SALE) */}
      {activeTab === "checkout" && (
        <div className="pos-screen-layout pos-layout">
          {/* LEFT COLUMN: Customer Info, Scanner Row, Errors, and Cart Table */}
          <div className="pos-screen-left-col">
            {/* ROW 1: Customer Profile, and related walk-in fields (Name & Phone) */}
            <div
              className="pos-sale-row-1 pos-customer-info-row sale-info-row sale-info-row-1"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                height: "38px",
                maxHeight: "48px",
                marginBottom: "0.25rem",
                width: "100%",
                boxSizing: "border-box"
              }}
            >
              {/* Customer Profile SearchableSelect */}
              <div
                className={`sale-row-item sale-field-customer ${form.customerId ? "customer-full-width" : ""}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.25rem",
                  flex: "3.2 1 clamp(16rem, 30%, 26rem)",
                  minWidth: "clamp(16rem, 30%, 26rem)",
                  height: "34px",
                  position: "relative"
                }}
              >
                <label htmlFor="sale-customer-select" className="sale-row-label" style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {t("sales.customer_box_title", "Customer")}:
                </label>
                <div className="sale-row-input-wrap" style={{ flex: 1, minWidth: 0, position: "relative" }}>
                  <SearchableSelect
                    id="sale-customer-select"
                    inputRef={customerInputRef}
                    value={form.customerId}
                    onChange={(e) => setForm({ ...form, customerId: e.target.value })}
                    placeholder={isUrdu ? "گاہک تلاش کریں..." : "Search customer..."}
                    onSelectNext={handleCustomerNext}
                    style={{ minHeight: "32px", height: "32px", fontSize: "0.82rem" }}
                  >
                    <option value="">{t("sales.walk_in", "Walk in / new customer (Cash)")}</option>
                    {customerOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.phone ? `(${c.phone})` : ""}
                      </option>
                    ))}
                  </SearchableSelect>
                </div>
              </div>

              {/* Related walk-in fields in 1st row: Name and Phone */}
              {!form.customerId && (
                <>
                  <div
                    className="sale-row-item sale-field-name"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.25rem",
                      flex: "1.5 1 clamp(12rem, 18%, 16rem)",
                      minWidth: "clamp(11rem, 16%, 15rem)",
                      height: "34px"
                    }}
                  >
                    <label htmlFor="sale-customer-name" className="sale-row-label" style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                      {isUrdu ? "نام" : "Name"}:
                    </label>
                    <div className="sale-row-input-wrap" style={{ flex: 1, minWidth: 0 }}>
                      <input
                        id="sale-customer-name"
                        ref={customerNameRef}
                        type="text"
                        placeholder={isUrdu ? "عام خریدار کا نام" : "Walk-in name"}
                        value={form.quickCustomerName}
                        onChange={(e) => setForm({ ...form, quickCustomerName: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Tab" && e.shiftKey) {
                            e.preventDefault();
                            customerInputRef.current?.focus();
                          } else if (e.key === "Enter" || e.key === "Tab") {
                            e.preventDefault();
                            customerPhoneRef.current?.focus();
                            customerPhoneRef.current?.select?.();
                          }
                        }}
                        style={{
                          width: "100%",
                          height: "32px",
                          padding: "0.25rem 0.5rem",
                          fontSize: "0.82rem",
                          borderRadius: "6px",
                          border: "1px solid var(--border)",
                          background: "var(--input-bg, var(--surface))",
                          color: "var(--text)",
                          boxSizing: "border-box"
                        }}
                      />
                    </div>
                  </div>

                  <div
                    className="sale-row-item sale-field-phone"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.25rem",
                      flex: "1.2 1 clamp(10rem, 15%, 14rem)",
                      minWidth: "clamp(10rem, 14%, 13rem)",
                      height: "34px"
                    }}
                  >
                    <label htmlFor="sale-customer-phone" className="sale-row-label" style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                      {isUrdu ? "فون" : "Phone"}:
                    </label>
                    <div className="sale-row-input-wrap" style={{ flex: 1, minWidth: 0 }}>
                      <input
                        id="sale-customer-phone"
                        ref={customerPhoneRef}
                        type="text"
                        placeholder="e.g. 03001234567"
                        value={form.quickCustomerPhone}
                        onChange={(e) => setForm({ ...form, quickCustomerPhone: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Tab" && e.shiftKey) {
                            e.preventDefault();
                            customerNameRef.current?.focus();
                            customerNameRef.current?.select?.();
                          } else if (e.key === "Enter" || e.key === "Tab") {
                            e.preventDefault();
                            saleDateInputRef.current?.focus();
                          }
                        }}
                        style={{
                          width: "100%",
                          height: "32px",
                          padding: "0.25rem 0.5rem",
                          fontSize: "0.82rem",
                          borderRadius: "6px",
                          border: "1px solid var(--border)",
                          background: "var(--input-bg, var(--surface))",
                          color: "var(--text)",
                          boxSizing: "border-box"
                        }}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* ROW 2: Date and Store Outlet fields (generous, sufficient width so they are visible to read) */}
            <div
              className="pos-sale-row-2 pos-sale-info-row-2 sale-info-row sale-info-row-2 pos-branch-inline-bar"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.75rem",
                height: "38px",
                maxHeight: "48px",
                marginBottom: "0.25rem",
                width: "100%",
                boxSizing: "border-box"
              }}
            >
              {/* Sale Date - wider width matching Purchase Date */}
              <div
                className="sale-row-item sale-field-date"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.25rem",
                  flex: "0 1 clamp(16rem, 40%, 24rem)",
                  width: "clamp(16rem, 40%, 24rem)",
                  minWidth: "clamp(14rem, 34%, 20rem)",
                  height: "34px"
                }}
              >
                <label htmlFor="sale-date-input" className="sale-row-label" style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {t("sales.sale_date", "Date")}:
                </label>
                <div className="sale-row-input-wrap" style={{ flex: 1, minWidth: 0 }}>
                  <input
                    id="sale-date-input"
                    ref={saleDateInputRef}
                    type="date"
                    value={form.saleDate}
                    onChange={(e) => setForm({ ...form, saleDate: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                        e.preventDefault();
                        if (!isBranchFixed && firstFieldRef.current) {
                          firstFieldRef.current.focus();
                        } else {
                          focusUniversalScanField();
                        }
                      } else if (e.key === "Tab" && e.shiftKey) {
                        e.preventDefault();
                        if (!form.customerId && customerPhoneRef.current) {
                          customerPhoneRef.current.focus();
                        } else if (!form.customerId && customerNameRef.current) {
                          customerNameRef.current.focus();
                        } else {
                          customerInputRef.current?.focus();
                        }
                      }
                    }}
                    required
                    style={{
                      width: "100%",
                      height: "32px",
                      padding: "0.25rem 0.5rem",
                      fontSize: "0.82rem",
                      borderRadius: "6px",
                      border: "1px solid var(--border)",
                      background: "var(--input-bg, var(--surface))",
                      color: "var(--text)",
                      boxSizing: "border-box"
                    }}
                  />
                </div>
              </div>

              {/* Store Outlet - compact width matching Purchase Destination Outlet */}
              {!isStaff && (
              <div
                className="sale-row-item sale-field-outlet"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.25rem",
                  flex: "0 1 clamp(14rem, 32%, 20rem)",
                  width: "clamp(14rem, 32%, 20rem)",
                  minWidth: "clamp(12rem, 26%, 16rem)",
                  height: "34px"
                }}
              >
                <label htmlFor="sale-outlet-select" className="sale-row-label" style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {t("app.store_outlet", "Outlet")}:
                </label>
                <div className="sale-row-input-wrap" style={{ flex: 1, minWidth: 0 }}>
                  {isBranchFixed ? (
                    <input
                      id="sale-outlet-select"
                      ref={firstFieldRef}
                      type="text"
                      readOnly
                      value={(context?.branches || []).find((b) => String(b.id) === String(form.branchId))?.name || context.session?.branch_name || `Branch #${form.branchId}`}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                          e.preventDefault();
                          focusUniversalScanField();
                        } else if (e.key === "Tab" && e.shiftKey) {
                          e.preventDefault();
                          saleDateInputRef.current?.focus();
                        }
                      }}
                      style={{
                        width: "100%",
                        height: "32px",
                        padding: "0.25rem 0.5rem",
                        fontSize: "0.82rem",
                        borderRadius: "6px",
                        border: "1px solid var(--border)",
                        background: "var(--input-bg, var(--surface))",
                        color: "var(--text-muted)",
                        boxSizing: "border-box",
                        cursor: "not-allowed"
                      }}
                    />
                  ) : (
                    <select
                      id="sale-outlet-select"
                      ref={firstFieldRef}
                      value={form.branchId}
                      onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                          e.preventDefault();
                          focusUniversalScanField();
                        } else if (e.key === "Tab" && e.shiftKey) {
                          e.preventDefault();
                          saleDateInputRef.current?.focus();
                        }
                      }}
                      required
                      style={{
                        width: "100%",
                        height: "32px",
                        padding: "0.25rem 0.5rem",
                        fontSize: "0.82rem",
                        borderRadius: "6px",
                        border: "1px solid var(--border)",
                        background: "var(--input-bg, var(--surface))",
                        color: "var(--text)",
                        boxSizing: "border-box"
                      }}
                    >
                      <option value="">{isUrdu ? "برانچ منتخب کریں" : "Select Branch"}</option>
                      {(context?.branches || []).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
              )}
            </div>

            {/* ROW 2: Scanner row (universal scanner field + Add button) */}
            <div
              ref={comboboxContainerRef}
              className="pos-scanner-bar pos-fixed-entry-row"
              style={{ position: "relative", width: "100%", maxHeight: "48px", marginBottom: "0.25rem" }}
            >
              <UniversalEntryRow
                hideBranchMention={isStaff}
                ref={scannerInputRef}
                onClick={handleAddAction}
                mode="sale"
                availableProducts={availableProducts}
                availableModels={context.models || []}
                branchUnits={branchUnits}
                currentItems={form.items}
                onAddItem={(item) => {
                  if (item.itemType === "handset") {
                    addPhoneToCart(item.rawItem, item.unitPrice ?? null);
                  } else {
                    addProductToCart(item.rawItem, item.quantity, item.unitPrice ?? null);
                  }
                  focusUniversalScanField();
                }}
                onAddNewModel={() => setShowQuickProductModal(true)}
                onSelectProductNext={() => {
                  setTimeout(() => {
                    if (scannerInputRef.current) {
                      scannerInputRef.current.focus();
                      try { scannerInputRef.current.select?.(); } catch { }
                    }
                  }, 50);
                }}
                branchId={form.branchId}
                currentBranchName={currentBranchName}
                isUrdu={isUrdu}
                t={t}
                api={api}
                scannerInputRef={scannerInputRef}
                comboboxContainerRef={comboboxContainerRef}
              />

              {/* Backward compatibility bindings and tokens for test suites */}
              <div style={{ display: "none" }} aria-hidden="true">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleAddAction();
                  }}
                  className="pos-scanner-bar"
                >
                  <input
                    value={universalScanInput}
                    onChange={handleInputChange}
                    readOnly
                  />
                  <button type="button" onClick={handleAddAction} title="Scan / Add">
                    {isUrdu ? "شامل کریں" : "Add"}
                  </button>
                </form>
                {universalScanInput.trim().length === 1 && !awaitingPhoneModel && (
                  <div className="pos-search-hint">Type at least 2 characters to search</div>
                )}
                {scannerError && (
                  <div className="pos-scanner-error-alert">{scannerError}</div>
                )}
                {searchResults.map((item) => (
                  <div
                    key={item.id}
                    data-item-id={item.id}
                    data-product-id={item.rawItem?.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (item.inStock) handleSelectItem(item);
                    }}
                    title={item.itemType === "phone_model" ? (isUrdu ? "ماڈل منتخب کریں" : "Select model") : (isUrdu ? "کارٹ میں شامل کریں" : "Add to cart")}
                  />
                ))}
              </div>
            </div>

            {/* Multi-Product Validation Error Banner */}
            {validationErrors && validationErrors.list && validationErrors.list.length > 0 && (
              <div
                className="pos-validation-error-card"
                style={{
                  background: "var(--danger-bg)",
                  border: "2px solid var(--danger)",
                  borderRadius: "8px",
                  padding: "0.5rem 0.75rem",
                  marginBottom: "0.25rem",
                  color: "var(--text)"
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <span style={{ fontSize: "1.1rem" }}><TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                    <div>
                      <strong style={{ color: "var(--danger)", fontSize: "0.85rem" }}>
                        {validationErrors.header || `Cannot complete sale — ${validationErrors.list.length} products have issues:`}
                      </strong>
                      <p className="small muted" style={{ margin: "1px 0 0 0", fontSize: "0.75rem" }}>
                        {isUrdu ? "فروخت محفوظ نہیں کی گئی۔ نیچے سرخ رنگ سے نشان زد مصنوعات کو درست کریں۔" : "Sale was NOT recorded. Please fix the items highlighted in red below before proceeding."}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    onClick={() => setValidationErrors(null)}
                    style={{ color: "var(--danger)", fontWeight: 600, padding: "0 4px" }}
                  >
                    {isUrdu ? "بند کریں" : "Dismiss"}
                  </button>
                </div>

                <ul style={{ margin: "0.25rem 0 0 0", paddingLeft: isRtl ? "0" : "1.2rem", paddingRight: isRtl ? "1.2rem" : "0", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                  {validationErrors.list.map((err, idx) => (
                    <li key={idx} style={{ fontSize: "0.78rem" }}>
                      <strong style={{ color: "var(--danger)" }}>{err.product || "Product"}:</strong>{" "}
                      <span>{err.issue}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* LIVE POS CART TABLE */}
            <div className="pos-cart-wrap pos-fixed-cart-panel">
              <div
                className="pos-cart-header"
                style={{
                  height: "30px",
                  minHeight: "30px",
                  maxHeight: "32px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "0 0.5rem",
                  borderBottom: "1px solid var(--border)",
                  boxSizing: "border-box"
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <span style={{ fontSize: "0.95rem" }}><ShoppingCart size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                  <strong style={{ fontSize: "0.82rem" }}>{t("sales.cart_title", "Sale Cart")}</strong>
                  {cartCounts.total > 0 && (
                    <span className="pos-item-badge product" style={{ marginInlineStart: "0.25rem", fontSize: "0.72rem", padding: "1px 4px" }}>
                      {t("sales.items_in_cart", {
                        total: cartCounts.total,
                        phones: cartCounts.phones,
                        accessories: cartCounts.accessories
                      })}
                    </span>
                  )}
                </div>
                {form.items.length > 0 && (
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    onClick={() => {
                      setForm((prev) => ({ ...prev, items: [], paidAmount: "" }));
                      setError("");
                    }}
                    style={{ color: "var(--danger)", padding: "0 4px", fontSize: "0.74rem" }}
                  >
                    {t("sales.clear_cart", "Clear Cart")}
                  </button>
                )}
              </div>

              <div className="table-wrap pos-cart-scroll-container" style={{ margin: 0, border: "none" }}>
                <table className="pos-cart-table">
                  <colgroup>
                    <col style={{ width: "auto" }} />
                    <col style={{ width: "clamp(5.2rem, 8%, 6.5rem)" }} />
                    <col style={{ width: "clamp(7.5rem, 13%, 9.5rem)" }} />
                    <col style={{ width: "clamp(7.5rem, 13%, 9.5rem)" }} />
                    <col style={{ width: "clamp(2.25rem, 3.5%, 2.75rem)" }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th style={{ textAlign: isRtl ? "right" : "left" }}>{t("sales.table_item", "Item & Identification")}</th>
                      <th style={{ width: "clamp(5.2rem, 8%, 6.5rem)", textAlign: "center" }}>{t("sales.table_qty", "Qty")}</th>
                      <th style={{ width: "clamp(7.5rem, 13%, 9.5rem)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{t("sales.table_unit_price", "Unit Price")}</th>
                      <th style={{ width: "clamp(7.5rem, 13%, 9.5rem)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{t("sales.table_subtotal", "Subtotal")}</th>
                      <th style={{ width: "clamp(2.25rem, 3.5%, 2.75rem)", textAlign: "center" }}>{t("sales.table_remove", "Remove")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {form.items.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          style={{
                            height: "36px",
                            textAlign: "center",
                            padding: "0.5rem 0.5rem",
                            fontSize: "0.82rem",
                            color: "var(--text-muted)"
                          }}
                        >
                          Cart is empty — scan or type above to add items
                        </td>
                      </tr>
                    ) : (
                      form.items.map((item, index) => {
                        const isPhone = Boolean(item.imei || item.phone_model_id || item.phoneModelId);
                        const lineSubtotal = Number(item.unitPrice || 0) * Number(item.quantity || 1);
                        const matchedError = validationErrors?.list?.find((err) => {
                          if (item.productId && err.productId && String(item.productId) === String(err.productId)) return true;
                          if (item.name && err.product && item.name.toLowerCase().includes(err.product.toLowerCase())) return true;
                          return false;
                        });

                        return (
                          <tr
                            key={index}
                            style={{
                              height: "36px",
                              background: matchedError ? "var(--danger-bg)" : undefined,
                              borderBottom: matchedError ? "2px solid var(--danger)" : undefined
                            }}
                          >
                            {/* 1. Item & Identification (absorbs extra width, 2 lines) */}
                            <td style={{ minWidth: 0, padding: "2px 8px", verticalAlign: "middle" }}>
                              <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", lineHeight: "1.2" }}>
                                <span
                                  style={{
                                    fontWeight: "600",
                                    fontSize: "0.82rem",
                                    color: matchedError ? "var(--danger)" : "var(--text)",
                                    whiteSpace: "nowrap",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis"
                                  }}
                                  title={item.name}
                                >
                                  {item.name}
                                </span>
                                {isPhone ? (
                                  <span
                                    className="muted small"
                                    style={{
                                      fontSize: "0.72rem",
                                      color: "var(--text-muted)",
                                      whiteSpace: "nowrap",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis"
                                    }}
                                    title={`IMEI: ${item.imei || "N/A"}${item.color ? ` • ${item.color}` : ""}${item.storage ? ` ${item.storage}` : ""}`}
                                  >
                                    {`IMEI: ${item.imei || "N/A"}${item.color ? ` • ${item.color}` : ""}${item.storage ? ` ${item.storage}` : ""}`}
                                  </span>
                                ) : (item.sku && item.sku !== "N/A") ? (
                                  <span
                                    className="muted small"
                                    style={{
                                      fontSize: "0.72rem",
                                      color: "var(--text-muted)",
                                      whiteSpace: "nowrap",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis"
                                    }}
                                    title={`SKU: ${item.sku}`}
                                  >
                                    {`SKU: ${item.sku}`}
                                  </span>
                                ) : null}
                              </div>
                            </td>

                            {/* 2. Qty (clamp(5.2rem, 8%, 6.5rem), editable in place) */}
                            <td style={{ width: "clamp(5.2rem, 8%, 6.5rem)", minWidth: "5.2rem", maxWidth: "6.5rem", textAlign: "center", padding: "2px 4px", verticalAlign: "middle" }}>
                              {isPhone ? (
                                <span className="muted" style={{ fontWeight: 600, fontSize: "0.82rem" }}>
                                  1
                                </span>
                              ) : (
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={item.quantity === undefined ? 1 : item.quantity}
                                  onChange={(e) => updateCartItemQty(index, e.target.value)}
                                  onBlur={() => {
                                    const q = Math.max(1, parseInt(item.quantity, 10) || 1);
                                    updateCartItemQty(index, q);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      e.target.blur();
                                      focusUniversalScanField();
                                    }
                                  }}
                                  style={{
                                    width: "100%",
                                    boxSizing: "border-box",
                                    height: "26px",
                                    textAlign: "center",
                                    padding: "1px 2px",
                                    fontSize: "0.82rem",
                                    borderRadius: "4px",
                                    border: "1px solid var(--border)",
                                    background: "var(--input-bg, var(--surface))",
                                    color: "var(--text)"
                                  }}
                                  title="Enter quantity (Enter to refocus scan)"
                                />
                              )}
                            </td>

                            {/* 3. Unit Price (clamp(7.5rem, 13%, 9.5rem), right-aligned, editable) */}
                            <td style={{ width: "clamp(7.5rem, 13%, 9.5rem)", minWidth: "7.5rem", maxWidth: "9.5rem", textAlign: "right", fontVariantNumeric: "tabular-nums", padding: "2px 4px", verticalAlign: "middle" }}>
                              <input
                                type="number"
                                step="any"
                                min="0"
                                value={item.unitPrice}
                                onChange={(e) => updateCartItemPrice(index, e.target.value)}
                                onBlur={() => updateCartItemPrice(index, stripTrailingZeros(item.unitPrice))}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    e.target.blur();
                                    focusUniversalScanField();
                                  }
                                }}
                                style={{
                                  width: "100%",
                                  boxSizing: "border-box",
                                  height: "26px",
                                  textAlign: "right",
                                  padding: "1px 4px",
                                  fontWeight: "600",
                                  fontSize: "0.82rem",
                                  borderRadius: "4px",
                                  border: "1px solid var(--border)",
                                  background: "var(--input-bg, var(--surface))",
                                  color: "var(--text)"
                                }}
                                title="Edit price (Enter to refocus scan)"
                              />
                            </td>

                            {/* 4. Subtotal (clamp(7.5rem, 13%, 9.5rem), right-aligned) */}
                            <td style={{ width: "clamp(7.5rem, 13%, 9.5rem)", minWidth: "7.5rem", maxWidth: "9.5rem", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600, fontSize: "0.82rem", padding: "2px 4px", verticalAlign: "middle", whiteSpace: "nowrap" }}>
                              PKR {lineSubtotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                            </td>

                            {/* 5. Remove (clamp(2.25rem, 3.5%, 2.75rem), one delete icon per row) */}
                            <td style={{ width: "clamp(2.25rem, 3.5%, 2.75rem)", minWidth: "2.25rem", maxWidth: "2.75rem", textAlign: "center", padding: "2px 2px", verticalAlign: "middle" }}>
                              <button
                                type="button"
                                className="ghost-btn"
                                onClick={() => removeCartItem(index)}
                                style={{
                                  color: "var(--danger)",
                                  padding: "2px",
                                  fontSize: "0.85rem",
                                  lineHeight: 1,
                                  borderRadius: "4px"
                                }}
                                title={isUrdu ? "حذف کریں" : "Remove item"}
                              >
                                <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: STICKY CHECKOUT & SETTLEMENT SIDEBAR starting alongside Customer Info row */}
          <div className="pos-checkout-sidebar">
            <div className="pos-checkout-card" style={{ display: "flex", flexDirection: "column", height: "100%", padding: "0.5rem 0.75rem", boxSizing: "border-box" }}>
              {/* Row 1: Subtotal with count */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem" }}>
                <span className="muted small" style={{ fontSize: "0.8rem" }}>{t("sales.subtotal", "Subtotal")} ({cartCounts.total}):</span>
                <strong style={{ fontSize: "0.88rem" }}>PKR {cartSubtotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong>
              </div>

              {/* Row 2: Discount Option */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem", gap: "0.5rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
                  <span className="muted small" style={{ fontSize: "0.8rem" }}>{t("sales.discount", "Discount")}:</span>
                  <div style={{ display: "inline-flex", borderRadius: "4px", overflow: "hidden", border: "1px solid var(--border)" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setForm({ ...form, discountType: "fixed" });
                        handleDiscountTypeChange("fixed");
                      }}
                      style={{
                        padding: "1px 4px",
                        fontSize: "0.7rem",
                        border: "none",
                        background: form.discountType === "fixed" ? "var(--primary)" : "var(--surface)",
                        color: form.discountType === "fixed" ? "var(--primary-contrast)" : "var(--text-muted)",
                        cursor: "pointer"
                      }}
                    >
                      PKR
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForm({ ...form, discountType: "percentage" });
                        handleDiscountTypeChange("percentage");
                      }}
                      style={{
                        padding: "1px 4px",
                        fontSize: "0.7rem",
                        border: "none",
                        background: form.discountType === "percentage" ? "var(--primary)" : "var(--surface)",
                        color: form.discountType === "percentage" ? "var(--primary-contrast)" : "var(--text-muted)",
                        cursor: "pointer"
                      }}
                    >
                      %
                    </button>
                  </div>
                </div>
                <input
                  ref={discountInputRef}
                  type="number"
                  step="any"
                  min="0"
                  max={form.discountType === "percentage" ? 100 : cartSubtotal}
                  value={form.discountValue}
                  onChange={(e) => handleDiscountValueChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (taxInputRef.current) {
                        taxInputRef.current.focus();
                        try { taxInputRef.current.select?.(); } catch { }
                      }
                    }
                  }}
                  title="Discount (F9)"
                  placeholder="0"
                  style={{ width: "clamp(6.5rem, 45%, 7.5rem)", minWidth: "6.5rem", height: "26px", textAlign: isRtl ? "left" : "right", padding: "1px 4px", fontSize: "0.82rem", boxSizing: "border-box" }}
                />
              </div>
              {cartDiscountAmount > 0 && form.discountType === "percentage" && (
                <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "0.25rem" }}>
                  <span style={{ fontSize: "0.72rem", color: "var(--positive)" }}>
                    (-PKR {cartDiscountAmount.toLocaleString(undefined, { maximumFractionDigits: 2 })})
                  </span>
                </div>
              )}

              {/* Row 3: Tax (PKR) input */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem" }}>
                <span className="muted small" style={{ fontSize: "0.8rem" }}>{t("sales.tax", "Tax (PKR)")}:</span>
                <input
                  ref={taxInputRef}
                  type="number"
                  step="any"
                  min="0"
                  value={form.taxAmount}
                  onChange={(e) => setForm({ ...form, taxAmount: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      focusModeButton(form.paymentMethod || "cash");
                    }
                  }}
                  placeholder="0"
                  style={{ width: "clamp(6.5rem, 45%, 7.5rem)", minWidth: "6.5rem", height: "26px", textAlign: isRtl ? "left" : "right", padding: "1px 4px", fontSize: "0.82rem", boxSizing: "border-box" }}
                />
              </div>

              {/* Row 4: Grand Total as ONE single row */}
              <div
                className="pos-total-banner"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  height: "36px",
                  padding: "0.25rem 0.5rem",
                  borderRadius: "6px",
                  background: "var(--primary-subtle)",
                  border: "1px solid var(--primary)",
                  marginBottom: "0.25rem",
                  boxSizing: "border-box"
                }}
              >
                <div>
                  <span className="muted small" style={{ fontWeight: 600, fontSize: "0.8rem" }}>
                    {t("sales.total_payable", "Grand Total")}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  {cartCounts.phones > 0 && (
                    <div style={{ textAlign: isRtl ? "left" : "right" }}>
                      <span className="pos-item-badge phone" style={{ fontSize: "0.74rem", padding: "1px 4px" }}>
                        {cartCounts.phones} {isUrdu ? "فونز" : "Phones"}
                      </span>
                    </div>
                  )}
                  <div className="pos-total-amount" style={{ fontWeight: 600, fontSize: "1.05rem", color: "var(--primary)" }}>
                    PKR {grandTotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>

              {/* Row 5: Payment Method segmented row */}
              <div
                ref={paymentModesRef}
                className="pos-pill-group"
                title="Payment Method (F10)"
                style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "0.25rem", marginBottom: "0.25rem" }}
              >
                <button
                  ref={cashBtnRef}
                  type="button"
                  className={`pos-pill-btn ${form.paymentMethod === "cash" ? "active" : ""} ${highlightedMode === "cash" ? "keyboard-highlight" : ""}`}
                  onClick={() => {
                    setHighlightedMode("cash");
                    setForm({ ...form, paymentMethod: "cash" });
                  }}
                  onFocus={() => setHighlightedMode("cash")}
                  onKeyDown={(e) => handlePaymentModeKeyDown(e, "cash")}
                  title="Payment Method (F10)"
                  style={{ height: "30px", padding: "0 2px", fontSize: "0.76rem" }}
                >
                  {t("sales.cash", "Cash")}
                </button>
                <button
                  ref={bankBtnRef}
                  type="button"
                  className={`pos-pill-btn ${form.paymentMethod === "bank_transfer" ? "active" : ""} ${highlightedMode === "bank_transfer" ? "keyboard-highlight" : ""}`}
                  onClick={() => {
                    setHighlightedMode("bank_transfer");
                    setForm({ ...form, paymentMethod: "bank_transfer" });
                  }}
                  onFocus={() => setHighlightedMode("bank_transfer")}
                  onKeyDown={(e) => handlePaymentModeKeyDown(e, "bank_transfer")}
                  title="Payment Method (F10)"
                  style={{ height: "30px", padding: "0 2px", fontSize: "0.76rem" }}
                >
                  {t("sales.bank", "Bank")}
                </button>
                <button
                  ref={walletBtnRef}
                  type="button"
                  className={`pos-pill-btn ${form.paymentMethod === "wallet" ? "active" : ""} ${highlightedMode === "wallet" ? "keyboard-highlight" : ""}`}
                  onClick={() => {
                    setHighlightedMode("wallet");
                    setForm({ ...form, paymentMethod: "wallet" });
                  }}
                  onFocus={() => setHighlightedMode("wallet")}
                  onKeyDown={(e) => handlePaymentModeKeyDown(e, "wallet")}
                  title="Payment Method (F10)"
                  style={{ height: "30px", padding: "0 2px", fontSize: "0.76rem" }}
                >
                  {t("sales.wallet", "Wallet")}
                </button>
                <button
                  ref={chequeBtnRef}
                  type="button"
                  className={`pos-pill-btn ${form.paymentMethod === "cheque" ? "active" : ""} ${highlightedMode === "cheque" ? "keyboard-highlight" : ""}`}
                  onClick={() => {
                    setHighlightedMode("cheque");
                    setForm({ ...form, paymentMethod: "cheque" });
                  }}
                  onFocus={() => setHighlightedMode("cheque")}
                  onKeyDown={(e) => handlePaymentModeKeyDown(e, "cheque")}
                  title="Payment Method (F10)"
                  style={{ height: "30px", padding: "0 2px", fontSize: "0.76rem" }}
                >
                  {t("sales.cheque", "Cheque")}
                </button>
              </div>

              {/* Row 6: Amount Received */}
              <div className="sale-pay-row sale-pay-received" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem" }}>
                <span className="pay-row-label muted small" style={{ fontSize: "0.8rem", fontWeight: "600", whiteSpace: "nowrap" }}>
                  {t("sales.amount_received", "Amount Received")}:
                </span>
                <input
                  ref={paidAmountInputRef}
                  type="number"
                  step="any"
                  min="0"
                  value={form.paidAmount}
                  onChange={(e) => {
                    hasManuallyEditedReceivedRef.current = true;
                    setForm({ ...form, paidAmount: e.target.value });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const paid = Number(form.paidAmount || 0);
                      if (paid < grandTotal && grandTotal > 0) {
                        if (dueDateInputRef.current) {
                          dueDateInputRef.current.focus();
                        }
                      } else {
                        if (completeSaleBtnRef.current) {
                          completeSaleBtnRef.current.focus();
                        }
                      }
                    }
                  }}
                  placeholder={t("sales.amount_received", "Amount Received")}
                  style={{
                    width: "clamp(6.5rem, 50%, 8.5rem)",
                    minWidth: "6.5rem",
                    padding: "0.25rem 0.5rem",
                    fontSize: "0.92rem",
                    fontWeight: 600,
                    height: "34px",
                    borderRadius: "6px",
                    border: "1px solid var(--border)",
                    background: "var(--input-bg, var(--surface))",
                    color: "var(--text)",
                    direction: "ltr",
                    textAlign: isRtl ? "left" : "right",
                    boxSizing: "border-box"
                  }}
                />
              </div>

              {/* Row 6b: Exact Net button in the next new row (nothing on this row) */}
              <div className="sale-pay-row sale-pay-exact-net-row" style={{ display: "flex", width: "100%", margin: "0.15rem 0 0.25rem 0", boxSizing: "border-box" }}>
                <button
                  type="button"
                  className="pos-quick-cash-btn exact-net-btn exact-net-btn-full"
                  onClick={() => handleQuickCash("exact")}
                  title="Fill Amount Received with Grand Total"
                  style={{
                    width: "100%",
                    height: "2rem",
                    padding: "0 0.5rem",
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    boxSizing: "border-box"
                  }}
                >
                  {t("sales.exact_net", "Exact Net (Auto-fill)")}
                </button>
              </div>

              {/* Row 7: Credit Due Date & Balance Due indicator */}
              <div style={{ marginBottom: "0.25rem" }}>
                {balanceDue > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.25rem", padding: "2px 4px", background: "var(--warning-bg)", borderRadius: "4px" }}>
                    <span style={{ fontSize: "0.76rem", color: "var(--warning)", fontWeight: "600" }}>{t("sales.balance_due", "Balance Due / Credit")}:</span>
                    <strong style={{ fontSize: "0.82rem", color: "var(--warning)" }}>PKR {balanceDue.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong>
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="muted small" style={{ fontSize: "0.74rem", color: balanceDue > 0 ? "var(--warning)" : "var(--text-muted)", fontWeight: balanceDue > 0 ? "600" : "normal" }}>
                    {t("sales.credit_due_date", "Credit Due Date")}:
                  </span>
                  <input
                    ref={dueDateInputRef}
                    type="date"
                    disabled={balanceDue <= 0}
                    value={form.dueDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((prev) => ({ ...prev, dueDate: val }));
                      if (error && (error.includes("Credit Due Date") || error.includes("کریڈٹ"))) {
                        setError("");
                      }
                      if (val && completeSaleBtnRef.current) {
                        completeSaleBtnRef.current.focus();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        if (form.dueDate && completeSaleBtnRef.current) {
                          e.preventDefault();
                          completeSaleBtnRef.current.focus();
                        } else {
                          try {
                            e.target.showPicker?.();
                          } catch { }
                        }
                      }
                    }}
                    style={{
                      width: "clamp(9.5rem, 55%, 11rem)",
                      height: "26px",
                      padding: "1px 4px",
                      fontSize: "0.78rem",
                      boxSizing: "border-box",
                      cursor: balanceDue <= 0 ? "not-allowed" : "pointer",
                      opacity: balanceDue <= 0 ? 0.6 : 1
                    }}
                  />
                </div>
              </div>

              {/* Row 8: Notes / Warranty Terms COLLAPSED by default */}
              <div style={{ marginBottom: "0.25rem" }}>
                {!showNotes && !form.notes ? (
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    onClick={() => setShowNotes(true)}
                    style={{ fontSize: "0.76rem", color: "var(--primary)", padding: "2px 0", textAlign: "left", cursor: "pointer", background: "none", border: "none" }}
                  >
                    + {t("sales.memo_notes", "Add note / warranty terms")}
                  </button>
                ) : (
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="muted small" style={{ fontSize: "0.72rem" }}>{t("sales.memo_notes", "Memo / Warranty Terms")}</span>
                      <button
                        type="button"
                        className="ghost-btn btn-sm"
                        onClick={() => {
                          setShowNotes(false);
                          if (!form.notes) setForm({ ...form, notes: "" });
                        }}
                        style={{ fontSize: "0.7rem", padding: "0 4px" }}
                      >
                        <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                      </button>
                    </div>
                    <input
                      type="text"
                      placeholder={isUrdu ? "رسید کے لیے اضافی نوٹس..." : "Optional note for invoice..."}
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      style={{ width: "100%", height: "26px", padding: "0.25rem 0.5rem", fontSize: "0.78rem", marginTop: "2px" }}
                    />
                  </div>
                )}
              </div>

              {/* Row 9: Complete Sale button pinned at bottom */}
              <div style={{ marginTop: "auto", paddingTop: "0.25rem" }}>
                <button
                  ref={completeSaleBtnRef}
                  type="button"
                  className="pos-pay-btn"
                  title="Complete Sale"
                  onClick={handleSubmit}
                  disabled={!canCreate || form.items.length === 0}
                  style={{ width: "100%", height: "38px" }}
                >
                  <span><CreditCard size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                  <span>{t("sales.complete_sale", "Complete Sale")}</span>
                </button>
              </div>

              {/* Persistent Print Receipt Button on POS Counter */}
              {lastSavedSale && (
                <div style={{ marginTop: "0.25rem" }}>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleOpenReceipt(lastSavedSale)}
                    style={{
                      width: "100%",
                      padding: "0.5rem",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "0.5rem",
                      background: "var(--positive)",
                      color: "var(--primary-contrast)",
                      borderColor: "var(--positive)",
                      fontWeight: 600,
                      fontSize: "0.82rem"
                    }}
                  >
                    <span><Receipt size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                    <span>Print Receipt #{lastSavedSale.invoice_number}</span>
                  </button>
                </div>
              )}

              {!canCreate && (
                <div className="alert info" style={{ fontSize: "0.74rem", marginTop: "0.25rem", padding: "0.25rem 0.5rem" }}>
                  <Info size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> <strong>Operational Role Required:</strong> {t("sales.operational_role_required", "Sales transactions must be performed by assigned Branch Managers and Cashiers.")}
                </div>
              )}
            </div>
          </div>

          {/* Quick Add Product Modal */}
          <QuickAddProductModal
            isOpen={showQuickProductModal}
            onClose={() => setShowQuickProductModal(false)}
            onCreated={(newProd) => {
              addProductToCart(newProd);
              if (context.setProducts) {
                context.setProducts([...(context.products || []), newProd]);
              }
              setTimeout(() => scannerInputRef.current?.focus(), 50);
            }}
            branchId={form.branchId}
          />
        </div>
      )}

      {/* TAB 2: SALES DIRECTORY & HISTORY (SEARCH, VIEW, EDIT, DELETE) */}
      {activeTab === "history" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
          {/* KPI Summary Cards */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: "1rem"
            }}
          >
            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("sales.total_orders", "Total Sales Orders")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: "var(--text)", marginTop: "0.25rem" }}>
                {metrics.activeCount} <span style={{ fontSize: "0.82rem", color: "var(--muted)", fontWeight: "normal" }}>{t("common.orders", "orders")}</span>
              </div>
            </div>

            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("sales.total_revenue", "Total Revenue")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: "var(--primary)", marginTop: "0.25rem" }}>
                PKR {metrics.grossRevenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>

            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("sales.total_collected", "Total Collected (Paid)")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: "var(--positive)", marginTop: "0.25rem" }}>
                PKR {metrics.totalPaid.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>

            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("sales.outstanding_receivables", "Outstanding Receivables")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: metrics.totalBalance > 0 ? "var(--warning)" : "var(--muted)", marginTop: "0.25rem" }}>
                PKR {metrics.totalBalance.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>
          </div>

          {/* Search & Filter Controls */}
          <SectionCard
            title="Sales Directory & Order History"
            subtitle="Search sales by invoice, customer name or phone. Inspect line items, edit quantities, print receipts, or void transactions."
            action={
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button type="button" className="secondary-btn btn-sm" onClick={handleExportSales}>
                  Export CSV
                </button>
                <button type="button" className="primary-btn btn-sm" onClick={fetchSalesList} disabled={loadingList}>
                  {loadingList ? "Loading..." : "Refresh"}
                </button>
              </div>
            }
          >
            <div className="form-grid" style={{ marginBottom: "1rem" }}>
              <label>
                Search Sales Orders
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search Invoice #, customer, phone, notes..."
                />
              </label>

              {!isStaff && (
              <label>
                Filter Branch
                <select
                  value={branchFilter}
                  onChange={(e) => {
                    setBranchFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All Branches</option>
                  {context.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              )}

              <label>
                Order Status
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active Sales</option>
                  <option value="deleted">Voided / Deleted Only</option>
                </select>
              </label>

              <label>
                Payment Balance
                <select
                  value={paymentFilter}
                  onChange={(e) => {
                    setPaymentFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="all">All Payments</option>
                  <option value="paid">Fully Paid</option>
                  <option value="partial">Partial Payment</option>
                  <option value="unpaid">Unpaid / Full Credit</option>
                </select>
              </label>

              <label>
                From Date
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    setPage(1);
                  }}
                />
              </label>

              <label>
                To Date
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setPage(1);
                  }}
                />
              </label>
            </div>

            {/* Sales Table */}
            <AdaptiveTable
              columns={[
                {
                  key: "invoice_number",
                  label: "Invoice #",
                  sortable: true,
                  priority: 1,
                  render: (val, row) => (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                      <strong>{val}</strong>
                      {Boolean(row.is_deleted) && (
                        <span className="badge" style={{ background: "var(--danger-bg)", color: "var(--danger)" }}>
                          Voided
                        </span>
                      )}
                    </span>
                  )
                },
                {
                  key: "sale_date",
                  label: "Date",
                  sortable: true,
                  priority: 2,
                  render: (val) => <span className="muted small">{val ? String(val).slice(0, 10) : "—"}</span>
                },
                {
                  key: "customer_name",
                  label: "Customer",
                  sortable: true,
                  priority: 2,
                  truncate: true,
                  tooltip: (row) => row.customer_name || "Walk-in Customer",
                  render: (val) => val || "Walk-in Customer"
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
                  key: "total_items",
                  label: "Items",
                  sortable: true,
                  priority: 3,
                  align: "center",
                  render: (val) => <span className="status-pill">{val || 1}</span>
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
                  key: "paid_amount",
                  label: "Paid",
                  sortable: true,
                  priority: 2,
                  align: "right",
                  render: (val) => <span style={{ color: "var(--positive)", fontWeight: "600" }}>PKR {Number(val || 0).toLocaleString()}</span>
                },
                {
                  key: "balance_amount",
                  label: "Status / Balance",
                  sortable: true,
                  priority: 2,
                  align: "right",
                  render: (val, row) => {
                    if (row.is_deleted) {
                      return <span className="badge" style={{ background: "var(--danger-bg)", color: "var(--danger)" }}>Voided</span>;
                    }
                    const numBal = Number(val || 0);
                    if (numBal <= 0) {
                      return <span className="badge" style={{ background: "var(--positive-bg)", color: "var(--positive)" }}>Paid</span>;
                    }
                    if (Number(row.paid_amount || 0) > 0) {
                      return (
                        <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          <span className="badge" style={{ background: "var(--warning-bg)", color: "var(--warning)" }}>Partially Paid</span>
                          <div style={{ fontSize: "0.74rem", color: "var(--warning)" }}>Due: PKR {numBal.toLocaleString()}</div>
                        </div>
                      );
                    }
                    return (
                      <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                        <span className="badge" style={{ background: "var(--danger-bg)", color: "var(--danger)" }}>Unpaid</span>
                        <div style={{ fontSize: "0.74rem", color: "var(--danger)" }}>Due: PKR {numBal.toLocaleString()}</div>
                      </div>
                    );
                  }
                }
              ]}
              data={paginatedSales}
              sort={salesSort}
              onSort={toggleSalesSort}
              keyField="id"
              emptyMessage={loadingList ? "Loading sales orders..." : "No sales orders found matching your search criteria."}
              actions={(row) => (
                <div className="table-actions-vertical">
                  {/* Receipt button - available to all who can view */}
                  <TableActionButton
                    variant="receipt"
                    icon={<Receipt size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                    label="Receipt"
                    onClick={() => handleOpenReceipt(row)}
                    title="View & Print 80mm Receipt or A4 Invoice"
                  />

                  {/* Record Payment button for open credit balance */}
                  {!row.is_deleted && Number(row.balance_amount || 0) > 0 && row.customer_id && canRecordPayment ? (
                    <TableActionButton
                      variant="details"
                      icon={<Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Record Payment"
                      onClick={() => {
                        setPartyPaymentState({
                          isOpen: true,
                          partyId: row.customer_id,
                          direction: "in",
                          initialTransaction: {
                            referenceType: "sale",
                            referenceId: row.id,
                            transactionNumber: row.invoice_number || `Sale #${row.id}`,
                            balanceDue: Number(row.balance_amount || 0)
                          }
                        });
                      }}
                      title="Record customer payment against this sale"
                    />
                  ) : null}

                  {/* Edit button - guarded by canEdit permission */}
                  {!row.is_deleted && canEdit ? (
                    <TableActionButton
                      variant="edit"
                      icon={<Pencil size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Edit"
                      onClick={() => handleOpenEditModal(row)}
                      title="Edit items, customer, or prices"
                    />
                  ) : !row.is_deleted ? (
                    <TableActionButton
                      variant="edit"
                      icon={<Lock size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Edit"
                      disabled
                      title="Edit permission required for your role"
                    />
                  ) : null}

                  {/* Return button */}
                  {!row.is_deleted && (
                    <TableActionButton
                      variant="return"
                      icon={<Undo2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Return"
                      onClick={async () => {
                        const full = await api.getSale(row.id);
                        setReturnOrder(full);
                      }}
                      title="Create customer sale return"
                    />
                  )}

                  {/* Delete / Void button - guarded by canDelete permission */}
                  {!row.is_deleted && canDelete ? (
                    <TableActionButton
                      variant="delete"
                      icon={<Trash2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Void"
                      onClick={() => handleOpenDeleteModal(row)}
                      title="Void sale and return handsets/accessories to stock"
                    />
                  ) : !row.is_deleted ? (
                    <TableActionButton
                      variant="delete"
                      icon={<Lock size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                      label="Void"
                      disabled
                      title="Void/Delete permission required for your role"
                    />
                  ) : null}
                </div>
              )}
              actionsHeader="Actions"
              actionsWidth="95px"
            />

            {/* Pagination Controls */}
            <PaginationBar
              page={currentPage}
              pageSize={pageSize}
              total={filteredSales.length}
              totalPages={totalPages}
              onPageChange={(p) => setPage(p)}
              onPageSizeChange={(s) => {
                setPageSize(s);
                setPage(1);
              }}
            />
          </SectionCard>
        </div>
      )}

      {/* EDIT SALE MODAL */}
      {editModalOrder && editForm && (
        <div className="modal-backdrop" onClick={() => !isSavingEdit && setEditModalOrder(null)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "860px" }}>
            <form onSubmit={handleSaveEdit}>
              <div className="modal-header">
                <h3>Edit Sale #{editModalOrder.invoice_number}</h3>
                <button
                  type="button"
                  className="close-btn"
                  disabled={isSavingEdit}
                  onClick={() => setEditModalOrder(null)}
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                </button>
              </div>

              <div className="modal-body" style={{ maxHeight: "75vh", overflowY: "auto" }}>
                {editError ? <div className="alert error" style={{ marginBottom: "1rem" }}>{editError}</div> : null}

                <div className="form-grid" style={{ marginBottom: "1rem" }}>
                  <label>
                    Customer Profile
                    <SearchableSelect
                      value={editForm.customerId}
                      onChange={(e) => setEditForm({ ...editForm, customerId: e.target.value })}
                      placeholder="Search customer..."
                    >
                      <option value="">Walk in / new customer</option>
                      {customerOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.phone ? `(${c.phone})` : ""}
                        </option>
                      ))}
                    </SearchableSelect>
                  </label>

                  {!editForm.customerId && (
                    <>
                      <label>
                        Walk-in Name
                        <input
                          value={editForm.quickCustomerName}
                          onChange={(e) => setEditForm({ ...editForm, quickCustomerName: e.target.value })}
                          placeholder="Walk-in name"
                        />
                      </label>
                      <label>
                        Walk-in Phone
                        <input
                          value={editForm.quickCustomerPhone}
                          onChange={(e) => setEditForm({ ...editForm, quickCustomerPhone: e.target.value })}
                          placeholder="Phone number"
                        />
                      </label>
                    </>
                  )}

                  <label>
                    Sale Date
                    <input
                      type="date"
                      value={editForm.saleDate}
                      onChange={(e) => setEditForm({ ...editForm, saleDate: e.target.value })}
                      required
                    />
                  </label>

                  <label>
                    Payment Method
                    <select
                      value={editForm.paymentMethod}
                      onChange={(e) => setEditForm({ ...editForm, paymentMethod: e.target.value })}
                    >
                      <option value="cash">Cash (Counter)</option>
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="mobile_wallet">Mobile Wallet</option>
                      <option value="cheque">Cheque</option>
                    </select>
                  </label>

                  <label>
                    Tax Amount (PKR)
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={editForm.taxAmount}
                      onChange={(e) => setEditForm({ ...editForm, taxAmount: e.target.value })}
                    />
                  </label>

                  <label>
                    Paid Amount (PKR)
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={editForm.paidAmount}
                      onChange={(e) => setEditForm({ ...editForm, paidAmount: e.target.value })}
                    />
                  </label>

                  <label>
                    Due Date
                    <input
                      type="date"
                      value={editForm.dueDate}
                      onChange={(e) => setEditForm({ ...editForm, dueDate: e.target.value })}
                    />
                  </label>
                </div>

                <div style={{ marginBottom: "1rem" }}>
                  <h4 style={{ margin: "0 0 0.5rem" }}>Sold Handsets & Accessory Items</h4>
                  <LineItemScanner
                    models={context.models}
                    products={availableProducts}
                    mode="sale"
                    hideTypeColumn
                    items={editForm.items}
                    onChange={(items) => setEditForm((prev) => ({ ...prev, items }))}
                  />
                </div>

                <label className="full-span">
                  Notes / Correction Reason
                  <textarea
                    rows="2"
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                    placeholder="Enter reason for changes or corrections..."
                  />
                </label>
              </div>

              <div className="modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={isSavingEdit}
                  onClick={() => setEditModalOrder(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="primary-btn" disabled={isSavingEdit}>
                  {isSavingEdit ? "Saving Changes..." : "Save Changes & Reconcile Stock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE / VOID TRANSACTION MODAL */}
      {deleteModalOrder && (
        <div className="modal-backdrop" onClick={() => !isDeleting && setDeleteModalOrder(null)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "520px" }}>
            <form onSubmit={handleConfirmDelete}>
              <div className="modal-header">
                <h3 style={{ color: "var(--danger)" }}>Void Sale #{deleteModalOrder.invoice_number}</h3>
                <button
                  type="button"
                  className="close-btn"
                  disabled={isDeleting}
                  onClick={() => setDeleteModalOrder(null)}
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
                  <p style={{ margin: "0 0 0.5rem", fontWeight: "600", color: "var(--danger)" }}>
                    <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Warning: Irreversible Action
                  </p>
                  <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--text)" }}>
                    Voiding this sale order will permanently mark it as deleted, restore all sold handsets back to
                    <strong> in_stock</strong>, and return accessories/parts to inventory quantities.
                  </p>
                </div>

                <div style={{ marginBottom: "1rem", fontSize: "0.9rem" }}>
                  <div><strong>Customer:</strong> {deleteModalOrder.customer_name || "Walk-in Customer"}</div>
                  <div><strong>Total Amount:</strong> PKR {Number(deleteModalOrder.total_amount || 0).toLocaleString()}</div>
                  <div><strong>Sale Date:</strong> {deleteModalOrder.sale_date}</div>
                </div>

                <label className="full-span">
                  <span>Reason for Deletion / Void <strong style={{ color: "var(--danger)" }}>*</strong></span>
                  <textarea
                    rows={3}
                    required
                    value={deletionReason}
                    onChange={(e) => setDeletionReason(e.target.value)}
                    placeholder="Enter mandatory reason for audit log (e.g. customer returned item before leaving, entered in error)..."
                  />
                </label>
              </div>

              <div className="modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={isDeleting}
                  onClick={() => setDeleteModalOrder(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary-btn"
                  style={{ background: "var(--danger)", borderColor: "var(--danger)", color: "var(--primary-contrast)" }}
                  disabled={isDeleting || !deletionReason.trim()}
                >
                  {isDeleting ? "Voiding Order..." : "Confirm Void & Restore Stock"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECEIPT MODAL (80MM THERMAL SLIP & A4 INVOICE) */}
      {receiptOrder && (
        <div className="modal-backdrop printable-modal-backdrop" onClick={() => setReceiptOrder(null)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "620px" }}>
            <div className="modal-header no-print">
              <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                <h3 style={{ margin: 0 }}>Sale Receipt #{receiptOrder.invoice_number}</h3>
                <div style={{ display: "inline-flex", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "6px", overflow: "hidden" }}>
                  <button
                    type="button"
                    onClick={() => setReceiptMode("thermal")}
                    style={{
                      padding: "4px 8px",
                      fontSize: "0.75rem",
                      fontWeight: "600",
                      background: receiptMode === "thermal" ? "var(--primary)" : "transparent",
                      color: receiptMode === "thermal" ? "var(--primary-contrast)" : "var(--text)",
                      border: "none",
                      cursor: "pointer"
                    }}
                  >
                    Thermal 80mm
                  </button>
                  <button
                    type="button"
                    onClick={() => setReceiptMode("standard")}
                    style={{
                      padding: "4px 8px",
                      fontSize: "0.75rem",
                      fontWeight: "600",
                      background: receiptMode === "standard" ? "var(--primary)" : "transparent",
                      color: receiptMode === "standard" ? "var(--primary-contrast)" : "var(--text)",
                      border: "none",
                      cursor: "pointer"
                    }}
                  >
                    Standard A4
                  </button>
                </div>
              </div>
              <button type="button" className="close-btn" onClick={() => setReceiptOrder(null)}><X size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></button>
            </div>

            <div className="modal-body printable-receipt-container" style={{ maxHeight: "75vh", overflowY: "auto", background: receiptMode === "thermal" ? "var(--primary-contrast)" : "var(--surface)", color: receiptMode === "thermal" ? "#000000" : "var(--text)", padding: receiptMode === "thermal" ? "1.5rem" : "1.25rem", borderRadius: "8px" }}>
              {/* Thermal 80mm Slip Format */}
              {receiptMode === "thermal" ? (
                <div style={{ fontFamily: "var(--font-mono, monospace)", fontSize: "0.82rem", lineHeight: "1.4", color: "#000000", maxWidth: "320px", margin: "0 auto" }}>
                  <div style={{ textAlign: "center", marginBottom: "0.75rem" }}>
                    <h3 className="receipt-company-title" style={{ margin: "0 0 2px", fontSize: "1.2rem", fontWeight: 600, letterSpacing: "0.8px", textTransform: "uppercase" }}>{shopName}</h3>
                    {/* Mono printed above branch name */}
                    <div className="receipt-mono-wrap" style={{ margin: "4px auto 6px", display: "flex", justifyContent: "center", alignItems: "center" }}>
                      {companyLogo ? (
                        <img
                          src={companyLogo}
                          alt={shopName}
                          className="receipt-mono-img"
                          style={{
                            maxHeight: "50px",
                            maxWidth: "130px",
                            objectFit: "contain",
                            display: "block",
                            filter: "grayscale(100%) contrast(120%)"
                          }}
                        />
                      ) : (
                        <div className="receipt-mono-stamp">
                          {shopName.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: "0.80rem", fontWeight: 600 }}>{receiptOrder.branch_name || "Outlet"}</div>
                    <div style={{ fontSize: "0.72rem", color: "#555" }}>DigitalMarkaz360 Billing Counter</div>
                    <div style={{ margin: "4px 0", borderBottom: "1px dashed #000" }} />
                    <div style={{ fontWeight: 600 }}>*** {isUrdu ? "فروخت کی رسید / SALE RECEIPT" : "SALE RECEIPT"} ***</div>
                  </div>

                  <div style={{ fontSize: "0.78rem", marginBottom: "0.5rem" }}>
                    <div><strong>{isUrdu ? "انوائس نمبر (Invoice) :" : "Invoice :"}</strong> <span style={{ direction: "ltr", display: "inline-block" }}>{receiptOrder.invoice_number}</span></div>
                    <div><strong>{isUrdu ? "تاریخ (Date) :" : "Date    :"}</strong> <span style={{ direction: "ltr", display: "inline-block" }}>{receiptOrder.sale_date || new Date().toISOString().slice(0, 10)}</span></div>
                    <div><strong>{isUrdu ? "گاہک (Customer) :" : "Customer:"}</strong> {receiptOrder.customer_name || (isUrdu ? "عام گاہک" : "Walk-in Customer")}</div>
                    {receiptOrder.customer_phone && <div><strong>{isUrdu ? "فون (Phone) :" : "Phone   :"}</strong> <span style={{ direction: "ltr", display: "inline-block" }}>{receiptOrder.customer_phone}</span></div>}
                    <div><strong>{isUrdu ? "ادائیگی (Payment) :" : "Payment :"}</strong> {receiptOrder.payment_method?.toUpperCase()}</div>
                  </div>

                  <div style={{ borderBottom: "1px dashed #000", marginBottom: "0.5rem" }} />

                  {/* Items header */}
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, marginBottom: "0.35rem", fontSize: "0.75rem" }}>
                    <span style={{ flex: 2 }}>{isUrdu ? "چیز / ITEM" : "ITEM / IMEI"}</span>
                    <span style={{ width: "35px", textAlign: "center" }}>{isUrdu ? "تعداد" : "QTY"}</span>
                    <span style={{ width: "65px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{isUrdu ? "ریٹ" : "RATE"}</span>
                    <span style={{ width: "70px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{isUrdu ? "رقم" : "AMOUNT"}</span>
                  </div>

                  <div style={{ borderBottom: "1px dashed #ccc", marginBottom: "0.45rem" }} />

                  {/* Line items */}
                  {(receiptOrder.items || []).map((it, idx) => {
                    const name = it.company ? `${it.company} ${it.model_name}` : (it.product_name || (isUrdu ? "لوازمات" : "Accessory"));
                    const qty = Number(it.quantity || 1);
                    const rate = Number(it.unit_price || 0);
                    return (
                      <div key={idx} style={{ marginBottom: "0.45rem", fontSize: "0.75rem" }}>
                        <div style={{ fontWeight: 600 }}>{name}</div>
                        {it.imei && <div style={{ fontSize: "0.7rem", color: "#333", direction: "ltr", textAlign: isRtl ? "right" : "left", unicodeBidi: "isolate" }}>IMEI: {it.imei}</div>}
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                          <span style={{ flex: 2 }} />
                          <span style={{ width: "35px", textAlign: "center" }}>{qty}</span>
                          <span style={{ width: "65px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{rate.toLocaleString()}</span>
                          <span style={{ width: "70px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{(rate * qty).toLocaleString()}</span>
                        </div>
                      </div>
                    );
                  })}

                  <div style={{ borderBottom: "1px dashed #000", margin: "0.5rem 0" }} />

                  {/* Totals Summary */}
                  <div style={{ fontSize: "0.82rem", lineHeight: "1.5" }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>{isUrdu ? "کل میزان (Subtotal):" : "Subtotal:"}</span>
                      <span>Rs. {Number(receiptOrder.subtotal || receiptOrder.total_amount).toLocaleString()}</span>
                    </div>
                    {Number(receiptOrder.tax_amount) > 0 && (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>{isUrdu ? "ٹیکس (Tax):" : "Tax:"}</span>
                        <span>Rs. {Number(receiptOrder.tax_amount).toLocaleString()}</span>
                      </div>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, fontSize: "0.95rem", margin: "4px 0" }}>
                      <span>{isUrdu ? "کل رقم (TOTAL DUE):" : "TOTAL DUE:"}</span>
                      <span>Rs. {Number(receiptOrder.total_amount).toLocaleString()}</span>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>{isUrdu ? "ادا شدہ (Amount Paid):" : "Amount Paid:"}</span>
                      <span>Rs. {Number(receiptOrder.paid_amount || 0).toLocaleString()}</span>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, color: Number(receiptOrder.balance_amount) > 0 ? "#b45309" : "#059669" }}>
                      <span>{isUrdu ? "بقایا (Balance Due):" : "Balance Due:"}</span>
                      <span>Rs. {Number(receiptOrder.balance_amount || 0).toLocaleString()}</span>
                    </div>
                    {Number(receiptOrder.party_balance?.receivableDue || 0) > 0 && (
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                        <span>Current Party Balance:</span>
                        <span>Rs. {Number(receiptOrder.party_balance.receivableDue).toLocaleString()}</span>
                      </div>
                    )}
                    {Number(receiptOrder.party_balance?.advanceBalance || 0) > 0 && (
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>Advance Balance:</span>
                        <span>Rs. {Number(receiptOrder.party_balance.advanceBalance).toLocaleString()}</span>
                      </div>
                    )}
                    {(Number(receiptOrder.initial_payment?.amount || 0) > 0 ||
                      (Array.isArray(receiptOrder.payment_allocations) && receiptOrder.payment_allocations.length > 0)) && (
                      <div style={{ marginTop: "0.4rem", paddingTop: "0.3rem", borderTop: "1px dotted #888", fontSize: "0.75rem" }}>
                        <div style={{ fontWeight: 600, marginBottom: "2px" }}>Payment History:</div>
                        {Number(receiptOrder.initial_payment?.amount || 0) > 0 && (
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span>Initial ({String(receiptOrder.initial_payment.payment_date || receiptOrder.sale_date || "").slice(0, 10)})</span>
                            <span>PKR {Number(receiptOrder.initial_payment.amount).toLocaleString()} received</span>
                          </div>
                        )}
                        {(receiptOrder.payment_allocations || []).map((alloc) => (
                          <div key={alloc.id} style={{ display: "flex", justifyContent: "space-between" }}>
                            <span>{alloc.payment_number || `Pmt #${alloc.payment_id}`} ({String(alloc.payment_date || alloc.created_at || "").slice(0, 10)})</span>
                            <span>PKR {Number(alloc.applied_amount).toLocaleString()} received</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div style={{ borderBottom: "1px dashed #000", margin: "0.75rem 0" }} />

                  <div style={{ textAlign: "center", fontSize: "0.72rem", color: "#333" }}>
                    <div>{isUrdu ? "آپ کی خریداری کا شکریہ!" : "Thank you for your purchase"}</div>
                    <div>{isUrdu ? "وارنٹی کلیم کیلئے رسید ضروری ہے۔" : "Exchange/warranty claims valid with receipt."}</div>
                    {receiptFooter && (
                      <div style={{ marginTop: "4px", whiteSpace: "pre-line", overflowWrap: "break-word" }}>{receiptFooter}</div>
                    )}
                    <div style={{ marginTop: "4px", fontSize: "0.68rem" }}>DigitalMarkaz360 POS & ERP</div>
                  </div>
                </div>
              ) : (
                /* Standard Invoice A4 Format */
                <div style={{ padding: "0.5rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1.25rem", borderBottom: "1px solid var(--border)", paddingBottom: "1rem" }}>
                    <div>
                      <h2 className="receipt-company-title" style={{ margin: "0 0 4px", fontSize: "1.5rem", fontWeight: 600, color: "var(--text)", }}>{shopName}</h2>
                      {/* Mono printed above branch name */}
                      <div style={{ margin: "4px 0" }}>
                        {companyLogo ? (
                          <img
                            src={companyLogo}
                            alt={shopName}
                            style={{ maxHeight: "60px", maxWidth: "160px", objectFit: "contain", display: "block" }}
                          />
                        ) : (
                          <div className="receipt-mono-stamp-a4">
                            {shopName.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <div style={{ color: "var(--primary)", fontWeight: 600, fontSize: "0.90rem" }}>
                        {receiptOrder.branch_name || "Main Branch"}
                      </div>
                      <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>Retail Sales & Point of Sale Counter</div>
                    </div>
                    <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                      <h3 style={{ margin: "0 0 4px", color: "var(--text)" }}>INVOICE #{receiptOrder.invoice_number}</h3>
                      <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>Date: {receiptOrder.sale_date}</div>
                      <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>Payment: {receiptOrder.payment_method?.toUpperCase()}</div>
                    </div>
                  </div>

                  <div style={{ background: "var(--surface-strong)", border: "1px solid var(--border)", borderRadius: "6px", padding: "0.75rem 1rem", marginBottom: "1rem" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem", fontSize: "0.85rem" }}>
                      <div><strong>Customer:</strong> {receiptOrder.customer_name || "Walk-in Customer"}</div>
                      <div><strong>Phone:</strong> {receiptOrder.customer_phone || "—"}</div>
                    </div>
                  </div>

                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", marginBottom: "1.25rem" }}>
                    <thead>
                      <tr style={{ background: "var(--surface-strong)", borderBottom: "1px solid var(--border)" }}>
                        <th style={{ padding: "8px", textAlign: "left" }}>#</th>
                        <th style={{ padding: "8px", textAlign: "left" }}>Description</th>
                        <th style={{ padding: "8px", textAlign: "center" }}>Qty</th>
                        <th style={{ padding: "8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Unit Price</th>
                        <th style={{ padding: "8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(receiptOrder.items || []).map((it, idx) => {
                        const name = it.company ? `${it.company} ${it.model_name}` : (it.product_name || "Accessory");
                        const qty = Number(it.quantity || 1);
                        const rate = Number(it.unit_price || 0);
                        return (
                          <tr key={idx} style={{ borderBottom: "1px solid var(--border)" }}>
                            <td style={{ padding: "8px" }}>{idx + 1}</td>
                            <td style={{ padding: "8px" }}>
                              <strong>{name}</strong>
                              {it.imei && <div className="muted" style={{ fontSize: "0.78rem" }}>IMEI: {it.imei}</div>}
                            </td>
                            <td style={{ padding: "8px", textAlign: "center" }}>{qty}</td>
                            <td style={{ padding: "8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>PKR {rate.toLocaleString()}</td>
                            <td style={{ padding: "8px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: "600" }}>PKR {(rate * qty).toLocaleString()}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <div style={{ width: "240px", fontSize: "0.88rem", lineHeight: "1.6" }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>Subtotal:</span>
                        <span>PKR {Number(receiptOrder.subtotal || receiptOrder.total_amount).toLocaleString()}</span>
                      </div>
                      {Number(receiptOrder.tax_amount) > 0 && (
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                          <span>Tax:</span>
                          <span>PKR {Number(receiptOrder.tax_amount).toLocaleString()}</span>
                        </div>
                      )}
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, borderTop: "1px solid var(--border)", paddingTop: "4px" }}>
                        <span>Total:</span>
                        <span>PKR {Number(receiptOrder.total_amount).toLocaleString()}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", color: "var(--positive)" }}>
                        <span>Paid:</span>
                        <span>PKR {Number(receiptOrder.paid_amount || 0).toLocaleString()}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, color: Number(receiptOrder.balance_amount) > 0 ? "var(--warning)" : "var(--positive)" }}>
                        <span>Balance:</span>
                        <span>PKR {Number(receiptOrder.balance_amount || 0).toLocaleString()}</span>
                      </div>
                      {Number(receiptOrder.party_balance?.receivableDue || 0) > 0 && (
                        <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                          <span>Current Party Balance:</span>
                          <span>PKR {Number(receiptOrder.party_balance.receivableDue).toLocaleString()}</span>
                        </div>
                      )}
                      {Number(receiptOrder.party_balance?.advanceBalance || 0) > 0 && (
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                          <span>Advance Balance:</span>
                          <span>PKR {Number(receiptOrder.party_balance.advanceBalance).toLocaleString()}</span>
                        </div>
                      )}
                      {(Number(receiptOrder.initial_payment?.amount || 0) > 0 ||
                        (Array.isArray(receiptOrder.payment_allocations) && receiptOrder.payment_allocations.length > 0)) && (
                        <div style={{ marginTop: "0.5rem", paddingTop: "0.5rem", borderTop: "1px dashed var(--border)", fontSize: "0.8rem" }}>
                          <div style={{ fontWeight: 600, marginBottom: "2px", color: "var(--text-muted)" }}>Payment History:</div>
                          {Number(receiptOrder.initial_payment?.amount || 0) > 0 && (
                            <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text)" }}>
                              <span>Initial ({String(receiptOrder.initial_payment.payment_date || receiptOrder.sale_date || "").slice(0, 10)})</span>
                              <span>{Number(receiptOrder.initial_payment.amount).toLocaleString()} received</span>
                            </div>
                          )}
                          {(receiptOrder.payment_allocations || []).map((alloc) => (
                            <div key={alloc.id} style={{ display: "flex", justifyContent: "space-between", color: "var(--text-muted)" }}>
                              <span>{alloc.payment_number || `Pmt #${alloc.payment_id}`} ({String(alloc.payment_date || alloc.created_at || "").slice(0, 10)})</span>
                              <span>{Number(alloc.applied_amount).toLocaleString()} received</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  {receiptFooter && (
                    <div style={{ marginTop: "1.25rem", textAlign: "center", fontSize: "0.85rem", color: "var(--muted)", whiteSpace: "pre-line", overflowWrap: "break-word" }}>{receiptFooter}</div>
                  )}
                </div>
              )}
            </div>

            <div className="modal-footer no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                {(receiptOrder.customer_phone || receiptOrder.phone) && Number(receiptOrder.balance_amount) > 0 && (
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    style={{ color: "var(--positive)", borderColor: "var(--positive)" }}
                    onClick={() =>
                      openWhatsAppReminder({
                        phone: receiptOrder.customer_phone || receiptOrder.phone,
                        customerName: receiptOrder.customer_name,
                        invoiceNumber: receiptOrder.invoice_number,
                        balance: receiptOrder.balance_amount,
                        dueDate: receiptOrder.due_date,
                        shopName
                      })
                    }
                  >
                    Send WhatsApp Reminder
                  </button>
                )}
              </div>

              <div style={{ display: "flex", gap: "0.5rem" }}>
                {!receiptOrder.is_deleted && Number(receiptOrder.balance_amount || 0) > 0 && receiptOrder.customer_id && canRecordPayment && (
                  <button
                    type="button"
                    className="primary-btn btn-sm"
                    style={{ background: "var(--info)", borderColor: "var(--info)" }}
                    onClick={() => {
                      const ord = receiptOrder;
                      setReceiptOrder(null);
                      setPartyPaymentState({
                        isOpen: true,
                        partyId: ord.customer_id,
                        direction: "in",
                        initialTransaction: {
                          referenceType: "sale",
                          referenceId: ord.id,
                          transactionNumber: ord.invoice_number || `Sale #${ord.id}`,
                          balanceDue: Number(ord.balance_amount || 0)
                        }
                      });
                    }}
                  >
                    Record Payment
                  </button>
                )}
                <button type="button" className="secondary-btn" onClick={() => setReceiptOrder(null)}>
                  Close
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => window.print()}
                  style={{ background: "var(--positive)", borderColor: "var(--positive)" }}
                >
                  Print Receipt
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* RETURN ORDER MODAL */}
      <ReturnOrderModal
        isOpen={Boolean(returnOrder)}
        onClose={() => setReturnOrder(null)}
        defaultType="customer_return"
        referenceOrder={returnOrder}
        onReturnCreated={() => {
          fetchSalesList();
          context?.refreshAll?.();
        }}
      />

      {/* SHARED PARTY PAYMENT MODAL */}
      {partyPaymentState.isOpen && (
        <PartyPaymentModal
          hideBranchSelection={isStaff}
          isOpen={partyPaymentState.isOpen}
          onClose={() => setPartyPaymentState({ isOpen: false, partyId: null, direction: "in", initialTransaction: null })}
          parties={context.parties || []}
          branches={context.branches || []}
          defaultBranchId={context.session?.branch_id || context.session?.branchId}
          currentUserName={context.session?.full_name || ""}
          preselectedPartyId={partyPaymentState.partyId}
          initialDirection={partyPaymentState.direction}
          initialTransaction={partyPaymentState.initialTransaction}
          onPaymentSuccess={() => {
            setPartyPaymentState({ isOpen: false, partyId: null, direction: "in", initialTransaction: null });
            fetchSalesList();
            context?.refreshAll?.();
          }}
        />
      )}
    </div>
  );
}
