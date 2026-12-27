import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { isSingleBranchStaff } from "../utils/roles.js";
import { api } from "../api.js";
import { PaginationBar } from "../components/PaginationBar.jsx";
import { SectionCard } from "../components/SectionCard.jsx";
import { PhoneQRTagModal } from "../components/PhoneQRTagModal.jsx";
import { exportToCSV, exportToExcel } from "../utils/export.js";
import { buildCatalogRows, catalogColumns, catalogMetaLines, catalogStockStatus, catalogSummary, catalogTotals, filterCatalogProducts } from "../utils/catalogExport.js";
import { formatReportDateTime } from "../utils/date.js";
import { smoothScrollTo } from "../utils/scroll.js";
import { AdaptiveTable } from "../components/AdaptiveTable.jsx";
import { useTableSort } from "../components/SortableTh.jsx";
import { SearchableSelect } from "../components/SearchableSelect.jsx";
import { useLanguage } from "../context/LanguageContext.jsx";
import { TableActionButton } from "../components/TableActionColumn.jsx";
import { stripTrailingZeros } from "../utils/numberFormat.js";
import { ConfirmModal } from "../components/ConfirmModal.jsx";
import { Check, FileSpreadsheet, Info, Lock, Package, Pencil, Printer, RotateCcw, Smartphone, Store, Trash2, TriangleAlert, X } from "lucide-react";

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

