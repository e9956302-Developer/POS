import { useState, useMemo, useEffect, useRef } from "react";
import { DayNightSwitch, useDayNightTheme } from "../components/DayNightSwitch.jsx";
import {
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
  Headphones,
  ScanBarcode,
} from "lucide-react";

const NAV_LINKS = [
  ["#pos-demo", "Counter demo"],
  ["#video-tour", "Video"],
  ["#modules", "Modules"],
  ["#start", "Starting"],
  ["#features", "Comparison"],
  ["#faq", "Questions"],
  ["#pricing", "Pricing"],
];

const SAMPLE_PRODUCTS = [
  { id: "p1", name: "iPhone 15 Pro 128GB", type: "handset", imei: "356789101112131", price: 295000, Icon: Smartphone },
  { id: "p2", name: "Wireless earbuds", type: "item", sku: "SKU-EB-204", price: 8500, Icon: Headphones },
  { id: "p3", name: "20W USB-C fast charger", type: "item", sku: "SKU-CH-020", price: 2800, Icon: Package },
  { id: "p4", name: "Screen guard", type: "item", sku: "SKU-SG-009", price: 750, Icon: ShieldCheck },
];

const MODULE_GROUPS = [
  {
    key: "counter",
    label: "Counter (5)",
    line: "Sale, return, repair, quote and label work at the counter.",
    modules: [
      { category: "counter", Icon: ShoppingCart, title: "Sales counter", desc: "Barcode, SKU and IMEI scanning, part payments and split payment modes." },
      { category: "counter", Icon: RotateCcw, title: "Sale returns and refunds", desc: "Returns restore stock and adjust the customer ledger or refund." },
      { category: "counter", Icon: Wrench, title: "Repair workshop", desc: "Intake tickets, technician, spare parts, labour and claim slips." },
      { category: "counter", Icon: FileText, title: "Quotations", desc: "Estimates that convert into a counter sale when accepted." },
      { category: "counter", Icon: Printer, title: "Barcode and QR labels", desc: "Product and IMEI labels on thermal label printers." },
    ],
  },
  {
    key: "stock",
    label: "Stock (4)",
    line: "Items by barcode or SKU, handsets by IMEI, purchases and transfers.",
    modules: [
      { category: "stock", Icon: ScanBarcode, title: "Item and handset stock", desc: "Quantity stock by SKU, handsets one by one by 15-digit IMEI." },
      { category: "stock", Icon: Package, title: "Accessories and general stock", desc: "Minimum levels, barcode generation and opening stock value." },
      { category: "stock", Icon: Truck, title: "Purchases and goods intake", desc: "Vendor deliveries, bulk intake and supplier balances updated." },
      { category: "stock", Icon: ArrowLeftRight, title: "Inter-branch transfers", desc: "Dispatch, in-transit and receiving records between branches." },
    ],
  },
  {
    key: "money",
    label: "Money (4)",
    line: "Ledgers, cash register, expenses and partner accounts in rupees.",
    modules: [
      { category: "money", Icon: BookOpen, title: "Customer and supplier ledgers", desc: "Khata with credit limits, ageing balances and payment history." },
      { category: "money", Icon: Wallet, title: "Cash register and shift closing", desc: "Opening cash, cash in and out, denomination closing count." },
      { category: "money", Icon: Receipt, title: "Expenses and petty cash", desc: "Daily expenses by category, counted in profit reports." },
      { category: "money", Icon: PieChart, title: "Partners and dividends", desc: "Capital, drawings and profit sharing from recorded shares." },
    ],
  },
  {
    key: "owner",
    label: "Owner control (5)",
    line: "Reports, branches, staff, permissions and customer messages.",
    modules: [
      { category: "owner", Icon: BarChart3, title: "Profit reports and audit trail", desc: "Sales, margin, expenses, slow stock and a change audit log." },
      { category: "owner", Icon: Store, title: "Branches", desc: "Each branch keeps its own stock and counter, owner sees all." },
      { category: "owner", Icon: Users, title: "Salaries, attendance and advances", desc: "Attendance, advances and salary payments per employee." },
      { category: "owner", Icon: ShieldCheck, title: "Roles and permissions", desc: "Staff see only the modules and figures their role allows." },
      { category: "owner", Icon: MessageSquare, title: "WhatsApp and SMS messages", desc: "Receipts, repair updates and payment reminders to customers." },
    ],
  },
];

