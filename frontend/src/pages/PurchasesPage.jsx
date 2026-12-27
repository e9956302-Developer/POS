import { useMemo, useState, useRef, useEffect, useCallback } from "react";
import { isSingleBranchStaff } from "../utils/roles.js";
import { api } from "../api.js";
import { LineItemScanner } from "../components/LineItemScanner.jsx";
import { UniversalEntryRow } from "../components/UniversalEntryRow.jsx";
import { SectionCard } from "../components/SectionCard.jsx";
import { PhoneQRTagModal } from "../components/PhoneQRTagModal.jsx";
import { SearchableSelect } from "../components/SearchableSelect.jsx";
import { PaginationBar } from "../components/PaginationBar.jsx";
import { SortableTh, useTableSort } from "../components/SortableTh.jsx";
import { QuickAddProductModal } from "../components/QuickAddProductModal.jsx";
import { QuickAddModelModal } from "../components/QuickAddModelModal.jsx";
import { ReceiptModal } from "../components/ReceiptModal.jsx";
import { ReturnOrderModal } from "../components/ReturnOrderModal.jsx";
import { TableActionButton } from "../components/TableActionColumn.jsx";
import { PartyPaymentModal } from "../components/PartyPaymentModal.jsx";
import { useLanguage } from "../context/LanguageContext.jsx";
import { stripTrailingZeros } from "../utils/numberFormat.js";
import { Banknote, Check, ClipboardList, Info, Landmark, Lock, PenLine, Pencil, Receipt, Redo2, Smartphone, Trash2, TriangleAlert, X } from "lucide-react";