export function InventoryPage({ context, activeSubPage = "imei", onNavigateSubPage, onOpenItemHistory }) {
  const isStaff = context?.isSingleBranchStaff ?? isSingleBranchStaff(context?.session);
  const { t, isRtl, language } = useLanguage();
  const isUrdu = language === "ur" || isRtl;
  const [activeTab, setActiveTab] = useState(activeSubPage || "imei"); // "imei" | "add_product" | "products" | "transfers" | "returns"

  useEffect(() => {
    if (activeSubPage && activeSubPage !== activeTab) {
      setActiveTab(activeSubPage);
    }
  }, [activeSubPage]);

  // IMEI state & pagination
  const [filters, setFilters] = useState({ branchId: "", status: "in_stock", search: "" });
  const [units, setUnits] = useState([]);
  const [trace, setTrace] = useState(null);
  const [imeiPage, setImeiPage] = useState(1);
  const [imeiPageSize, setImeiPageSize] = useState(15);
  const imeiSortAccessors = useMemo(() => ({
    imei: (row) => row.imei || "",
    model_name: (row) => `${row.company || ""} ${row.model_name || ""}`.trim(),
    branch_name: (row) => row.branch_name || "",
    current_status: (row) => row.current_status || "",
    cost_price: (row) => Number(row.cost_price || 0),
    sale_price: (row) => Number(row.sale_price || 0)
  }), []);
  const { sortedRows: sortedUnits, sort: imeiSort, toggleSort: toggleImeiSort } =
    useTableSort(units, imeiSortAccessors, () => setImeiPage(1));
  const [showQRModal, setShowQRModal] = useState(false);
  const [qrItems, setQrItems] = useState([]);

  const shopName = context?.session?.business_name || "DigitalMarkaz360";

  // Products state & pagination
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [productBranchId, setProductBranchId] = useState(context.session.branch_id || context.session.branchId || "");
  const [productSearch, setProductSearch] = useState("");
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState("");
  const [stockStatusFilter, setStockStatusFilter] = useState(""); // "" | "out" | "low"
  const [productPage, setProductPage] = useState(1);
  const [productPageSize, setProductPageSize] = useState(15);
  // Latest loadCatalog request wins: a slow earlier response must not
  // overwrite a newer one (e.g. Reset racing a category reload).
  const catalogRequestRef = useRef(0);

  const availableProducts = useMemo(() => {
    if (products && products.length > 0) return products;
    if (context.products && context.products.length > 0) return context.products;
    return [];
  }, [products, context.products]);

  // Catalog filtered set: category/branch are applied server-side in
  // loadCatalog; search is client-only here and is never sent to the
  // server, so clearing it (manual or Esc) instantly restores the full
  // branch/category set. The dashboard summary reads this base set;
  // clicking its Out/Low cards narrows the screen table (paginated),
  // Export Excel and Print PDF (all matching records) to that stock
  // status, while the cards keep showing the base figures so the other
  // status stays one click away.
  const catalogBaseProducts = useMemo(
    () => filterCatalogProducts(products, productSearch),
    [products, productSearch]
  );

  const filteredProducts = useMemo(() => {
    if (!stockStatusFilter || !productBranchId) return catalogBaseProducts;
    return catalogBaseProducts.filter((p) => catalogStockStatus(p) === stockStatusFilter);
  }, [catalogBaseProducts, stockStatusFilter, productBranchId]);

  const catalogDashboard = useMemo(
    () => catalogSummary(catalogBaseProducts, { branchSelected: Boolean(productBranchId) }),
    [catalogBaseProducts, productBranchId]
  );

  function toggleStockStatusFilter(status) {
    setStockStatusFilter((current) => (current === status ? "" : status));
    setProductPage(1);
  }

  // Reset (owner-approved 27 Dec 2026): clear search/category/status
  // and return to page 1, keeping the branch and page size. The reload
  // passes categoryId explicitly because the state setters above have
  // not re-rendered yet, so loadCatalog's defaults would still read
  // the old category from this render's closure.
  function resetCatalogFilters() {
    setProductSearch("");
    setSelectedCategoryFilter("");
    setStockStatusFilter("");
    setProductPage(1);
    loadCatalog({ categoryId: "" });
  }

  const catalogSortAccessors = useMemo(() => ({
    name: (row) => row.name || "",
    category_name: (row) => row.category_name || "General",
    avg_cost: (row) => Number(row.avg_cost ?? row.cost_price ?? 0),
    stock_value: (row) => Number(row.stock_value || 0),
    sale_price: (row) => Number(row.sale_price || 0),
    opening_stock: (row) => [Number(row.opening_stock_quantity || 0), Number(row.opening_cost_price || row.cost_price || 0)],
    stock_quantity: (row) => (productBranchId ? Number(row.stock_quantity || 0) : "")
  }), [productBranchId]);
  const { sortedRows: sortedProducts, sort: catalogSort, toggleSort: toggleCatalogSort } =
    useTableSort(filteredProducts, catalogSortAccessors, () => setProductPage(1));

  const catalogCols = useMemo(() => catalogColumns({ isStaff }), [isStaff]);
  const catalogRows = useMemo(
    () => buildCatalogRows(sortedProducts, { branchSelected: Boolean(productBranchId) }),
    [sortedProducts, productBranchId]
  );
  const catalogTotal = useMemo(() => catalogTotals(catalogRows), [catalogRows]);
  const selectedBranchName = (context.branches || []).find((b) => String(b.id) === String(productBranchId))?.name || "";
  const selectedCategoryName = categories.find((c) => String(c.id) === String(selectedCategoryFilter))?.name || "";
  const catalogMeta = catalogMetaLines({
    companyName: shopName,
    isStaff,
    branchName: selectedBranchName,
    search: productSearch,
    categoryName: selectedCategoryName,
    stockStatus: productBranchId ? stockStatusFilter : "",
    count: catalogTotal.count,
    dateLabel: formatReportDateTime(new Date())
  });

  function handleExportCatalogExcel() {
    exportToExcel("Product_Catalog_Stock_Levels", {
      sheetName: "Catalog & Stock Levels",
      metaLines: catalogMeta,
      columns: catalogCols,
      rows: catalogRows,
      totals: catalogTotal
    });
  }

  const [productForm, setProductForm] = useState({
    name: "",
    categoryId: "",
    itemType: "accessory",
    hasImei: false,
    costPrice: "",
    salePrice: "",
    alertQuantity: "5",
    initialStock: "0",
    openingStockQuantity: "",
    openingCostPrice: "",
    branchId: context.session.branch_id || context.session.branchId || ""
  });
  const [editingProduct, setEditingProduct] = useState(null);
  const [editProductForm, setEditProductForm] = useState({});
  const [editProductError, setEditProductError] = useState("");
  const [categoryName, setCategoryName] = useState("");
  const [editingCategory, setEditingCategory] = useState(null);
  const [editCategoryName, setEditCategoryName] = useState("");
  const [adjustModal, setAdjustModal] = useState(null);

  // Permissions
  const canCreate = context.can ? context.can("inventory", "create") : true;
  const canEdit = context.can ? context.can("inventory", "edit") : true;
  const canDelete = context.can ? context.can("inventory", "delete") : true;
  const canView = context.can ? context.can("inventory", "view") : true;

  // Transfers state & pagination
  const [transfers, setTransfers] = useState([]);
  const [transferFilterStatus, setTransferFilterStatus] = useState("");
  const [transferSearch, setTransferSearch] = useState("");
  const [transferPage, setTransferPage] = useState(1);
  const [transferPageSize, setTransferPageSize] = useState(10);
  const [selectedTransfer, setSelectedTransfer] = useState(null);
  const [transferForm, setTransferForm] = useState({
    fromBranchId: context.session.branch_id || context.session.branchId || (context.branches && context.branches[0]?.id) || "",
    toBranchId: "",
    notes: "",
    items: []
  });

  // Universal Scanner & Entry Row States for Dispatch Stock Transfer
  const [transferScanInput, setTransferScanInput] = useState("");
  const [selectedEntryItem, setSelectedEntryItem] = useState(null); // { itemType, product|unit, name, stock, imei?, price? }
  const [entryQuantity, setEntryQuantity] = useState("1");
  const [transferAwaitingPhoneModel, setTransferAwaitingPhoneModel] = useState(null); // { modelId, name, units }
  const [transferInlineError, setTransferInlineError] = useState("");
  const [productDropdownQuery, setProductDropdownQuery] = useState("");
  const [isProductDropdownOpen, setIsProductDropdownOpen] = useState(false);
  const [productDropdownHighlightedIndex, setProductDropdownHighlightedIndex] = useState(0);

  const [transferBranchUnits, setTransferBranchUnits] = useState([]);
  const [transferDestinations, setTransferDestinations] = useState([]);
  const [isLoadingTransferUnits, setIsLoadingTransferUnits] = useState(false);

  const transferScannerInputRef = useRef(null);
  const productDropdownContainerRef = useRef(null);
  const productDropdownInputRef = useRef(null);
  const quantityInputRef = useRef(null);
  const addButtonRef = useRef(null);

  // Close product dropdown on click outside
  useEffect(() => {
    function handleClickOutsideDropdown(e) {
      if (productDropdownContainerRef.current && !productDropdownContainerRef.current.contains(e.target)) {
        setIsProductDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutsideDropdown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutsideDropdown);
    };
  }, []);

  // Load in-stock units for source branch
  const loadTransferBranchUnits = useCallback(async (bId) => {
    if (!bId) {
      setTransferBranchUnits([]);
      return;
    }
    setIsLoadingTransferUnits(true);
    try {
      const unitsData = await api.inventory(`?branchId=${bId}&status=in_stock`);
      setTransferBranchUnits(Array.isArray(unitsData) ? unitsData : []);
    } catch (err) {
      console.error("Failed to load source branch units for transfer:", err);
    } finally {
      setIsLoadingTransferUnits(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === "transfers" && transferForm.fromBranchId) {
      loadTransferBranchUnits(transferForm.fromBranchId);
    }
  }, [activeTab, transferForm.fromBranchId, loadTransferBranchUnits]);

  // Returns state & pagination
  const [returnsList, setReturnsList] = useState([]);
  const [returnTypeFilter, setReturnTypeFilter] = useState("");
  const [returnSearch, setReturnSearch] = useState("");
  const [returnPage, setReturnPage] = useState(1);
  const [returnPageSize, setReturnPageSize] = useState(10);
  const [selectedReturn, setSelectedReturn] = useState(null);
  const [returnForm, setReturnForm] = useState({
    branchId: context.session.branch_id || context.session.branchId || "",
    returnType: "customer_return",
    referenceId: "",
    returnDate: new Date().toISOString().slice(0, 10),
    paymentMethod: "cash",
    reason: "",
    notes: "",
    items: [{ itemType: "handset", imei: "", productId: "", quantity: 1, refundRate: "", itemCondition: "good" }]
  });

  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [productToDelete, setProductToDelete] = useState(null);
  const [categoryToDelete, setCategoryToDelete] = useState(null);
  const [transferToReceive, setTransferToReceive] = useState(null);
  const [transferToCancel, setTransferToCancel] = useState(null);
  const [showClearTransferConfirm, setShowClearTransferConfirm] = useState(false);

  const filteredTransfers = useMemo(() => transfers.filter((t) => {
    if (transferFilterStatus && t.status !== transferFilterStatus) return false;
    if (!transferSearch.trim()) return true;
    const q = transferSearch.toLowerCase();
    return (
      (t.transfer_number && t.transfer_number.toLowerCase().includes(q)) ||
      (t.from_branch_name && t.from_branch_name.toLowerCase().includes(q)) ||
      (t.to_branch_name && t.to_branch_name.toLowerCase().includes(q)) ||
      (t.created_by_name && t.created_by_name.toLowerCase().includes(q))
    );
  }), [transfers, transferFilterStatus, transferSearch]);
  const transferSortAccessors = useMemo(() => ({
    transfer_number: (row) => row.transfer_number || "",
    route: (row) => isStaff
      ? (String(row.from_branch_id) === String(context.session?.branch_id || context.session?.branchId) ? `To ${row.to_branch_name}` : `From ${row.from_branch_name}`)
      : `${row.from_branch_name} → ${row.to_branch_name}`,
    status: (row) => row.status || "",
    created_at: (row) => row.created_at || "",
    created_by_name: (row) => row.created_by_name || "Staff",
    received_by_name: (row) => row.received_by_name || ""
  }), [isStaff, context.session?.branch_id, context.session?.branchId]);
  const { sortedRows: sortedTransfers, sort: transferSort, toggleSort: toggleTransferSort } =
    useTableSort(filteredTransfers, transferSortAccessors, () => setTransferPage(1));

  const filteredReturns = useMemo(() => returnsList.filter((r) => {
    if (returnTypeFilter && r.return_type !== returnTypeFilter) return false;
    if (!returnSearch.trim()) return true;
    const q = returnSearch.toLowerCase();
    return (
      (r.return_number && r.return_number.toLowerCase().includes(q)) ||
      (r.branch_name && r.branch_name.toLowerCase().includes(q)) ||
      (r.reason && r.reason.toLowerCase().includes(q)) ||
      (r.created_by_name && r.created_by_name.toLowerCase().includes(q))
    );
  }), [returnsList, returnTypeFilter, returnSearch]);
  const returnSortAccessors = useMemo(() => ({
    return_number: (row) => row.return_number || "",
    total_refund_amount: (row) => Number(row.total_refund_amount || 0),
    return_type: (row) => row.return_type || "",
    reason: (row) => row.reason || "",
    branch_name: (row) => row.branch_name || "",
    return_date: (row) => row.return_date || "",
    created_by_name: (row) => row.created_by_name || "Staff"
  }), []);
  const { sortedRows: sortedReturns, sort: returnSort, toggleSort: toggleReturnSort } =
    useTableSort(filteredReturns, returnSortAccessors, () => setReturnPage(1));

  useEffect(() => {
    if (activeTab === "imei") {
      loadUnits();
    } else if (activeTab === "add_product" || activeTab === "products") {
      loadCatalog();
    } else if (activeTab === "transfers") {
      loadTransfers();
      loadCatalog();
      api.transferDestinations().then((rows) => setTransferDestinations(Array.isArray(rows) ? rows : [])).catch(() => setTransferDestinations([]));
    } else if (activeTab === "returns") {
      loadReturns();
      loadCatalog();
    }
  }, [activeTab, productBranchId, selectedCategoryFilter, transferFilterStatus, returnTypeFilter]);

  async function loadUnits() {
    setError("");
    try {
      const query = new URLSearchParams(
        Object.entries(filters).filter(([, value]) => value !== "" && value !== null)
      ).toString();
      setUnits(await api.inventory(query ? `?${query}` : ""));
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  // Always fetches the full branch/category set: catalog search is
  // client-only (filterCatalogProducts) and is never sent here, so a
  // reload while search text is present cannot poison `products` with
  // a search subset that clearing the field would fail to restore.
  async function loadCatalog({ categoryId = selectedCategoryFilter, branchId = productBranchId } = {}) {
    const requestId = ++catalogRequestRef.current;
    setError("");
    try {
      const cats = await api.categories();
      if (requestId !== catalogRequestRef.current) return;
      setCategories(cats);

      const params = new URLSearchParams();
      if (branchId) params.append("branchId", branchId);
      if (categoryId) params.append("categoryId", categoryId);

      const queryStr = params.toString() ? `?${params.toString()}` : "";
      const prods = await api.products(queryStr);
      if (requestId !== catalogRequestRef.current) return;
      setProducts(prods);
      if (context.setProducts) {
        context.setProducts(prods);
      }
    } catch (loadError) {
      if (requestId === catalogRequestRef.current) {
        setError(loadError.message);
      }
    }
  }

  async function loadTransfers() {
    setError("");
    try {
      const queryStr = transferFilterStatus ? `?status=${transferFilterStatus}` : "";
      setTransfers(await api.transfers(queryStr));
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  async function loadReturns() {
    setError("");
    try {
      const queryStr = returnTypeFilter ? `?returnType=${returnTypeFilter}` : "";
      setReturnsList(await api.returns(queryStr));
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  async function lookupImei(imei) {
    try {
      setTrace(await api.imeiLookup(imei));
      smoothScrollTo("imei-traceability-card", { offset: 85, delay: 60 });
    } catch (lookupError) {
      setError(lookupError.message);
    }
  }

  async function handleCreateProduct(e) {
    e.preventDefault();
    if (!canCreate) {
      setError("Permission denied: You do not have permission to create products.");
      return;
    }
    setError("");
    setMessage("");
    try {
      const openQty = Number(productForm.openingStockQuantity || productForm.initialStock || 0);
      const openCost = Number(productForm.openingCostPrice || productForm.costPrice || 0);

      await api.createProduct({
        ...productForm,
        categoryId: productForm.categoryId ? Number(productForm.categoryId) : null,
        costPrice: Number(productForm.costPrice || 0),
        salePrice: Number(productForm.salePrice || 0),
        alertQuantity: Number(productForm.alertQuantity || 5),
        initialStock: openQty,
        openingStockQuantity: openQty,
        openingCostPrice: openCost,
        branchId: productForm.branchId ? Number(productForm.branchId) : null
      });
      setMessage(`Product "${productForm.name}" created with opening stock successfully`);
      setProductForm({
        name: "",
        categoryId: categories[0]?.id || "",
        itemType: "accessory",
        hasImei: false,
        costPrice: "",
        salePrice: "",
        alertQuantity: "5",
        initialStock: "0",
        openingStockQuantity: "",
        openingCostPrice: "",
        branchId: context.session.branch_id || context.session.branchId || ""
      });
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleEditProductSubmit(e) {
    e.preventDefault();
    if (!canEdit) {
      setEditProductError("Permission denied: You do not have permission to update products.");
      return;
    }
    if (!editingProduct) return;
    setError("");
    setEditProductError("");
    setMessage("");
    try {
      await api.updateProduct(editingProduct.id, {
        name: editProductForm.name,
        categoryId: editProductForm.categoryId ? Number(editProductForm.categoryId) : null,
        costPrice: Number(editProductForm.costPrice || 0),
        salePrice: Number(editProductForm.salePrice || 0),
        alertQuantity: Number(editProductForm.alertQuantity || 5),
        openingStockQuantity: Number(editProductForm.openingStockQuantity || 0),
        openingCostPrice: Number(editProductForm.openingCostPrice || 0)
      });
      setMessage(`Product "${editProductForm.name}" updated successfully`);
      setEditingProduct(null);
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      // Inside the modal: the page-level alert sits behind the backdrop.
      setEditProductError(err.message);
    }
  }

  function handleDeleteProduct(product) {
    if (!canDelete) {
      setError("Permission denied: You do not have permission to delete products.");
      return;
    }
    if (!product) return;
    setProductToDelete(product);
  }

  async function confirmDeleteProduct() {
    if (!productToDelete) return;
    const product = productToDelete;
    setProductToDelete(null);
    setError("");
    setMessage("");
    try {
      await api.deleteProduct(product.id);
      setMessage(`Product "${product.name}" deleted successfully.`);
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message || "Failed to delete product.");
    }
  }

  async function handleCreateCategory(e) {
    e.preventDefault();
    if (!canCreate) {
      setError("Permission denied: You do not have permission to create categories.");
      return;
    }
    if (!categoryName.trim()) return;
    setError("");
    setMessage("");
    try {
      await api.createCategory({ name: categoryName.trim() });
      setMessage(`Category '${categoryName}' added`);
      setCategoryName("");
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message);
    }
  }

  function handleStartEditCategory(cat) {
    setEditingCategory(cat);
    setEditCategoryName(cat.name || "");
  }

  async function handleSaveEditCategory(e) {
    e.preventDefault();
    if (!canEdit) {
      setError("Permission denied: You do not have permission to update categories.");
      return;
    }
    if (!editingCategory || !editCategoryName.trim()) return;
    setError("");
    setMessage("");
    try {
      await api.updateCategory(editingCategory.id, { name: editCategoryName.trim() });
      setMessage(`Category updated to "${editCategoryName.trim()}" successfully.`);
      setEditingCategory(null);
      setEditCategoryName("");
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message || "Failed to update category.");
    }
  }

  function handleDeleteCategory(cat) {
    if (!canDelete) {
      setError("Permission denied: You do not have permission to delete categories.");
      return;
    }
    if (!cat) return;
    setCategoryToDelete(cat);
  }

  async function confirmDeleteCategory() {
    if (!categoryToDelete) return;
    const cat = categoryToDelete;
    setCategoryToDelete(null);
    setError("");
    setMessage("");
    try {
      await api.deleteCategory(cat.id);
      setMessage(`Category "${cat.name}" deleted successfully.`);
      if (editingCategory?.id === cat.id) {
        setEditingCategory(null);
        setEditCategoryName("");
      }
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message || "Failed to delete category.");
    }
  }

  async function handleStockAdjust(e) {
    e.preventDefault();
    if (!canEdit) {
      setError("Permission denied: You do not have permission to adjust product stock.");
      return;
    }
    if (!adjustModal) return;
    setError("");
    setMessage("");
    try {
      await api.adjustProductStock({
        branchId: Number(adjustModal.branchId),
        productId: adjustModal.product.id,
        adjustmentType: adjustModal.adjustmentType,
        quantity: Number(adjustModal.quantity)
      });
      setMessage(`Stock adjusted for ${adjustModal.product.name}`);
      setAdjustModal(null);
      loadCatalog();
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message);
    }
  }

  const transferCounts = useMemo(() => {
    let phones = 0;
    let productsCount = 0;
    (transferForm.items || []).forEach((it) => {
      if (it.itemType === "handset" || it.imei) {
        phones += 1;
      } else {
        productsCount += Number(it.quantity || 1);
      }
    });
    return { phones, products: productsCount, total: phones + productsCount };
  }, [transferForm.items]);

  // Searchable Product & Phone Model items for the Product Dropdown in Dispatch Stock Transfer
  const productDropdownItems = useMemo(() => {
    const rawQ = (productDropdownQuery || "").trim().toLowerCase();
    const q = rawQ.replace(/\s+/g, " ");
    const list = [];

    // 1. Accessories & Products (availableProducts)
    (availableProducts || []).forEach((p) => {
      const name = (p.name || "").trim();
      const nameLower = name.toLowerCase().replace(/\s+/g, " ");
      const barcode = (p.barcode ? String(p.barcode) : "").trim();
      const sku = (p.sku ? String(p.sku) : "").trim();
      const stock = Number(p.stock_quantity ?? 0);
      const inStock = stock > 0;
      const price = Number(p.sale_price ?? p.salePrice ?? 0);

      let rank = 0;
      if (!q) {
        rank = inStock ? 10 : 1;
      } else if (nameLower.startsWith(q)) {
        rank = 50;
      } else if (nameLower.includes(q)) {
        rank = 25;
      } else if (barcode.toLowerCase().includes(q) || sku.toLowerCase().includes(q)) {
        rank = 15;
      }

      if (rank > 0) {
        list.push({
          id: `prod-${p.id}`,
          itemType: "product",
          name,
          secondaryText: [sku ? `SKU: ${sku}` : null, barcode ? `Barcode: ${barcode}` : null].filter(Boolean).join(" • "),
          salePrice: price > 0 ? `Rs. ${price.toLocaleString()}` : "",
          stock,
          inStock,
          stockLabel: inStock ? (isUrdu ? `اسٹاک: ${stock}` : `In stock: ${stock}`) : (isUrdu ? "اسٹاک ختم" : "Out of stock"),
          rank,
          rawItem: p
        });
      }
    });

    // 2. Mobile Handset Models (from context.models + distinct models in transferBranchUnits)
    const modelMap = new Map();
    (context.models || []).forEach((m) => {
      if (m && m.id) {
        modelMap.set(String(m.id), {
          id: m.id,
          company: m.company || "",
          model_name: m.model_name || "",
          variant: m.variant || "",
          sale_price: m.sale_price || m.unit_price || 0
        });
      }
    });
    (transferBranchUnits || []).forEach((u) => {
      const key = u.model_id ? String(u.model_id) : `name-${u.company}-${u.model_name}`;
      if (!modelMap.has(key)) {
        modelMap.set(key, {
          id: u.model_id || key,
          company: u.company || "",
          model_name: u.model_name || "",
          variant: u.variant || "",
          sale_price: u.sale_price || 0
        });
      }
    });

    modelMap.forEach((m) => {
      const matchingUnits = (transferBranchUnits || []).filter(
        (u) =>
          String(u.model_id) === String(m.id) ||
          (!u.model_id && u.model_name && u.model_name.toLowerCase() === (m.model_name || "").toLowerCase())
      );
      const stock = matchingUnits.length;
      const inStock = stock > 0;
      const fullName = `${m.company || ""} ${m.model_name || ""}${m.variant ? ` (${m.variant})` : ""}`.trim() || m.model_name || "Phone Model";
      const nameLower = fullName.toLowerCase().replace(/\s+/g, " ");
      const price = Number(m.sale_price || 0);

      let rank = 0;
      if (!q) {
        rank = inStock ? 10 : 1;
      } else if (nameLower.startsWith(q)) {
        rank = 50;
      } else if (nameLower.includes(q)) {
        rank = 25;
      }

      if (rank > 0) {
        list.push({
          id: `phone-model-${m.id}`,
          itemType: "phone_model",
          name: fullName,
          secondaryText: isUrdu ? "موبائل فون ماڈل (IMEI درکار ہے)" : "Mobile Phone Model (Requires IMEI scan)",
          salePrice: price > 0 ? `Rs. ${price.toLocaleString()}` : "",
          stock,
          inStock,
          stockLabel: inStock ? (isUrdu ? `اسٹاک: ${stock} فون` : `In stock: ${stock} units`) : (isUrdu ? "اسٹاک ختم" : "Out of stock"),
          rank,
          rawItem: { ...m, units: matchingUnits }
        });
      }
    });

    // Sort order:
    // 1. Starts-with (rank 50) before contains (rank 25)
    // 2. In-stock before out-of-stock
    // 3. Name alphabetical
    list.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return list.slice(0, 30);
  }, [productDropdownQuery, availableProducts, context.models, transferBranchUnits, isUrdu]);

  async function handleTransferScan(rawInput) {
    const raw = (rawInput || "").trim();
    if (!raw) return;

    setTransferInlineError("");

    // Special flow: If already awaiting an IMEI for a selected phone model
    if (transferAwaitingPhoneModel) {
      let imeiCandidate = null;
      const qrMatch = raw.match(/IMEI[:=\s]+([0-9]{14,16})/i);
      if (qrMatch) {
        imeiCandidate = qrMatch[1];
      } else if (/^\d{14,16}$/.test(raw)) {
        imeiCandidate = raw;
      }

      if (!imeiCandidate) {
        setTransferInlineError(
          isUrdu
            ? `براہ کرم ماڈل "${transferAwaitingPhoneModel.name}" کے لیے 14-16 ہندسوں کا IMEI یا QR کوڈ اسکین کریں۔`
            : `Please scan or enter a 14-16 digit IMEI or QR tag for "${transferAwaitingPhoneModel.name}".`
        );
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }

      // Check duplicate IMEI in transfer list:
      // "<Phone model> (IMEI ...<last4>) is already added to this transfer."
      const isDuplicate = (transferForm.items || []).some(
        (it) => it.itemType === "handset" && it.imei === imeiCandidate
      );
      if (isDuplicate) {
        const last4 = imeiCandidate.slice(-4);
        setTransferInlineError(
          `${transferAwaitingPhoneModel.name} (IMEI ...${last4}) is already added to this transfer`
        );
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }

      // Check local source branch units
      let unit = (transferBranchUnits || []).find((u) => u.imei === imeiCandidate);

      if (!unit) {
        try {
          const lookup = await api.imeiLookup(imeiCandidate);
          if (lookup && lookup.id) {
            if (lookup.current_status !== "in_stock" || String(lookup.branch_id) !== String(transferForm.fromBranchId)) {
              setTransferInlineError(`${transferAwaitingPhoneModel.name} — no stock available here`);
              setTimeout(() => transferScannerInputRef.current?.focus(), 50);
              return;
            }
            unit = lookup;
          }
        } catch (err) {
          // not found
        }
      }

      if (!unit) {
        setTransferInlineError("No product found for this code");
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }

      const phoneDisplayName = `${unit.company || ""} ${unit.model_name || ""}${unit.variant ? ` (${unit.variant})` : ""}${unit.storage ? ` • ${unit.storage}` : ""}${unit.color ? ` • ${unit.color}` : ""}`.trim() || transferAwaitingPhoneModel.name || "Mobile Handset";

      setSelectedEntryItem({
        itemType: "handset",
        imei: unit.imei,
        modelId: unit.model_id,
        name: phoneDisplayName,
        stock: 1,
        salePrice: unit.sale_price || transferAwaitingPhoneModel.salePrice || 0,
        rawItem: unit
      });
      setEntryQuantity("1");
      setTransferAwaitingPhoneModel(null);
      setTransferScanInput("");
      setProductDropdownQuery("");
      setTransferInlineError("");

      // Focus jumps to Quantity (prefilled 1 and highlighted)
      setTimeout(() => {
        if (quantityInputRef.current) {
          quantityInputRef.current.focus();
          quantityInputRef.current.select();
        }
      }, 50);
      return;
    }

    // Normal Scan Auto-Detection Pipeline:
    // 1. QR TAG: input contains "IMEI:" -> extract IMEI
    // 2. IMEI: pure 14-16 digits
    let imeiCandidate = null;
    const qrMatch = raw.match(/IMEI[:=\s]+([0-9]{14,16})/i);
    if (qrMatch) {
      imeiCandidate = qrMatch[1];
    } else {
      const cleanDigits = raw.replace(/[\s-]/g, "");
      if (/^\d{14,16}$/.test(cleanDigits)) {
        imeiCandidate = cleanDigits;
      }
    }

    if (imeiCandidate) {
      // Duplicate IMEI check
      const duplicateHandset = (transferForm.items || []).find(
        (it) => it.itemType === "handset" && it.imei === imeiCandidate
      );
      if (duplicateHandset) {
        const last4 = imeiCandidate.slice(-4);
        setTransferInlineError(`${duplicateHandset.name} (IMEI ...${last4}) is already added to this transfer`);
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }

      // Check source branch units
      let unit = (transferBranchUnits || []).find((u) => u.imei === imeiCandidate);
      if (!unit) {
        try {
          const lookup = await api.imeiLookup(imeiCandidate);
          if (lookup && lookup.id) {
            if (lookup.current_status !== "in_stock" || String(lookup.branch_id) !== String(transferForm.fromBranchId)) {
              const name = `${lookup.company || ""} ${lookup.model_name || ""}`.trim() || "Handset";
              setTransferInlineError(`${name} — no stock available here`);
              setTimeout(() => transferScannerInputRef.current?.focus(), 50);
              return;
            }
            unit = lookup;
          }
        } catch (err) {
          // not found
        }
      }

      if (unit) {
        const handsetDisplayName = `${unit.company || ""} ${unit.model_name || ""}${unit.variant ? ` (${unit.variant})` : ""}${unit.storage ? ` • ${unit.storage}` : ""}${unit.color ? ` • ${unit.color}` : ""}`.trim() || "Mobile Handset";

        setSelectedEntryItem({
          itemType: "handset",
          imei: unit.imei,
          modelId: unit.model_id,
          name: handsetDisplayName,
          stock: 1,
          salePrice: unit.sale_price || 0,
          rawItem: unit
        });
        setEntryQuantity("1");
        setTransferScanInput("");
        setProductDropdownQuery("");
        setTransferInlineError("");

        setTimeout(() => {
          if (quantityInputRef.current) {
            quantityInputRef.current.focus();
            quantityInputRef.current.select();
          }
        }, 50);
        return;
      } else {
        // Unknown code: "No product found for this code", preserves scan field text & focus
        setTransferInlineError("No product found for this code");
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }
    }

    // 3. BARCODE / SKU exact match (case-insensitive)
    const cleanRaw = raw.toLowerCase();
    const cleanNoSpaces = raw.replace(/[\s-]/g, "").toLowerCase();
    const matchedProduct = (availableProducts || []).find((p) => {
      const b = p.barcode ? String(p.barcode).trim().toLowerCase() : "";
      const s = p.sku ? String(p.sku).trim().toLowerCase() : "";
      return (b && (b === cleanRaw || b.replace(/[\s-]/g, "") === cleanNoSpaces)) ||
             (s && (s === cleanRaw || s.replace(/[\s-]/g, "") === cleanNoSpaces));
    });

    if (matchedProduct) {
      const stock = Number(matchedProduct.stock_quantity ?? 0);
      if (stock <= 0) {
        setTransferInlineError(`${matchedProduct.name} — no stock available here`);
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }

      setSelectedEntryItem({
        itemType: "product",
        productId: Number(matchedProduct.id),
        name: matchedProduct.name,
        sku: matchedProduct.sku || "",
        barcode: matchedProduct.barcode || "",
        categoryName: matchedProduct.category_name || "Accessory",
        stock: stock,
        salePrice: matchedProduct.sale_price ?? matchedProduct.salePrice ?? 0,
        rawItem: matchedProduct
      });
      setEntryQuantity("1");
      setTransferScanInput("");
      setProductDropdownQuery("");
      setTransferInlineError("");

      setTimeout(() => {
        if (quantityInputRef.current) {
          quantityInputRef.current.focus();
          quantityInputRef.current.select();
        }
      }, 50);
      return;
    }

    // 4. Exact Product Name match (case-insensitive)
    const matchedByName = (availableProducts || []).find(
      (p) => p.name && p.name.trim().toLowerCase() === cleanRaw
    );
    if (matchedByName) {
      const stock = Number(matchedByName.stock_quantity ?? 0);
      if (stock <= 0) {
        setTransferInlineError(`${matchedByName.name} — no stock available here`);
        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
        return;
      }

      setSelectedEntryItem({
        itemType: "product",
        productId: Number(matchedByName.id),
        name: matchedByName.name,
        sku: matchedByName.sku || "",
        barcode: matchedByName.barcode || "",
        categoryName: matchedByName.category_name || "Accessory",
        stock: stock,
        salePrice: matchedByName.sale_price ?? matchedByName.salePrice ?? 0,
        rawItem: matchedByName
      });
      setEntryQuantity("1");
      setTransferScanInput("");
      setProductDropdownQuery("");
      setTransferInlineError("");

      setTimeout(() => {
        if (quantityInputRef.current) {
          quantityInputRef.current.focus();
          quantityInputRef.current.select();
        }
      }, 50);
      return;
    }

    // 5. Code not found:
    // "Unknown code: 'No product found for this code', preserves scan field text & focus."
    setTransferInlineError("No product found for this code");
    setTimeout(() => transferScannerInputRef.current?.focus(), 50);
  }

  function handleSelectDropdownItem(item) {
    if (!item || !item.inStock) return;
    setTransferInlineError("");

    if (item.itemType === "product") {
      const p = item.rawItem;
      setSelectedEntryItem({
        itemType: "product",
        productId: Number(p.id),
        name: p.name,
        sku: p.sku || "",
        barcode: p.barcode || "",
        categoryName: p.category_name || "Accessory",
        stock: item.stock,
        salePrice: item.salePrice,
        rawItem: p
      });
      setEntryQuantity("1");
      setProductDropdownQuery("");
      setIsProductDropdownOpen(false);
      setProductDropdownHighlightedIndex(0);

      // Focus jumps to Quantity field, prefilled 1 and highlighted!
      setTimeout(() => {
        if (quantityInputRef.current) {
          quantityInputRef.current.focus();
          quantityInputRef.current.select();
        }
      }, 50);
    } else if (item.itemType === "phone_model") {
      // Step 9: selecting a phone MODEL in dropdown moves focus BACK to Scan Field to scan unit's IMEI
      setTransferAwaitingPhoneModel({
        modelId: item.rawItem.id,
        name: item.name,
        stock: item.stock,
        salePrice: item.salePrice,
        rawItem: item.rawItem
      });
      setSelectedEntryItem(null);
      setProductDropdownQuery("");
      setIsProductDropdownOpen(false);
      setProductDropdownHighlightedIndex(0);

      setTimeout(() => {
        transferScannerInputRef.current?.focus();
      }, 50);
    }
  }

  function handleAddEntryItem() {
    setTransferInlineError("");

    if (!selectedEntryItem) {
      if (transferScanInput.trim()) {
        handleTransferScan(transferScanInput);
        return;
      }
      setTransferInlineError(isUrdu ? "براہ کرم پہلے پروڈکٹ اسکین کریں یا منتخب کریں" : "Please scan or select a product first");
      transferScannerInputRef.current?.focus();
      return;
    }

    // 1. Handset
    if (selectedEntryItem.itemType === "handset") {
      const last4 = String(selectedEntryItem.imei).slice(-4);
      const isDuplicate = (transferForm.items || []).some(
        (it) => it.itemType === "handset" && it.imei === selectedEntryItem.imei
      );
      if (isDuplicate) {
        setTransferInlineError(`${selectedEntryItem.name} (IMEI ...${last4}) is already added to this transfer`);
        return;
      }

      setTransferForm((prev) => ({
        ...prev,
        items: [
          ...(prev.items || []),
          {
            itemType: "handset",
            imei: selectedEntryItem.imei,
            modelId: selectedEntryItem.modelId,
            name: selectedEntryItem.name,
            quantity: 1
          }
        ]
      }));

      // Reset entry row & return focus to Scan Field
      setSelectedEntryItem(null);
      setEntryQuantity("1");
      setTransferScanInput("");
      setProductDropdownQuery("");
      setTransferAwaitingPhoneModel(null);
      setTransferInlineError("");
      setTimeout(() => transferScannerInputRef.current?.focus(), 50);
      return;
    }

    // 2. Product
    if (selectedEntryItem.itemType === "product") {
      const qtyToAdd = parseInt(entryQuantity, 10);
      if (isNaN(qtyToAdd) || qtyToAdd < 1) {
        setTransferInlineError(isUrdu ? "تعداد کم از کم 1 ہونی چاہیے" : "Quantity must be at least 1");
        quantityInputRef.current?.focus();
        return;
      }

      const availableStock = selectedEntryItem.stock;
      if (availableStock <= 0) {
        setTransferInlineError(`${selectedEntryItem.name} — no stock available here`);
        return;
      }

      // Check existing line item in transferForm
      const existingIndex = (transferForm.items || []).findIndex(
        (it) => it.itemType === "product" && String(it.productId) === String(selectedEntryItem.productId)
      );

      let existingQty = 0;
      if (existingIndex >= 0) {
        existingQty = Number(transferForm.items[existingIndex].quantity || 0);
      }
      const totalNewQty = existingQty + qtyToAdd;

      if (totalNewQty > availableStock) {
        setTransferInlineError(`${selectedEntryItem.name} — only ${availableStock} available here`);
        quantityInputRef.current?.focus();
        return;
      }

      if (existingIndex >= 0) {
        // Increment existing line's quantity
        setTransferForm((prev) => ({
          ...prev,
          items: prev.items.map((it, idx) =>
            idx === existingIndex ? { ...it, quantity: totalNewQty } : it
          )
        }));
      } else {
        // Add new line
        setTransferForm((prev) => ({
          ...prev,
          items: [
            ...(prev.items || []),
            {
              itemType: "product",
              productId: Number(selectedEntryItem.productId),
              name: selectedEntryItem.name,
              sku: selectedEntryItem.sku || "",
              barcode: selectedEntryItem.barcode || "",
              categoryName: selectedEntryItem.categoryName || "Accessory",
              quantity: qtyToAdd
            }
          ]
        }));
      }

      // Reset entry row & return focus to Scan Field
      setSelectedEntryItem(null);
      setEntryQuantity("1");
      setTransferScanInput("");
      setProductDropdownQuery("");
      setTransferAwaitingPhoneModel(null);
      setTransferInlineError("");
      setTimeout(() => transferScannerInputRef.current?.focus(), 50);
    }
  }

  function updateTransferItemQty(index, newQty) {
    const item = transferForm.items[index];
    if (newQty !== "") {
      const qty = parseInt(newQty, 10) || 1;
      if (item && item.itemType === "product") {
        const prod = (availableProducts || []).find((p) => String(p.id) === String(item.productId));
        const stock = prod ? Number(prod.stock_quantity ?? 0) : 9999;
        if (qty > stock) {
          setTransferInlineError(`"${item.name}" — only ${stock} available here`);
          return;
        }
      }
    }
    setTransferInlineError("");
    setTransferForm((prev) => ({
      ...prev,
      items: prev.items.map((it, idx) => (idx === index ? { ...it, quantity: newQty } : it))
    }));
  }

  function removeTransferItem(index) {
    setTransferInlineError("");
    setTransferForm((prev) => ({
      ...prev,
      items: prev.items.filter((_, idx) => idx !== index)
    }));
  }

  async function handleCreateTransfer(e) {
    if (e) e.preventDefault();
    if (!canCreate) {
      setError("Permission denied: You do not have permission to dispatch transfers.");
      return;
    }
    setError("");
    setMessage("");

    if (!transferForm.fromBranchId) {
      setError(isStaff ? "Your branch is not available" : "Please select the Source Branch (From)");
      return;
    }
    if (!transferForm.toBranchId) {
      setError("Please select the Destination Branch (To)");
      return;
    }
    if (String(transferForm.fromBranchId) === String(transferForm.toBranchId)) {
      setError("Destination branch cannot be the same");
      return;
    }

    const items = (transferForm.items || [])
      .filter((item) => (item.itemType === "handset" ? item.imei : item.productId))
      .map((item) => {
        if (item.itemType === "handset") {
          return { imei: item.imei.trim() };
        }
        return { productId: Number(item.productId), quantity: Number(item.quantity || 1) };
      });

    if (!items.length) {
      setError("Add at least one handset or accessory to the transfer order before dispatching.");
      return;
    }

    try {
      const res = await api.createTransfer({
        fromBranchId: Number(transferForm.fromBranchId),
        toBranchId: Number(transferForm.toBranchId),
        notes: transferForm.notes,
        items
      });
      setMessage(`Transfer ${res.transfer_number} dispatched successfully.`);
      setTransferForm((prev) => ({
        ...prev,
        toBranchId: "",
        notes: "",
        items: []
      }));
      setSelectedEntryItem(null);
      setEntryQuantity("1");
      setTransferScanInput("");
      setProductDropdownQuery("");
      setIsProductDropdownOpen(false);
      setTransferAwaitingPhoneModel(null);
      setTransferInlineError("");
      loadTransfers();
      if (transferForm.fromBranchId) {
        loadTransferBranchUnits(transferForm.fromBranchId);
      }
      context?.refreshAll?.();
    } catch (err) {
      setError(err.message || "Failed to dispatch stock transfer");
    }
  }

  function handleReceiveTransfer(id) {
    if (!canEdit) {
      setError("Permission denied: You do not have permission to receive transfers.");
      return;
    }
    setTransferToReceive(id);
  }

  async function confirmReceiveTransfer() {
    if (!transferToReceive) return;
    const id = transferToReceive;
    setTransferToReceive(null);
    setError("");
    setMessage("");
    try {
      const res = await api.receiveTransfer(id);
      setMessage(`Transfer ${res.transfer_number} marked completed.`);
      loadTransfers();
      if (selectedTransfer?.id === id) {
        setSelectedTransfer(await api.transfer(id));
      }
    } catch (err) {
      setError(err.message);
    }
  }

  function handleCancelTransfer(id) {
    if (!canDelete) {
      setError("Permission denied: You do not have permission to cancel transfers.");
      return;
    }
    setTransferToCancel(id);
  }

  async function confirmCancelTransfer() {
    if (!transferToCancel) return;
    const id = transferToCancel;
    setTransferToCancel(null);
    setError("");
    setMessage("");
    try {
      const res = await api.cancelTransfer(id);
      setMessage(`Transfer ${res.transfer_number} cancelled and stock reverted.`);
      loadTransfers();
      if (selectedTransfer?.id === id) {
        setSelectedTransfer(await api.transfer(id));
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCreateReturn(e) {
    e.preventDefault();
    if (!canCreate) {
      setError("Permission denied: You do not have permission to process returns.");
      return;
    }
    setError("");
    setMessage("");
    try {
      const items = returnForm.items
        .filter((item) => (item.itemType === "handset" ? item.imei : item.productId))
        .map((item) => {
          if (item.itemType === "handset") {
            return {
              imei: item.imei.trim(),
              refundRate: Number(item.refundRate || 0),
              itemCondition: item.itemCondition || "good"
            };
          }
          return {
            productId: Number(item.productId),
            quantity: Number(item.quantity || 1),
            refundRate: Number(item.refundRate || 0),
            itemCondition: item.itemCondition || "good"
          };
        });

      if (!items.length) {
        setError("Add at least one item to return");
        return;
      }

      const res = await api.createReturn({
        branchId: Number(returnForm.branchId),
        returnType: returnForm.returnType,
        referenceId: Number(returnForm.referenceId),
        returnDate: returnForm.returnDate,
        paymentMethod: returnForm.paymentMethod,
        reason: returnForm.reason,
        notes: returnForm.notes,
        items
      });
      setMessage(`Return ${res.return_number} processed successfully`);
      setReturnForm({
        branchId: context.session.branch_id || context.session.branchId || "",
        returnType: "customer_return",
        referenceId: "",
        returnDate: new Date().toISOString().slice(0, 10),
        paymentMethod: "cash",
        reason: "",
        notes: "",
        items: [{ itemType: "handset", imei: "", productId: "", quantity: 1, refundRate: "", itemCondition: "good" }]
      });
      loadReturns();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="page-stack">
      {error ? <div className="alert error">{error}</div> : null}
      {message ? <div className="alert success">{message}</div> : null}

      {/* --- TAB 1: IMEI --- */}
      {activeTab === "imei" && (
        <>
          <SectionCard
            title={t("inventory.filter_units", "Filter Serialized Units")}
            subtitle={isStaff ? "Search handsets by IMEI and status." : t("inventory.filter_units_subtitle", "Search handsets by IMEI, branch, and status.")}
          >
            <div className="form-grid">
              {!isStaff && (
              <label>
                {t("common.branch", "Branch")}
                <select
                  value={filters.branchId}
                  onChange={(event) => setFilters({ ...filters, branchId: event.target.value })}
                >
                  <option value="">{t("inventory.all_branches", "All accessible branches")}</option>
                  {context.branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
              </label>
              )}
              <label>
                {t("inventory.status", "Status")}
                <select
                  value={filters.status}
                  onChange={(event) => setFilters({ ...filters, status: event.target.value })}
                >
                  <option value="">All statuses</option>
                  <option value="in_stock">In Stock</option>
                  <option value="in_transit">In Transit (Transfer)</option>
                  <option value="sold">Sold</option>
                  <option value="returned">Returned</option>
                  <option value="returned_to_vendor">Returned to Vendor</option>
                </select>
              </label>
              <label>
                Search IMEI
                <input
                  value={filters.search}
                  onChange={(event) => setFilters({ ...filters, search: event.target.value })}
                  placeholder="Paste or type IMEI"
                />
              </label>
              <div className="full-span row-actions">
                <button className="primary-btn" type="button" onClick={loadUnits}>
                  Filter
                </button>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title="Inventory In Hand"
            subtitle="Current serialized units matching filter."
            action={
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  className="primary-btn btn-sm"
                  onClick={() => {
                    const tags = units.slice(0, 50).map((u) => ({
                      imei: u.imei,
                      modelName: u.company ? `${u.company} ${u.model_name}` : (u.model_name || "Handset"),
                      unitCost: u.cost_price,
                      sellingPrice: u.selling_price
                    }));
                    setQrItems(tags);
                    setShowQRModal(true);
                  }}
                >
                  Print QR Tags ({Math.min(units.length, 50)})
                </button>
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={() => exportToCSV("IMEI_Inventory", sortedUnits, [], { omitBranch: isStaff })}
                >
                  Export CSV
                </button>
              </div>
            }
          >
            {(() => {
              const totalPages = Math.max(1, Math.ceil(units.length / imeiPageSize));
              const currentPage = Math.min(imeiPage, totalPages);
              const start = (currentPage - 1) * imeiPageSize;
              const paginatedUnits = sortedUnits.slice(start, start + imeiPageSize);

              return (
                <>
                  <AdaptiveTable
                    columns={[
                      {
                        key: "imei",
                        label: "IMEI",
                        sortable: true,
                        priority: 1,
                        truncate: true,
                        tooltip: (unit) => unit.imei,
                        render: (_, unit) => <strong>{unit.imei}</strong>
                      },
                      {
                        key: "model_name",
                        label: "Model",
                        sortable: true,
                        priority: 1,
                        truncate: true,
                        tooltip: (unit) => `${unit.company || ""} ${unit.model_name || ""}`.trim(),
                        render: (_, unit) => onOpenItemHistory && unit.model_id ? (
                          <button
                            type="button" className="link-btn"
                            title="View inventory history"
                            onClick={() => onOpenItemHistory({
                              kind: "model", id: unit.model_id,
                              name: `${unit.company || ""} ${unit.model_name || ""}`.trim()
                            })}
                          >
                            {`${unit.company || ""} ${unit.model_name || ""}`.trim()}
                          </button>
                        ) : `${unit.company || ""} ${unit.model_name || ""}`.trim()
                      },
                      ...(!isStaff ? [{
                        key: "branch_name",
                        label: "Branch",
                        sortable: true,
                        priority: 3,
                        truncate: true,
                        render: (val) => val || "—"
                      }] : []),
                      {
                        key: "current_status",
                        label: "Status",
                        sortable: true,
                        priority: 2,
                        width: "1%",
                        render: (val) => (
                          <span className={`status-pill ${val || ""}`}>
                            {val}
                          </span>
                        )
                      },
                      {
                        key: "cost_price",
                        label: "Cost Price",
                        sortable: true,
                        priority: 3,
                        align: "right",
                        render: (val) => `PKR ${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      },
                      {
                        key: "sale_price",
                        label: "Sale Price",
                        sortable: true,
                        priority: 2,
                        align: "right",
                        render: (val) => `PKR ${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      }
                    ]}
                    data={paginatedUnits}
                    sort={imeiSort}
                    onSort={toggleImeiSort}
                    keyField="id"
                    emptyMessage="No units found matching filter."
                    actions={(unit) => (
                      <button className="ghost-btn btn-sm" onClick={() => lookupImei(unit.imei)}>
                        Trace
                      </button>
                    )}
                    actionsHeader="Action"
                  />

                  <PaginationBar
                    page={currentPage}
                    pageSize={imeiPageSize}
                    total={units.length}
                    totalPages={totalPages}
                    onPageChange={(p) => setImeiPage(p)}
                    onPageSizeChange={(s) => {
                      setImeiPageSize(s);
                      setImeiPage(1);
                    }}
                  />
                </>
              );
            })()}
          </SectionCard>

          <div id="imei-traceability-card" style={{ scrollMarginTop: "90px" }}>
            <SectionCard title="IMEI Traceability" subtitle="Lifecycle history and audit trace.">
            {trace ? (
              <div className="two-column">
                <div>
                  <h4>Unit Details</h4>
                  <p><strong>Model:</strong> {trace.company} {trace.model_name}</p>
                  {!isStaff && <p><strong>Current Branch:</strong> {trace.branch_name}</p>}
                  {isStaff && trace.branch_id && String(trace.branch_id) !== String(context.session?.branch_id || context.session?.branchId) && <p><strong>Location:</strong> {trace.branch_name}</p>}
                  <p><strong>Current Status:</strong> {trace.current_status}</p>
                  <p><strong>Cost Price:</strong> PKR {Number(trace.cost_price || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                  <p><strong>Sale Price:</strong> PKR {Number(trace.sale_price || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                </div>
                <div>
                  <h4>Audit Events</h4>
                  <ul className="timeline">
                    {trace.timeline?.map((event, index) => (
                      <li key={index}>
                        <strong>{event.movement_type || event.action}</strong>
                        <p className="muted">{event.created_at || event.timestamp}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <p className="muted">Click "Trace" next to any handset or enter an IMEI above to inspect its full lifecycle history.</p>
            )}
          </SectionCard>
        </div>
      </>
      )}

      {/* --- TAB 2a: ADD PRODUCT / ACCESSORY + PRODUCT CATEGORIES --- */}
      {/* --- TAB 2b: PRODUCT CATALOG & STOCK LEVELS (separate page) --- */}
      {(activeTab === "add_product" || activeTab === "products") && (
        <div className="page-stack">
          {activeTab === "add_product" && (
          <div className="two-column">
            <SectionCard
              title={t("inventory.add_product", "Add Product / Accessory")}
              subtitle={t("inventory.add_product_subtitle", "Non-serialized item sold by quantity.")}
            >
              <form className="form-grid" onSubmit={handleCreateProduct}>
                <label>
                  {t("inventory.product_name", "Product Name")}
                  <input
                    value={productForm.name}
                    onChange={(e) => setProductForm({ ...productForm, name: e.target.value })}
                    required
                  />
                </label>
                <label>
                  {t("inventory.category", "Category")}
                  <select
                    value={productForm.categoryId}
                    onChange={(e) => setProductForm({ ...productForm, categoryId: e.target.value })}
                  >
                    <option value="">{t("inventory.select_category", "Select Category")}</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("inventory.type", "Type")}
                  <select
                    value={productForm.itemType}
                    onChange={(e) => setProductForm({ ...productForm, itemType: e.target.value })}
                  >
                    <option value="accessory">{t("modals.accessory", "Accessory")}</option>
                    <option value="part">{t("modals.repair_part", "Spare Part")}</option>
                    <option value="service">{t("modals.service", "Service (e.g. Screen Replacement)")}</option>
                  </select>
                </label>
                <label>
                  {t("inventory.cost_price", "Cost Price (PKR)")}
                  <input
                    type="number"
                    value={productForm.costPrice}
                    onChange={(e) => setProductForm({ ...productForm, costPrice: e.target.value })}
                    onBlur={(e) => setProductForm({ ...productForm, costPrice: stripTrailingZeros(e.target.value) })}
                    style={{ direction: "ltr", unicodeBidi: "isolate" }}
                  />
                </label>
                <label>
                  {t("inventory.sale_price", "Sale / Retail Price (PKR)")}
                  <input
                    type="number"
                    value={productForm.salePrice}
                    onChange={(e) => setProductForm({ ...productForm, salePrice: e.target.value })}
                    onBlur={(e) => setProductForm({ ...productForm, salePrice: stripTrailingZeros(e.target.value) })}
                    style={{ direction: "ltr", unicodeBidi: "isolate" }}
                  />
                </label>
                <label>
                  {t("inventory.low_stock_alert", "Low Stock Alert Qty")}
                  <input
                    type="number"
                    value={productForm.alertQuantity}
                    onChange={(e) => setProductForm({ ...productForm, alertQuantity: e.target.value })}
                    style={{ direction: "ltr", unicodeBidi: "isolate" }}
                  />
                </label>
                <label>
                  {t("inventory.opening_stock_qty", "Opening Stock Quantity")}
                  <input
                    type="number"
                    min="0"
                    placeholder="0 units"
                    value={productForm.openingStockQuantity}
                    onChange={(e) => setProductForm({ ...productForm, openingStockQuantity: e.target.value })}
                    style={{ direction: "ltr", unicodeBidi: "isolate" }}
                  />
                </label>
                <label>
                  {t("inventory.opening_cost_price", "Opening Cost Price (PKR)")}
                  <input
                    type="number"
                    min="0"
                    placeholder="Defaults to Cost Price"
                    value={productForm.openingCostPrice}
                    onChange={(e) => setProductForm({ ...productForm, openingCostPrice: e.target.value })}
                    style={{ direction: "ltr", unicodeBidi: "isolate" }}
                  />
                </label>
                {!isStaff && (
                <label>
                  {t("inventory.branch_opening_stock", "Branch for Opening Stock")}
                  <select
                    value={productForm.branchId}
                    onChange={(e) => setProductForm({ ...productForm, branchId: e.target.value })}
                  >
                    <option value="">{t("common.select_branch", "Select Branch")}</option>
                    {(context.branches || []).map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </label>
                )}
                {!canCreate && (
                  <div className="alert info full-span" style={{ fontSize: "0.85rem" }}>
                    <Info size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> <strong>{language === "ur" ? "اختیار محدود ہے:" : "Creation Restricted:"}</strong> {language === "ur" ? "آپ کے پاس نیا پروڈکٹ یا اسٹاک شامل کرنے کے اختیارات نہیں ہیں۔" : "Your account does not have permission to add new products or inventory."}
                  </div>
                )}
                <div className="full-span row-actions">
                  <button className="primary-btn" type="submit" disabled={!canCreate}>
                    {canCreate ? `${t("inventory.create_product_btn", "Create Product")}` : `${t("inventory.create_product_restricted", "Create Product (Restricted)")}`}
                  </button>
                </div>
              </form>
            </SectionCard>

            <SectionCard
              title={t("inventory.product_categories_title", "Product Categories")}
              subtitle={t("inventory.product_categories_subtitle", "Add, edit, or delete categories to organize accessories and parts.")}
            >
              <form className="form-grid" onSubmit={editingCategory ? handleSaveEditCategory : handleCreateCategory}>
                <label className="full-span">
                  {editingCategory ? `${t("common.edit", "Edit Category Name")} (${editingCategory.name})` : t("inventory.category_name", "Category Name")}
                  <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.25rem" }}>
                    <input
                      value={editingCategory ? editCategoryName : categoryName}
                      onChange={(e) => editingCategory ? setEditCategoryName(e.target.value) : setCategoryName(e.target.value)}
                      placeholder={editingCategory ? "Enter updated category name..." : "e.g. Cables, Adapters, Batteries"}
                      required
                    />
                    <button
                      className="primary-btn"
                      type="submit"
                      disabled={editingCategory ? !canEdit : !canCreate}
                      title={editingCategory ? (!canEdit ? "Permission denied: Cannot edit category" : "") : (!canCreate ? "Permission denied: Cannot create category" : "")}
                      style={{ whiteSpace: "nowrap" }}
                    >
                      {editingCategory ? `${t("common.update", "Update")}` : `${t("common.save", "Save")}`}
                    </button>
                    {editingCategory && (
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => {
                          setEditingCategory(null);
                          setEditCategoryName("");
                        }}
                      >
                        {t("common.cancel", "Cancel")}
                      </button>
                    )}
                  </div>
                </label>
              </form>

              {/* Saved Product Categories Table in the Same Panel */}
              <div style={{ marginTop: "1rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                  <h4 style={{ margin: 0, fontSize: "0.88rem", color: "var(--text)" }}>
                    Saved Categories ({categories.length})
                  </h4>
                </div>

                {categories.length === 0 ? (
                  <div className="muted small" style={{ fontStyle: "italic", padding: "0.5rem 0" }}>
                    No categories saved yet. Enter a name above to create one.
                  </div>
                ) : (
                  <div style={{ maxHeight: "250px", overflowY: "auto", border: "1px solid var(--border)", borderRadius: "8px" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}>
                      <thead>
                        <tr style={{ background: "var(--surface-strong)", borderBottom: "1px solid var(--border)" }}>
                          <th style={{ padding: "4px 8px", textAlign: "left", fontSize: "0.74rem", color: "var(--muted)", fontWeight: "600" }}>Category Name</th>
                          {!isStaff && <th style={{ padding: "4px 8px", textAlign: "left", fontSize: "0.74rem", color: "var(--muted)", fontWeight: "600" }}>Branch</th>}
                          <th style={{ padding: "4px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontSize: "0.74rem", color: "var(--muted)", fontWeight: "600", width: "130px" }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {categories.map((c) => (
                          <tr
                            key={c.id}
                            style={{
                              borderBottom: "1px solid var(--border)",
                              background: editingCategory?.id === c.id ? "var(--surface-hover)" : "transparent"
                            }}
                          >
                            <td style={{ padding: "4px 8px", fontWeight: "600", color: "var(--text)" }}>
                              {c.name}
                            </td>
                            {!isStaff && (
                            <td style={{ padding: "4px 8px", color: "var(--muted)", fontSize: "0.78rem" }}>
                              {c.branch_name || "All Branches"}
                            </td>
                            )}
                            <td style={{ padding: "4px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                              <div style={{ display: "flex", gap: "0.25rem", justifyContent: "flex-end" }}>
                                <button
                                  type="button"
                                  className="ghost-btn btn-sm"
                                  style={{ padding: "2px 4px", fontSize: "0.75rem" }}
                                  disabled={!canEdit}
                                  onClick={() => handleStartEditCategory(c)}
                                  title={!canEdit ? "Permission denied: Cannot edit category" : `Edit category ${c.name}`}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="secondary-btn btn-sm"
                                  style={{
                                    padding: "2px 4px",
                                    fontSize: "0.75rem",
                                    color: "var(--danger)",
                                    borderColor: "var(--danger-border)"
                                  }}
                                  disabled={!canDelete}
                                  onClick={() => handleDeleteCategory(c)}
                                  title={!canDelete ? "Permission denied: Cannot delete category" : `Delete category ${c.name}`}
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </SectionCard>
          </div>
          )}

          {activeTab === "products" && (
          <>
          <div className="catalog-screen-only">
          <SectionCard
            title={isStaff ? "Product Catalog & Stock Levels" : "Product Catalog & Branch Stock Levels"}
            subtitle="Current non-serialized inventory."
            action={(
              <div style={{ display: "flex", gap: "8px" }} className="no-print">
                <button type="button" className="ghost-btn btn-sm" onClick={() => window.print()} disabled={!filteredProducts.length}>
                  <Printer size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Print PDF
                </button>
                <button type="button" className="ghost-btn btn-sm" onClick={handleExportCatalogExcel} disabled={!filteredProducts.length}>
                  <FileSpreadsheet size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Export Excel
                </button>
              </div>
            )}
          >
            {(() => {
              const fmtQty = (value) => value === "" ? "Select branch" : Number(value).toLocaleString();
              const fmtPkr = (value) => value === "" ? "Select branch" : `PKR ${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
              const cards = [
                { key: "products", label: "Products", value: Number(catalogDashboard.count).toLocaleString() },
                { key: "stockQty", label: "Stock Qty", value: fmtQty(catalogDashboard.stockQty) },
                { key: "stockValue", label: "Stock Value", value: fmtPkr(catalogDashboard.stockValue) },
                { key: "retailValue", label: "Retail Value", value: fmtPkr(catalogDashboard.retailValue) },
                { key: "out", label: "Out of Stock", value: fmtQty(catalogDashboard.outOfStock), status: "out", tone: "danger" },
                { key: "low", label: "Low Stock", value: fmtQty(catalogDashboard.lowStock), status: "low", tone: "warning", hint: "At/below alert qty" }
              ];
              return (
                <>
                  <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "0.5rem" }} className="no-print">
                    <button type="button" className="ghost-btn btn-sm" onClick={resetCatalogFilters}>
                      <RotateCcw size={14} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> Reset
                    </button>
                  </div>
                  <div
                    className="catalog-dashboard"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(min(9.5rem, 100%), 1fr))",
                      gap: "0.625rem",
                      marginBottom: "1rem"
                    }}
                  >
                    {cards.map((card) => card.status ? (
                      <button
                        key={card.key}
                        type="button"
                        className={`stat-card ${card.tone}`}
                        aria-pressed={stockStatusFilter === card.status}
                        disabled={!productBranchId}
                        onClick={() => toggleStockStatusFilter(card.status)}
                        title={productBranchId ? `Show ${card.label.toLowerCase()} products` : "Select a branch first"}
                        style={{
                          textAlign: "left",
                          font: "inherit",
                          cursor: productBranchId ? "pointer" : "not-allowed",
                          outline: stockStatusFilter === card.status ? "2px solid var(--primary)" : "none",
                          outlineOffset: "-2px"
                        }}
                      >
                        <span className="stat-card-label">{card.label}</span>
                        <span className="stat-card-value">{card.value}</span>
                        {card.hint ? <span className="muted small">{card.hint}</span> : null}
                      </button>
                    ) : (
                      <div key={card.key} className="stat-card">
                        <span className="stat-card-label">{card.label}</span>
                        <span className="stat-card-value">{card.value}</span>
                      </div>
                    ))}
                  </div>
                  {stockStatusFilter && productBranchId ? (
                    <p className="muted small" style={{ margin: "-0.5rem 0 0.75rem" }}>
                      Showing: {stockStatusFilter === "out" ? "Out of Stock" : "Low Stock"}{" "}
                      <button type="button" className="link-btn" onClick={() => toggleStockStatusFilter(stockStatusFilter)}>
                        Clear
                      </button>
                    </p>
                  ) : null}
                </>
              );
            })()}

            <div className="form-grid" style={{ marginBottom: "1rem" }}>
              <label>
                Search Products
                <input
                  value={productSearch}
                  onChange={(e) => {
                    setProductSearch(e.target.value);
                    setProductPage(1);
                  }}
                  placeholder="Search name, SKU, barcode, or category..."
                />
              </label>
              {!isStaff && (
              <label>
                View Stock at Branch
                <select value={productBranchId} onChange={(e) => { setProductBranchId(e.target.value); setStockStatusFilter(""); setProductPage(1); }}>
                  <option value="">All Branches / Global</option>
                  {context.branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>
              )}
              <label>
                Filter Category
                <select value={selectedCategoryFilter} onChange={(e) => { setSelectedCategoryFilter(e.target.value); setProductPage(1); }}>
                  <option value="">All Categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
            </div>

            {(() => {
              const filtered = sortedProducts;

              const totalPages = Math.max(1, Math.ceil(filtered.length / productPageSize));
              const currentPage = Math.min(productPage, totalPages);
              const start = (currentPage - 1) * productPageSize;
              const paginated = filtered.slice(start, start + productPageSize);

              return (
                <>
                  <AdaptiveTable
                    columns={[
                      {
                        key: "name",
                        label: "Product",
                        sortable: true,
                        priority: 1,
                        truncate: true,
                        tooltip: (p) => p.name,
                        render: (val, p) => onOpenItemHistory ? (
                          <button
                            type="button" className="link-btn"
                            title="View inventory history"
                            onClick={() => onOpenItemHistory({ kind: "product", id: p.id, name: p.name })}
                          >
                            <strong>{val}</strong>
                          </button>
                        ) : <strong>{val}</strong>
                      },
                      {
                        key: "category_name",
                        label: "Category",
                        sortable: true,
                        priority: 3,
                        truncate: true,
                        render: (val) => val || "General"
                      },
                      {
                        key: "avg_cost",
                        label: "Avg Cost",
                        sortable: true,
                        priority: 2,
                        align: "right",
                        render: (val, p) => (
                          <div>
                            <span>PKR {Number(val ?? p.cost_price ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                            {p.last_purchase_rate != null ? (
                              <div style={{ fontSize: "0.74rem", color: "var(--text-muted)" }}>
                                Last buy PKR {Number(p.last_purchase_rate).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                              </div>
                            ) : null}
                          </div>
                        )
                      },
                      {
                        key: "stock_value",
                        label: "Stock Value",
                        sortable: true,
                        priority: 3,
                        align: "right",
                        render: (val) => `PKR ${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      },
                      {
                        key: "sale_price",
                        label: "Retail Price",
                        sortable: true,
                        priority: 2,
                        align: "right",
                        render: (val) => `PKR ${Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      },
                      {
                        key: "opening_stock",
                        label: "Opening Stock",
                        sortable: true,
                        priority: 4,
                        render: (_, p) =>
                          Number(p.opening_stock_quantity || 0) > 0 ? (
                            <div>
                              <span style={{ fontWeight: 600, color: "var(--positive)" }}>
                                {p.opening_stock_quantity} units
                              </span>
                              <div style={{ fontSize: "0.74rem", color: "var(--text-muted)" }}>
                                @ PKR {Number(p.opening_cost_price || p.cost_price || 0).toLocaleString()}
                              </div>
                            </div>
                          ) : Number(p.opening_cost_price || 0) > 0 ? (
                            <div>
                              <span className="muted small">0 units</span>
                              <div style={{ fontSize: "0.74rem", color: "var(--text-muted)" }}>
                                @ PKR {Number(p.opening_cost_price).toLocaleString()}
                              </div>
                            </div>
                          ) : (
                            <span className="muted small">0 units</span>
                          )
                      },
                      {
                        key: "stock_quantity",
                        label: isStaff ? "Stock" : "Branch Stock",
                        sortable: true,
                        priority: 2,
                        render: (val, p) =>
                          productBranchId ? (
                            <span
                              style={{
                                fontWeight: Number(val) <= Number(p.alert_quantity) ? "bold" : "normal",
                                color: Number(val) <= Number(p.alert_quantity) ? "var(--error)" : "inherit"
                              }}
                            >
                              {val} units
                            </span>
                          ) : (
                            <span className="muted">{isStaff ? "—" : "Select branch"}</span>
                          )
                      }
                    ]}
                    data={paginated}
                    sort={catalogSort}
                    onSort={toggleCatalogSort}
                    keyField="id"
                    emptyMessage="No products found."
                    actionsWidth="90px"
                    actions={(p) => (
                      <div
                        className="table-actions-vertical"
                        style={isRtl ? { marginLeft: 0, marginRight: "auto" } : {}}
                      >
                        {canEdit ? (
                          <TableActionButton
                            variant="edit"
                            icon={<Pencil size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                            label="Edit"
                            onClick={() => {
                              setEditProductError("");
                              setEditingProduct(p);
                              setEditProductForm({
                                name: p.name || "",
                                categoryId: p.category_id || "",
                                costPrice: stripTrailingZeros(p.cost_price),
                                salePrice: stripTrailingZeros(p.sale_price),
                                alertQuantity: p.alert_quantity || 5,
                                openingStockQuantity: p.opening_stock_quantity || 0,
                                openingCostPrice: stripTrailingZeros(p.opening_cost_price || p.cost_price)
                              });
                            }}
                            title="Edit product details & opening stock"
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
                        {canDelete ? (
                          <TableActionButton
                            variant="delete"
                            icon={<Trash2 size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}
                            label="Delete"
                            onClick={() => handleDeleteProduct(p)}
                            title={`Delete ${p.name}`}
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
                    )}
                    actionsHeader="Actions"
                  />

                  <PaginationBar
                    page={currentPage}
                    pageSize={productPageSize}
                    total={filtered.length}
                    totalPages={totalPages}
                    onPageChange={(p) => setProductPage(p)}
                    onPageSizeChange={(s) => {
                      setProductPageSize(s);
                      setProductPage(1);
                    }}
                  />
                </>
              );
            })()}

            {adjustModal ? (
              <div style={{ marginTop: "1.5rem", padding: "1rem", border: "1px solid var(--border)", borderRadius: "8px", background: "var(--surface)" }}>
                <h4>Adjust Stock for {adjustModal.product.name}</h4>
                <form className="form-grid" onSubmit={handleStockAdjust}>
                  <label>
                    Action
                    <select
                      value={adjustModal.adjustmentType}
                      onChange={(e) => setAdjustModal({ ...adjustModal, adjustmentType: e.target.value })}
                    >
                      <option value="in">Add Stock (+)</option>
                      <option value="out">Reduce Stock (-)</option>
                    </select>
                  </label>
                  <label>
                    Quantity
                    <input
                      type="number"
                      min="1"
                      value={adjustModal.quantity}
                      onChange={(e) => setAdjustModal({ ...adjustModal, quantity: e.target.value })}
                      required
                    />
                  </label>
                  <div className="full-span row-actions">
                    <button className="primary-btn" disabled={!canEdit} title={!canEdit ? "Permission denied: Cannot adjust stock" : ""}>Confirm Adjustment</button>
                    <button className="ghost-btn" type="button" onClick={() => setAdjustModal(null)}>Cancel</button>
                  </div>
                </form>
              </div>
            ) : null}

            {editingProduct && (
              <div className="modal-backdrop" onClick={() => setEditingProduct(null)}>
                <div
                  className="modal-dialog"
                  onClick={(e) => e.stopPropagation()}
                  style={{ maxWidth: "560px" }}
                >
                  <div className="modal-header">
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                      <span style={{ fontSize: "1.4rem" }}><Pencil size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                      <h3 style={{ margin: 0 }}>Edit Product #{editingProduct.id}</h3>
                    </div>
                    <button
                      type="button"
                      className="close-btn"
                      onClick={() => setEditingProduct(null)}
                    >
                      <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                    </button>
                  </div>
                  <form onSubmit={handleEditProductSubmit}>
                    <div className="modal-body" style={{ padding: "1.25rem" }}>
                      {editProductError ? (
                        <div className="alert error" role="alert" style={{ marginBottom: "1rem" }}>{editProductError}</div>
                      ) : null}
                      {editingProduct.has_imei ? (
                        <div className="alert info" style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
                          IMEI item: stock is managed by handset units. Opening quantity/amount are saved for reference and do not change handset stock.
                        </div>
                      ) : null}
                      <div className="form-grid">
                        <label className="full-span">
                          <span>Product Name *</span>
                          <input
                            value={editProductForm.name || ""}
                            onChange={(e) => setEditProductForm({ ...editProductForm, name: e.target.value })}
                            required
                          />
                        </label>
                        <label>
                          <span>Category</span>
                          <select
                            value={editProductForm.categoryId || ""}
                            onChange={(e) => setEditProductForm({ ...editProductForm, categoryId: e.target.value })}
                          >
                            <option value="">Select Category</option>
                            {categories.map((c) => (
                              <option key={c.id} value={c.id}>{c.name}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          <span>Cost Price (PKR)</span>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editProductForm.costPrice ?? ""}
                            onChange={(e) => setEditProductForm({ ...editProductForm, costPrice: e.target.value })}
                            onBlur={(e) => setEditProductForm({ ...editProductForm, costPrice: stripTrailingZeros(e.target.value) })}
                          />
                        </label>
                        <label>
                          <span>Sale / Retail Price (PKR)</span>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editProductForm.salePrice ?? ""}
                            onChange={(e) => setEditProductForm({ ...editProductForm, salePrice: e.target.value })}
                            onBlur={(e) => setEditProductForm({ ...editProductForm, salePrice: stripTrailingZeros(e.target.value) })}
                          />
                        </label>
                        <label>
                          <span>Low Stock Alert Qty</span>
                          <input
                            type="number"
                            min="0"
                            value={editProductForm.alertQuantity ?? 5}
                            onChange={(e) => setEditProductForm({ ...editProductForm, alertQuantity: e.target.value })}
                          />
                        </label>
                        <label>
                          <span>Opening Stock Quantity</span>
                          <input
                            type="number"
                            min="0"
                            value={editProductForm.openingStockQuantity ?? 0}
                            onChange={(e) => setEditProductForm({ ...editProductForm, openingStockQuantity: e.target.value })}
                          />
                        </label>
                        <label>
                          <span>Opening Cost Price (PKR)</span>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editProductForm.openingCostPrice ?? ""}
                            onChange={(e) => setEditProductForm({ ...editProductForm, openingCostPrice: e.target.value })}
                            onBlur={(e) => setEditProductForm({ ...editProductForm, openingCostPrice: stripTrailingZeros(e.target.value) })}
                          />
                        </label>
                      </div>
                    </div>
                    <div className="modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => setEditingProduct(null)}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="primary-btn" disabled={!canEdit} title={!canEdit ? "Permission denied: Cannot edit product" : ""}>
                        Save Product
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </SectionCard>
          </div>

          {/* Print / PDF: all filtered records with letterhead + totals,
              same columns as Export Excel. Hidden on screen. */}
          <div className="catalog-print-only">
            <div className="catalog-print-letterhead">
              <h1>{shopName}</h1>
              <h2>Product Catalog &amp; Stock Levels</h2>
              {catalogMeta.slice(2).map(([label, value]) => (
                <p key={label}>{label}: {value}</p>
              ))}
            </div>
            <table className="catalog-print-table">
              <thead>
                <tr>
                  {catalogCols.map((col) => (
                    <th key={col.key} style={{ textAlign: col.align || "left" }}>{col.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {catalogRows.map((row, index) => (
                  <tr key={sortedProducts[index]?.id ?? index}>
                    {catalogCols.map((col) => (
                      <td key={col.key} style={{ textAlign: col.align || "left" }}>
                        {row[col.key] === "" || row[col.key] == null
                          ? "—"
                          : col.type === "number"
                            ? Number(row[col.key]).toLocaleString(undefined, { maximumFractionDigits: 2 })
                            : row[col.key]}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr className="catalog-print-total">
                  {catalogCols.map((col, index) => (
                    <td key={col.key} style={{ textAlign: col.align || "left" }}>
                      {index === 0
                        ? `Total (${catalogTotal.count} records)`
                        : catalogTotal[col.key] === "" || catalogTotal[col.key] == null
                          ? ""
                          : Number(catalogTotal[col.key]).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          </>
          )}
        </div>
      )}

      {/* --- TAB 3: INTER-BRANCH TRANSFERS --- */}
      {activeTab === "transfers" && (
        <div className="page-stack">
          <SectionCard
            title={isUrdu ? "اسٹاک ٹرانسفر بھیجیں" : "Dispatch Stock Transfer"}
            subtitle={isStaff ? "Safely transfer handsets and accessories to another branch with live scanning and search." : (isUrdu ? "برانچز کے درمیان ہینڈ سیٹس اور سامان محفوظ طریقے سے ٹرانسفر کریں۔" : "Safely transfer handsets and accessories between branches with live scanning and search.")}
          >
            <form className="form-grid" onSubmit={handleCreateTransfer}>
              {/* Branch Selection Controls */}
              {!isStaff && (
              <label>
                {isUrdu ? "سورس برانچ (جہاں سے جائے گا)" : "Source Branch (From)"}
                <select
                  value={transferForm.fromBranchId}
                  onChange={(e) => {
                    const bId = e.target.value;
                    setTransferForm((prev) => ({ ...prev, fromBranchId: bId }));
                    if (bId) {
                      loadTransferBranchUnits(bId);
                    } else {
                      setTransferBranchUnits([]);
                    }
                  }}
                  required
                >
                  <option value="">{isUrdu ? "سورس برانچ منتخب کریں" : "Select source branch"}</option>
                  {(context.branches || []).map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>
              )}

              <label>
                {isUrdu ? "منزل برانچ (جہاں جائے گا)" : "Destination Branch (To)"}
                <select
                  value={transferForm.toBranchId}
                  onChange={(e) => setTransferForm((prev) => ({ ...prev, toBranchId: e.target.value }))}
                  required
                >
                  <option value="">{isUrdu ? "منزل برانچ منتخب کریں" : "Select destination branch"}</option>
                  {(transferDestinations.length ? transferDestinations : (isStaff ? [] : (context.branches || []))).map((b) => (
                    <option key={b.id} value={b.id} disabled={String(b.id) === String(transferForm.fromBranchId)}>
                      {b.name} {!isStaff && String(b.id) === String(transferForm.fromBranchId) ? (isUrdu ? "(سورس برانچ)" : "(Source)") : ""}
                    </option>
                  ))}
                </select>
              </label>

              <label className="full-span">
                {isUrdu ? "ٹرانسفر نوٹس" : "Transfer Notes"}
                <input
                  value={transferForm.notes}
                  onChange={(e) => setTransferForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder={isUrdu ? "مثلاً کوریئر ٹریکنگ نمبر، گاڑی کا نمبر یا ڈرائیور کا نام" : "e.g. Courier tracking #, vehicle or driver name"}
                />
              </label>

              {/* Source Branch Inventory Status Badge */}
              <div className="full-span" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem", padding: "0.5rem 0.75rem", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "8px", fontSize: "0.85rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <span><Store size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                  <span>
                    {isStaff ? "Available inventory:" : (isUrdu ? "منتخب سورس برانچ انوینٹری:" : isStaff ? "Available inventory:" : "Source Branch Inventory:")}
                  </span>
                  {isLoadingTransferUnits ? (
                    <span className="muted">{isUrdu ? "لوڈ ہو رہا ہے..." : "Loading units..."}</span>
                  ) : (
                    <strong>
                      {transferBranchUnits.length} {isUrdu ? "دستیاب فون" : "in-stock handsets"} • {availableProducts.length} {isUrdu ? "پروڈکٹس" : "products"}
                    </strong>
                  )}
                </div>
                <span className="muted small">
                  {isStaff ? "Only in-stock items can be dispatched" : isUrdu ? "صرف سورس برانچ کے دستیاب فون اور اشیاء ٹرانسفر ہو سکتی ہیں" : "Only in-stock items from source branch can be dispatched"}
                </span>
              </div>

              {/* Universal Scan -> Quantity -> Add Entry Row */}
              <div className="full-span" style={{ marginTop: "0.5rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                  <span style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--primary)" }}>
                    {isUrdu ? "اسٹاک ٹرانسفر آئٹم اینٹری" : "Stock Transfer Item Entry"}
                  </span>
                  <span className="muted small">
                    {isUrdu ? "اسکین کریں یا پروڈکٹ ڈراپ ڈاؤن سے تلاش کریں" : "Scan code or search by name → Quantity → Add (Keyboard-first)"}
                  </span>
                </div>

                {/* Named Inline Error Alert */}
                {transferInlineError && (
                  <div
                    className="alert alert-danger"
                    style={{
                      padding: "0.5rem 0.75rem",
                      marginBottom: "0.5rem",
                      borderRadius: "6px",
                      fontSize: "0.88rem",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      background: "var(--danger-bg)",
                      border: "1px solid var(--danger)",
                      color: "var(--danger)"
                    }}
                  >
                    <span><TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> {transferInlineError}</span>
                    <button
                      type="button"
                      className="ghost-btn btn-sm"
                      style={{ padding: "0 4px", color: "var(--danger)", cursor: "pointer" }}
                      onClick={() => setTransferInlineError("")}
                    >
                      <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                    </button>
                  </div>
                )}

                {/* Awaiting Phone Model IMEI Scan Banner */}
                {transferAwaitingPhoneModel && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "0.75rem 1rem",
                      marginBottom: "0.5rem",
                      borderRadius: "8px",
                      background: "var(--primary-subtle)",
                      border: "1px solid var(--primary)",
                      color: "var(--text)",
                      flexWrap: "wrap",
                      gap: "0.5rem"
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.88rem", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "1.1rem" }}><Smartphone size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
                      <span>
                        {isUrdu ? "ماڈل منتخب:" : "Model Selected:"} <strong>{transferAwaitingPhoneModel.name}</strong>
                      </span>
                      <span style={{ margin: "0 0.25rem", opacity: 0.5 }}>|</span>
                      <span className="badge" style={{ background: "var(--positive-bg)", color: "var(--positive)", border: "1px solid var(--positive)", fontSize: "0.8rem", padding: "2px 8px", borderRadius: "4px" }}>
                        {isUrdu ? `سورس اسٹاک: ${transferAwaitingPhoneModel.stock} فون` : `In Stock: ${transferAwaitingPhoneModel.stock} units`}
                      </span>
                      <span style={{ margin: "0 0.25rem", opacity: 0.5 }}>|</span>
                      <span style={{ color: "var(--primary)", fontWeight: 600 }}>
                        {isUrdu ? "اب اس فون کا 15 ہندسوں کا IMEI بارکوڈ یا QR اسکین کریں" : "Now scan 15-digit IMEI barcode or QR tag"}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="ghost-btn btn-sm"
                      onClick={() => {
                        setTransferAwaitingPhoneModel(null);
                        setTimeout(() => transferScannerInputRef.current?.focus(), 50);
                      }}
                      style={{ padding: "2px 8px", fontSize: "0.8rem", color: "var(--danger)" }}
                    >
                      {isUrdu ? "منسوخ کریں" : "Cancel"}
                    </button>
                  </div>
                )}

                {/* 4-Element Entry Row: [ Universal Scan Field ] [ Product Dropdown ] [ Quantity ] [ Add ] */}
                <div
                  className="transfer-entry-row"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1.2fr 1.8fr 110px 100px",
                    gap: "0.75rem",
                    alignItems: "end"
                  }}
                >
                  {/* 1. Universal Scan Field */}
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                    <label style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)" }}>
                      {isUrdu ? "یونیورسل اسکینر" : "Universal Scan Field"}
                    </label>
                    <div style={{ position: "relative", width: "100%" }}>
                      <input
                        ref={transferScannerInputRef}
                        tabIndex={1}
                        type="text"
                        className="pos-scanner-input"
                        style={{ width: "100%", paddingLeft: "2rem", paddingRight: transferScanInput ? "2rem" : "0.75rem" }}
                        placeholder={
                          transferAwaitingPhoneModel
                            ? (isUrdu
                                ? `ماڈل "${transferAwaitingPhoneModel.name}" کا IMEI اسکین کریں...`
                                : `Scan IMEI for ${transferAwaitingPhoneModel.name}...`)
                            : (isUrdu
                                ? "بارکوڈ، کیو آر یا IMEI اسکین کریں..."
                                : "Scan Barcode, QR, IMEI...")
                        }
                        value={transferScanInput}
                        onChange={(e) => {
                          setTransferScanInput(e.target.value);
                          setTransferInlineError("");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Tab") {
                            e.preventDefault();
                          } else if (e.key === "Enter") {
                            e.preventDefault();
                            const trimmed = transferScanInput.trim();
                            if (trimmed) {
                              handleTransferScan(trimmed);
                            } else {
                              productDropdownInputRef.current?.focus();
                              setIsProductDropdownOpen(true);
                              setProductDropdownHighlightedIndex(0);
                            }
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            if (transferAwaitingPhoneModel) {
                              setTransferAwaitingPhoneModel(null);
                            }
                            setTransferScanInput("");
                            setTransferInlineError("");
                          }
                        }}
                        autoFocus
                        autoComplete="off"
                      />
                      <span
                        style={{
                          position: "absolute",
                          left: "0.75rem",
                          top: "50%",
                          transform: "translateY(-50%)",
                          pointerEvents: "none",
                          fontSize: "0.9rem"
                        }}
                      >

                      </span>
                      {transferScanInput && (
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => {
                            setTransferScanInput("");
                            setTransferInlineError("");
                            transferScannerInputRef.current?.focus();
                          }}
                          style={{
                            position: "absolute",
                            right: "0.6rem",
                            top: "50%",
                            transform: "translateY(-50%)",
                            background: "none",
                            border: "none",
                            color: "var(--text-muted)",
                            fontSize: "1rem",
                            cursor: "pointer",
                            padding: "0.25rem"
                          }}
                          title="Clear"
                        >
                          <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 2. Product Dropdown (Search by Name + Displays Selected Product) */}
                  <div ref={productDropdownContainerRef} style={{ display: "flex", flexDirection: "column", gap: "0.25rem", position: "relative" }}>
                    <label style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)" }}>
                      {isUrdu ? "پروڈکٹ / فون ماڈل" : "Product / Phone Model"}
                    </label>
                    <div style={{ position: "relative", width: "100%" }}>
                      <input
                        ref={productDropdownInputRef}
                        tabIndex={2}
                        type="text"
                        className="pos-scanner-input"
                        style={{
                          width: "100%",
                          paddingRight: selectedEntryItem || productDropdownQuery ? "2rem" : "0.75rem",
                          fontWeight: selectedEntryItem ? 600 : "normal",
                          color: selectedEntryItem ? "var(--primary)" : "inherit"
                        }}
                        placeholder={
                          selectedEntryItem
                            ? selectedEntryItem.name
                            : transferAwaitingPhoneModel
                              ? `${transferAwaitingPhoneModel.name} (Awaiting IMEI scan...)`
                              : (isUrdu ? "نام سے پروڈکٹ یا فون تلاش کریں..." : "Search product or phone by name...")
                        }
                        value={
                          isProductDropdownOpen
                            ? productDropdownQuery
                            : selectedEntryItem
                              ? `${selectedEntryItem.name}${selectedEntryItem.imei ? ` • IMEI: ${selectedEntryItem.imei}` : ""}`
                              : transferAwaitingPhoneModel
                                ? `${transferAwaitingPhoneModel.name} (Awaiting IMEI scan...)`
                                : productDropdownQuery
                        }
                        onFocus={() => {
                          setIsProductDropdownOpen(true);
                        }}
                        onClick={() => {
                          setIsProductDropdownOpen(true);
                        }}
                        onChange={(e) => {
                          setProductDropdownQuery(e.target.value);
                          setIsProductDropdownOpen(true);
                          setProductDropdownHighlightedIndex(0);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Tab") {
                            e.preventDefault();
                          } else if (e.key === "ArrowLeft") {
                            e.preventDefault();
                            setIsProductDropdownOpen(false);
                            transferScannerInputRef.current?.focus();
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            if (!isProductDropdownOpen) {
                              setIsProductDropdownOpen(true);
                              setProductDropdownHighlightedIndex(0);
                            } else {
                              setProductDropdownHighlightedIndex((prev) =>
                                prev < productDropdownItems.length - 1 ? prev + 1 : 0
                              );
                            }
                          } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            if (isProductDropdownOpen) {
                              setProductDropdownHighlightedIndex((prev) =>
                                prev > 0 ? prev - 1 : Math.max(0, productDropdownItems.length - 1)
                              );
                            }
                          } else if (e.key === "Enter") {
                            e.preventDefault();
                            if (isProductDropdownOpen && productDropdownItems[productDropdownHighlightedIndex]) {
                              const chosen = productDropdownItems[productDropdownHighlightedIndex];
                              if (chosen.inStock) {
                                handleSelectDropdownItem(chosen);
                              }
                            } else if (selectedEntryItem) {
                              setIsProductDropdownOpen(false);
                              if (quantityInputRef.current) {
                                quantityInputRef.current.focus();
                                quantityInputRef.current.select?.();
                              }
                            }
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setIsProductDropdownOpen(false);
                            setSelectedEntryItem(null);
                            setProductDropdownQuery("");
                            setTransferAwaitingPhoneModel(null);
                            setEntryQuantity("1");
                            setTransferInlineError("");
                          }
                        }}
                        autoComplete="off"
                      />
                      {(selectedEntryItem || productDropdownQuery) && (
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => {
                            setSelectedEntryItem(null);
                            setProductDropdownQuery("");
                            setIsProductDropdownOpen(false);
                            productDropdownInputRef.current?.focus();
                          }}
                          style={{
                            position: "absolute",
                            right: "0.6rem",
                            top: "50%",
                            transform: "translateY(-50%)",
                            background: "none",
                            border: "none",
                            color: "var(--text-muted)",
                            fontSize: "1rem",
                            cursor: "pointer",
                            padding: "0.25rem"
                          }}
                          title="Clear selection"
                        >
                          <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                        </button>
                      )}
                    </div>

                    {/* Dropdown Menu Overlay */}
                    {isProductDropdownOpen && (
                      <div
                        className="pos-attached-dropdown"
                        style={{
                          position: "absolute",
                          top: "calc(100% + 4px)",
                          left: 0,
                          right: 0,
                          zIndex: 1000,
                          background: "var(--surface)",
                          border: "1px solid var(--border)",
                          borderRadius: "8px",
                          boxShadow: "var(--shadow-md)",
                          maxHeight: "360px",
                          overflowY: "auto"
                        }}
                      >
                        {productDropdownItems.length === 0 ? (
                          <div style={{ padding: "0.75rem 1rem", textAlign: "center", color: "var(--text-muted)", fontSize: "0.88rem" }}>
                            {productDropdownQuery
                              ? (isUrdu ? `کوئی پروڈکٹ '${productDropdownQuery}' سے مطابقت نہیں رکھتا` : `No products match '${productDropdownQuery}'`)
                              : (isUrdu ? "کوئی آئٹم دستیاب نہیں ہے" : isStaff ? "No items available here" : "No items available at this branch")}
                          </div>
                        ) : (
                          productDropdownItems.map((item, idx) => (
                            <div
                              key={item.id}
                              className={`pos-combobox-row ${idx === productDropdownHighlightedIndex ? "is-highlighted" : ""} ${!item.inStock ? "is-out-of-stock" : ""}`}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                padding: "0.5rem 0.75rem",
                                borderBottom: idx < productDropdownItems.length - 1 ? "1px solid var(--border)" : "none",
                                background: idx === productDropdownHighlightedIndex ? "var(--primary-subtle)" : "transparent",
                                cursor: item.inStock ? "pointer" : "not-allowed",
                                opacity: item.inStock ? 1 : 0.45,
                                transition: "background 0.15s ease"
                              }}
                              onMouseEnter={() => {
                                if (item.inStock) setProductDropdownHighlightedIndex(idx);
                              }}
                              onClick={() => {
                                if (item.inStock) handleSelectDropdownItem(item);
                              }}
                            >
                              <div style={{ display: "flex", flexDirection: "column", gap: "2px", overflow: "hidden", paddingRight: "0.5rem" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                                  <span style={{ fontSize: "0.95rem" }}>{item.itemType === "phone_model" ? <Smartphone size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> : <Package size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}</span>
                                  <span style={{ fontWeight: 600, fontSize: "0.9rem", color: item.inStock ? "var(--text)" : "var(--text-muted)" }}>
                                    {highlightMatch(item.name, productDropdownQuery)}
                                  </span>
                                </div>
                                <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                                  {item.secondaryText}
                                </div>
                              </div>

                              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "2px", whiteSpace: "nowrap" }}>
                                {item.salePrice && (
                                  <span style={{ fontSize: "0.88rem", fontWeight: 600, color: "var(--primary)" }}>
                                    {item.salePrice}
                                  </span>
                                )}
                                <span
                                  style={{
                                    fontSize: "0.78rem",
                                    fontWeight: 600,
                                    color: item.inStock ? "var(--positive)" : "var(--danger)"
                                  }}
                                >
                                  {item.stockLabel}
                                </span>
                                {item.inStock && (
                                  <span style={{ fontSize: "0.72rem", color: "var(--primary)" }}>
                                    {item.itemType === "phone_model"
                                      ? (isUrdu ? "منتخب کریں ↵" : "Select Model ↵")
                                      : (isUrdu ? "منتخب کریں ↵" : "Select ↵")}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>

                  {/* 3. Quantity */}
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                    <label style={{ fontSize: "0.8rem", fontWeight: "600", color: "var(--text-muted)" }}>
                      {isUrdu ? "تعداد" : "Quantity"}
                    </label>
                    {/* disabled={selectedEntryItem?.itemType === "handset"} */}
                    <input
                      ref={quantityInputRef}
                      tabIndex={3}
                      type="number"
                      min="1"
                      className="pos-scanner-input"
                      style={{
                        width: "100%",
                        textAlign: "center",
                        fontWeight: 600,
                        opacity: selectedEntryItem?.itemType === "handset" ? 0.65 : 1,
                        cursor: selectedEntryItem?.itemType === "handset" ? "not-allowed" : "text",
                        background: selectedEntryItem?.itemType === "handset" ? "rgba(255, 255, 255, 0.05)" : "inherit"
                      }}
                      readOnly={selectedEntryItem?.itemType === "handset"}
                      aria-disabled={selectedEntryItem?.itemType === "handset"}
                      value={selectedEntryItem?.itemType === "handset" ? "1" : entryQuantity}
                      onFocus={(e) => {
                        e.target.select?.();
                      }}
                      onChange={(e) => {
                        if (selectedEntryItem?.itemType === "handset") return;
                        setEntryQuantity(e.target.value);
                        setTransferInlineError("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Tab") {
                          e.preventDefault();
                        } else if (e.key === "ArrowLeft") {
                          e.preventDefault();
                          productDropdownInputRef.current?.focus();
                          setIsProductDropdownOpen(true);
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          addButtonRef.current?.focus();
                        } else if (selectedEntryItem?.itemType === "handset") {
                          if (e.key !== "ArrowRight" && e.key !== "Escape") {
                            e.preventDefault();
                          }
                        }
                      }}
                    />
                  </div>

                  {/* 4. Add Button */}
                  <div>
                    <button
                      ref={addButtonRef}
                      tabIndex={4}
                      type="button"
                      className="primary-btn"
                      style={{
                        width: "100%",
                        height: "42px",
                        whiteSpace: "nowrap",
                        fontWeight: 600,
                        fontSize: "0.95rem"
                      }}
                      onClick={handleAddEntryItem}
                      onKeyDown={(e) => {
                        if (e.key === "Tab") {
                          e.preventDefault();
                        } else if (e.key === "ArrowLeft") {
                          e.preventDefault();
                          if (quantityInputRef.current) {
                            quantityInputRef.current.focus();
                            quantityInputRef.current.select?.();
                          }
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddEntryItem();
                        }
                      }}
                    >
                      + {isUrdu ? "شامل کریں" : "Add"}
                    </button>
                  </div>
                </div>
              </div>

              {/* Transfer Line Items Table */}
              <div className="full-span" style={{ marginTop: "1rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem", flexWrap: "wrap", gap: "0.5rem" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <h4 style={{ margin: 0, fontSize: "1rem" }}>
                      {isUrdu ? "منتقلی اشیاء کی فہرست" : "Transfer Line Items"}
                    </h4>
                    <span
                      style={{
                        fontSize: "0.82rem",
                        padding: "2px 8px",
                        borderRadius: "12px",
                        background: "var(--primary)",
                        color: "var(--primary-contrast)",
                        fontWeight: 600
                      }}
                    >
                      {transferCounts.total}
                    </span>
                    <span className="muted small">
                      ({transferCounts.phones} {isUrdu ? "فون" : "handsets"} • {transferCounts.products} {isUrdu ? "سامان" : "products"})
                    </span>
                  </div>

                  {transferForm.items.length > 0 && (
                    <button
                      type="button"
                      className="ghost-btn btn-sm"
                      onClick={() => setShowClearTransferConfirm(true)}
                      style={{ color: "var(--danger)", fontSize: "0.8rem", padding: "2px 8px" }}
                    >
                      {isUrdu ? "تمام صاف کریں" : "Clear All"}
                    </button>
                  )}
                </div>

                {transferForm.items.length === 0 ? (
                  <div
                    style={{
                      padding: "2.5rem 1.5rem",
                      textAlign: "center",
                      background: "var(--surface)",
                      border: "1.5px dashed var(--border)",
                      borderRadius: "10px",
                      color: "var(--text-muted)"
                    }}
                  >
                    <div style={{ fontSize: "2rem", marginBottom: "0.5rem" }}><Package size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></div>
                    <div style={{ fontWeight: 600, fontSize: "0.95rem", color: "var(--text)", marginBottom: "0.25rem" }}>
                      {isUrdu ? "ٹرانسفر لسٹ خالی ہے" : "No items added to transfer yet"}
                    </div>
                    <div className="small">
                      {isUrdu
                        ? "اوپر والے یونیورسل فیلڈ میں فون کا IMEI یا QR کوڈ اسکین کریں، یا پروڈکٹ کا نام لکھ کر منتخب کریں۔"
                        : "Scan a phone IMEI, QR tag, accessory barcode, or search in the universal field above to add to this transfer."}
                    </div>
                  </div>
                ) : (
                  <div className="table-wrap" style={{ overflowX: "auto", width: "100%", borderRadius: "8px", border: "1px solid var(--border)" }}>
                    <table style={{ minWidth: "550px", width: "100%", margin: 0 }}>
                      <thead>
                        <tr>
                          <th style={{ width: "45px", textAlign: "center" }}>#</th>
                          <th style={{ minWidth: "220px" }}>{isUrdu ? "آئٹم کی تفصیل" : "Item Details & Identification"}</th>
                          <th style={{ width: "110px", textAlign: "center" }}>{isUrdu ? "قسم" : "Type"}</th>
                          <th style={{ width: "140px", textAlign: "center" }}>{isUrdu ? "تعداد" : "Quantity"}</th>
                          <th style={{ width: "60px", textAlign: "center" }} />
                        </tr>
                      </thead>
                      <tbody>
                        {transferForm.items.map((item, idx) => {
                          const isHandset = item.itemType === "handset" || item.imei;
                          return (
                            <tr key={idx} style={{ borderBottom: "1px solid var(--border)" }}>
                              <td style={{ textAlign: "center", fontWeight: "600", color: "var(--text-muted)" }}>
                                {idx + 1}
                              </td>
                              <td>
                                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                                  <span style={{ fontSize: "1.1rem" }}>{isHandset ? <Smartphone size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> : <Package size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}</span>
                                  <div>
                                    <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                                      {item.name || (isHandset ? "Mobile Handset" : "Product")}
                                    </div>
                                    {isHandset ? (
                                      <div style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", marginTop: "2px" }}>
                                        <span style={{ fontSize: "0.75rem", fontFamily: "var(--font-mono, monospace)", background: "var(--primary-subtle)", color: "var(--primary)", padding: "1px 4px", borderRadius: "4px", border: "1px solid var(--primary-subtle)" }}>
                                          IMEI: {item.imei}
                                        </span>
                                      </div>
                                    ) : (
                                      <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "2px" }}>
                                        {[item.sku ? `SKU: ${item.sku}` : null, item.barcode ? `Barcode: ${item.barcode}` : null].filter(Boolean).join(" • ")}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                              <td style={{ textAlign: "center" }}>
                                <span
                                  style={{
                                    fontSize: "0.75rem",
                                    padding: "2px 8px",
                                    borderRadius: "10px",
                                    fontWeight: 600,
                                    background: isHandset ? "var(--primary-subtle)" : "var(--positive-bg)",
                                    color: isHandset ? "var(--primary)" : "var(--positive)"
                                  }}
                                >
                                  {isHandset ? (isUrdu ? "موبائل فون" : "Handset") : (isUrdu ? "سامان" : "Product")}
                                </span>
                              </td>
                              <td style={{ textAlign: "center" }}>
                                {isHandset ? (
                                  <span style={{ fontWeight: 600 }}>1</span>
                                ) : (
                                  <div style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                                    <button
                                      type="button"
                                      className="ghost-btn btn-sm"
                                      onClick={() => updateTransferItemQty(idx, Number(item.quantity || 1) - 1)}
                                      style={{ padding: "2px 8px", fontSize: "0.9rem", fontWeight: "bold" }}
                                      title="Decrease quantity"
                                    >
                                      -
                                    </button>
                                    <input
                                      type="number"
                                      min="1"
                                      value={item.quantity === undefined ? 1 : item.quantity}
                                      onChange={(e) => updateTransferItemQty(idx, e.target.value)}
                                      onBlur={() => {
                                        const q = Math.max(1, parseInt(item.quantity, 10) || 1);
                                        updateTransferItemQty(idx, q);
                                      }}
                                      style={{ width: "50px", textAlign: "center", padding: "0.25rem 0.25rem", fontSize: "0.88rem", fontWeight: 600 }}
                                    />
                                    <button
                                      type="button"
                                      className="ghost-btn btn-sm"
                                      onClick={() => updateTransferItemQty(idx, Number(item.quantity || 1) + 1)}
                                      style={{ padding: "2px 8px", fontSize: "0.9rem", fontWeight: "bold" }}
                                      title="Increase quantity"
                                    >
                                      +
                                    </button>
                                  </div>
                                )}
                              </td>
                              <td style={{ textAlign: "center" }}>
                                <button
                                  className="ghost-btn btn-sm"
                                  type="button"
                                  onClick={() => removeTransferItem(idx)}
                                  title="Remove item"
                                  style={{ color: "var(--danger)", fontSize: "1rem" }}
                                >
                                  <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Submit Dispatch Action */}
              <div className="full-span row-actions" style={{ marginTop: "1rem" }}>
                <button
                  className="primary-btn"
                  type="submit"
                  disabled={!canCreate || transferForm.items.length === 0}
                  title={!canCreate ? "Permission denied: Cannot dispatch transfer" : ""}
                  style={{ padding: "0.75rem 1.5rem", fontSize: "0.95rem", fontWeight: 600 }}
                >
                  {isUrdu ? `اسٹاک ٹرانسفر بھیجیں (${transferCounts.total} آئٹمز)` : `Dispatch Stock Transfer (${transferCounts.total} items)`}
                </button>
              </div>
            </form>
          </SectionCard>

          <SectionCard title="Stock Transfers History" subtitle="Track in-transit, completed, and cancelled shipments.">
            <div className="form-grid" style={{ marginBottom: "1rem" }}>
              <label>
                Search Transfers
                <input
                  value={transferSearch}
                  onChange={(e) => {
                    setTransferSearch(e.target.value);
                    setTransferPage(1);
                  }}
                  placeholder={isStaff ? "Search transfer # or staff..." : "Search transfer #, branch, or staff..."}
                />
              </label>
              <label>
                Filter Status
                <select value={transferFilterStatus} onChange={(e) => { setTransferFilterStatus(e.target.value); setTransferPage(1); }}>
                  <option value="">All Statuses</option>
                  <option value="in_transit">In Transit</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </label>
            </div>

            {(() => {
              const filtered = sortedTransfers;

              const totalPages = Math.max(1, Math.ceil(filtered.length / transferPageSize));
              const currentPage = Math.min(transferPage, totalPages);
              const start = (currentPage - 1) * transferPageSize;
              const paginated = filtered.slice(start, start + transferPageSize);

              return (
                <>
                  <AdaptiveTable
                    columns={[
                      {
                        key: "transfer_number",
                        label: "Transfer #",
                        sortable: true,
                        priority: 1,
                        truncate: true,
                        tooltip: (t) => t.transfer_number,
                        render: (val) => <strong>{val}</strong>
                      },
                      {
                        key: "route",
                        label: "Route",
                        sortable: true,
                        priority: 1,
                        truncate: true,
                        tooltip: (t) => isStaff
                          ? (String(t.from_branch_id) === String(context.session?.branch_id || context.session?.branchId) ? `To ${t.to_branch_name}` : `From ${t.from_branch_name}`)
                          : `${t.from_branch_name} → ${t.to_branch_name}`,
                        render: (_, t) => isStaff
                          ? (String(t.from_branch_id) === String(context.session?.branch_id || context.session?.branchId) ? `→ ${t.to_branch_name}` : `← ${t.from_branch_name}`)
                          : `${t.from_branch_name} → ${t.to_branch_name}`
                      },
                      {
                        key: "status",
                        label: "Status",
                        sortable: true,
                        priority: 2,
                        width: "1%",
                        render: (val) => (
                          <span className={`status-pill ${val}`}>
                            {val}
                          </span>
                        )
                      },
                      {
                        key: "created_at",
                        label: "Date",
                        sortable: true,
                        priority: 3,
                        render: (val) => new Date(val).toLocaleDateString()
                      },
                      {
                        key: "created_by_name",
                        label: "Dispatched By",
                        sortable: true,
                        priority: 3,
                        truncate: true,
                        render: (val) => val || "Staff"
                      },
                      {
                        key: "received_by_name",
                        label: "Received By",
                        sortable: true,
                        priority: 3,
                        truncate: true,
                        render: (val) => val || "—"
                      }
                    ]}
                    data={paginated}
                    sort={transferSort}
                    onSort={toggleTransferSort}
                    keyField="id"
                    emptyMessage="No transfer records found."
                    actions={(t) => (
                      <div style={{ display: "flex", gap: "0.25rem", justifyContent: "flex-end" }}>
                        <button
                          className="ghost-btn btn-sm"
                          onClick={async () => {
                            setSelectedTransfer(await api.transfer(t.id));
                            smoothScrollTo("transfer-details-card", { offset: 85, delay: 60 });
                          }}
                        >
                          Details
                        </button>
                        {t.status === "in_transit" ? (
                          <>
                            <button
                              className="primary-btn btn-sm"
                              style={{ padding: "0.25rem 0.5rem", fontSize: "0.85rem" }}
                              disabled={!canEdit}
                              onClick={() => handleReceiveTransfer(t.id)}
                              title={!canEdit ? "Permission denied: Cannot receive transfer" : ""}
                            >
                              Receive
                            </button>
                            <button
                              className="ghost-btn btn-sm"
                              style={{ color: "var(--error)" }}
                              disabled={!canDelete}
                              onClick={() => handleCancelTransfer(t.id)}
                              title={!canDelete ? "Permission denied: Cannot cancel transfer" : ""}
                            >
                              Cancel
                            </button>
                          </>
                        ) : null}
                      </div>
                    )}
                    actionsHeader="Actions"
                  />

                  <PaginationBar
                    page={currentPage}
                    pageSize={transferPageSize}
                    total={filtered.length}
                    totalPages={totalPages}
                    onPageChange={(p) => setTransferPage(p)}
                    onPageSizeChange={(s) => {
                      setTransferPageSize(s);
                      setTransferPage(1);
                    }}
                  />
                </>
              );
            })()}

            {selectedTransfer ? (
              <div id="transfer-details-card" style={{ marginTop: "1.5rem", padding: "1rem", border: "1px solid var(--border)", borderRadius: "8px", background: "var(--surface)", scrollMarginTop: "90px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <h4>Transfer Details: {selectedTransfer.transfer_number}</h4>
                  <button className="ghost-btn" onClick={() => setSelectedTransfer(null)}>Close</button>
                </div>
                <p><strong>Route:</strong> {isStaff ? (String(selectedTransfer.from_branch_id) === String(context.session?.branch_id || context.session?.branchId) ? `→ ${selectedTransfer.to_branch_name}` : `← ${selectedTransfer.from_branch_name}`) : `${selectedTransfer.from_branch_name} → ${selectedTransfer.to_branch_name}`}</p>
                <p><strong>Notes:</strong> {selectedTransfer.notes || "None"}</p>
                <div className="table-wrap" style={{ overflowX: "auto", width: "100%" }}>
                  <table style={{ minWidth: "520px", width: "100%" }}>
                    <thead>
                      <tr>
                        <th style={{ minWidth: "150px", whiteSpace: "nowrap" }}>Item</th>
                        <th style={{ minWidth: "160px", whiteSpace: "nowrap" }}>Identifier / SKU</th>
                        <th style={{ minWidth: "70px", whiteSpace: "nowrap" }}>Qty</th>
                        <th style={{ minWidth: "100px", whiteSpace: "nowrap" }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedTransfer.items?.map((item) => (
                        <tr key={item.id}>
                          <td>{item.mobile_unit_id ? "Handset" : onOpenItemHistory && item.product_id ? (
                                        <button type="button" className="link-btn" title="View inventory history"
                                          onClick={() => onOpenItemHistory({ kind: "product", id: item.product_id, name: item.product_name })}>
                                          {item.product_name}
                                        </button>
                                      ) : `${item.product_name}`}</td>
                          <td>{item.imei || item.product_sku || "—"}</td>
                          <td>{item.quantity}</td>
                          <td><span className="status-pill">{item.item_status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </SectionCard>
        </div>
      )}

      {/* --- TAB 4: RETURNS & RMAS --- */}
      {activeTab === "returns" && (
        <div className="page-stack">
          <SectionCard title="Process Return / RMA" subtitle="Handle customer returns and vendor supplier returns.">
            <form className="form-grid" onSubmit={handleCreateReturn}>
              {!isStaff && (
              <label>
                Branch
                <select
                  value={returnForm.branchId}
                  onChange={(e) => setReturnForm({ ...returnForm, branchId: e.target.value })}
                  required
                >
                  <option value="">Select branch</option>
                  {context.branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>
              )}

              <label>
                Return Type
                <select
                  value={returnForm.returnType}
                  onChange={(e) => setReturnForm({ ...returnForm, returnType: e.target.value })}
                >
                  <option value="customer_return">Customer Sale Return</option>
                  <option value="vendor_return">Vendor RMA / Supplier Return</option>
                </select>
              </label>

              <label>
                Original Order ID (Reference)
                <input
                  type="number"
                  placeholder="Invoice Order ID"
                  value={returnForm.referenceId}
                  onChange={(e) => setReturnForm({ ...returnForm, referenceId: e.target.value })}
                  required
                />
              </label>

              <label>
                Payment / Refund Method
                <select
                  value={returnForm.paymentMethod}
                  onChange={(e) => setReturnForm({ ...returnForm, paymentMethod: e.target.value })}
                >
                  <option value="cash">Cash</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="mobile_wallet">Mobile Wallet</option>
                </select>
              </label>

              <label className="full-span">
                Reason for Return
                <input
                  placeholder="e.g. Defective display, customer remorse, wrong color"
                  value={returnForm.reason}
                  onChange={(e) => setReturnForm({ ...returnForm, reason: e.target.value })}
                  required
                />
              </label>

              <div className="full-span">
                <h4>Items to Return</h4>
                <div className="table-wrap" style={{ overflowX: "auto", width: "100%" }}>
                  <table style={{ minWidth: "680px", width: "100%" }}>
                    <thead>
                      <tr>
                        <th style={{ minWidth: "120px", whiteSpace: "nowrap" }}>Type</th>
                        <th style={{ minWidth: "180px", whiteSpace: "nowrap" }}>IMEI / Product</th>
                        <th style={{ minWidth: "70px", whiteSpace: "nowrap" }}>Qty</th>
                        <th style={{ minWidth: "130px", whiteSpace: "nowrap" }}>Refund Rate (PKR)</th>
                        <th style={{ minWidth: "130px", whiteSpace: "nowrap" }}>Condition</th>
                        <th style={{ width: "45px" }} />
                      </tr>
                    </thead>
                    <tbody>
                      {returnForm.items.map((item, idx) => (
                        <tr key={idx}>
                          <td style={{ width: "120px" }}>
                            <select
                              value={item.itemType}
                              onChange={(e) => {
                                const newItems = [...returnForm.items];
                                newItems[idx] = { itemType: e.target.value, imei: "", productId: "", quantity: 1, refundRate: "", itemCondition: "good" };
                                setReturnForm({ ...returnForm, items: newItems });
                              }}
                            >
                              <option value="handset">Handset</option>
                              <option value="product">Product</option>
                            </select>
                          </td>
                          <td>
                            {item.itemType === "handset" ? (
                              <input
                                placeholder="15-digit IMEI"
                                value={item.imei}
                                onChange={(e) => {
                                  const newItems = [...returnForm.items];
                                  newItems[idx].imei = e.target.value.replace(/\s+/g, "");
                                  setReturnForm({ ...returnForm, items: newItems });
                                }}
                              />
                            ) : (
                              <select
                                value={item.productId || ""}
                                onChange={(e) => {
                                  const prodId = e.target.value;
                                  const selectedProd = availableProducts.find((p) => String(p.id) === String(prodId));
                                  const autoRate = selectedProd
                                    ? (returnForm.returnType === "vendor_return"
                                        ? selectedProd.cost_price
                                        : (selectedProd.retail_price || selectedProd.sale_price))
                                    : "";
                                  const newItems = [...returnForm.items];
                                  newItems[idx] = {
                                    ...newItems[idx],
                                    productId: prodId,
                                    refundRate: autoRate || newItems[idx].refundRate
                                  };
                                  setReturnForm({ ...returnForm, items: newItems });
                                }}
                                style={{
                                  width: "100%",
                                  padding: "0.5rem 0.75rem",
                                  borderRadius: "8px",
                                  border: "1.5px solid var(--border)",
                                  background: "var(--input-bg, var(--surface))",
                                  color: "var(--text)",
                                  fontSize: "0.88rem",
                                  fontWeight: item.productId ? 600 : 400
                                }}
                              >
                                <option value="">-- Select Product to Return --</option>
                                {availableProducts.length === 0 ? (
                                  <option value="" disabled>No products added yet</option>
                                ) : (
                                  availableProducts.map((p) => (
                                    <option key={p.id} value={String(p.id)}>
                                      {p.name} {p.sku ? `(${p.sku})` : ""} - PKR {Number(p.sale_price || p.retail_price || 0).toLocaleString()} (Stock: {p.stock_quantity ?? 0})
                                    </option>
                                  ))
                                )}
                              </select>
                            )}
                          </td>
                          <td style={{ width: "90px" }}>
                            {item.itemType === "product" ? (
                              <input
                                type="number"
                                min="1"
                                value={item.quantity}
                                onChange={(e) => {
                                  const newItems = [...returnForm.items];
                                  newItems[idx].quantity = Math.max(1, parseInt(e.target.value, 10) || 1);
                                  setReturnForm({ ...returnForm, items: newItems });
                                }}
                              />
                            ) : (
                              <span className="muted">1</span>
                            )}
                          </td>
                          <td style={{ width: "130px" }}>
                            <input
                              type="number"
                              placeholder="0"
                              value={item.refundRate}
                              onChange={(e) => {
                                const newItems = [...returnForm.items];
                                newItems[idx].refundRate = e.target.value;
                                setReturnForm({ ...returnForm, items: newItems });
                              }}
                            />
                          </td>
                          <td style={{ width: "120px" }}>
                            <select
                              value={item.itemCondition}
                              onChange={(e) => {
                                const newItems = [...returnForm.items];
                                newItems[idx].itemCondition = e.target.value;
                                setReturnForm({ ...returnForm, items: newItems });
                              }}
                            >
                              <option value="good">Good / Sealed</option>
                              <option value="defective">Defective</option>
                              <option value="damaged">Physical Damage</option>
                            </select>
                          </td>
                          <td style={{ width: "80px" }}>
                            <button
                              className="ghost-btn"
                              type="button"
                              onClick={() => {
                                setReturnForm({
                                  ...returnForm,
                                  items: returnForm.items.filter((_, i) => i !== idx)
                                });
                              }}
                            >
                              <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="row-actions" style={{ marginTop: "0.5rem" }}>
                  <button
                    className="secondary-btn"
                    type="button"
                    onClick={() =>
                      setReturnForm({
                        ...returnForm,
                        items: [...returnForm.items, { itemType: "handset", imei: "", productId: "", quantity: 1, refundRate: "", itemCondition: "good" }]
                      })
                    }
                  >
                    + Add Row
                  </button>
                </div>
              </div>

              <div className="full-span row-actions">
                <button className="primary-btn" type="submit" disabled={!canCreate} title={!canCreate ? "Permission denied: Cannot process return" : ""}>Process Return</button>
              </div>
            </form>
          </SectionCard>

          <SectionCard title="Returns & RMA Audit History" subtitle="Full audit log of returned items and refund amounts.">
            <div className="form-grid" style={{ marginBottom: "1rem" }}>
              <label>
                Search Returns
                <input
                  value={returnSearch}
                  onChange={(e) => {
                    setReturnSearch(e.target.value);
                    setReturnPage(1);
                  }}
                  placeholder={isStaff ? "Search return #, staff, reason..." : "Search return #, branch, staff, reason..."}
                />
              </label>
              <label>
                Filter Return Type
                <select value={returnTypeFilter} onChange={(e) => { setReturnTypeFilter(e.target.value); setReturnPage(1); }}>
                  <option value="">All Types</option>
                  <option value="customer_return">Customer Return</option>
                  <option value="vendor_return">Vendor Return</option>
                </select>
              </label>
            </div>

            {(() => {
              const filtered = sortedReturns;

              const totalPages = Math.max(1, Math.ceil(filtered.length / returnPageSize));
              const currentPage = Math.min(returnPage, totalPages);
              const start = (currentPage - 1) * returnPageSize;
              const paginated = filtered.slice(start, start + returnPageSize);

              return (
                <>
                  <AdaptiveTable
                    columns={[
                      {
                        key: "return_number",
                        label: "Return #",
                        sortable: true,
                        priority: 1,
                        truncate: true,
                        tooltip: (r) => r.return_number,
                        render: (val) => <strong>{val}</strong>
                      },
                      {
                        key: "total_refund_amount",
                        label: "Refund Amount",
                        sortable: true,
                        priority: 1,
                        align: "right",
                        render: (val) => <strong>PKR {Number(val || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong>
                      },
                      {
                        key: "return_type",
                        label: "Type",
                        sortable: true,
                        priority: 2,
                        width: "1%",
                        render: (val) => <span className="status-pill">{val}</span>
                      },
                      {
                        key: "reason",
                        label: "Reason",
                        sortable: true,
                        priority: 2,
                        truncate: true,
                        tooltip: (r) => r.reason,
                        render: (val) => val || "—"
                      },
                      ...(!isStaff ? [{
                        key: "branch_name",
                        label: "Branch",
                        sortable: true,
                        priority: 3,
                        truncate: true,
                        render: (val) => val || "—"
                      }] : []),
                      {
                        key: "return_date",
                        label: "Date",
                        sortable: true,
                        priority: 3,
                        render: (val) => new Date(val).toLocaleDateString()
                      },
                      {
                        key: "created_by_name",
                        label: "Processed By",
                        sortable: true,
                        priority: 4,
                        truncate: true,
                        render: (val) => val || "Staff"
                      }
                    ]}
                    data={paginated}
                    sort={returnSort}
                    onSort={toggleReturnSort}
                    keyField="id"
                    emptyMessage="No return records found."
                  />

                  <PaginationBar
                    page={currentPage}
                    pageSize={returnPageSize}
                    total={filtered.length}
                    totalPages={totalPages}
                    onPageChange={(p) => setReturnPage(p)}
                    onPageSizeChange={(s) => {
                      setReturnPageSize(s);
                      setReturnPage(1);
                    }}
                  />
                </>
              );
            })()}
          </SectionCard>
        </div>
      )}

      <PhoneQRTagModal
        isOpen={showQRModal}
        onClose={() => setShowQRModal(false)}
        items={qrItems}
        companyName={shopName}
      />

      {/* Confirm Delete Product Modal */}
      <ConfirmModal
        isOpen={Boolean(productToDelete)}
        title="Delete Product"
        message={`Are you sure you want to delete product "${productToDelete?.name}"? This action cannot be undone.`}
        confirmLabel="Delete Product"
        onConfirm={confirmDeleteProduct}
        onCancel={() => setProductToDelete(null)}
        variant="danger"
      />

      {/* Confirm Delete Category Modal */}
      <ConfirmModal
        isOpen={Boolean(categoryToDelete)}
        title="Delete Category"
        message={`Are you sure you want to delete category "${categoryToDelete?.name}"?`}
        confirmLabel="Delete Category"
        onConfirm={confirmDeleteCategory}
        onCancel={() => setCategoryToDelete(null)}
        variant="danger"
      />

      {/* Confirm Receive Transfer Modal */}
      <ConfirmModal
        isOpen={Boolean(transferToReceive)}
        title="Receive Transfer"
        message="Confirm receiving all items in this transfer? Stock will be credited here."
        confirmLabel="Receive Transfer"
        onConfirm={confirmReceiveTransfer}
        onCancel={() => setTransferToReceive(null)}
        variant="primary"
      />

      {/* Confirm Cancel Transfer Modal */}
      <ConfirmModal
        isOpen={Boolean(transferToCancel)}
        title="Cancel Transfer"
        message="Cancel this transfer and restore stock?"
        confirmLabel="Cancel Transfer"
        onConfirm={confirmCancelTransfer}
        onCancel={() => setTransferToCancel(null)}
        variant="danger"
      />

      {/* Confirm Clear Transfer Items Modal */}
      <ConfirmModal
        isOpen={showClearTransferConfirm}
        title={isUrdu ? "تمام اشیاء صاف کریں" : "Clear All Items"}
        message={isUrdu ? "کیا آپ منتقلی کی تمام اشیاء کو صاف کرنا چاہتے ہیں؟" : "Are you sure you want to clear all items from this transfer?"}
        confirmLabel={isUrdu ? "صاف کریں" : "Clear Items"}
        onConfirm={() => {
          setShowClearTransferConfirm(false);
          setTransferForm((prev) => ({ ...prev, items: [] }));
          setTransferAwaitingPhoneModel(null);
        }}
        onCancel={() => setShowClearTransferConfirm(false)}
        variant="danger"
      />
    </div>
  );
}