const COMPARISON_ROWS = [
  ["Item tracking by barcode, SKU or IMEI", "Built in", "Partly, as notes", "Easy to mix up"],
  ["Customer and supplier ledgers", "Built in", "Separate add-on", "Balances hard to follow"],
  ["Repairs, returns and claim slips", "Built in", "Not available", "Paper slips"],
  ["Branches and stock transfers", "Built in", "Single store", "No transfer record"],
  ["Partner shares and dividends", "Built in", "Not supported", "Worked out by hand"],
  ["Profit reports from counter entries", "Built in", "Totals only", "Rebuilt at month end"],
];

const FAQS = [
  {
    q: "Which businesses can use DigitalMarkaz360?",
    a: "Shops, traders and growing retail businesses with one branch or many. Items are tracked by barcode or SKU, and handsets by IMEI where that applies.",
  },
  {
    q: "Does it work with barcode scanners and receipt printers?",
    a: "Standard USB and wireless 1D/2D scanners work at the counter. Receipts print on 80mm and 58mm thermal printers, or as A4 invoices.",
  },
  {
    q: "How does a new business start?",
    a: "Create the company and branch, add staff with their roles, then enter opening stock and opening customer and supplier balances. Counter work starts from those figures.",
  },
  {
    q: "What happens to old khata and stock records?",
    a: "Opening stock and opening balances are entered as the starting figures, so old udhar and shelf stock carry in without rewriting past bills.",
  },
  {
    q: "Can one owner run more than one branch?",
    a: "Yes. Each branch keeps its own stock, counter and cash register, stock moves with dispatch and receiving records, and the owner sees branch figures together.",
  },
  {
    q: "Is business data kept separate and controlled?",
    a: "Each company stays separate from other companies, staff access is limited by role, and changes are recorded in the audit log.",
  },
];