function formatCnic(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 13);
  if (digits.length <= 5) return digits;
  if (digits.length <= 12) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12, 13)}`;
}
const CNIC_REGEX = /^(\d{5}-\d{7}-\d{1}|\d{13})$/;
const PAYMENT_MODES = ["cash", "bank_transfer", "mobile_wallet", "cheque"];

function initialForm(defaultBranchId) {
  return {
    branchId: defaultBranchId || "",
    vendorId: "",
    purchaserName: "",
    purchaserCnic: "",
    purchaseDate: new Date().toISOString().slice(0, 10),
    paymentMethod: "cash",
    discountAmount: 0,
    taxAmount: 0,
    paidAmount: 0,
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

export function PurchasesPage({ context = {}, activeSubPage, onNavigateSubPage }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const { t, isRtl, language, formatCurrency } = useLanguage();
  const isUrdu = language === "ur";
  const defaultBranchId = context?.session?.branch_id || context?.session?.branchId || "";
  const [form, setForm] = useState(initialForm(defaultBranchId));
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [hasAttemptedEditSubmit, setHasAttemptedEditSubmit] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [showQRModal, setShowQRModal] = useState(false);
  const [qrItems, setQrItems] = useState([]);
  const [activeTab, setActiveTab] = useState(() => {
    if (activeSubPage === "history") return "history";
    return "new";
  }); // "new" | "history"

  // Universal Combobox Scanner & Intake States (matching SalesPage)
  const [universalScanInput, setUniversalScanInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [awaitingPhoneModel, setAwaitingPhoneModel] = useState(null); // { modelId, name, modelTitle, unitCost }
  const scannerInputRef = useRef(null);
  const singleImeiInputRef = scannerInputRef; // backward compatibility
  const comboboxContainerRef = useRef(null);
  const debounceTimerRef = useRef(null);

  const [selectedPhoneModelId, setSelectedPhoneModelId] = useState("");
  const [phoneUnitCost, setPhoneUnitCost] = useState("");
  const [singleImeiInput, setSingleImeiInput] = useState("");
  const [bulkImeiText, setBulkImeiText] = useState("");
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [productQty, setProductQty] = useState("1");
  const [productUnitCost, setProductUnitCost] = useState("");
  const [showQuickProductModal, setShowQuickProductModal] = useState(false);
  const [showQuickModelModal, setShowQuickModelModal] = useState(false);

  const [productsList, setProductsList] = useState(context?.products || []);
  const [modelsList, setModelsList] = useState(context?.models || []);

  // Purchases History State
  const [purchasesList, setPurchasesList] = useState([]);
  const [isLoadingPurchases, setIsLoadingPurchases] = useState(false);
  const [search, setSearch] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Edit Purchase Modal State
  const [editModalOrder, setEditModalOrder] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState("");

  // Delete / Void Modal State
  const [deleteModalOrder, setDeleteModalOrder] = useState(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // Receipt Modal State
  const [receiptPurchase, setReceiptPurchase] = useState(null);
  const [lastSavedPurchase, setLastSavedPurchase] = useState(null);
  const [returnPurchaseOrder, setReturnPurchaseOrder] = useState(null);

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

  // Permissions
  const canCreate = context.can ? context.can("purchases", "create") : true;
  const canEdit = context.can ? context.can("purchases", "edit") : true;
  const canDelete = context.can ? context.can("purchases", "delete") : true;
  const canView = context.can ? context.can("purchases", "view") : true;
  const canRecordPayment = context?.can
    ? (context.can("invoices", "payment") ||
       context.can("parties", "create") ||
       context.can("purchases", "create") ||
       context.can("cash_register", "create"))
    : true;

  // Party Payment Modal State
  const [partyPaymentState, setPartyPaymentState] = useState({
    isOpen: false,
    partyId: null,
    direction: "out",
    initialTransaction: null
  });

  const vendorInputRef = useRef(null);
  const purchaserNameInputRef = useRef(null);
  const purchaserCnicInputRef = useRef(null);
  const purchaseDateInputRef = useRef(null);
  const firstFieldRef = useRef(null);
  const branchSelectRef = firstFieldRef;
  const formRef = useRef(null);
  const paidAmountInputRef = useRef(null);
  const discountInputRef = useRef(null);
  const taxInputRef = useRef(null);
  const dueDateInputRef = useRef(null);
  const saveButtonRef = useRef(null);
  const paymentMethodRefs = useRef({});
  const [highlightedPaymentMethod, setHighlightedPaymentMethod] = useState("cash");
  const [stagedEntryItem, setStagedEntryItem] = useState(null);
  const [showNotes, setShowNotes] = useState(false);
  const [focusedRowIndex, setFocusedRowIndex] = useState(0);

  const focusUniversalScanField = useCallback(() => {
    const doFocus = () => {
      let el = scannerInputRef.current;
      if (!el || typeof el.focus !== "function") {
        el = document.querySelector(".pos-scanner-input");
      }
      if (el && typeof el.focus === "function") {
        try {
          el.focus();
          el.select?.();
        } catch {}
      }
    };
    doFocus();
    requestAnimationFrame(doFocus);
    setTimeout(doFocus, 30);
    setTimeout(doFocus, 80);
    setTimeout(doFocus, 150);
  }, []);

  const handleVendorNext = useCallback((e) => {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    setTimeout(() => {
      const purchaserInput = document.querySelector("#purchase-purchaser-name");
      if (purchaserInput && typeof purchaserInput.focus === "function") {
        purchaserInput.focus();
        try { purchaserInput.select?.(); } catch {}
      } else if (purchaseDateInputRef.current) {
        purchaseDateInputRef.current.focus();
      }
    }, 40);
  }, []);

  const focusVendorField = useCallback(() => {
    const doFocus = () => {
      let el = vendorInputRef.current;
      if (!el || typeof el.focus !== "function") {
        el = document.querySelector("#purchase-vendor-select");
      }
      if (el && typeof el.focus === "function") {
        try {
          el.focus();
          el.select?.();
        } catch {}
      }
    };
    doFocus();
    requestAnimationFrame(doFocus);
    setTimeout(doFocus, 30);
    setTimeout(doFocus, 80);
    setTimeout(doFocus, 150);
  }, []);

  // Default focus on Vendor / Supplier Field on mount and tab change
  useEffect(() => {
    if (activeTab === "new") {
      focusUniversalScanField();
      const timer = setTimeout(() => {
        focusVendorField();
      }, 70);
      return () => clearTimeout(timer);
    }
  }, [activeTab, focusVendorField, focusUniversalScanField]);

  const focusPaymentMethod = useCallback((modeToFocus) => {
    const targetMode = modeToFocus || form.paymentMethod || "cash";
    setHighlightedPaymentMethod(targetMode);
    const btn = paymentMethodRefs.current[targetMode];
    if (btn && typeof btn.focus === "function") {
      btn.focus();
    }
  }, [form.paymentMethod]);

  const handlePaymentMethodKeyDown = (e, currentMode) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const curr = highlightedPaymentMethod || currentMode;
      const idx = PAYMENT_MODES.indexOf(curr);
      const nextIdx = (idx - 1 + PAYMENT_MODES.length) % PAYMENT_MODES.length;
      const nextMode = PAYMENT_MODES[nextIdx];
      setHighlightedPaymentMethod(nextMode);
      paymentMethodRefs.current[nextMode]?.focus();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      const curr = highlightedPaymentMethod || currentMode;
      const idx = PAYMENT_MODES.indexOf(curr);
      const nextIdx = (idx + 1) % PAYMENT_MODES.length;
      const nextMode = PAYMENT_MODES[nextIdx];
      setHighlightedPaymentMethod(nextMode);
      paymentMethodRefs.current[nextMode]?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosenMode = highlightedPaymentMethod || currentMode;
      setForm((prev) => ({ ...prev, paymentMethod: chosenMode }));
      if (paidAmountInputRef.current) {
        paidAmountInputRef.current.focus();
        paidAmountInputRef.current.select?.();
      }
    }
  };

  // Global Keyboard shortcuts: F2, Ctrl+Enter, F8, F9, F10
  // ONLY THESE FOUR EXIST ON THIS PAGE
  useEffect(() => {
    if (activeTab !== "new") return;
    const handleKeyDown = (e) => {
      // Intercept and prevent browser defaults for F8, F9, F10 while page is open
      if (e.key === "F8" || e.key === "F9" || e.key === "F10") {
        e.preventDefault();
      }

      // Disabled while any modal is open
      const isModalOpen = Boolean(
        showQuickProductModal ||
        showQuickModelModal ||
        showQRModal ||
        editModalOrder ||
        deleteModalOrder ||
        receiptPurchase ||
        returnPurchaseOrder ||
        document.querySelector(".modal-backdrop, .modal-dialog, .pos-modal-overlay, dialog[open]")
      );
      if (isModalOpen) return;

      if (e.key === "F8") {
        focusUniversalScanField();
        scannerInputRef.current?.select?.();
      } else if (e.key === "F9") {
        if (discountInputRef.current) {
          discountInputRef.current.focus();
          discountInputRef.current.select?.();
        }
      } else if (e.key === "F10") {
        focusPaymentMethod();
      } else if (e.key === "F2" || ((e.ctrlKey || e.metaKey) && e.key === "Enter")) {
        e.preventDefault();
        if (formRef.current) {
          if (typeof formRef.current.requestSubmit === "function") {
            formRef.current.requestSubmit();
          } else {
            handleSubmit(e);
          }
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeTab,
    focusUniversalScanField,
    focusPaymentMethod,
    showQuickProductModal,
    showQuickModelModal,
    showQRModal,
    editModalOrder,
    deleteModalOrder,
    receiptPurchase,
    returnPurchaseOrder
  ]);

  const availableProducts = useMemo(() => {
    if (Array.isArray(productsList) && productsList.length > 0) return productsList;
    if (Array.isArray(context?.products) && context.products.length > 0) return context.products;
    return [];
  }, [context?.products, productsList]);

  const availableModels = useMemo(() => {
    if (Array.isArray(modelsList) && modelsList.length > 0) return modelsList;
    if (Array.isArray(context?.models) && context.models.length > 0) return context.models;
    return [];
  }, [context?.models, modelsList]);

  const availableBranches = useMemo(() => {
    if (Array.isArray(context?.branches) && context.branches.length > 0) return context.branches;
    return [];
  }, [context?.branches]);

  // Universal Live Search Results: ranked per ADDENDUM specification
  const searchResults = useMemo(() => {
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
      const cost = Number(p.cost_price ?? p.sale_price ?? 0);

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
          cost,
          stock,
          stockLabel: isUrdu ? `موجودہ اسٹاک: ${stock}` : `Current stock: ${stock}`,
          isBarcodeMatch,
          rank,
          rawItem: p
        });
      }
    });

    // 2. Mobile Handset Models (availableModels)
    (availableModels || []).forEach((m) => {
      const fullName = `${m.company || ""} ${m.model_name || ""}${m.variant ? ` (${m.variant})` : ""}${m.storage ? ` • ${m.storage}` : ""}${m.color ? ` • ${m.color}` : ""}`.trim() || m.model_name || "Phone Model";
      const nameLower = fullName.toLowerCase();
      const cost = Number(m.cost_price || m.unit_cost || 0);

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
          cost,
          stockLabel: isUrdu ? "فون ماڈل" : "Phone Model",
          isBarcodeMatch: false,
          rank,
          rawItem: m
        });
      }
    });

    // Sort order:
    // 1. Exact barcode/SKU match pinned at TOP
    // 2. Higher rank first
    // 3. Name comparison
    results.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return a.name.localeCompare(b.name);
    });

    return results.slice(0, 10);
  }, [debouncedQuery, availableProducts, availableModels, isUrdu]);

  useEffect(() => {
    if (Array.isArray(context?.products) && context.products.length > 0) {
      setProductsList(context.products);
    }
  }, [context?.products]);

  useEffect(() => {
    if (Array.isArray(context?.models) && context.models.length > 0) {
      setModelsList(context.models);
    }
  }, [context?.models]);

  useEffect(() => {
    let isMounted = true;
    api.products()
      .then((rows) => {
        if (isMounted && Array.isArray(rows)) {
          setProductsList(rows);
          if (context?.setProducts) context.setProducts(rows);
        }
      })
      .catch((err) => {
        console.error("Failed to load products in PurchasesPage:", err);
      });
    return () => { isMounted = false; };
  }, [context?.session?.branch_id]);

  useEffect(() => {
    let isMounted = true;
    api.models()
      .then((rows) => {
        if (isMounted && Array.isArray(rows)) {
          setModelsList(rows);
          if (context?.setModels) context.setModels(rows);
        }
      })
      .catch((err) => {
        console.error("Failed to load models in PurchasesPage:", err);
      });
    return () => { isMounted = false; };
  }, []);

  // Ensure default branch is set when available
  useEffect(() => {
    if (!form.branchId && (defaultBranchId || (availableBranches.length > 0 ? String(availableBranches[0].id) : ""))) {
      setForm((prev) => ({
        ...prev,
        branchId: defaultBranchId || (availableBranches.length > 0 ? String(availableBranches[0].id) : "")
      }));
    }
  }, [defaultBranchId, availableBranches, form.branchId]);

  const loadPurchases = useCallback(async () => {
    if (!canView) return;
    setIsLoadingPurchases(true);
    try {
      const data = await api.purchases();
      setPurchasesList(Array.isArray(data) ? data : (data.purchases || []));
    } catch (err) {
      console.error("Failed to load purchases history:", err);
    } finally {
      setIsLoadingPurchases(false);
    }
  }, [canView]);

  useEffect(() => {
    loadPurchases();
  }, [loadPurchases, context?.session?.branch_id]);

  // Keep activeTab in sync with activeSubPage from sidebar navigation
  useEffect(() => {
    if (activeSubPage) {
      const target = activeSubPage === "history" ? "history" : "new";
      setActiveTab(target);
      if (target === "history") {
        loadPurchases();
      }
    }
  }, [activeSubPage, loadPurchases]);

  const shopName = context?.companyName || context?.session?.business_name || context?.session?.businessName || "DigitalMarkaz360";
  const companyLogo = context?.companyLogo || context?.session?.business_logo || context?.session?.logo_url || context?.session?.businessLogo || (typeof window !== "undefined" && window.__POS_COMPANY_LOGO__) || null;

  const vendorOptions = useMemo(
    () => (context?.parties || []).filter((party) => party.party_type === "vendor" || party.party_type === "both"),
    [context?.parties]
  );

  function handleVendorChange(e) {
    const vId = e.target.value;
    setForm((prev) => ({
      ...prev,
      vendorId: vId,
      purchaserName: vId ? "" : (prev.vendorId ? "" : prev.purchaserName),
      purchaserCnic: vId ? "" : (prev.vendorId ? "" : prev.purchaserCnic)
    }));
  }

  // Live calculation for Record New Purchase form
  const subtotal = useMemo(() => {
    return (form.items || []).reduce((sum, item) => {
      const isProduct = item.itemType === "product" || Boolean(item.productId);
      const qty = isProduct ? Number(item.quantity || 1) : 1;
      const rate = Number(item.unitCost || 0);
      return sum + (qty * rate);
    }, 0);
  }, [form.items]);

  const purchaseCounts = useMemo(() => {
    let phones = 0;
    let accessories = 0;
    (form.items || []).forEach((it) => {
      if (it.itemType === "handset" || it.imei) phones += 1;
      else accessories += Number(it.quantity || 1);
    });
    return { total: (form.items || []).length, phones, accessories };
  }, [form.items]);

  const discountVal = Number(form.discountAmount || 0);
  const taxVal = Number(form.taxAmount || 0);
  const netAmount = subtotal - discountVal + taxVal;
  const paidVal = Number(form.paidAmount || 0);
  const balanceAmount = netAmount - paidVal;
  const todayStr = new Date().toISOString().slice(0, 10);

  // Clear Due Date if Balance becomes 0, prefill today + 30 days when balance becomes > 0
  useEffect(() => {
    if (balanceAmount <= 0 && form.dueDate) {
      setForm((prev) => ({ ...prev, dueDate: "" }));
    } else if (balanceAmount > 0 && !form.dueDate) {
      const d = new Date();
      d.setDate(d.getDate() + 30);
      const plus30 = d.toISOString().slice(0, 10);
      setForm((prev) => ({ ...prev, dueDate: plus30 }));
    }
  }, [balanceAmount, form.dueDate]);

  // Adjust paid amount if Net Amount decreases below paid amount
  useEffect(() => {
    if (form.paidAmount !== "" && Number(form.paidAmount) > netAmount) {
      setForm((prev) => ({ ...prev, paidAmount: netAmount }));
    }
  }, [netAmount]);

  const handlePaidAmountChange = (e) => {
    const raw = e.target.value;
    if (raw === "") {
      setForm((prev) => ({ ...prev, paidAmount: "" }));
      setError("");
      return;
    }
    const val = Number(raw);
    if (val > netAmount) {
      setForm((prev) => ({ ...prev, paidAmount: netAmount }));
      setError(`Paid Amount (PKR ${val.toLocaleString()}) cannot exceed Net Amount (PKR ${netAmount.toLocaleString()}) — capped at Net Amount`);
    } else {
      setForm((prev) => ({ ...prev, paidAmount: Math.max(0, val) }));
      setError("");
    }
  };

  const handleExactNet = () => {
    setForm((prev) => ({ ...prev, paidAmount: netAmount }));
    setError("");
  };

  const handleDiscountChange = (e) => {
    const raw = e.target.value;
    if (raw === "") {
      const newNet = Math.max(0, subtotal + Number(form.taxAmount || 0));
      setForm((prev) => ({
        ...prev,
        discountAmount: "",
        paidAmount: newNet
      }));
      setError("");
      return;
    }
    let val = Number(raw);
    if (isNaN(val) || val < 0) val = 0;
    if (val > subtotal) val = subtotal;
    const newNet = Math.max(0, subtotal - val + Number(form.taxAmount || 0));
    setForm((prev) => ({
      ...prev,
      discountAmount: val,
      paidAmount: newNet
    }));
    setError("");
  };

  const handleTaxChange = (e) => {
    const raw = e.target.value;
    if (raw === "") {
      setForm((prev) => ({ ...prev, taxAmount: "" }));
      return;
    }
    let val = Number(raw);
    if (isNaN(val) || val < 0) val = 0;
    setForm((prev) => ({ ...prev, taxAmount: val }));
  };

  // Inline error conditions
  const discountError = discountVal < 0
    ? "Discount cannot be negative"
    : (discountVal > subtotal ? "Discount cannot be more than Subtotal" : "");

  const paidError = paidVal < 0
    ? "Paid Amount cannot be negative"
    : (paidVal > netAmount ? "Paid Amount cannot be more than Net Amount" : "");

  const dueDateError = balanceAmount > 0
    ? (!form.dueDate
        ? (hasAttemptedSubmit ? "Due Date is required when a balance is due" : "")
        : (form.dueDate < todayStr ? "Due Date cannot be in the past" : ""))
    : "";

  const purchaserNameError = !form.vendorId
    ? (!form.purchaserName?.trim() && hasAttemptedSubmit ? "Purchaser Name is required" : "")
    : "";

  const purchaserCnicError = !form.vendorId
    ? (!form.purchaserCnic?.trim()
        ? (hasAttemptedSubmit ? "Purchaser CNIC is required" : "")
        : (!CNIC_REGEX.test(form.purchaserCnic.trim()) ? "Invalid CNIC format. Expected format: 12345-1234567-1 or 13 digits" : ""))
    : "";

  // Helper to add simple product into purchase cart
  function addProductToCart(product, customCost = null, customQty = 1) {
    const prodId = product?.id || product?.productId;
    if (!product || !prodId) return;
    setError("");
    const rawCost = customCost !== null ? Number(customCost) : Number(product.cost_price ?? product.sale_price ?? 0);
    const cost = stripTrailingZeros(rawCost);
    const qtyToAdd = Math.max(1, Number(customQty || 1));
    const existingIdx = (form.items || []).findIndex((it) => String(it.productId) === String(prodId));

    if (existingIdx >= 0) {
      setForm((prev) => ({
        ...prev,
        items: prev.items.map((it, idx) =>
          idx === existingIdx
            ? { ...it, quantity: Number(it.quantity || 1) + qtyToAdd, unitCost: cost !== "" ? cost : it.unitCost }
            : it
        )
      }));
    } else {
      setForm((prev) => ({
        ...prev,
        items: [
          ...(prev.items || []),
          {
            itemType: "product",
            productId: Number(prodId),
            productName: product.name || product.productName,
            categoryName: product.category_name || product.categoryName || "Accessory",
            quantity: qtyToAdd,
            unitCost: cost
          }
        ]
      }));
    }
    focusUniversalScanField();
  }

  // Helper to add handset IMEI into purchase cart
  function addPhoneToCart(model, imei, customCost = null) {
    if (!imei) return false;
    const cleanImei = String(imei).trim().replace(/\s+/g, "");
    if (cleanImei.length < 14 || cleanImei.length > 20) {
      setError(`Invalid IMEI (${cleanImei.length} digits). Standard IMEI is 15 digits.`);
      return false;
    }
    if ((form.items || []).some((it) => it.imei === cleanImei)) {
      setError(`IMEI ${cleanImei} is already added in this purchase order.`);
      return false;
    }

    const rawCost = customCost !== null ? Number(customCost) : Number(phoneUnitCost || model?.cost_price || model?.unitCost || 0);
    const cost = stripTrailingZeros(rawCost);
    const modelTitle = model
      ? (model.modelTitle || model.name || `${model.company || ""} ${model.model_name || ""}${model.variant ? ` (${model.variant})` : ""}${model.storage ? ` • ${model.storage}` : ""}${model.color ? ` • ${model.color}` : ""}`.trim())
      : "Mobile Handset";

    setForm((prev) => ({
      ...prev,
      items: [
        ...(prev.items || []),
        {
          itemType: "handset",
          modelId: Number(model?.modelId || model?.id || selectedPhoneModelId),
          modelTitle,
          imei: cleanImei,
          unitCost: cost,
          quantity: 1
        }
      ]
    }));
    focusUniversalScanField();
    return true;
  }

  // Combobox input change handler: debounces 200ms per keystroke
  function handleInputChange(e) {
    const val = e.target.value;
    setUniversalScanInput(val);
    setHighlightedIndex(-1);
    setSearchFailed(false);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    const trimmed = val.trim();
    if (trimmed.length >= 2) {
      setIsSearching(true);
      debounceTimerRef.current = setTimeout(() => {
        setDebouncedQuery(trimmed);
        setIsDropdownOpen(true);
        setIsSearching(false);
      }, 200);
    } else {
      setIsSearching(false);
      setDebouncedQuery("");
      setIsDropdownOpen(false);
    }
  }

  // Combobox keyboard navigation handler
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
      e.preventDefault();
      handleAddAction();
    }
  }

  // Unified Add / Enter action handler
  function handleAddAction() {
    if (isDropdownOpen && highlightedIndex >= 0 && highlightedIndex < searchResults.length) {
      const selected = searchResults[highlightedIndex];
      handleSelectItem(selected);
      return;
    }
    handleUniversalScan(universalScanInput);
  }

  // Row selection handler: adds product or prompts for phone model IMEI
  function handleSelectItem(item) {
    if (!item) return;

    if (item.itemType === "product") {
      addProductToCart(item.rawItem);
      setUniversalScanInput("");
      setDebouncedQuery("");
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setTimeout(() => scannerInputRef.current?.focus(), 50);
    } else if (item.itemType === "phone_model") {
      const m = item.rawItem;
      const initialCost = Number(m.cost_price || m.unit_cost || phoneUnitCost || 0);
      setAwaitingPhoneModel({
        modelId: m.id,
        name: item.name,
        modelTitle: item.name,
        company: m.company,
        model_name: m.model_name,
        unitCost: initialCost
      });
      if (initialCost > 0) {
        setPhoneUnitCost(String(initialCost));
      }
      setUniversalScanInput("");
      setDebouncedQuery("");
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setTimeout(() => scannerInputRef.current?.focus(), 50);
    }
  }

  // Unified Scanner Handler: handles Barcodes, QR tags, phone IMEIs, and fallback search
  async function handleUniversalScan(rawInput) {
    const raw = (rawInput || "").trim();
    if (!raw) return;

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    setIsSearching(false);
    setError("");

    // Case 1: If awaiting phone model IMEI scan
    if (awaitingPhoneModel) {
      let imeiCandidate = null;
      const qrMatch = raw.match(/IMEI[:=\s]+([0-9]{14,16})/i);
      if (qrMatch) {
        imeiCandidate = qrMatch[1];
      } else if (/^\d{14,16}$/.test(raw.replace(/\s+/g, ""))) {
        imeiCandidate = raw.replace(/\s+/g, "");
      }

      if (imeiCandidate) {
        const added = addPhoneToCart(awaitingPhoneModel, imeiCandidate, awaitingPhoneModel.unitCost || phoneUnitCost);
        if (added) {
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        } else {
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
      } else {
        setError(
          isUrdu
            ? `براہ کرم ماڈل "${awaitingPhoneModel.name}" کے لیے 15 ہندسوں کا IMEI یا QR اسکین کریں۔`
            : `Please scan or enter a 15-digit IMEI or QR tag for "${awaitingPhoneModel.name}".`
        );
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }
    }

    // Case 2: General Detection Pipeline
    // A. Check for printed QR Tag: e.g. "IMEI:354892019482019|MODEL:iPhone 13"
    let imeiCandidate = null;
    let modelNameInQr = null;
    const qrMatch = raw.match(/IMEI[:=\s]+([0-9]{14,16})/i);
    if (qrMatch) {
      imeiCandidate = qrMatch[1];
      const modelMatch = raw.match(/MODEL[:=\s]+([^|;]+)/i);
      if (modelMatch) {
        modelNameInQr = modelMatch[1].trim();
      }
    } else if (/^\d{14,16}$/.test(raw.replace(/\s+/g, ""))) {
      imeiCandidate = raw.replace(/\s+/g, "");
    }

    if (imeiCandidate) {
      let matchedModel = null;
      if (modelNameInQr) {
        matchedModel = (availableModels || []).find(
          (m) =>
            `${m.company || ""} ${m.model_name || ""}`.toLowerCase().includes(modelNameInQr.toLowerCase()) ||
            (m.model_name && m.model_name.toLowerCase().includes(modelNameInQr.toLowerCase()))
        );
      }

      if (!matchedModel) {
        try {
          const lookup = await api.imeiLookup(imeiCandidate);
          if (lookup && lookup.model_id) {
            matchedModel = (availableModels || []).find((m) => String(m.id) === String(lookup.model_id));
          }
        } catch (e) {
          // not found in lookup
        }
      }

      if (matchedModel) {
        const added = addPhoneToCart(matchedModel, imeiCandidate);
        if (added) {
          setUniversalScanInput("");
          setDebouncedQuery("");
          setIsDropdownOpen(false);
          setHighlightedIndex(-1);
          setTimeout(() => scannerInputRef.current?.focus(), 50);
          return;
        }
      } else {
        setError(
          isUrdu
            ? `آئی ایم ای آئی ${imeiCandidate} اسکین ہو گیا ہے۔ اس فون کو شامل کرنے کے لیے ماڈل تلاش یا منتخب کریں۔`
            : `IMEI ${imeiCandidate} scanned. Please search/select its mobile model to add it to this purchase.`
        );
        setDebouncedQuery("");
        setIsDropdownOpen(true);
        setTimeout(() => scannerInputRef.current?.focus(), 50);
        return;
      }
    }

    // B. Check for exact Accessory / Product Barcode or SKU match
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
      setTimeout(() => scannerInputRef.current?.focus(), 50);
      return;
    }

    // C. No exact match: open dropdown filtered by raw query text
    setDebouncedQuery(raw);
    setIsDropdownOpen(true);
    setHighlightedIndex(-1);
    setTimeout(() => scannerInputRef.current?.focus(), 50);
  }

  function handleAddSingleImei(e) {
    if (e) e.preventDefault();
    handleUniversalScan(singleImeiInput || universalScanInput);
  }

  function handleAddBulkImeis() {
    setError("");
    const targetModel = awaitingPhoneModel
      ? (availableModels || []).find((m) => String(m.id) === String(awaitingPhoneModel.modelId))
      : (availableModels || []).find((m) => String(m.id) === String(selectedPhoneModelId));

    if (!targetModel) {
      setError("Please select or search a Mobile Model before adding IMEIs.");
      return;
    }

    const cost = Number((awaitingPhoneModel && awaitingPhoneModel.unitCost) || phoneUnitCost || targetModel.cost_price || 0);
    if (cost <= 0) {
      setError("Please enter a valid Purchase Cost (PKR) for this batch of phones.");
      return;
    }

    const lines = bulkImeiText
      .split(/[\r\n,]+/)
      .map((l) => l.trim().replace(/\s+/g, ""))
      .filter((l) => l.length >= 14 && l.length <= 20);

    if (!lines.length) {
      setError("No valid 14-20 digit IMEIs found in the bulk paste box.");
      return;
    }

    const modelTitle = `${targetModel.company} ${targetModel.model_name}${targetModel.variant ? ` (${targetModel.variant})` : ""}${targetModel.storage ? ` • ${targetModel.storage}` : ""}${targetModel.color ? ` • ${targetModel.color}` : ""}`.trim() || "Mobile Handset";

    const currentImeis = new Set((form.items || []).map((it) => it.imei).filter(Boolean));
    const newItems = [];
    const duplicates = [];

    lines.forEach((imei) => {
      if (currentImeis.has(imei)) {
        duplicates.push(imei);
      } else {
        currentImeis.add(imei);
        newItems.push({
          itemType: "handset",
          modelId: Number(targetModel.id),
          modelTitle,
          imei,
          unitCost: cost,
          quantity: 1
        });
      }
    });

    if (newItems.length > 0) {
      setForm((prev) => ({
        ...prev,
        items: [...(prev.items || []), ...newItems]
      }));
      setBulkImeiText("");
      setShowBulkPaste(false);
      setMessage(`Added ${newItems.length} mobile handset(s) to purchase order.`);
    }

    if (duplicates.length > 0) {
      setError(`Skipped ${duplicates.length} duplicate IMEI(s) already in order: ${duplicates.slice(0, 3).join(", ")}...`);
    }
  }

  function handleAddProductItem(e) {
    if (e) e.preventDefault();
    if (!selectedProductId) {
      setError("Please select a product from the list.");
      return;
    }
    const prod = availableProducts.find((p) => String(p.id) === String(selectedProductId));
    if (prod) {
      addProductToCart(prod, productUnitCost);
      setSelectedProductId("");
      setProductQty("1");
      setProductUnitCost("");
    }
  }

  function updatePurchaseItemQty(index, newQty) {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it, idx) => (idx === index ? { ...it, quantity: newQty } : it))
    }));
  }

  function updatePurchaseItemCost(index, newCost) {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it, idx) => (idx === index ? { ...it, unitCost: newCost } : it))
    }));
  }

  function removePurchaseItem(index) {
    setForm((prev) => ({
      ...prev,
      items: prev.items.filter((_, idx) => idx !== index)
    }));
    focusUniversalScanField();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setHasAttemptedSubmit(true);
    if (!canCreate) {
      setError("Purchase creation restricted. Your account does not have permission to create purchases.");
      return;
    }
    setError("");
    setMessage("");

    // CHANGE 1 validation: Purchaser Name & CNIC when no vendor
    if (!form.vendorId) {
      if (!form.purchaserName || !form.purchaserName.trim()) {
        setError("Purchaser Name is required when no vendor is selected");
        return;
      }
      if (!form.purchaserCnic || !form.purchaserCnic.trim()) {
        setError("Purchaser CNIC is required when no vendor is selected");
        return;
      }
      if (!CNIC_REGEX.test(form.purchaserCnic.trim())) {
        setError("Invalid CNIC format. Expected format: 12345-1234567-1 or 13 digits");
        return;
      }
    }

    const purchaseItems = form.items
      .filter((item) => {
        if (item.itemType === "product" || item.productId) {
          return item.productId && item.unitCost;
        }
        return item.imei && item.modelId && item.unitCost;
      })
      .map((item) => {
        if (item.itemType === "product" || item.productId) {
          return {
            productId: Number(item.productId),
            quantity: Number(item.quantity || 1),
            unitCost: Number(item.unitCost)
          };
        }
        return {
          imei: item.imei.trim(),
          modelId: Number(item.modelId),
          unitCost: Number(item.unitCost)
        };
      });

    if (!purchaseItems.length) {
      setError("Please select at least one valid mobile handset (with model, IMEI and cost) or accessory (with quantity and cost)");
      return;
    }

    const imeis = purchaseItems.filter((item) => item.imei).map((item) => item.imei);
    const duplicateImeis = imeis.filter((imei, index) => imeis.indexOf(imei) !== index);
    if (duplicateImeis.length) {
      setError(`Duplicate IMEIs in form: ${[...new Set(duplicateImeis)].join(", ")}`);
      return;
    }

    // Amount validations
    if (discountVal < 0) {
      setError("Discount amount cannot be negative");
      return;
    }
    if (discountVal > subtotal) {
      setError("Discount cannot be more than Subtotal");
      return;
    }
    if (taxVal < 0) {
      setError("Tax amount cannot be negative");
      return;
    }
    if (paidVal < 0) {
      setError("Paid amount cannot be negative");
      return;
    }
    if (paidVal > netAmount) {
      setError("Paid Amount cannot be more than Net Amount");
      return;
    }

    // Due Date validation
    if (balanceAmount > 0) {
      if (!form.dueDate) {
        setError(isUrdu ? "بقایا رقم کے لیے آخری تاریخ منتخب کریں" : "Please select a due date for the remaining balance");
        if (dueDateInputRef.current) {
          dueDateInputRef.current.focus();
        }
        return;
      }
      if (form.dueDate < todayStr) {
        setError("Due Date cannot be in the past");
        if (dueDateInputRef.current) {
          dueDateInputRef.current.focus();
        }
        return;
      }
    }

    try {
      const saved = await api.createPurchase({
        branchId: Number(form.branchId),
        vendorId: form.vendorId ? Number(form.vendorId) : null,
        purchaserName: form.vendorId ? null : form.purchaserName.trim(),
        purchaserCnic: form.vendorId ? null : form.purchaserCnic.trim(),
        purchaseDate: form.purchaseDate,
        paymentMethod: form.paymentMethod,
        discountAmount: discountVal,
        taxAmount: taxVal,
        paidAmount: paidVal,
        dueDate: balanceAmount > 0 ? form.dueDate : null,
        notes: form.notes,
        items: purchaseItems
      });

      const phoneTags = purchaseItems
        .filter((item) => item.imei)
        .map((item) => {
          const model = (availableModels || []).find((m) => m.id === item.modelId);
          return {
            imei: item.imei,
            modelName: model ? `${model.company} ${model.model_name} ${model.variant || ""}` : "Mobile Handset",
            unitCost: item.unitCost,
            sellingPrice: model?.selling_price || 0
          };
        });

      if (phoneTags.length > 0) {
        setQrItems(phoneTags);
      }

      setMessage(`Purchase saved successfully: #${saved.invoice_number}`);
      setForm(initialForm(defaultBranchId));
      setHasAttemptedSubmit(false);
      context.refreshAll();
      loadPurchases();

      // Automatically open Thermal / A4 Purchase Receipt
      try {
        const fullPurchase = await api.getPurchase(saved.id);
        setReceiptPurchase(fullPurchase);
        setLastSavedPurchase(fullPurchase);
      } catch {
        const fallbackPurchase = {
          ...saved,
          items: saved?.items?.length ? saved.items : (form.items || []).map((it) => ({
            name: it.name || it.modelTitle || it.productName,
            model_name: it.name || it.modelTitle,
            product_name: it.productName || it.name,
            company: it.rawItem?.company,
            variant: it.rawItem?.variant,
            storage: it.rawItem?.storage,
            color: it.rawItem?.color,
            imei: it.imei,
            quantity: it.quantity || 1,
            unit_cost: it.unitCost,
            total: (it.unitCost || 0) * (it.quantity || 1)
          })),
          vendor_name: (availableVendors || []).find((v) => String(v.id) === String(form.vendorId))?.name || form.purchaserName || "Walk-in Supplier",
          branch_name: currentBranchName
        };
        setReceiptPurchase(fallbackPurchase);
        setLastSavedPurchase(fallbackPurchase);
      }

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
    } catch (submitError) {
      setError(submitError.message);
    }
  }

  // Open Purchase Receipt Modal
  async function handleOpenReceipt(purchase) {
    try {
      const full = await api.getPurchase(purchase.id);
      setReceiptPurchase(full);
    } catch {
      setReceiptPurchase(purchase);
    }
  }

  // Open Edit Purchase Modal
  async function handleOpenEditModal(purchase) {
    setEditError("");
    setHasAttemptedEditSubmit(false);
    try {
      const full = await api.getPurchase(purchase.id);
      const items = (full.items || []).map((it) => {
        if (it.product_id) {
          return {
            itemType: "product",
            productId: it.product_id,
            quantity: Number(it.quantity || 1),
            unitCost: Number(it.unit_cost || 0)
          };
        }
        return {
          itemType: "handset",
          imei: it.imei || "",
          modelId: it.model_id,
          unitCost: Number(it.unit_cost || 0),
          quantity: 1
        };
      });

      setEditForm({
        id: full.id,
        invoiceNumber: full.invoice_number,
        branchId: full.branch_id,
        vendorId: full.vendor_id ? String(full.vendor_id) : "",
        purchaserName: full.purchaser_name || "",
        purchaserCnic: full.purchaser_cnic || "",
        purchaseDate: String(full.purchase_date || "").slice(0, 10),
        paymentMethod: full.payment_method || "cash",
        discountAmount: Number(full.discount_amount || 0),
        taxAmount: Number(full.tax_amount || 0),
        paidAmount: Number(full.paid_amount || 0),
        dueDate: full.due_date ? String(full.due_date).slice(0, 10) : "",
        notes: full.notes || "",
        items: items.length > 0 ? items : [{ imei: "", modelId: "", productId: "", unitCost: "", quantity: 1 }]
      });
      setEditModalOrder(full);
    } catch (err) {
      setError("Failed to load purchase details for editing: " + err.message);
    }
  }

  // Edit Form Computed Values
  const editSubtotal = useMemo(() => {
    if (!editForm?.items) return 0;
    return editForm.items.reduce((sum, item) => {
      const isProduct = item.itemType === "product" || Boolean(item.productId);
      const qty = isProduct ? Number(item.quantity || 1) : 1;
      const rate = Number(item.unitCost || 0);
      return sum + (qty * rate);
    }, 0);
  }, [editForm?.items]);

  const editDiscountVal = Number(editForm?.discountAmount || 0);
  const editTaxVal = Number(editForm?.taxAmount || 0);
  const editNetAmount = editSubtotal - editDiscountVal + editTaxVal;
  const editPaidVal = Number(editForm?.paidAmount || 0);
  const editBalanceAmount = editNetAmount - editPaidVal;

  useEffect(() => {
    if (editForm && editBalanceAmount <= 0 && editForm.dueDate) {
      setEditForm((prev) => (prev ? { ...prev, dueDate: "" } : prev));
    }
  }, [editBalanceAmount, editForm?.dueDate]);

  const editDiscountError = editDiscountVal < 0
    ? "Discount cannot be negative"
    : (editDiscountVal > editSubtotal ? "Discount cannot be more than Subtotal" : "");

  const editPaidError = editPaidVal < 0
    ? "Paid Amount cannot be negative"
    : (editPaidVal > editNetAmount ? "Paid Amount cannot be more than Net Amount" : "");

  const editDueDateError = editBalanceAmount > 0
    ? (!editForm?.dueDate
        ? (hasAttemptedEditSubmit ? "Due Date is required when a balance is due" : "")
        : (editForm.dueDate < todayStr ? "Due Date cannot be in the past" : ""))
    : "";

  const editPurchaserNameError = editForm && !editForm.vendorId
    ? (!editForm.purchaserName?.trim() && hasAttemptedEditSubmit ? "Purchaser Name is required" : "")
    : "";

  const editPurchaserCnicError = editForm && !editForm.vendorId
    ? (!editForm.purchaserCnic?.trim()
        ? (hasAttemptedEditSubmit ? "Purchaser CNIC is required" : "")
        : (!CNIC_REGEX.test(editForm.purchaserCnic.trim()) ? "Invalid CNIC format. Expected format: 12345-1234567-1 or 13 digits" : ""))
    : "";

  async function handleSaveEdit(e) {
    e.preventDefault();
    setHasAttemptedEditSubmit(true);
    if (!canEdit) {
      setEditError("Edit restricted. Your account does not have permission to edit purchases.");
      return;
    }
    setEditError("");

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

    const items = (editForm.items || [])
      .filter((item) => {
        if (item.itemType === "product" || item.productId) {
          return item.productId && item.unitCost;
        }
        return item.imei && item.modelId && item.unitCost;
      })
      .map((item) => {
        if (item.itemType === "product" || item.productId) {
          return {
            productId: Number(item.productId),
            quantity: Number(item.quantity || 1),
            unitCost: Number(item.unitCost)
          };
        }
        return {
          imei: item.imei.trim(),
          modelId: Number(item.modelId),
          unitCost: Number(item.unitCost)
        };
      });

    if (!items.length) {
      setEditError("Please include at least one valid mobile handset or accessory item.");
      return;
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

    setIsSavingEdit(true);

    try {
      await api.updatePurchase(editForm.id, {
        vendorId: editForm.vendorId ? Number(editForm.vendorId) : null,
        purchaserName: editForm.vendorId ? null : editForm.purchaserName.trim(),
        purchaserCnic: editForm.vendorId ? null : editForm.purchaserCnic.trim(),
        purchaseDate: editForm.purchaseDate,
        paymentMethod: editForm.paymentMethod,
        discountAmount: editDiscountVal,
        taxAmount: editTaxVal,
        paidAmount: editPaidVal,
        dueDate: editBalanceAmount > 0 ? editForm.dueDate : null,
        notes: editForm.notes,
        items
      });

      setMessage(`Purchase #${editForm.invoiceNumber} updated successfully.`);
      setEditModalOrder(null);
      setEditForm(null);
      setHasAttemptedEditSubmit(false);
      context.refreshAll();
      loadPurchases();
    } catch (err) {
      setEditError(err.message || "Failed to update purchase");
    } finally {
      setIsSavingEdit(false);
    }
  }

  // Open Delete / Void Modal
  function handleOpenDeleteModal(purchase) {
    setDeleteError("");
    setDeleteReason("");
    setDeleteModalOrder(purchase);
  }

  async function handleConfirmDelete(e) {
    e.preventDefault();
    if (!canDelete) {
      setDeleteError("Delete restricted. Your account does not have permission to void purchases.");
      return;
    }
    if (!deleteReason.trim()) {
      setDeleteError("Please provide an audit reason for voiding this purchase order.");
      return;
    }
    setIsDeleting(true);
    setDeleteError("");

    try {
      await api.deletePurchase(deleteModalOrder.id, deleteReason.trim());
      setMessage(`Purchase #${deleteModalOrder.invoice_number} voided successfully.`);
      setDeleteModalOrder(null);
      setDeleteReason("");
      context.refreshAll();
      loadPurchases();
    } catch (err) {
      setDeleteError(err.message || "Failed to void purchase");
    } finally {
      setIsDeleting(false);
    }
  }

  // Filtered & Paginated Purchases List
  const filteredPurchases = useMemo(() => {
    return purchasesList.filter((p) => {
      if (branchFilter && String(p.branch_id) !== String(branchFilter)) return false;
      if (statusFilter === "deleted" && !p.is_deleted) return false;
      if (statusFilter === "active" && p.is_deleted) return false;

      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const matchesInv = p.invoice_number && p.invoice_number.toLowerCase().includes(q);
        const matchesVendor = p.vendor_name && p.vendor_name.toLowerCase().includes(q);
        const matchesNotes = p.notes && p.notes.toLowerCase().includes(q);
        if (!matchesInv && !matchesVendor && !matchesNotes) return false;
      }
      return true;
    });
  }, [purchasesList, branchFilter, statusFilter, search]);

  const purchaseSortAccessors = useMemo(() => ({
    invoice_number: (row) => row.invoice_number || "",
    purchase_date: (row) => row.purchase_date || "",
    vendor_name: (row) => row.vendor_name || row.purchaser_name || "Walk-in Vendor",
    branch_name: (row) => row.branch_name || "",
    total_amount: (row) => Number(row.total_amount || 0),
    paid_amount: (row) => Number(row.paid_amount || 0),
    balance_amount: (row) => Math.max(0, Number(row.total_amount || 0) - Number(row.paid_amount || 0)),
    status: (row) => {
      const balance = Math.max(0, Number(row.total_amount || 0) - Number(row.paid_amount || 0));
      return row.is_deleted ? "Voided" : balance <= 0 ? "Paid" : Number(row.paid_amount || 0) > 0 ? "Partially Paid" : "Unpaid";
    }
  }), []);
  const { sortedRows: sortedPurchases, sort: purchaseSort, toggleSort: togglePurchaseSort } =
    useTableSort(filteredPurchases, purchaseSortAccessors, () => setPage(1));

  const totalPages = Math.ceil(sortedPurchases.length / pageSize) || 1;
  const paginatedPurchases = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sortedPurchases.slice(start, start + pageSize);
  }, [sortedPurchases, page, pageSize]);

  // KPI Metrics Calculation (Matching SalesPage pattern)
  const purchaseMetrics = useMemo(() => {
    let grossPurchases = 0;
    let totalPaid = 0;
    let totalBalance = 0;
    let activeOrdersCount = 0;

    filteredPurchases.forEach((p) => {
      if (!p.is_deleted) {
        const total = Number(p.total_amount || 0);
        const paid = Number(p.paid_amount || 0);
        const bal = Math.max(0, total - paid);
        grossPurchases += total;
        totalPaid += paid;
        totalBalance += bal;
        activeOrdersCount += 1;
      }
    });

    return {
      activeCount: activeOrdersCount,
      grossPurchases,
      totalPaid,
      totalBalance
    };
  }, [filteredPurchases]);

  return (
    <>
      <span className="sr-only">{t("purchases.create_purchase", "Create Purchase")}</span>
      {/* Global alert messages */}
      {error ? <div className="alert error full-span">{error}</div> : null}
      {message ? (
        <div
          className="alert success full-span"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem", marginBottom: "1rem" }}
        >
          <span>{message}</span>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            {lastSavedPurchase && (
              <button
                type="button"
                className="secondary-btn btn-sm"
                onClick={() => handleOpenReceipt(lastSavedPurchase)}
                style={{ background: "var(--positive)", color: "var(--primary-contrast)", borderColor: "var(--positive)", padding: "4px 12px", fontSize: "0.85rem", fontWeight: 600 }}
              >
                Print Voucher #{lastSavedPurchase.invoice_number}
              </button>
            )}
            {qrItems.length > 0 && (
              <button
                type="button"
                className="primary-btn btn-sm"
                onClick={() => setShowQRModal(true)}
                style={{ background: "var(--positive)", borderColor: "var(--positive)", padding: "4px 12px", fontSize: "0.85rem" }}
              >
                {t("purchases.print_qr_tags", { count: qrItems.length })}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {/* 1. MODERN 2-COLUMN PURCHASE INWARD LAYOUT */}
      {activeTab === "new" && (
        <form onSubmit={handleSubmit} ref={formRef} className="pos-screen-layout purchase-counter-form">
          {/* LEFT COLUMN: Purchaser Info Row 1 & 2, Entry Row, and Products List */}
          <div className="purchase-left-column">
            {/* ROW 1: Supplier / Vendor Profile (flexes widest), Purchaser Name, Purchaser CNIC */}
            <div className="pos-purchase-row-1 purchase-vendor-row purchase-info-row purchase-info-row-1">
            {/* Supplier / Vendor Profile - flexes widest */}
            <div className={`vendor-row-item vendor-field-supplier ${form.vendorId ? "supplier-full-width" : ""}`}>
              <label htmlFor="purchase-vendor-select" className="vendor-row-label">
                {t("purchases.vendor_profile", "Supplier")}:
              </label>
              <div className="vendor-row-input-wrap">
                <SearchableSelect
                  id="purchase-vendor-select"
                  inputRef={vendorInputRef}
                  value={form.vendorId}
                  onChange={handleVendorChange}
                  onSelectNext={handleVendorNext}
                  placeholder={t("purchases.select_vendor", "Select vendor / walk in")}
                >
                  <option value="">{t("purchases.select_vendor", "Select vendor / walk in")}</option>
                  {(vendorOptions || []).map((vendor) => (
                    <option key={vendor.id} value={vendor.id}>
                      {vendor.name} {vendor.phone ? `(${vendor.phone})` : ""}
                    </option>
                  ))}
                </SearchableSelect>
              </div>
            </div>

            {/* Conditional Walk-In Purchaser Name & CNIC */}
            {!form.vendorId && (
              <>
                <div className="vendor-row-item vendor-field-purchaser">
                  <label htmlFor="purchase-purchaser-name" className="vendor-row-label">
                    {t("purchases.purchaser_name_label", "Purchaser Name")}: <span style={{ color: "var(--danger)" }}>*</span>
                  </label>
                  <div className="vendor-row-input-wrap">
                    <input
                      id="purchase-purchaser-name"
                      ref={purchaserNameInputRef}
                      type="text"
                      value={form.purchaserName}
                      onChange={(event) => setForm({ ...form, purchaserName: event.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                          e.preventDefault();
                          if (purchaserCnicInputRef.current) {
                            purchaserCnicInputRef.current.focus();
                            purchaserCnicInputRef.current.select?.();
                          } else if (purchaseDateInputRef.current) {
                            purchaseDateInputRef.current.focus();
                          }
                        } else if (e.key === "Tab" && e.shiftKey) {
                          e.preventDefault();
                          vendorInputRef.current?.focus();
                        }
                      }}
                      placeholder="e.g. Muhammad Ali"
                      required
                      className="vendor-row-input"
                    />
                    {purchaserNameError && (
                      <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.75rem", display: "block" }}>
                        {purchaserNameError}
                      </span>
                    )}
                  </div>
                </div>

                <div className="vendor-row-item vendor-field-cnic">
                  <label htmlFor="purchase-purchaser-cnic" className="vendor-row-label">
                    {t("purchases.purchaser_cnic_label", "Purchaser CNIC")}: <span style={{ color: "var(--danger)" }}>*</span>
                  </label>
                  <div className="vendor-row-input-wrap">
                    <input
                      id="purchase-purchaser-cnic"
                      ref={purchaserCnicInputRef}
                      type="text"
                      value={form.purchaserCnic}
                      onChange={(event) => setForm({ ...form, purchaserCnic: formatCnic(event.target.value) })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                          e.preventDefault();
                          if (purchaseDateInputRef.current) {
                            purchaseDateInputRef.current.focus();
                          }
                        } else if (e.key === "Tab" && e.shiftKey) {
                          e.preventDefault();
                          purchaserNameInputRef.current?.focus();
                          purchaserNameInputRef.current?.select?.();
                        }
                      }}
                      placeholder="e.g. 42101-1234567-1"
                      required
                      className="vendor-row-input"
                      style={{ direction: "ltr", unicodeBidi: "isolate", boxSizing: "border-box" }}
                    />
                    {purchaserCnicError && (
                      <span className="field-error" style={{ color: "var(--danger)", fontSize: "0.75rem", display: "block" }}>
                        {purchaserCnicError}
                      </span>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* ROW 2: Purchase Date (clamp(16rem, 40%, 24rem)), Destination Outlet (clamp(14rem, 32%, 20rem)) */}
          <div className="pos-purchase-row-2 purchase-info-row purchase-info-row-2">
            <div className="vendor-row-item vendor-field-date">
              <label htmlFor="purchase-date-input" className="vendor-row-label">
                {t("purchases.purchase_date", "Date")}: <span style={{ color: "var(--danger)" }}>*</span>
              </label>
              <div className="vendor-row-input-wrap">
                <input
                  id="purchase-date-input"
                  ref={purchaseDateInputRef}
                  type="date"
                  value={form.purchaseDate}
                  onChange={(event) => setForm({ ...form, purchaseDate: event.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                      e.preventDefault();
                      if (!isStaff && firstFieldRef.current) {
                        firstFieldRef.current.focus();
                      } else {
                        focusUniversalScanField();
                      }
                    } else if (e.key === "Tab" && e.shiftKey) {
                      e.preventDefault();
                      if (!form.vendorId && purchaserCnicInputRef.current) {
                        purchaserCnicInputRef.current.focus();
                        purchaserCnicInputRef.current.select?.();
                      } else if (!form.vendorId && purchaserNameInputRef.current) {
                        purchaserNameInputRef.current.focus();
                        purchaserNameInputRef.current.select?.();
                      } else {
                        vendorInputRef.current?.focus();
                      }
                    }
                  }}
                  required
                  className="vendor-row-input"
                />
              </div>
            </div>

            {!isStaff && (
            <div className="vendor-row-item vendor-field-outlet">
              <label htmlFor="purchase-outlet-select" className="vendor-row-label">
                {t("purchases.destination_outlet", "Outlet")}: <span style={{ color: "var(--danger)" }}>*</span>
              </label>
              <div className="vendor-row-input-wrap">
                <select
                  id="purchase-outlet-select"
                  ref={firstFieldRef}
                  value={form.branchId}
                  onChange={(event) => setForm({ ...form, branchId: event.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
                      e.preventDefault();
                      focusUniversalScanField();
                    } else if (e.key === "Tab" && e.shiftKey) {
                      e.preventDefault();
                      purchaseDateInputRef.current?.focus();
                    }
                  }}
                  required
                  className="vendor-row-input"
                >
                  <option value="">{isUrdu ? "برانچ منتخب کریں" : "Select Branch"}</option>
                  {(availableBranches || []).map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            )}
          </div>

          {/* ROW 2: Entry Row (one single-line row, min-height 3rem) */}
          <div ref={comboboxContainerRef} className="pos-scanner-bar purchase-entry-container">
            <UniversalEntryRow
              hideBranchMention={isStaff}
              ref={scannerInputRef}
              onClick={handleAddAction}
              mode="purchase"
              autoFocus={false}
              availableProducts={availableProducts}
              availableModels={availableModels}
              currentItems={form.items}
              stagedItem={stagedEntryItem}
              onAddItem={(item) => {
                if (item.itemType === "handset" || item.imei) {
                  addPhoneToCart(item.rawItem || item, item.imei, item.unitCost);
                } else {
                  const prod = item.rawItem || (availableProducts || []).find((p) => String(p.id) === String(item.productId)) || item;
                  addProductToCart(prod, item.unitCost, item.quantity);
                }
                setStagedEntryItem(null);
                focusUniversalScanField();
              }}
              branchId={form.branchId}
              isUrdu={isUrdu}
              t={t}
              api={api}
              scannerInputRef={scannerInputRef}
              comboboxContainerRef={comboboxContainerRef}
              disabled={!canCreate}
            />
            <div style={{ display: "none" }} aria-hidden="true">
              <input value={universalScanInput} onChange={handleInputChange} readOnly />
              <button type="button" onClick={handleAddAction}>
                {isUrdu ? "شامل کریں" : "Add"}
              </button>
            </div>
          </div>

            {/* Added-Products List taking all remaining height */}
            <div className="pos-cart-wrap purchase-cart-container">
              {/* Panel Header (min-height 2rem): Counts on left, quick-add buttons on right */}
              <div className="pos-cart-header purchase-cart-panel-header">
                <div className="cart-header-left" style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <span style={{ fontSize: "1rem" }}><ClipboardList size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                  <strong style={{ fontSize: "0.85rem" }}>{t("purchases.added_items_title", "Added Purchase Order Items")}</strong>
                  <span className="pos-item-badge product" style={{ marginInlineStart: "0.25rem", fontSize: "0.75rem", padding: "1px 8px" }}>
                    {purchaseCounts.total} {isUrdu ? "اشیاء" : "items"} ({purchaseCounts.phones} {isUrdu ? "فونز" : "phones"}, {purchaseCounts.accessories} {isUrdu ? "سامان" : "accessories"})
                  </span>
                </div>
                <div className="cart-header-right" style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <button
                    type="button"
                    className="secondary-btn btn-sm"
                    onClick={() => setShowQuickModelModal(true)}
                    style={{ padding: "0.25rem 0.5rem", fontSize: "0.78rem", whiteSpace: "nowrap" }}
                    title={isUrdu ? "نیا فون ماڈل شامل کریں" : "Quick add new phone model"}
                  >
                    {isUrdu ? "نیا ماڈل شامل کریں" : "Quick Add New Model"}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn btn-sm"
                    onClick={() => setShowQuickProductModal(true)}
                    style={{ padding: "0.25rem 0.5rem", fontSize: "0.78rem", whiteSpace: "nowrap" }}
                    title={isUrdu ? "نیا پروڈکٹ شامل کریں" : "Quick add new accessory/product"}
                  >
                    {isUrdu ? "سامان شامل کریں" : "Add Product/Accessories"}
                  </button>
                  {form.items.length > 0 && (
                    <button
                      type="button"
                      className="ghost-btn btn-sm"
                      onClick={() => setForm((prev) => ({ ...prev, items: [] }))}
                      style={{ color: "var(--danger)", padding: "0.25rem 0.5rem", fontSize: "0.78rem" }}
                      title={isUrdu ? "تمام اشیاء ہٹائیں" : "Clear all items"}
                    >
                      <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                    </button>
                  )}
                </div>
              </div>

              {/* Fixed-head, internally scrollable table */}
              <div
                className="purchase-cart-scroll-body"
                tabIndex={0}
                role="region"
                aria-label="Purchased Items Table"
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setFocusedRowIndex((prev) => Math.min((form.items?.length || 1) - 1, prev + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setFocusedRowIndex((prev) => Math.max(0, prev - 1));
                  }
                }}
              >
                <table className="purchase-products-table pos-cart-table">
                  <colgroup>
                    <col className="col-item" style={{ width: "auto" }} />
                    <col className="col-qty" style={{ width: "clamp(5.2rem, 8%, 6.5rem)" }} />
                    <col className="col-rate" style={{ width: "clamp(7.5rem, 13%, 9.5rem)" }} />
                    <col className="col-subtotal" style={{ width: "clamp(7.5rem, 13%, 9.5rem)" }} />
                    <col className="col-remove" style={{ width: "clamp(2.25rem, 3.5%, 2.75rem)" }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="col-item" style={{ textAlign: isRtl ? "right" : "left" }}>{t("sales.table_item", "Item & Identification")}</th>
                      <th className="col-qty" style={{ width: "clamp(5.2rem, 8%, 6.5rem)", textAlign: "center" }}>{t("sales.table_qty", "Qty")}</th>
                      <th className="col-rate" style={{ width: "clamp(7.5rem, 13%, 9.5rem)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{t("purchases.unit_cost", "Purchase Rate")}</th>
                      <th className="col-subtotal" style={{ width: "clamp(7.5rem, 13%, 9.5rem)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{t("sales.table_subtotal", "Subtotal")}</th>
                      <th className="col-remove" style={{ width: "clamp(2.25rem, 3.5%, 2.75rem)", textAlign: "center" }}>{t("sales.table_remove", "Remove")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {form.items.length === 0 ? (
                      <tr className="empty-row">
                        <td colSpan={5} className="empty-cell">
                          {t("purchases.empty_desc", "No items in purchase yet. Scan barcode/IMEI or select product above.")}
                        </td>
                      </tr>
                    ) : (
                      form.items.map((item, index) => {
                        const isPhone = item.itemType === "handset" || item.imei;
                        const qty = isPhone ? 1 : Number(item.quantity || 1);
                        const rate = Number(item.unitCost || 0);
                        const lineSubtotal = qty * rate;
                        const isRowFocused = index === focusedRowIndex;

                        return (
                          <tr key={`${item.imei || item.productId}-${index}`} className={isRowFocused ? "is-row-focused" : ""}>
                            <td className="col-item" style={{ minWidth: 0, padding: "2px 8px", verticalAlign: "middle" }}>
                              <div className="item-cell-content">
                                <div className="item-name-row">
                                  {isPhone && (
                                    <span className="pos-item-badge phone">
                                      Handset
                                    </span>
                                  )}
                                  <strong className="item-title">{item.modelTitle || item.productName || item.name || "Item"}</strong>
                                </div>
                                {isPhone ? (
                                  <div className="item-sub-row">
                                    <span className="item-sub-imei">
                                      IMEI: <strong>{item.imei}</strong>
                                    </span>
                                  </div>
                                ) : item.sku ? (
                                  <div className="item-sub-row">
                                    <span className="item-sub-meta">
                                      SKU: {item.sku}
                                    </span>
                                  </div>
                                ) : null}
                              </div>
                            </td>
                            <td className="col-qty" style={{ width: "clamp(5.2rem, 8%, 6.5rem)", minWidth: "5.2rem", maxWidth: "6.5rem", textAlign: "center", padding: "2px 4px", verticalAlign: "middle" }}>
                              {isPhone ? (
                                <span className="qty-locked">1</span>
                              ) : (
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  className="purchase-table-qty-input"
                                  value={item.quantity === undefined ? 1 : item.quantity}
                                  onChange={(e) => updatePurchaseItemQty(index, e.target.value)}
                                  onBlur={() => {
                                    const q = Math.max(1, parseInt(item.quantity, 10) || 1);
                                    updatePurchaseItemQty(index, q);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.target.blur();
                                      focusUniversalScanField();
                                    }
                                  }}
                                  title="Editable quantity"
                                />
                              )}
                            </td>
                            <td className="col-rate" style={{ width: "clamp(7.5rem, 13%, 9.5rem)", minWidth: "7.5rem", maxWidth: "9.5rem", textAlign: "right", fontVariantNumeric: "tabular-nums", padding: "2px 4px", verticalAlign: "middle" }}>
                              <input
                                type="number"
                                step="any"
                                min="0"
                                className="purchase-table-rate-input"
                                value={item.unitCost}
                                onChange={(e) => updatePurchaseItemCost(index, e.target.value)}
                                onBlur={() => updatePurchaseItemCost(index, stripTrailingZeros(item.unitCost))}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.target.blur();
                                    focusUniversalScanField();
                                  }
                                }}
                                title="Editable purchase rate"
                              />
                            </td>
                            <td className="col-subtotal" style={{ width: "clamp(7.5rem, 13%, 9.5rem)", minWidth: "7.5rem", maxWidth: "9.5rem", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600, fontSize: "0.82rem", padding: "2px 4px", verticalAlign: "middle", whiteSpace: "nowrap" }}>
                              PKR {lineSubtotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                            </td>
                            <td className="col-remove" style={{ width: "clamp(2.25rem, 3.5%, 2.75rem)", minWidth: "2.25rem", maxWidth: "2.75rem", textAlign: "center", padding: "2px 2px", verticalAlign: "middle" }}>
                              <button
                                type="button"
                                className="purchase-row-remove-btn"
                                onClick={() => removePurchaseItem(index)}
                                title="Remove item"
                                aria-label="Remove item"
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

          {/* RIGHT COLUMN: PAYMENT DETAILS PANEL — LEVEL WITH ROW 1, FIXED CLAMP WIDTH */}
          <div className="pos-checkout-sidebar purchase-checkout-panel purchase-payment-strip">
            <div className="purchase-checkout-card">
              <div className="purchase-checkout-body">
                {/* 1. Subtotal */}
                <div className="purchase-pay-row purchase-pay-subtotal">
                  <span className="pay-row-label">
                    {t("sales.subtotal", "Subtotal")} ({purchaseCounts.total} {isUrdu ? "اشیاء" : "items"}):
                  </span>
                  <strong className="pay-row-val">
                    PKR {subtotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  </strong>
                </div>

                {/* 2. Discount (PKR) input */}
                <div className="purchase-pay-row purchase-pay-discount">
                  <span className="pay-row-label">{t("sales.discount", "Discount (PKR)")}:</span>
                  <input
                    ref={discountInputRef}
                    type="number"
                    min="0"
                    max={subtotal}
                    step="any"
                    value={form.discountAmount === 0 ? "" : form.discountAmount}
                    onChange={handleDiscountChange}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (taxInputRef.current) {
                          taxInputRef.current.focus();
                          taxInputRef.current.select?.();
                        }
                      }
                    }}
                    placeholder="0"
                    className="pay-row-input compact-num"
                    title="Discount (F9)"
                  />
                </div>

                {/* 3. Tax (PKR) input - EXACT ONCE OCCURRENCE OF LABEL */}
                <div className="purchase-pay-row purchase-pay-tax">
                  <span className="pay-row-label">{t("sales.tax", "Tax (PKR)")}:</span>
                  <input
                    ref={taxInputRef}
                    type="number"
                    min="0"
                    step="any"
                    value={form.taxAmount === 0 ? "" : form.taxAmount}
                    onChange={handleTaxChange}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        focusPaymentMethod();
                      }
                    }}
                    placeholder="0"
                    className="pay-row-input compact-num"
                    title="Tax (PKR)"
                  />
                </div>

                {/* 4. Net Amount as ONE single row matching sale total banner */}
                <div
                  className="pos-total-banner purchase-pay-net"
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
                    <span className="muted small net-label" style={{ fontWeight: 600, fontSize: "0.8rem" }}>
                      {t("sales.total_payable", "Net Amount")}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    {purchaseCounts.phones > 0 && (
                      <div style={{ textAlign: isRtl ? "left" : "right" }}>
                        <span className="pos-item-badge phone" style={{ fontSize: "0.74rem", padding: "1px 4px" }}>
                          {purchaseCounts.phones} {isUrdu ? "فونز" : "Phones"}
                        </span>
                      </div>
                    )}
                    <div className="pos-total-amount pay-net-val" style={{ fontWeight: 600, fontSize: "1.05rem", color: "var(--primary)" }}>
                      PKR {netAmount.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </div>
                  </div>
                </div>

                {/* 5. Payment Method as one segmented row */}
                <div className="purchase-pay-row purchase-pay-method" title={t("sales.payment_method", "Payment Method (F10)")}>
                  <div className="pos-pill-group purchase-pill-grid" title="Payment Method (F10)">
                    {PAYMENT_MODES.map((mode) => {
                      const isSelected = form.paymentMethod === mode;
                      const isHighlighted = highlightedPaymentMethod === mode;
                      const labels = {
                        cash: { icon: <Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, text: t("sales.cash", "Cash") },
                        bank_transfer: { icon: <Landmark size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, text: t("sales.bank", "Bank") },
                        mobile_wallet: { icon: <Smartphone size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, text: t("sales.wallet", "Wallet") },
                        cheque: { icon: <PenLine size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />, text: t("sales.cheque", "Cheque") }
                      };
                      return (
                        <button
                          key={mode}
                          ref={(el) => { paymentMethodRefs.current[mode] = el; }}
                          type="button"
                          className={`pos-pill-btn ${isSelected ? "active" : ""} ${isHighlighted ? "keyboard-highlighted" : ""}`}
                          onClick={() => {
                            setHighlightedPaymentMethod(mode);
                            setForm((prev) => ({ ...prev, paymentMethod: mode }));
                          }}
                          onFocus={() => setHighlightedPaymentMethod(mode)}
                          onKeyDown={(e) => handlePaymentMethodKeyDown(e, mode)}
                          title={`Payment Method (F10) - ${labels[mode].text}`}
                        >
                          {labels[mode].icon} {labels[mode].text}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 6. Paid Amount (PKR) input */}
                <div className="purchase-pay-row purchase-pay-paid">
                  <span className="pay-row-label">{t("purchases.amount_paid_to_vendor", "Paid")}:</span>
                  <input
                    ref={paidAmountInputRef}
                    type="number"
                    min="0"
                    max={netAmount >= 0 ? netAmount : undefined}
                    step="any"
                    value={form.paidAmount === 0 ? "" : form.paidAmount}
                    onChange={handlePaidAmountChange}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (balanceAmount > 0) {
                          if (dueDateInputRef.current) {
                            dueDateInputRef.current.focus();
                          }
                        } else {
                          if (saveButtonRef.current) {
                            saveButtonRef.current.focus();
                          }
                        }
                      }
                    }}
                    placeholder="0"
                    className="pay-row-input paid-input"
                    title="Paid Amount (PKR)"
                  />
                </div>

                {/* 7. Exact Net button in the next new row (nothing on this row) */}
                <div className="purchase-pay-row purchase-pay-exact-net-row">
                  <button
                    type="button"
                    className="exact-net-btn exact-net-btn-full"
                    onClick={handleExactNet}
                    title="Fill Paid Amount with Net Amount"
                  >
                    {t("purchases.exact_net", "Exact Net")}
                  </button>
                </div>

                {/* 7. Balance Due (read-only, label + amount) */}
                <div className="purchase-pay-row purchase-pay-balance">
                  <span className="pay-row-label">{t("sales.balance_due", "Balance Due")}:</span>
                  <strong
                    className="pay-bal-val"
                    style={{ color: balanceAmount > 0 ? "var(--danger)" : "var(--success)" }}
                  >
                    PKR {balanceAmount.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  </strong>
                </div>

                {/* 8. Due Date */}
                <div className="purchase-pay-row purchase-pay-due-date">
                  <span className="pay-row-label">{t("sales.credit_due_date", "Due Date")}:</span>
                  <input
                    ref={dueDateInputRef}
                    type="date"
                    min={todayStr}
                    value={balanceAmount <= 0 ? "" : form.dueDate}
                    onChange={(event) => {
                      const newDate = event.target.value;
                      setForm((prev) => ({ ...prev, dueDate: newDate }));
                      if (newDate) {
                        setTimeout(() => {
                          saveButtonRef.current?.focus();
                        }, 50);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (typeof dueDateInputRef.current?.showPicker === "function") {
                          try {
                            dueDateInputRef.current.showPicker();
                          } catch {
                            saveButtonRef.current?.focus();
                          }
                        } else {
                          saveButtonRef.current?.focus();
                        }
                      }
                    }}
                    disabled={balanceAmount <= 0}
                    required={balanceAmount > 0}
                    className="pay-row-input date-input"
                    style={{
                      opacity: balanceAmount <= 0 ? 0.45 : 1,
                      cursor: balanceAmount <= 0 ? "not-allowed" : "pointer"
                    }}
                    title={balanceAmount <= 0 ? "Due date disabled when balance is zero" : "Required when balance remains"}
                  />
                </div>

                {/* 9. Order Notes / Terms expander */}
                <div className="purchase-pay-row purchase-pay-notes">
                  <button
                    type="button"
                    className="ghost-btn btn-sm purchase-notes-toggle"
                    onClick={() => setShowNotes(!showNotes)}
                    title="Add order notes / terms"
                  >
                    {showNotes ? (isUrdu ? "نوٹس چھپائیں" : "Notes") : (form.notes ? (isUrdu ? "نوٹس لکھے ہیں" : "Notes (1)") : (isUrdu ? "نوٹس شامل کریں" : "Add order notes / terms"))}
                  </button>
                  {showNotes && (
                    <div className="purchase-notes-popover">
                      <input
                        type="text"
                        value={form.notes}
                        onChange={(event) => setForm({ ...form, notes: event.target.value })}
                        placeholder="Vendor invoice #, warranty notes..."
                        className="pay-row-input notes-input"
                        autoFocus
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* 10. Save button pinned at bottom of panel, full width of panel */}
              <div className="purchase-checkout-footer">
                <button
                  ref={saveButtonRef}
                  type="submit"
                  className="primary-btn purchase-panel-save-btn"
                  disabled={!canCreate || form.items.length === 0}
                  title={!canCreate ? "Operational role required" : form.items.length === 0 ? "Add at least one item" : "Save Vendor Purchase (F2 or Ctrl+Enter)"}
                >
                  {isUrdu ? "خریداری محفوظ کریں" : "Save Vendor Purchase"}
                </button>
                {!canCreate && (
                  <div className="alert info" style={{ fontSize: "0.74rem", marginTop: "0.25rem", padding: "0.25rem 0.5rem" }}>
                    <Info size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> <strong>Operational Role Required:</strong> {t("purchases.operational_role_required", "Purchases must be recorded by assigned Branch Managers and Staff.")}
                  </div>
                )}
              </div>
            </div>
          </div>
        </form>
      )}

      {/* 2. RECENT PURCHASES & INWARD STOCK HISTORY */}
      {activeTab === "history" && canView && (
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
                {t("purchases.total_orders", "Total Purchase Orders")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: "var(--text)", marginTop: "0.25rem" }}>
                {purchaseMetrics.activeCount} <span style={{ fontSize: "0.82rem", color: "var(--muted)", fontWeight: "normal" }}>{t("common.orders", "orders")}</span>
              </div>
            </div>

            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("purchases.total_cost", "Total Procurement Cost")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: "var(--primary)", marginTop: "0.25rem" }}>
                PKR {purchaseMetrics.grossPurchases.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>

            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("purchases.total_paid", "Total Paid to Vendors")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: "var(--positive)", marginTop: "0.25rem" }}>
                PKR {purchaseMetrics.totalPaid.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>

            <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "10px", padding: "1rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--muted)", fontWeight: "600", }}>
                {t("purchases.outstanding_payables", "Outstanding Payables")}
              </div>
              <div style={{ fontSize: "1.45rem", fontWeight: 600, color: purchaseMetrics.totalBalance > 0 ? "var(--warning)" : "var(--muted)", marginTop: "0.25rem" }}>
                PKR {purchaseMetrics.totalBalance.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>
          </div>

          <SectionCard
            title="Recent Purchases & Inward Stock"
          subtitle="View procurement history, print handset QR tags, or edit/void purchases according to your granted permissions."
          action={
            <button
              type="button"
              className="secondary-btn btn-sm"
              onClick={loadPurchases}
              disabled={isLoadingPurchases}
            >
              Refresh
            </button>
          }
        >
          {/* Filters Bar */}
          <div className="form-grid" style={{ marginBottom: "1rem" }}>
            <label>
              Search Purchases
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search Invoice #, vendor, notes..."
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
              Status Filter
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="all">All Orders</option>
                <option value="active">Active Only</option>
                <option value="deleted">Voided / Deleted Only</option>
              </select>
            </label>
          </div>

          {/* Table */}
          <div className="table-wrap" style={{ overflowX: "auto", width: "100%" }}>
            <table style={{ minWidth: "900px", width: "100%" }}>
              <thead>
                <tr>
                  <SortableTh label="Invoice #" sortKey="invoice_number" sort={purchaseSort} onSort={togglePurchaseSort} style={{ minWidth: "110px", whiteSpace: "nowrap" }} />
                  <SortableTh label="Date" sortKey="purchase_date" sort={purchaseSort} onSort={togglePurchaseSort} style={{ minWidth: "95px", whiteSpace: "nowrap" }} />
                  <SortableTh label="Vendor / Purchaser" sortKey="vendor_name" sort={purchaseSort} onSort={togglePurchaseSort} style={{ minWidth: "170px", whiteSpace: "nowrap" }} />
                  {!isStaff && <SortableTh label="Branch" sortKey="branch_name" sort={purchaseSort} onSort={togglePurchaseSort} style={{ minWidth: "110px", whiteSpace: "nowrap" }} />}
                  <SortableTh label="Net Amount" sortKey="total_amount" sort={purchaseSort} onSort={togglePurchaseSort} align="right" style={{ minWidth: "110px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }} />
                  <SortableTh label="Paid" sortKey="paid_amount" sort={purchaseSort} onSort={togglePurchaseSort} align="right" style={{ minWidth: "100px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }} />
                  <SortableTh label="Balance" sortKey="balance_amount" sort={purchaseSort} onSort={togglePurchaseSort} align="right" style={{ minWidth: "100px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }} />
                  <SortableTh label="Status" sortKey="status" sort={purchaseSort} onSort={togglePurchaseSort} align="center" style={{ minWidth: "90px", whiteSpace: "nowrap" }} />
                  <th style={{ minWidth: "110px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {paginatedPurchases.length === 0 ? (
                  <tr>
                    <td colSpan={isStaff ? 8 : 9} style={{ textAlign: "center", padding: "2rem" }}>
                      {isLoadingPurchases ? "Loading purchases..." : "No purchases found matching filter."}
                    </td>
                  </tr>
                ) : (
                  paginatedPurchases.map((purchase) => {
                    const total = Number(purchase.total_amount || 0);
                    const paid = Number(purchase.paid_amount || 0);
                    const balance = Math.max(0, total - paid);

                    return (
                      <tr key={purchase.id} style={{ opacity: purchase.is_deleted ? 0.6 : 1 }}>
                        <td>
                          <strong>{purchase.invoice_number}</strong>
                          {purchase.notes && (
                            <div className="muted small" style={{ fontSize: "0.75rem" }}>
                              {purchase.notes}
                            </div>
                          )}
                        </td>
                        <td>{String(purchase.purchase_date || "").slice(0, 10)}</td>
                        <td>
                          <div>{purchase.vendor_name || purchase.purchaser_name || "Walk-in Vendor"}</div>
                          {purchase.purchaser_cnic && (
                            <div className="muted small" style={{ fontSize: "0.75rem" }}>
                              CNIC: {purchase.purchaser_cnic}
                            </div>
                          )}
                        </td>
                        {!isStaff && <td>{purchase.branch_name}</td>}
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: "600" }}>
                          PKR {total.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                        </td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--positive)" }}>
                          PKR {paid.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                        </td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: balance > 0 ? "var(--danger)" : "var(--muted)" }}>
                          PKR {balance.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                          {purchase.due_date && balance > 0 && (
                            <div style={{ fontSize: "0.72rem", color: "var(--warning)" }}>
                              Due: {String(purchase.due_date).slice(0, 10)}
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: "center" }}>
                          {purchase.is_deleted ? (
                            <span className="status-pill status-danger">Voided</span>
                          ) : balance <= 0 ? (
                            <span className="status-pill status-success">Paid</span>
                          ) : paid > 0 ? (
                            <span className="status-pill status-warning">Partially Paid</span>
                          ) : (
                            <span className="status-pill status-danger">Unpaid</span>
                          )}
                        </td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", verticalAlign: "middle" }}>
                          <div className="table-actions-vertical">
                            {/* Receipt Button */}
                            <TableActionButton
                              variant="receipt"
                              icon={<Receipt size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                              label="Receipt"
                              onClick={() => handleOpenReceipt(purchase)}
                              title="Print purchase receipt / voucher (80mm thermal & A4)"
                            />

                            {/* Record Payment button for open credit balance */}
                            {!purchase.is_deleted && Number(purchase.balance_amount || 0) > 0 && purchase.vendor_id && canRecordPayment ? (
                              <TableActionButton
                                variant="details"
                                icon={<Banknote size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Record Payment"
                                onClick={() => {
                                  setPartyPaymentState({
                                    isOpen: true,
                                    partyId: purchase.vendor_id,
                                    direction: "out",
                                    initialTransaction: {
                                      referenceType: "purchase",
                                      referenceId: purchase.id,
                                      transactionNumber: purchase.invoice_number || `Purchase #${purchase.id}`,
                                      balanceDue: Number(purchase.balance_amount || 0)
                                    }
                                  });
                                }}
                                title="Record supplier payment against this purchase"
                              />
                            ) : null}

                            {/* Edit Button - Guarded by canEdit */}
                            {!purchase.is_deleted && canEdit ? (
                              <TableActionButton
                                variant="edit"
                                icon={<Pencil size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Edit"
                                onClick={() => handleOpenEditModal(purchase)}
                                title="Edit purchase details and items"
                              />
                            ) : !purchase.is_deleted ? (
                              <TableActionButton
                                variant="edit"
                                icon={<Lock size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Edit"
                                disabled
                                title="Edit permission required for your role"
                              />
                            ) : null}

                            {/* Return to Vendor Button */}
                            {!purchase.is_deleted && (
                              <TableActionButton
                                variant="return"
                                icon={<Redo2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Return"
                                onClick={async () => {
                                  const full = await api.getPurchase(purchase.id);
                                  setReturnPurchaseOrder(full);
                                }}
                                title="Create vendor return (RMA)"
                              />
                            )}

                            {/* Delete / Void Button - Guarded by canDelete */}
                            {!purchase.is_deleted && canDelete ? (
                              <TableActionButton
                                variant="delete"
                                icon={<Trash2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Void"
                                onClick={() => handleOpenDeleteModal(purchase)}
                                title="Void purchase and adjust inventory"
                              />
                            ) : !purchase.is_deleted ? (
                              <TableActionButton
                                variant="delete"
                                icon={<Lock size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                                label="Void"
                                disabled
                                title="Delete/Void permission required for your role"
                              />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={page}
            pageSize={pageSize}
            total={filteredPurchases.length}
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

      {/* EDIT PURCHASE MODAL */}
      {editModalOrder && editForm && (
        <div className="modal-backdrop" onClick={() => !isSavingEdit && setEditModalOrder(null)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "860px" }}>
            <form onSubmit={handleSaveEdit}>
              <div className="modal-header">
                <h3>Edit Purchase #{editModalOrder.invoice_number}</h3>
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

                {/* 1. VENDOR / PURCHASER HEADER */}
                <div className="form-grid" style={{ marginBottom: "1rem" }}>
                  <label>
                    Purchase Date
                    <input
                      type="date"
                      value={editForm.purchaseDate}
                      onChange={(e) => setEditForm({ ...editForm, purchaseDate: e.target.value })}
                      required
                    />
                  </label>

                  <label className={!editForm.vendorId ? "" : "full-span"}>
                    Vendor / Supplier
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

                {/* 2 & 3. PRODUCTS SCANNER / TABLE */}
                <div style={{ marginBottom: "1.25rem" }}>
                  <LineItemScanner
                    models={availableModels}
                    products={availableProducts}
                    mode="purchase"
                    nameOnly
                    items={editForm.items}
                    onChange={(items) => setEditForm({ ...editForm, items })}
                  />
                </div>

                {/* 4. PAYMENT SUMMARY BLOCK */}
                <div className="payment-summary-block" style={{
                  background: "var(--card-subtle-bg, var(--surface-strong))",
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "1.25rem",
                  marginBottom: "1.25rem"
                }}>
                  <h4 style={{ margin: "0 0 1rem 0", fontSize: "1rem", fontWeight: "600" }}>
                    Payment Summary
                  </h4>
                  <div className="form-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "1rem" }}>
                    {/* Subtotal */}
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

                    {/* Discount Amount */}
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

                    {/* Tax Amount */}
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

                    {/* Net Amount */}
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

                    {/* Paid Amount */}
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

                    {/* Balance Amount */}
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

                    {/* Payment Method */}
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

                    {/* Due Date */}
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

                <label>
                  Notes
                  <textarea
                    rows="2"
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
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
                  {isSavingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* VOID / DELETE CONFIRMATION MODAL */}
      {deleteModalOrder && (
        <div className="modal-backdrop" onClick={() => !isDeleting && setDeleteModalOrder(null)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "480px" }}>
            <form onSubmit={handleConfirmDelete}>
              <div className="modal-header">
                <h3 style={{ color: "var(--danger)" }}>
                  <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Void Purchase #{deleteModalOrder.invoice_number}
                </h3>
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
                {deleteError ? <div className="alert error" style={{ marginBottom: "1rem" }}>{deleteError}</div> : null}
                <p>
                  Are you sure you want to void purchase <strong>#{deleteModalOrder.invoice_number}</strong>?
                </p>
                <p className="muted small">
                  This will remove received handsets and accessories from store inventory, reverse supplier balances, and log the action in the security audit trail.
                </p>
                <label>
                  Audit Reason (Mandatory)
                  <textarea
                    rows="2"
                    value={deleteReason}
                    onChange={(e) => setDeleteReason(e.target.value)}
                    placeholder="e.g. Returned to supplier, duplicate entry, incorrect IMEI..."
                    required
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
                  style={{ background: "var(--danger)", borderColor: "var(--danger)" }}
                  disabled={isDeleting || !deleteReason.trim()}
                >
                  {isDeleting ? "Voiding..." : "Confirm Void Purchase"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PHONE QR TAG MODAL */}
      <PhoneQRTagModal
        isOpen={showQRModal}
        onClose={() => setShowQRModal(false)}
        items={qrItems}
        companyName={shopName}
      />

      {/* QUICK ADD SIMPLE PRODUCT MODAL */}
      <QuickAddProductModal
        isOpen={showQuickProductModal}
        onClose={() => setShowQuickProductModal(false)}
        onCreated={(newProd) => {
          setStagedEntryItem({
            itemType: "product",
            productId: Number(newProd.id),
            name: newProd.name,
            sku: newProd.sku || "",
            barcode: newProd.barcode || "",
            categoryName: newProd.category_name || "Accessory",
            costPrice: newProd.cost_price || "",
            salePrice: newProd.sale_price || 0,
            rawItem: newProd
          });
          setProductsList((prev) => [...prev, newProd]);
          if (context.setProducts) {
            context.setProducts([...(context.products || []), newProd]);
          }
        }}
        branchId={form.branchId}
      />

      {/* QUICK ADD PHONE MODEL MODAL */}
      <QuickAddModelModal
        isOpen={showQuickModelModal}
        onClose={() => setShowQuickModelModal(false)}
        onCreated={(newModel) => {
          const modelTitle = `${newModel.company} ${newModel.model_name}${newModel.variant ? ` (${newModel.variant})` : ""}${newModel.storage ? ` • ${newModel.storage}` : ""}${newModel.color ? ` • ${newModel.color}` : ""}`.trim() || "Mobile Handset";
          setStagedEntryItem({
            itemType: "phone_model",
            modelId: newModel.id,
            name: modelTitle,
            modelTitle,
            costPrice: newModel.cost_price || "",
            unitCost: newModel.cost_price || "",
            salePrice: newModel.sale_price || 0,
            rawItem: newModel
          });
          setModelsList((prev) => [...prev, newModel]);
          if (context.setModels) {
            context.setModels([...(context.models || []), newModel]);
          }
        }}
      />

      {/* PURCHASE RECEIPT / VOUCHER MODAL */}
      <ReceiptModal
        isOpen={Boolean(receiptPurchase)}
        onClose={() => setReceiptPurchase(null)}
        type="purchase"
        data={receiptPurchase}
        shopName={shopName}
        companyLogo={companyLogo}
        onRecordPayment={
          canRecordPayment && receiptPurchase?.vendor_id
            ? (data) => {
                setReceiptPurchase(null);
                setPartyPaymentState({
                  isOpen: true,
                  partyId: data.vendor_id,
                  direction: "out",
                  initialTransaction: {
                    referenceType: "purchase",
                    referenceId: data.id,
                    transactionNumber: data.invoice_number || `Purchase #${data.id}`,
                    balanceDue: Number(data.balance_amount || 0)
                  }
                });
              }
            : null
        }
      />

      {/* VENDOR RETURN (RMA) MODAL */}
      <ReturnOrderModal
        isOpen={Boolean(returnPurchaseOrder)}
        onClose={() => setReturnPurchaseOrder(null)}
        defaultType="vendor_return"
        referenceOrder={returnPurchaseOrder}
        onReturnCreated={() => {
          loadPurchases();
          context?.refreshAll?.();
        }}
      />

      {/* PARTY PAYMENT MODAL */}
      {partyPaymentState.isOpen && (
        <PartyPaymentModal
          hideBranchSelection={isStaff}
          isOpen={partyPaymentState.isOpen}
          onClose={() => setPartyPaymentState({ isOpen: false, partyId: null, direction: "out", initialTransaction: null })}
          parties={context.parties || []}
          branches={context.branches || []}
          defaultBranchId={context.session?.branch_id || context.session?.branchId}
          currentUserName={context.session?.full_name || ""}
          preselectedPartyId={partyPaymentState.partyId}
          initialDirection={partyPaymentState.direction}
          initialTransaction={partyPaymentState.initialTransaction}
          onPaymentSuccess={() => {
            setPartyPaymentState({ isOpen: false, partyId: null, direction: "out", initialTransaction: null });
            loadPurchases();
            context?.refreshAll?.();
          }}
        />
      )}
    </>
  );
}
