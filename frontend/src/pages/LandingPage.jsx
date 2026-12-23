import { useState, useMemo, useEffect, useRef } from "react";
import { DayNightSwitch, useDayNightTheme } from "../components/DayNightSwitch.jsx";
import {
  PlayCircle,
  Play,
  ShoppingCart,
  RotateCcw,
  Smartphone,
  Package,
  Wrench,
  Wallet,
  BookOpen,
  ArrowLeftRight,
  PieChart,
  Users,
  BarChart3,
  Truck,
  Printer,
  FileText,
  Receipt,
  ShieldCheck,
  MessageSquare,
  Store,
  Check,
  X,
  Menu,
  Download,
  Headphones
} from "lucide-react";

export function LandingPage({ onGoToLogin }) {
  // Navigation state
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [openFaq, setOpenFaq] = useState(0); // First question expanded by default
  const [activeVideoId, setActiveVideoId] = useState("product-overview");

  // ---------------------------------------------------------------------------
  // LANGUAGE & ORIENTATION: Landing page operates strictly in English (LTR)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    try {
      document.documentElement.lang = "en";
      document.documentElement.dir = "ltr";
      document.documentElement.setAttribute("data-lang", "en");
      if (typeof document !== "undefined" && document.body) {
        document.body.classList.add("lang-en");
        document.body.classList.remove("lang-ur");
      }
    } catch {
      // Safe fallback
    }
  }, []);

  // ---------------------------------------------------------------------------
  // Day/Night theme (last-used choice, handled by the shared hook)
  // ---------------------------------------------------------------------------
  const { theme, canAnimate, handleToggleTheme } = useDayNightTheme();
  const heroCounterRef = useRef(null);
  const [heroInView, setHeroInView] = useState(false);
  useEffect(() => {
    const el = heroCounterRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setHeroInView(true); return undefined; }
    const observer = new IntersectionObserver(([entry]) => setHeroInView(entry.isIntersecting), { threshold: 0.35 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ---------------------------------------------------------------------------
  // Product videos
  // ---------------------------------------------------------------------------
  const showcaseVideos = [
    {
      id: "product-overview",
      title: "Product overview",
      subtitle: "Sales counter, stock and reports",
      aspectRatio: "16:9",
      duration: "0:18",
      src: "/videos/digitalmarkaz360_product_intro.webm",
      poster: "/videos/digitalmarkaz360_product_intro_poster.webp",
      IconComponent: PlayCircle,
      description: "A walkthrough of the dashboard, POS checkout, IMEI scanning and receipt printing.",
      highlights: ["Sales dashboard", "IMEI scanning", "Receipt printing"]
    },
    {
      id: "mobile-reel",
      title: "Mobile counter and handset scanning",
      subtitle: "Using the counter on a phone",
      aspectRatio: "9:16",
      duration: "0:12",
      src: "/videos/digitalmarkaz360_mobile_reel.webm",
      poster: "/videos/digitalmarkaz360_mobile_reel_poster.webp",
      IconComponent: Smartphone,
      description: "Counter work on a smartphone: customer khata, IMEI checks and WhatsApp receipts.",
      highlights: ["Phone counter", "Camera barcode intake", "WhatsApp receipts", "PTA check"]
    },
    {
      id: "admin-branches",
      title: "Admin, branches and partner accounts",
      subtitle: "Access control and branch records",
      aspectRatio: "16:9",
      duration: "0:14",
      src: "/videos/digitalmarkaz360_enterprise_security.webm",
      poster: "/videos/digitalmarkaz360_enterprise_security_poster.webp",
      IconComponent: ShieldCheck,
      description: "Two-factor sign-in for admins, inter-branch stock transfers and partner dividend records.",
      highlights: ["Two-factor sign-in", "Inter-branch transfers", "Partner dividends"]
    }
  ];

  const activeVideo = showcaseVideos.find((v) => v.id === activeVideoId) || showcaseVideos[0];

  // ---------------------------------------------------------------------------
  // Counter demo state (demo data)
  // ---------------------------------------------------------------------------
  const [cartItems, setCartItems] = useState([
    {
      id: "demo-phone-1",
      name: "Apple iPhone 15 Pro (128GB - Blue)",
      type: "handset",
      imei: "356789101112131",
      price: 295000,
      qty: 1
    },
    {
      id: "demo-acc-1",
      name: "Apple 20W USB-C Power Adapter",
      type: "accessory",
      imei: null,
      price: 2800,
      qty: 1
    }
  ]);
  const [posCustomerName, setPosCustomerName] = useState("Muhammad Bilal (Walk-in)");
  const [posPaymentMethod, setPosPaymentMethod] = useState("cash");
  const [posDiscount, setPosDiscount] = useState(500);
  const [posReceiptPrinted, setPosReceiptPrinted] = useState(false);

  // Demo catalogue
  const sampleProducts = [
    { id: "p1", name: "iPhone 15 Pro 128GB", type: "handset", imei: "356789101112131", price: 295000, IconComponent: Smartphone },
    { id: "p2", name: "Samsung S24 Ultra 256GB", type: "handset", imei: "358901234567892", price: 365000, IconComponent: Smartphone },
    { id: "p3", name: "Redmi Note 13 Pro 8/256", type: "handset", imei: "864501234567893", price: 68000, IconComponent: Smartphone },
    { id: "p4", name: "20W USB-C Fast Charger", type: "accessory", imei: null, price: 2800, IconComponent: Package },
    { id: "p5", name: "AirPods Pro 2 MagSafe", type: "accessory", imei: null, price: 48000, IconComponent: Headphones },
    { id: "p6", name: "9D Tempered Screen Guard", type: "accessory", imei: null, price: 750, IconComponent: ShieldCheck }
  ];

  const handleAddSampleItem = (item) => {
    setPosReceiptPrinted(false);
    if (item.type === "handset") {
      const exists = cartItems.find((ci) => ci.imei === item.imei);
      if (exists) return;
      setCartItems([...cartItems, { ...item, qty: 1 }]);
    } else {
      const existing = cartItems.find((ci) => ci.id === item.id);
      if (existing) {
        setCartItems(cartItems.map((ci) => (ci.id === item.id ? { ...ci, qty: ci.qty + 1 } : ci)));
      } else {
        setCartItems([...cartItems, { ...item, qty: 1 }]);
      }
    }
  };

  const handleRemoveCartItem = (index) => {
    setPosReceiptPrinted(false);
    setCartItems(cartItems.filter((_, i) => i !== index));
  };

  const posSubtotal = useMemo(() => {
    return cartItems.reduce((acc, item) => acc + item.price * (item.qty || 1), 0);
  }, [cartItems]);

  const posTotal = Math.max(0, posSubtotal - posDiscount);

  // ---------------------------------------------------------------------------
  // Modules
  // ---------------------------------------------------------------------------
  const moduleCategories = [
    { key: "all", label: "All modules (18)" },
    { key: "counter", label: "Counter (5)" },
    { key: "stock", label: "Stock (4)" },
    { key: "money", label: "Money (4)" },
    { key: "owner", label: "Owner control (5)" }
  ];
  const moduleGroups = {
    counter: "Sale, return, repair, quote and label work at the counter.",
    stock: "Handsets by IMEI, accessories by quantity, purchases and branch transfers.",
    money: "Khata, cash register, expenses and partner accounts in rupees.",
    owner: "Reports, branches, staff, permissions and customer messages."
  };

  const allModules = [
    // POS and sales
    {
      category: "counter",
      IconComponent: ShoppingCart,
      title: "Sales counter",
      tag: "POS",
      desc: "Sales counter with barcode and 15-digit IMEI scanning, quick customer creation, part payments and split payment modes.",
      highlights: ["IMEI check at sale", "Thermal 80mm and 58mm receipts", "Barcode scanner support"]
    },
    {
      category: "counter",
      IconComponent: RotateCcw,
      title: "Sale returns and refunds",
      tag: "Returns",
      desc: "Returns tracked by IMEI. Returned handsets go back into branch stock, with a cash refund or a customer ledger adjustment.",
      highlights: ["IMEI stock restored", "Customer ledger adjustment", "Voided sale trace"]
    },
    {
      category: "counter",
      IconComponent: Wrench,
      title: "Repair workshop",
      tag: "Repairs",
      desc: "Device intake tickets, fault notes, technician assignment, spare parts used, labour charges and barcoded claim slips.",
      highlights: ["Claim slip with barcode", "Technician commission", "Spare parts deducted from stock"]
    },
    {
      category: "counter",
      IconComponent: FileText,
      title: "Quotations",
      tag: "Quotes",
      desc: "Price estimates and proforma invoices that convert into a counter sale when the customer accepts.",
      highlights: ["Quote to sale conversion", "Quotation expiry dates", "WhatsApp and PDF export"]
    },

    // Inventory and IMEI
    {
      category: "stock",
      IconComponent: Smartphone,
      title: "IMEI handset stock",
      tag: "Handsets",
      desc: "Each handset tracked by 15-digit IMEI, with warranty status, PTA status, purchase cost and sale history.",
      highlights: ["Duplicate IMEI blocked", "Colour and storage variants", "Handset margin"]
    },
    {
      category: "stock",
      IconComponent: Package,
      title: "Accessories stock",
      tag: "Accessories",
      desc: "Stock for chargers, cases, power banks and screen guards, with minimum levels and SKU barcodes.",
      highlights: ["Low stock levels", "Barcode generation", "Opening stock value"]
    },
    {
      category: "stock",
      IconComponent: Truck,
      title: "Purchases and goods intake",
      tag: "Purchases",
      desc: "Vendor orders and deliveries, bulk IMEI intake into stock, and vendor payable balances updated from each purchase.",
      highlights: ["Bulk IMEI intake", "Supplier invoice matching", "Average unit cost"]
    },
    {
      category: "counter",
      IconComponent: Printer,
      title: "Barcode and QR labels",
      tag: "Labels",
      desc: "Product stickers and IMEI labels on thermal label printers, with label sizes set per product type.",
      highlights: ["Label sizes", "1D and 2D barcodes", "Batch label printing"]
    },

    // Khata and accounts
    {
      category: "money",
      IconComponent: Wallet,
      title: "Cash register and shift closing",
      tag: "Cash register",
      desc: "Opening cash, cash in and out during the shift, denomination counts and a closing check for each cashier.",
      highlights: ["Closing count check", "Denomination breakdown", "Cash drop and petty cash log"]
    },
    {
      category: "money",
      IconComponent: BookOpen,
      title: "Customer and vendor khata",
      tag: "Khata",
      desc: "Udhar khata with credit limits, instalment records, transaction history, ageing balances and WhatsApp reminders.",
      highlights: ["WhatsApp khata statements", "Credit limits", "Instalment receipts"]
    },
    {
      category: "money",
      IconComponent: PieChart,
      title: "Partners and branch dividends",
      tag: "Partners",
      desc: "Capital contributions, partner drawings and branch profit sharing from each partner\u2019s recorded share, with a ledger per partner.",
      highlights: ["Partner shares on record", "Dividend payments", "Capital and drawing ledger"]
    },
    {
      category: "money",
      IconComponent: Receipt,
      title: "Expenses and petty cash",
      tag: "Expenses",
      desc: "Daily expenses such as rent, electricity and fuel, recorded by category with receipt attachments.",
      highlights: ["Expense categories", "Petty cash vouchers", "Expenses in profit reports"]
    },
    {
      category: "owner",
      IconComponent: BarChart3,
      title: "Profit reports and audit trail",
      tag: "Reports",
      desc: "Daily sales, margin, expenses, slow-moving stock and cash flow, with an audit trail of changes.",
      highlights: ["Net profit report", "Slow stock and ageing report", "Export to Excel and PDF"]
    },

    // Branches and staff
    {
      category: "owner",
      IconComponent: Store,
      title: "Branches",
      tag: "Branches",
      desc: "Each branch keeps its own stock and counter records, with a combined view for the owner.",
      highlights: ["Branch-wise figures", "Per-branch subscription", "Branch switching"]
    },
    {
      category: "stock",
      IconComponent: ArrowLeftRight,
      title: "Inter-branch stock transfers",
      tag: "Transfers",
      desc: "Handsets and accessories move between branches with dispatch, in-transit and receiving records.",
      highlights: ["Dispatch and receiving steps", "In-transit IMEI record", "Transfer history"]
    },
    {
      category: "owner",
      IconComponent: Users,
      title: "Salaries, attendance and advances",
      tag: "Staff",
      desc: "Attendance, salary advances deducted at month end, and salary payments recorded per employee.",
      highlights: ["Attendance calendar", "Advance deductions", "Batch salary payments"]
    },
    {
      category: "owner",
      IconComponent: ShieldCheck,
      title: "Roles and permissions",
      tag: "Access",
      desc: "Permissions for admins, managers, cashiers and technicians, so staff see only the modules and figures their role allows.",
      highlights: ["Module permissions", "Action audit log", "Sessions and two-factor sign-in"]
    },
    {
      category: "owner",
      IconComponent: MessageSquare,
      title: "WhatsApp and SMS messages",
      tag: "Messages",
      desc: "Purchase receipts, repair updates and payment reminders sent to the customer on WhatsApp.",
      highlights: ["WhatsApp receipts", "Repair ready messages", "Payment reminders"]
    }
  ];

  const filteredModules = useMemo(() => {
    if (selectedCategory === "all") return allModules;
    return allModules.filter((m) => m.category === selectedCategory);
  }, [selectedCategory]);

  // Frequently Asked Questions
  const faqs = [
    {
      q: "Does DigitalMarkaz360 work with any barcode scanner or POS printer?",
      a: "DigitalMarkaz360 works with standard 80mm and 58mm thermal receipt printers over USB, Bluetooth or LAN, and with A4 printers. USB and wireless 1D/2D barcode scanners are supported at the counter."
    },
    {
      q: "Can I print receipts on standard thermal POS printers?",
      a: "Receipts print on 80mm and 58mm thermal printers over USB, Bluetooth or LAN, or as A4 PDF invoices. Receipts carry your shop name, logo, phone number, IMEI numbers and warranty terms."
    },
    {
      q: "Can I manage phone repairs and technician commissions?",
      a: "The repair module records intake tickets and fault notes, assigns a technician, logs spare parts used from stock and labour charges, and prints a barcoded claim slip for the customer."
    },
    {
      q: "How do partner shares and profit sharing work?",
      a: "Each partner\u2019s share is recorded in the partner ledger. When branch profit is distributed, each dividend is calculated from the recorded shares and entered in that partner\u2019s ledger."
    },
    {
      q: "Is my shop data isolated and safe from other shops?",
      a: "Each company\u2019s branches, products, customers and accounts are kept separate from other companies on the platform, and access is limited by role. Changes are recorded in the audit log."
    },
    {
      q: "How does a new shop start?",
      a: "Create the company and branch, add staff with their roles, then enter opening stock and opening khata balances. Counter work starts from those opening figures."
    },
    {
      q: "Can one owner run more than one branch?",
      a: "Yes. Each branch keeps its own stock, counter and cash register, stock moves between branches with dispatch and receiving records, and the owner sees branch-wise figures together."
    },
    {
      q: "What happens to our old khata and stock records?",
      a: "Opening stock and opening customer and vendor balances are entered as the starting figures, so old udhar and shelf stock carry into the new system without rewriting past bills."
    }
  ];

  return (
    <div className="landing-page-root">
      {/* =========================================================================
          Navigation
          ========================================================================= */}
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <div className="landing-brand">
            <img src="/logo.png" alt="DigitalMarkaz360" className="landing-brand-logo" />
            <div className="landing-brand-text">
              <div className="landing-brand-title">DigitalMarkaz360</div>
              <div className="landing-brand-tagline">پورا کاروبار، ایک مرکز</div>
            </div>
          </div>

          <nav className="landing-nav-links">
            <a href="#video-tour">Videos</a>
            <a href="#features">Comparison</a>
            <a href="#pos-demo">Counter demo</a>
            <a href="#imei-workshop">IMEI and repairs</a>
            <a href="#modules">Modules</a>
            <a href="#start">Starting</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">Questions</a>
          </nav>

          <div className="landing-nav-right">
            {/* Day/Night switch: the only theme control on the page */}
            <DayNightSwitch
              theme={theme}
              canAnimate={canAnimate}
              onToggle={handleToggleTheme}
            />

            <button
              type="button"
              className="landing-btn-ghost landing-btn-login"
              onClick={onGoToLogin}
              title="Sign in"
            >
              Sign in
            </button>

            <a href="#pos-demo" className="landing-btn-primary landing-btn-demo desktop-only">
              <span>Try the demo</span>
            </a>

            {/* Mobile menu toggle */}
            <button
              type="button"
              className="landing-mobile-menu-btn"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle menu"
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>

        {/* Mobile dropdown menu */}
        {mobileMenuOpen && (
          <div className="landing-mobile-dropdown">
            <a href="#video-tour" onClick={() => setMobileMenuOpen(false)}>Videos</a>
            <a href="#features" onClick={() => setMobileMenuOpen(false)}>Comparison</a>
            <a href="#pos-demo" onClick={() => setMobileMenuOpen(false)}>Counter demo</a>
            <a href="#imei-workshop" onClick={() => setMobileMenuOpen(false)}>IMEI and repairs</a>
            <a href="#modules" onClick={() => setMobileMenuOpen(false)}>Modules</a>
            <a href="#start" onClick={() => setMobileMenuOpen(false)}>Starting</a>
            <a href="#pricing" onClick={() => setMobileMenuOpen(false)}>Pricing</a>
            <a href="#faq" onClick={() => setMobileMenuOpen(false)}>Questions</a>
            <div className="mobile-actions">
              <button type="button" className="landing-btn-ghost" onClick={onGoToLogin} style={{ width: "100%" }}>
                Sign in
              </button>
              <a href="#pos-demo" className="landing-btn-primary" onClick={() => setMobileMenuOpen(false)} style={{ width: "100%" }}>
                Try the demo
              </a>
            </div>
          </div>
        )}
      </header>

      {/* Hero: copy left, counter demo right */}
      <section className="landing-hero">
        <div className="hero-container hero-split">
          <div className="hero-copy" style={{ textAlign: "left" }}>
            <h1 className="hero-title">Poora Karobar, Ek Markaz</h1>
            <p className="hero-description">
              Run your whole business from one place — billing, stock, customer
              and supplier ledgers, expenses, staff and profit reports, recorded
              accurately at the counter and clear for the owner.
            </p>
            <p className="hero-description hero-description-secondary">
              Track every item by barcode, SKU or IMEI, know what sold and what
              remains, see who owes you and whom you owe, manage repairs and
              returns, control branches and staff access, and share partner
              profit from real figures — not registers, not guesswork.
            </p>
            <div className="hero-cta-group" style={{ justifyContent: "flex-start" }}>
              <a href="#pos-demo" className="hero-btn-cta primary">
                <span>Try the counter demo</span>
              </a>
              <button type="button" className="hero-btn-cta secondary" onClick={onGoToLogin}>
                <span>Sign in</span>
              </button>
            </div>
            <ul className="hero-facts">
              <li>15-digit IMEI tracking for handsets</li>
              <li>Thermal and A4 receipts</li>
              <li>Branch-wise stock, khata and cash register</li>
            </ul>
          </div>

          <div ref={heroCounterRef} className={`pos-counter-card hero-counter ${heroInView ? "hero-counter-play" : ""}`} aria-label="Sales counter demo preview">
            <div className="pos-counter-header">
              <div>
                <h2 className="hero-counter-title">Sales counter</h2>
                <div className="hero-counter-meta">Demo shop · Main branch</div>
              </div>
              <span className="demo-data-note">Demo data</span>
            </div>
            <div className="hero-scan-line" aria-hidden="true" />
            <div className="hero-counter-rows">
              {cartItems.map((item, idx) => (
                <div key={idx} className="hero-counter-row" style={{ animationDelay: `${0.9 + idx * 0.55}s` }}>
                  <div>
                    <strong>{item.name}</strong>
                    {item.imei ? <div className="cart-row-imei">IMEI: <code>{item.imei}</code></div> : null}
                  </div>
                  <span className="hero-counter-amount">
                    PKR {(item.price * (item.qty || 1)).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
            <div className="pos-totals-box">
              <div className="totals-row">
                <span>Subtotal</span>
                <span>PKR {posSubtotal.toLocaleString()}</span>
              </div>
              <div className="totals-row">
                <span>Discount</span>
                <span>- PKR {posDiscount.toLocaleString()}</span>
              </div>
              <div className="totals-row grand-total">
                <strong>Total payable</strong>
                <strong>PKR {posTotal.toLocaleString()}</strong>
              </div>
            </div>
            <div className="hero-receipt-strip" aria-hidden="true"><span>Receipt</span><span>Demo INV-0894</span></div>
            <a href="#pos-demo" className="hero-counter-link">Open the full counter demo</a>
          </div>
        </div>
      </section>

      {/* =========================================================================
          Counter demo
          ========================================================================= */}
      <section className="landing-section pos-demo-section" id="pos-demo">
        <div className="section-container">
          <div className="section-header text-center">
            <h2 className="section-title">Try the counter</h2>
            <p className="section-subtitle">
              Demo data. Add handsets or accessories to the bill and see the receipt update.
            </p>
          </div>

          <div className="pos-simulator-container">
            {/* Counter */}
            <div className="pos-counter-card">
              <div className="pos-counter-header">
                <div>
                  <h3 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 600, color: "var(--dm-text-heading)" }}>
                    Sales counter
                  </h3>
                  <div style={{ fontSize: "0.78rem", color: "var(--dm-text-muted)" }}>
                    Demo shop · Main branch · Cashier: Ali Raza
                  </div>
                </div>
                <span className="demo-data-note">Demo data</span>
              </div>

              {/* Quick-add Product Catalog (Handsets & Accessories) */}
              <label className="pos-input-label">Add an item to the bill</label>
              <div className="pos-catalog-grid">
                {sampleProducts.map((p) => {
                  const isAdded = cartItems.some((ci) => (p.type === "handset" ? ci.imei === p.imei : ci.id === p.id));
                  return (
                    <div
                      key={p.id}
                      className={`pos-product-tile ${isAdded ? "added" : ""}`}
                      onClick={() => handleAddSampleItem(p)}
                    >
                      <span className="tile-icon"><p.IconComponent size={18} /></span>
                      <div className="tile-info">
                        <strong>{p.name}</strong>
                        <span>PKR {p.price.toLocaleString()}</span>
                      </div>
                      <div className="tile-add-btn">{isAdded ? "Added" : "Add"}</div>
                    </div>
                  );
                })}
              </div>

              {/* Cart Items List */}
              <div className="pos-cart-section">
                <div className="pos-cart-header">
                  <span>Bill ({cartItems.length} items)</span>
                  {cartItems.length > 0 && (
                    <button
                      type="button"
                      className="link-btn-clear"
                      onClick={() => {
                        setCartItems([]);
                        setPosReceiptPrinted(false);
                      }}
                    >
                      Clear all
                    </button>
                  )}
                </div>

                {cartItems.length === 0 ? (
                  <div className="pos-empty-cart">
                    <ShoppingCart size={20} />
                    <p>The bill is empty. Add an item above.</p>
                  </div>
                ) : (
                  <div className="pos-cart-list">
                    {cartItems.map((item, idx) => (
                      <div key={idx} className="pos-cart-row">
                        <div className="cart-row-main">
                          <strong>{item.name}</strong>
                          {item.imei ? (
                            <div className="cart-row-imei">
                              IMEI: <code>{item.imei}</code>
                            </div>
                          ) : (
                            <div className="cart-row-type">Accessory · Qty {item.qty}</div>
                          )}
                        </div>
                        <div className="cart-row-right">
                          <span className="cart-row-price">
                            PKR {(item.price * (item.qty || 1)).toLocaleString()}
                          </span>
                          <button
                            type="button"
                            className="cart-row-del"
                            onClick={() => handleRemoveCartItem(idx)}
                            title="Remove item"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Payment & Customer Options */}
              <div className="pos-checkout-footer">
                <div className="pos-footer-grid">
                  <div>
                    <label className="pos-input-label">Customer name</label>
                    <input
                      type="text"
                      className="pos-input-field"
                      value={posCustomerName}
                      onChange={(e) => setPosCustomerName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="pos-input-label">Payment mode</label>
                    <select
                      className="pos-input-field"
                      value={posPaymentMethod}
                      onChange={(e) => setPosPaymentMethod(e.target.value)}
                    >
                      <option value="cash">Cash</option>
                      <option value="easypaisa">EasyPaisa</option>
                      <option value="jazzcash">JazzCash</option>
                      <option value="bank">Bank transfer</option>
                    </select>
                  </div>
                </div>

                <div className="pos-totals-box">
                  <div className="totals-row">
                    <span>Subtotal</span>
                    <span>PKR {posSubtotal.toLocaleString()}</span>
                  </div>
                  <div className="totals-row">
                    <span>Discount</span>
                    <span >- PKR {posDiscount.toLocaleString()}</span>
                  </div>
                  <div className="totals-row grand-total">
                    <strong>Total payable</strong>
                    <strong>PKR {posTotal.toLocaleString()}</strong>
                  </div>
                </div>

                <button
                  type="button"
                  className="pos-btn-checkout"
                  disabled={cartItems.length === 0}
                  onClick={() => setPosReceiptPrinted(true)}
                >
                  <Printer size={18} />
                  <span>Confirm and print receipt</span>
                </button>
              </div>
            </div>

            {/* Receipt (demo data, light paper in both themes) */}
            <div className="pos-receipt-card">
              <div className="receipt-paper-top" />
              <div className="receipt-paper">
                <div className="receipt-header">
                  <img src="/logo.png" alt="Logo" className="receipt-logo" />
                  <h4 style={{ margin: "4px 0", fontSize: "1.1rem", fontWeight: 600 }}>Demo Mobile Zone</h4>
                  <div style={{ fontSize: "0.78rem", opacity: 0.85 }}>Demo receipt · sample shop details</div>
                  <div className="receipt-divider" />
                  <div className="receipt-meta">
                    <div><strong>Invoice:</strong> Demo INV-0894</div>
                    <div><strong>Date:</strong> 21-Oct-2026 15:30</div>
                    <div><strong>Cashier:</strong> Ali Raza (C-01)</div>
                    <div><strong>Customer:</strong> {posCustomerName || "Muhammad Bilal (Walk-in)"}</div>
                  </div>
                  <div className="receipt-divider" />
                </div>

                <div className="receipt-body">
                  <div className="receipt-items-table">
                    <div className="items-header">
                      <span>Item / IMEI</span>
                      <span style={{ textAlign: "right" }}>Total</span>
                    </div>
                    {cartItems.map((item, idx) => (
                      <div key={idx} className="receipt-item-row">
                        <div className="receipt-item-desc">
                          <strong>{item.name}</strong>
                          {item.imei && <div className="receipt-imei-tag">IMEI: {item.imei}</div>}
                        </div>
                        <div className="receipt-item-val">
                          PKR {(item.price * (item.qty || 1)).toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="receipt-divider" />

                  <div className="receipt-summary-lines">
                    <div className="summary-line">
                      <span>Subtotal:</span>
                      <span>PKR {posSubtotal.toLocaleString()}</span>
                    </div>
                    <div className="summary-line">
                      <span>Discount:</span>
                      <span >- PKR {posDiscount.toLocaleString()}</span>
                    </div>
                    <div className="summary-line total">
                      <strong>Total Net:</strong>
                      <strong>PKR {posTotal.toLocaleString()}</strong>
                    </div>
                    <div className="summary-line" style={{ marginTop: "4px" }}>
                      <span>Paid Mode:</span>
                      <span style={{ textTransform: "capitalize" }}>{posPaymentMethod}</span>
                    </div>
                  </div>

                  <div className="receipt-divider" />

                  <div className="receipt-barcode-box">
                    <div className="barcode-bars" />
                    <div className="barcode-number">Demo INV-0894</div>
                  </div>

                  <div className="receipt-footer-text">
                    Thank you for your purchase<br />
                    Warranty terms as printed above<br />
                    DigitalMarkaz360
                  </div>
                </div>

                {posReceiptPrinted && (
                  <div className="receipt-printed-overlay">
                    <div className="success-check"><Check size={18} /></div>
                    <h4 style={{ margin: "8px 0 4px", fontSize: "1.2rem", fontWeight: 600 }}>
                      Receipt ready
                    </h4>
                    <p style={{ margin: 0, fontSize: "0.85rem", opacity: 0.9 }}>
                      Demo receipt shown for the bill above.
                    </p>
                    <button
                      type="button"
                      className="landing-btn-ghost"
                      style={{ marginTop: "1rem" }}
                      onClick={() => setPosReceiptPrinted(false)}
                    >
                      Close
                    </button>
                  </div>
                )}
              </div>
              <div className="receipt-paper-bottom" />
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          Videos
          ========================================================================= */}
      <section className="landing-section video-showcase-section" id="video-tour">
        <div className="section-container">
          <div className="section-header text-center">
            <h2 className="section-title">Watch the walkthroughs</h2>
            <p className="section-subtitle">
              Short recordings of the counter, IMEI tracking, phone use and admin screens.
            </p>
          </div>

          {/* Video Selection Tabs */}
          <div className="video-tabs-wrapper">
            {showcaseVideos.map((vid) => {
              const isActive = vid.id === activeVideo.id;
              const VideoIcon = vid.IconComponent;
              return (
                <button
                  key={vid.id}
                  type="button"
                  className={`video-tab-btn ${isActive ? "active" : ""}`}
                  onClick={() => setActiveVideoId(vid.id)}
                >
                  <VideoIcon size={18} />
                  <span>{vid.title}</span>
                  <span className="video-tab-badge">{vid.duration}</span>
                </button>
              );
            })}
          </div>

          {/* Theater Screen Frame */}
          <div className="video-theater-wrapper">
            <div className={`video-player-container ${activeVideo.aspectRatio === "9:16" ? "portrait" : "landscape"}`}>
              <video
                key={activeVideo.id}
                src={activeVideo.src}
                poster={activeVideo.poster}
                controls
                playsInline
                preload="none"
                aria-label={activeVideo.description}
                title={activeVideo.title}
              >
                Your browser does not support HTML5 video preview.
              </video>
            </div>

            {/* Video Meta Info Bar */}
            <div className="video-meta-bar">
              <div className="video-meta-details">
                <div className="video-meta-title-row">
                  <h3 className="video-meta-title">{activeVideo.title}</h3>
                  <span className="video-tab-badge">
                    {activeVideo.aspectRatio} · {activeVideo.duration}
                  </span>
                </div>
                <p className="video-meta-desc">{activeVideo.description}</p>
                <div className="video-meta-pills">
                  {activeVideo.highlights.map((h, idx) => (
                    <span key={idx} className="video-feature-pill">{h}</span>
                  ))}
                </div>
              </div>
              <div>
                <a
                  href={activeVideo.src}
                  download
                  className="video-download-btn"
                  title="Download Video File"
                >
                  <Download size={16} />
                  <span>Download video</span>
                </a>
              </div>
            </div>
          </div>

          {/* 3-Video Gallery Grid with Designed Posters */}
          <div className="video-card-grid">
            {showcaseVideos.map((vid) => {
              const isSelected = vid.id === activeVideo.id;
              const CardIcon = vid.IconComponent;
              return (
                <div
                  key={vid.id}
                  className={`video-grid-card ${isSelected ? "active-card" : ""}`}
                  onClick={() => {
                    setActiveVideoId(vid.id);
                    const el = document.getElementById("video-tour");
                    if (el) el.scrollIntoView({ behavior: "smooth" });
                  }}
                >
                  <div className={`video-card-preview-thumb ${vid.aspectRatio === "9:16" ? "portrait-thumb" : ""}`}>
                    <img src={vid.poster} alt={vid.title} className="video-thumb-img" loading="lazy" decoding="async" />
                    <div className="video-card-play-icon"><Play size={18} /></div>
                    <span
                      style={{
                        position: "absolute",
                        top: "10px",
                        right: "10px",
                        fontSize: "0.72rem",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        background: "rgba(0,0,0,0.8)",
                        color: "#f8fafc",
                        fontWeight: 600,
                        border: "1px solid rgba(255,255,255,0.2)",
                        zIndex: 3
                      }}
                    >
                      {vid.duration}
                    </span>
                    <span
                      style={{
                        position: "absolute",
                        bottom: "10px",
                        left: "10px",
                        fontSize: "0.68rem",
                        padding: "2px 8px",
                        borderRadius: "6px",
                        background: "rgba(0,0,0,0.8)",
                        color: "#f8fafc",
                        fontWeight: 600,
                        zIndex: 3
                      }}
                    >
                      {vid.aspectRatio}
                    </span>
                  </div>

                  <div>
                    <h4 className="video-card-title">{vid.title}</h4>
                    <p className="video-card-desc">{vid.subtitle}</p>
                  </div>

                  <div className="video-card-footer">
                    <span>
                      {isSelected ? "Now playing" : "Watch"}
                    </span>
                    <span style={{ color: "var(--dm-text-muted)" }}>{vid.duration}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* =========================================================================
          IMEI and repairs
          ========================================================================= */}
      <section className="landing-section imei-workshop-section" id="imei-workshop">
        <div className="section-container">
          <div className="grid-2col">
            <div className="showcase-content">
              <h2 className="section-title">Built for phone shops</h2>
              <p className="section-subtitle">
                Handsets are tracked one by one by IMEI, accessories by quantity,
                and repairs by ticket, the way a mobile shop actually works.
              </p>

              <div className="pillars-list">
                <div className="pillar-item">
                  <div className="pillar-icon"><Smartphone size={24} /></div>
                  <div>
                    <h4>Handsets and accessories</h4>
                    <p>
                      Smartphones tracked by 15-digit IMEI with purchase cost, colour and warranty,
                      alongside accessories tracked by barcode and minimum stock level.
                    </p>
                  </div>
                </div>

                <div className="pillar-item">
                  <div className="pillar-icon"><Wrench size={24} /></div>
                  <div>
                    <h4>Repair workshop</h4>
                    <p>
                      Device intake, fault notes, technician assignment, spare parts deducted from stock,
                      labour charges and barcoded claim tickets.
                    </p>
                  </div>
                </div>

                <div className="pillar-item">
                  <div className="pillar-icon"><Wallet size={24} /></div>
                  <div>
                    <h4>Cash drawer and shift closing</h4>
                    <p>
                      Opening balances, mid-shift cash drops and a denomination count
                      before a cashier shift is closed.
                    </p>
                  </div>
                </div>

                <div className="pillar-item">
                  <div className="pillar-icon"><ArrowLeftRight size={24} /></div>
                  <div>
                    <h4>Inter-branch stock transfers</h4>
                    <p>
                      Stock dispatched from one branch stays in transit until the receiving
                      branch accepts it, so handsets are accounted for at each step.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="showcase-media">
              <div className="media-card-frame">
                <img
                  src="/landing_repair_imei.jpg" loading="lazy" decoding="async"
                  alt="Repair workshop and IMEI checking"
                  className="showcase-img"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          Modules
          ========================================================================= */}
      <section className="landing-section modules-section" id="modules">
        <div className="section-container">
          <div className="section-header text-center">
            <h2 className="section-title">Modules</h2>
            <p className="section-subtitle">
              Eighteen modules in four groups: counter, stock, money and owner control.
            </p>

            {/* Filter Tabs */}
            <div className="module-filter-bar">
              {moduleCategories.map((cat) => (
                <button
                  key={cat.key}
                  type="button"
                  className={`module-tab-btn ${selectedCategory === cat.key ? "active" : ""}`}
                  onClick={() => setSelectedCategory(cat.key)}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          {selectedCategory !== "all" && <p className="module-group-line">{moduleGroups[selectedCategory]}</p>}
          <div className="modules-grid">
            {filteredModules.map((mod, idx) => {
              const ModIcon = mod.IconComponent;
              return (
                <div key={idx} className="module-card">
                  <div className="module-card-top">
                    <span className="module-icon"><ModIcon size={22} /></span>
                    <span className="module-tag">{mod.tag}</span>
                  </div>
                  <h3 className="module-title">{mod.title}</h3>
                  <p className="module-desc">{mod.desc}</p>
                  <div className="module-highlights">
                    {mod.highlights.map((h, hIdx) => (
                      <div key={hIdx} className="highlight-pill">
                        <Check size={14} />
                        <span>{h}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="landing-section onboarding-section" id="start">
        <div className="section-container">
          <div className="section-header text-center">
            <h2 className="section-title">Starting a shop</h2>
            <p className="section-subtitle">Opening figures first, then daily counter work.</p>
          </div>
          <ol className="onboarding-steps">
            <li><strong>Company and branch</strong><span>Shop details, branch and subscription modules.</span></li>
            <li><strong>Staff and roles</strong><span>Cashier, manager and technician access by role.</span></li>
            <li><strong>Opening stock and khata</strong><span>Handsets by IMEI, accessories by quantity, customer and vendor balances.</span></li>
            <li><strong>Counter work</strong><span>Sales, repairs, udhar, cash register and shift closing from day one.</span></li>
          </ol>
          <p className="data-safety-line">Each company stays separate from other companies. Staff see only what their role allows, and changes are recorded in the audit log.</p>
        </div>
      </section>

      {/* =========================================================================
          Comparison
          ========================================================================= */}
      <section className="landing-section comparison-section" id="features">
        <div className="section-container">
          <div className="section-header text-center">
            <h2 className="section-title">Compared with generic POS and registers</h2>
            <p className="section-subtitle">
              Where a phone-shop system differs from generic retail software and paper records.
            </p>
          </div>

          <div className="comparison-table-wrapper">
            <table className="comparison-table">
              <thead>
                <tr>
                  <th>Capability</th>
                  <th className="highlight-col">DigitalMarkaz360</th>
                  <th>Generic Retail POS</th>
                  <th>Excel and paper registers</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <strong>15-digit IMEI tracking</strong>
                    <span>Luhn check and duplicate handset entries blocked</span>
                  </td>
                  <td className="highlight-col"><span className="check-badge">Built in</span></td>
                  <td><span className="cross-badge">Manual text notes</span></td>
                  <td><span className="cross-badge">Easy to mix up</span></td>
                </tr>
                <tr>
                  <td>
                    <strong>Repair workshop</strong>
                    <span>Technician, fault notes, spare parts, claim slip</span>
                  </td>
                  <td className="highlight-col"><span className="check-badge">Built in</span></td>
                  <td><span className="cross-badge">Not available</span></td>
                  <td><span className="cross-badge">Paper claim slips</span></td>
                </tr>
                <tr>
                  <td>
                    <strong>Cash drawer and shift closing</strong>
                    <span>Denomination count and closing check</span>
                  </td>
                  <td className="highlight-col"><span className="check-badge">Built in</span></td>
                  <td><span className="warn-badge">Totals only</span></td>
                  <td><span className="cross-badge">Shortages found late</span></td>
                </tr>
                <tr>
                  <td>
                    <strong>Inter-branch transfers</strong>
                    <span>Dispatch, in-transit and receiving steps</span>
                  </td>
                  <td className="highlight-col"><span className="check-badge">Built in</span></td>
                  <td><span className="cross-badge">Single store</span></td>
                  <td><span className="cross-badge">No transfer record</span></td>
                </tr>
                <tr>
                  <td>
                    <strong>Customer khata and WhatsApp slips</strong>
                    <span>Ledger, credit limits, WhatsApp statements</span>
                  </td>
                  <td className="highlight-col"><span className="check-badge">Built in</span></td>
                  <td><span className="warn-badge">Separate SMS service</span></td>
                  <td><span className="cross-badge">Balances hard to follow</span></td>
                </tr>
                <tr>
                  <td>
                    <strong>Partner shares and dividends</strong>
                    <span>Dividends calculated from recorded shares</span>
                  </td>
                  <td className="highlight-col"><span className="check-badge">Built in</span></td>
                  <td><span className="cross-badge">Not supported</span></td>
                  <td><span className="cross-badge">Worked out by hand</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Pricing: confirmed on request, no published tiers */}
      <section className="landing-section pricing-section" id="pricing">
        <div className="section-container">
          <div className="pricing-contact">
            <h2 className="section-title">Pricing</h2>
            <p className="section-subtitle">
              Pricing depends on your branches and the modules you use.
              Contact us for a quote for your shop.
            </p>
            <div className="hero-cta-group" style={{ justifyContent: "flex-start" }}>
              <a href="#pos-demo" className="hero-btn-cta primary">
                <span>Try the counter demo</span>
              </a>
              <button type="button" className="hero-btn-cta secondary" onClick={onGoToLogin}>
                <span>Sign in</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          Questions
          ========================================================================= */}
      <section className="landing-section faq-section" id="faq">
        <div className="section-container">
          <div className="section-header text-center">
            <h2 className="section-title">Questions</h2>
            <p className="section-subtitle">
              Setup, hardware and data questions, answered plainly.
            </p>
          </div>

          <div className="faq-list">
            {faqs.map((f, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={idx} className={`faq-item ${isOpen ? "open" : ""}`}>
                  <button
                    type="button"
                    className="faq-question-btn"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                  >
                    <span>{f.q}</span>
                    <span className="faq-icon">{isOpen ? "−" : "+"}</span>
                  </button>
                  {isOpen && (
                    <div className="faq-answer-panel">
                      <p>{f.a}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Closing */}
      <section className="landing-cta-banner">
        <div className="cta-banner-card">
          <div className="cta-content">
            <h2>Run the counter from one system</h2>
            <p>
              Try the counter demo with sample stock, or sign in to your shop account.
            </p>
            <div className="cta-buttons-row">
              <a href="#pos-demo" className="landing-btn-primary large">
                <span>Try the counter demo</span>
              </a>
              <button type="button" className="landing-btn-ghost large" onClick={onGoToLogin}>
                Sign in
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          Footer
          ========================================================================= */}
      <footer className="landing-footer">
        <div className="footer-container">
          <div className="footer-grid">
            <div className="footer-brand-col">
              <div className="footer-brand">
                <img src="/logo.png" alt="DigitalMarkaz360 Logo" className="footer-logo" />
                <span className="footer-title">DigitalMarkaz360</span>
              </div>
              <p className="footer-tagline">
                پورا کاروبار، ایک مرکز · Sales, stock, repairs and khata for mobile phone shops.
              </p>
            </div>

            <div className="footer-col">
              <h4>Product</h4>
              <ul>
                <li><a href="#pos-demo">Counter demo</a></li>
                <li><a href="#video-tour">Videos</a></li>
                <li><a href="#imei-workshop">IMEI and repairs</a></li>
                <li><a href="#modules">Modules</a></li>
                <li><a href="#features">Comparison</a></li>
                <li><a href="#pricing">Pricing</a></li>
              </ul>
            </div>

            <div className="footer-col">
              <h4>Help</h4>
              <ul>
                <li><a href="#faq">Questions</a></li>
                <li><a href="#faq">Hardware compatibility</a></li>
                <li><a href="#faq">Receipt printers</a></li>
                
              </ul>
            </div>

            <div className="footer-col">
              <h4>Account</h4>
              <ul>
                <li><a href="#pricing">Pricing on request</a></li>
                <li><a href="#pos-demo">Counter demo</a></li>
              </ul>
            </div>
          </div>

          <div className="footer-bottom-bar">
            <div>
              &copy; {new Date().getFullYear()} DigitalMarkaz360
            </div>

          </div>
        </div>
      </footer>

    </div>
  );
}