export function LandingPage({ onGoToLogin }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeNav, setActiveNav] = useState(NAV_LINKS[0][0]);
  const [highlightedNav, setHighlightedNav] = useState(null);
  const [litNav, setLitNav] = useState(NAV_LINKS[0][0]);
  const navRef = useRef(null);
  const navLinkRefs = useRef({});
  const navSliderRef = useRef(null);
  const navAnimationRef = useRef(null);
  const navLitTimerRef = useRef(null);
  const navPlacedRef = useRef(false);
  const shownNav = highlightedNav || activeNav;
  const shownNavRef = useRef(shownNav);
  shownNavRef.current = shownNav;

  // Jelly pill menu (owner final choice): one emerald pill travels slower
  // than the mouse at constant speed either direction, stretching with the
  // leading edge first and the trailing edge catching up later, then
  // squashes and wobbles like jelly on arrival. Rapid hover cancels and
  // retargets from the pill's current computed position. Reduced motion
  // (or no WAAPI) places it instantly.
  useEffect(() => {
    const slider = navSliderRef.current;
    const link = navLinkRefs.current[shownNav];
    if (!slider || !link) return undefined;
    const target = { left: link.offsetLeft, width: link.offsetWidth };
    const placeInstantly = () => {
      if (navAnimationRef.current) navAnimationRef.current.cancel();
      navAnimationRef.current = null;
      slider.style.left = `${target.left}px`;
      slider.style.width = `${target.width}px`;
      slider.style.transform = "scale(1, 1) skewX(0deg)";
      slider.style.opacity = "1";
      navPlacedRef.current = true;
      setLitNav(shownNav);
    };
    const reducedMotion = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!navPlacedRef.current || reducedMotion || typeof slider.animate !== "function") {
      placeInstantly();
      return undefined;
    }
    // Retarget from where the pill actually is now, not where it was headed.
    const computed = window.getComputedStyle(slider);
    const from = {
      left: parseFloat(computed.left) || target.left,
      width: parseFloat(computed.width) || target.width,
    };
    if (navAnimationRef.current) navAnimationRef.current.cancel();
    if (Math.abs(from.left - target.left) < 1 && Math.abs(from.width - target.width) < 1) {
      placeInstantly();
      return undefined;
    }
    const distance = Math.abs(target.left - from.left);
    const direction = target.left > from.left ? 1 : -1;
    // Constant travel speed, deliberately slower than the mouse.
    const travelMs = Math.max(1200, distance * 6);
    const totalMs = travelMs + 700;
    const stretchOffset = (travelMs * 0.55) / totalMs;
    const arrivalOffset = travelMs / totalMs;
    const stretchLeft = direction > 0 ? from.left : target.left;
    const stretchWidth = distance + Math.max(target.width, from.width);
    const animation = slider.animate(
      [
        { left: `${from.left}px`, width: `${from.width}px`, transform: "scale(1, 1) skewX(0deg)", offset: 0, easing: "linear" },
        { left: `${stretchLeft}px`, width: `${stretchWidth}px`, transform: `scale(1, 0.9) skewX(${-direction * 3}deg)`, offset: stretchOffset, easing: "linear" },
        { left: `${target.left}px`, width: `${target.width}px`, transform: `scale(0.97, 1.1) skewX(${direction * 2}deg)`, offset: arrivalOffset, easing: "ease-out" },
        { left: `${target.left - direction * 4}px`, width: `${target.width + 4}px`, transform: `scale(1.04, 0.95) skewX(${-direction * 1.5}deg)`, offset: arrivalOffset + (1 - arrivalOffset) * 0.4, easing: "ease-in-out" },
        { left: `${target.left + direction * 2}px`, width: `${target.width - 2}px`, transform: `scale(0.99, 1.04) skewX(${direction * 0.7}deg)`, offset: arrivalOffset + (1 - arrivalOffset) * 0.7, easing: "ease-in-out" },
        { left: `${target.left}px`, width: `${target.width}px`, transform: "scale(1, 1) skewX(0deg)", offset: 1, easing: "ease-out" },
      ],
      { duration: totalMs, fill: "forwards" },
    );
    navAnimationRef.current = animation;
    slider.style.opacity = "1";
    // Link text turns light only when the pill actually arrives under it.
    if (navLitTimerRef.current) clearTimeout(navLitTimerRef.current);
    navLitTimerRef.current = setTimeout(() => setLitNav(shownNav), travelMs);
    return () => {
      if (navLitTimerRef.current) clearTimeout(navLitTimerRef.current);
    };
  }, [shownNav]);

  // Resize/zoom: re-place instantly under the shown link, no jelly replay.
  useEffect(() => {
    const onResize = () => {
      const slider = navSliderRef.current;
      const link = navLinkRefs.current[shownNavRef.current];
      if (!slider || !link || !navPlacedRef.current) return;
      if (navAnimationRef.current) navAnimationRef.current.cancel();
      navAnimationRef.current = null;
      slider.style.left = `${link.offsetLeft}px`;
      slider.style.width = `${link.offsetWidth}px`;
      slider.style.transform = "scale(1, 1) skewX(0deg)";
      setLitNav(shownNavRef.current);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setActiveNav(`#${visible.target.id}`);
      },
      { rootMargin: "-30% 0px -55% 0px" },
    );
    NAV_LINKS.forEach(([href]) => {
      const section = document.getElementById(href.slice(1));
      if (section) observer.observe(section);
    });
    return () => observer.disconnect();
  }, []);

  const [openFaq, setOpenFaq] = useState(0);
  const [cartItems, setCartItems] = useState([
    { ...SAMPLE_PRODUCTS[0], qty: 1 },
    { ...SAMPLE_PRODUCTS[2], qty: 1 },
  ]);
  const [customerName, setCustomerName] = useState("Walk-in customer");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [receiptReady, setReceiptReady] = useState(false);
  const discount = 500;

  useEffect(() => {
    try {
      document.documentElement.lang = "en";
      document.documentElement.dir = "ltr";
      document.documentElement.setAttribute("data-lang", "en");
      document.body.classList.add("lang-en");
      document.body.classList.remove("lang-ur");
    } catch {
      // Safe fallback
    }
  }, []);

  const { theme, canAnimate, handleToggleTheme } = useDayNightTheme();
  const heroCounterRef = useRef(null);
  const [heroInView, setHeroInView] = useState(false);
  useEffect(() => {
    const el = heroCounterRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setHeroInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setHeroInView(entry.isIntersecting),
      { threshold: 0.35 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const subtotal = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.price * item.qty, 0),
    [cartItems],
  );
  const total = Math.max(0, subtotal - discount);

  const addItem = (product) => {
    setReceiptReady(false);
    setCartItems((items) => {
      const existing = items.find((item) => item.id === product.id);
      if (existing) {
        if (product.type === "handset") return items;
        return items.map((item) =>
          item.id === product.id ? { ...item, qty: item.qty + 1 } : item,
        );
      }
      return [...items, { ...product, qty: 1 }];
    });
  };

  const removeItem = (id) => {
    setReceiptReady(false);
    setCartItems((items) => items.filter((item) => item.id !== id));
  };

  return (
    <div className="landing-page-root landing-compact">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <a className="landing-brand" href="#top" aria-label="DigitalMarkaz360 home">
            <img src="/logo.png" alt="" className="landing-brand-logo" />
            <span className="landing-brand-text">
              <span className="landing-brand-title">DigitalMarkaz360</span>
              <span className="landing-brand-tagline">پورا کاروبار، ایک مرکز</span>
            </span>
          </a>

          <nav
            className="landing-nav-links landing-nav-slider-menu"
            aria-label="Landing"
            ref={navRef}
            onMouseLeave={() => setHighlightedNav(null)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setHighlightedNav(null);
            }}
          >
            <span
              className="landing-nav-slider"
              aria-hidden="true"
              ref={navSliderRef}
            />
            {NAV_LINKS.map(([href, label]) => (
              <a
                key={href}
                href={href}
                ref={(el) => { navLinkRefs.current[href] = el; }}
                className={litNav === href ? "is-highlighted" : ""}
                aria-current={activeNav === href ? "true" : undefined}
                onMouseEnter={() => setHighlightedNav(href)}
                onFocus={() => setHighlightedNav(href)}
                onClick={() => { setActiveNav(href); setHighlightedNav(href); }}
              >
                {label}
              </a>
            ))}
          </nav>

          <div className="landing-nav-right">
            <DayNightSwitch theme={theme} canAnimate={canAnimate} onToggle={handleToggleTheme} />
            <button type="button" className="landing-btn-ghost" onClick={onGoToLogin}>
              Sign in
            </button>
            <a href="#pos-demo" className="landing-btn-primary desktop-only">
              Try the demo
            </a>
            <button
              type="button"
              className="landing-mobile-menu-btn"
              onClick={() => setMobileMenuOpen((open) => !open)}
              aria-label="Toggle menu"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav className="landing-mobile-dropdown" aria-label="Landing mobile">
            {NAV_LINKS.map(([href, label]) => (
              <a
                key={href}
                href={href}
                className={activeNav === href ? "active" : ""}
                aria-current={activeNav === href ? "true" : undefined}
                onClick={() => { setActiveNav(href); setMobileMenuOpen(false); }}
              >
                {label}
              </a>
            ))}
          </nav>
        )}
      </header>

      <main id="top">
        <section className="landing-hero">
          <div className="hero-container hero-split">
            <div className="hero-copy">
              <h1 className="hero-title">Poora Karobar, Ek Markaz</h1>
              <p className="hero-description">
                Run your whole business from one place — billing, stock, customer and supplier ledgers, expenses, staff and profit reports, recorded accurately at the counter and clear for the owner.
              </p>
              <p className="hero-description hero-description-secondary">
                Track every item by barcode, SKU or IMEI, know what sold and what remains, see who owes you and whom you owe, manage repairs and returns, control branches and staff access, and share partner profit from real figures — not registers, not guesswork.
              </p>
              <div className="hero-cta-group">
                <a href="#pos-demo" className="hero-btn-cta primary">Try the counter demo</a>
                <a href="#video-tour" className="hero-btn-cta secondary">Watch the video</a>
              </div>
              <ul className="hero-facts">
                <li>Barcode, SKU and 15-digit IMEI tracking</li>
                <li>Thermal and A4 receipts</li>
                <li>Branch-wise stock, ledgers and cash register</li>
              </ul>
            </div>

            <div
              ref={heroCounterRef}
              className={`pos-counter-card hero-counter ${heroInView ? "hero-counter-play" : ""}`}
              aria-label="Sales counter demo preview"
            >
              <div className="pos-counter-header">
                <div>
                  <div className="hero-counter-title">Sales counter</div>
                  <div className="hero-counter-meta">Demo business · Main branch</div>
                </div>
                <span className="demo-data-note">Demo data</span>
              </div>
              <div className="hero-scan-line" aria-hidden="true" />
              <div className="hero-counter-rows">
                {cartItems.map((item, index) => (
                  <div
                    key={item.id}
                    className="hero-counter-row"
                    style={{ animationDelay: `${0.9 + index * 0.55}s` }}
                  >
                    <div>
                      <strong>{item.name}</strong>
                      <div className="cart-row-imei">
                        {item.imei ? <>IMEI: <code>{item.imei}</code></> : item.sku}
                      </div>
                    </div>
                    <span className="hero-counter-amount">
                      PKR {(item.price * item.qty).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
              <div className="pos-totals-box">
                <div className="totals-row">
                  <span>Subtotal</span>
                  <span>PKR {subtotal.toLocaleString()}</span>
                </div>
                <div className="totals-row">
                  <span>Discount</span>
                  <span>- PKR {discount.toLocaleString()}</span>
                </div>
                <div className="totals-row grand-total">
                  <strong>Total payable</strong>
                  <strong>PKR {total.toLocaleString()}</strong>
                </div>
              </div>
              <div className="hero-receipt-strip" aria-hidden="true">
                <span>Receipt</span>
                <span>Demo INV-0894</span>
              </div>
              <a href="#pos-demo" className="hero-counter-link">Open the counter demo</a>
            </div>
          </div>
        </section>

        <section className="landing-section pos-demo-section" id="pos-demo">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Try the counter</h2>
              <p className="section-subtitle">
                Demo data. Add items to the bill and watch the receipt total update.
              </p>
            </div>

            <div className="pos-simulator-container">
              <div className="pos-counter-card">
                <div className="pos-counter-header">
                  <div>
                    <h3 className="compact-card-title">Sales counter</h3>
                    <div className="hero-counter-meta">Demo business · Main branch · Cashier: Ali Raza</div>
                  </div>
                  <span className="demo-data-note">Demo data</span>
                </div>

                <div className="pos-input-label" id="add-item-label">Add an item to the bill</div>
                <div className="pos-catalog-grid" role="group" aria-labelledby="add-item-label">
                  {SAMPLE_PRODUCTS.map((product) => {
                    const added = cartItems.some((item) => item.id === product.id);
                    const Icon = product.Icon;
                    return (
                      <button
                        key={product.id}
                        type="button"
                        className={`pos-product-tile ${added ? "added" : ""}`}
                        onClick={() => addItem(product)}
                      >
                        <span className="tile-icon"><Icon size={18} /></span>
                        <span className="tile-info">
                          <strong>{product.name}</strong>
                          <span>PKR {product.price.toLocaleString()}</span>
                        </span>
                        <span className="tile-add-btn">{added ? "Added" : "Add"}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="pos-cart-section">
                  <div className="pos-cart-header">
                    <span>Bill ({cartItems.length} items)</span>
                    {cartItems.length > 0 && (
                      <button
                        type="button"
                        className="link-btn-clear"
                        onClick={() => {
                          setCartItems([]);
                          setReceiptReady(false);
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
                      {cartItems.map((item) => (
                        <div key={item.id} className="pos-cart-row">
                          <div className="cart-row-main">
                            <strong>{item.name}</strong>
                            <div className="cart-row-imei">
                              {item.imei ? <>IMEI: <code>{item.imei}</code></> : `${item.sku} · Qty ${item.qty}`}
                            </div>
                          </div>
                          <div className="cart-row-right">
                            <span className="cart-row-price">
                              PKR {(item.price * item.qty).toLocaleString()}
                            </span>
                            <button
                              type="button"
                              className="cart-row-del"
                              onClick={() => removeItem(item.id)}
                              aria-label={`Remove ${item.name}`}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pos-footer-grid">
                  <label>
                    <span className="pos-input-label">Customer name</span>
                    <input
                      type="text"
                      className="pos-input-field"
                      value={customerName}
                      onChange={(event) => setCustomerName(event.target.value)}
                    />
                  </label>
                  <label>
                    <span className="pos-input-label">Payment mode</span>
                    <select
                      className="pos-input-field"
                      value={paymentMethod}
                      onChange={(event) => setPaymentMethod(event.target.value)}
                    >
                      <option value="cash">Cash</option>
                      <option value="easypaisa">EasyPaisa</option>
                      <option value="jazzcash">JazzCash</option>
                      <option value="bank">Bank transfer</option>
                    </select>
                  </label>
                </div>

                <button
                  type="button"
                  className="pos-btn-checkout"
                  disabled={cartItems.length === 0}
                  onClick={() => setReceiptReady(true)}
                >
                  <Printer size={18} />
                  <span>Confirm and print receipt</span>
                </button>
              </div>

              <aside className="compact-receipt" aria-label="Demo receipt">
                <div className="compact-receipt-head">
                  <img src="/logo.png" alt="" loading="lazy" decoding="async" />
                  <div>
                    <strong>Demo business</strong>
                    <span>Demo receipt · INV-0894</span>
                  </div>
                </div>
                <div className="compact-receipt-meta">
                  <span>Customer: {customerName || "Walk-in customer"}</span>
                  <span>Payment: {paymentMethod}</span>
                </div>
                {cartItems.map((item) => (
                  <div key={item.id} className="compact-receipt-row">
                    <span>
                      {item.name}
                      {item.imei && <small>IMEI: {item.imei}</small>}
                    </span>
                    <span>PKR {(item.price * item.qty).toLocaleString()}</span>
                  </div>
                ))}
                <div className="compact-receipt-row">
                  <span>Subtotal</span>
                  <span>PKR {subtotal.toLocaleString()}</span>
                </div>
                <div className="compact-receipt-row">
                  <span>Discount</span>
                  <span>- PKR {discount.toLocaleString()}</span>
                </div>
                <div className="compact-receipt-row total">
                  <strong>Total net</strong>
                  <strong>PKR {total.toLocaleString()}</strong>
                </div>
                <div className="barcode-bars" aria-hidden="true" />
                <p className="compact-receipt-note">
                  {receiptReady ? "Receipt ready. Demo receipt shown for the bill." : "Receipt preview updates with the bill."}
                </p>
              </aside>
            </div>
          </div>
        </section>

        <section className="landing-section video-showcase-section" id="video-tour">
          <div className="section-container compact-video-layout">
            <div className="section-header">
              <h2 className="section-title">See it working</h2>
              <p className="section-subtitle">
                Counter billing, stock and reports, ledgers and repairs, branches and partner accounts in one short video.
              </p>
              <ul className="compact-check-list">
                <li><Check size={16} /> IMEI scan to printed receipt</li>
                <li><Check size={16} /> Stock, sales and profit graphs</li>
                <li><Check size={16} /> Day and Night themes</li>
              </ul>
            </div>
            <figure className="compact-video-frame">
              <video
                controls
                playsInline
                preload="none"
                poster="/videos/digitalmarkaz360_product_video_poster.webp"
                aria-label="DigitalMarkaz360 product video: counter, stock, ledgers, branches and partner accounts"
                title="DigitalMarkaz360 product video"
              >
                <source src="/videos/digitalmarkaz360_product_video.webm" type="video/webm" />
                <source src="/videos/digitalmarkaz360_product_video.mp4" type="video/mp4" />
                Your browser does not support HTML5 video preview.
              </video>
              <figcaption>Demo data in the video. Sound on for scanner and receipt audio.</figcaption>
            </figure>
          </div>
        </section>

        <section className="landing-section modules-section" id="modules">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Modules</h2>
              <p className="section-subtitle">
                Eighteen modules in four groups, for the counter and for the owner.
              </p>
            </div>
            <div className="compact-module-groups">
              {MODULE_GROUPS.map((group) => (
                <article key={group.key} className="compact-module-group">
                  <h3>{group.label}</h3>
                  <p>{group.line}</p>
                  <ul>
                    {group.modules.map((mod) => {
                      const Icon = mod.Icon;
                      return (
                        <li key={mod.title} data-category={mod.category}>
                          <span className="module-icon"><Icon size={17} /></span>
                          <span>
                            <strong>{mod.title}</strong>
                            <small>{mod.desc}</small>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="landing-section onboarding-section" id="start">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Starting a business</h2>
              <p className="section-subtitle">Opening figures first, then daily counter work.</p>
            </div>
            <ol className="onboarding-steps">
              <li><strong>Company and branch</strong><span>Business details, branch and subscription modules.</span></li>
              <li><strong>Staff and roles</strong><span>Cashier, manager and technician access by role.</span></li>
              <li><strong>Opening stock and khata</strong><span>Items by barcode, SKU or IMEI, plus customer and supplier balances.</span></li>
              <li><strong>Counter work</strong><span>Sales, repairs, udhar, cash register and shift closing from day one.</span></li>
            </ol>
            <p className="data-safety-line">
              Each company stays separate from other companies. Staff see only what their role allows, and changes are recorded in the audit log.
            </p>
          </div>
        </section>

        <section className="landing-section comparison-section" id="features">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Compared with generic POS and registers</h2>
              <p className="section-subtitle">
                What changes when billing, stock, ledgers and partners share one record.
              </p>
            </div>
            <div className="comparison-table-wrapper">
              <table className="comparison-table">
                <thead>
                  <tr>
                    <th scope="col">Capability</th>
                    <th scope="col" className="highlight-col">DigitalMarkaz360</th>
                    <th scope="col">Generic retail POS</th>
                    <th scope="col">Excel and paper registers</th>
                  </tr>
                </thead>
                <tbody>
                  {COMPARISON_ROWS.map(([capability, ours, generic, paper]) => (
                    <tr key={capability}>
                      <th scope="row">{capability}</th>
                      <td className="highlight-col"><span className="check-badge">{ours}</span></td>
                      <td><span className="cross-badge">{generic}</span></td>
                      <td><span className="cross-badge">{paper}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="landing-section faq-section" id="faq">
          <div className="section-container compact-faq-layout">
            <div className="section-header">
              <h2 className="section-title">Questions</h2>
              <p className="section-subtitle">Setup, hardware and data questions, answered plainly.</p>
            </div>
            <div className="faq-list">
              {FAQS.map((faq, index) => {
                const isOpen = openFaq === index;
                return (
                  <div key={faq.q} className={`faq-item ${isOpen ? "open" : ""}`}>
                    <button
                      type="button"
                      className="faq-question-btn"
                      onClick={() => setOpenFaq(isOpen ? null : index)}
                      aria-expanded={isOpen}
                    >
                      <span>{faq.q}</span>
                      <span className="faq-icon" aria-hidden="true">{isOpen ? "−" : "+"}</span>
                    </button>
                    {isOpen && (
                      <div className="faq-answer-panel">
                        <p>{faq.a}</p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section className="landing-section pricing-section" id="pricing">
          <div className="section-container">
            <div className="pricing-contact compact-contact">
              <div>
                <h2 className="section-title">Pricing and contact</h2>
                <p className="section-subtitle">
                  Pricing depends on your branches and the modules you use. Contact us for a quote for your business.
                </p>
              </div>
              <div className="hero-cta-group">
                <a href="#pos-demo" className="hero-btn-cta primary">Try the counter demo</a>
                <button type="button" className="hero-btn-cta secondary" onClick={onGoToLogin}>
                  Sign in
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="footer-container compact-footer">
          <div className="footer-brand">
            <img src="/logo.png" alt="" className="footer-logo" loading="lazy" decoding="async" />
            <div>
              <div className="footer-title">DigitalMarkaz360</div>
              <p className="footer-tagline">
                پورا کاروبار، ایک مرکز · Billing, stock, ledgers and partner accounts for shops, traders and growing businesses.
              </p>
            </div>
          </div>
          <nav className="compact-footer-links" aria-label="Footer">
            {NAV_LINKS.map(([href, label]) => (
              <a key={href} href={href}>{label}</a>
            ))}
          </nav>
          <div className="footer-bottom-bar">
            <span>&copy; {new Date().getFullYear()} DigitalMarkaz360</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
