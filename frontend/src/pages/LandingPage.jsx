import { useState, useMemo, useEffect, useRef } from "react";
import { api } from "../api.js";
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
  ["#pricing", "Pricing"],
  ["#contact", "Contact"],
  ["#faq", "Questions"],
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
    name: "Counter",
    image: "/module-counter.webp",
    label: "Counter (5)",
    modules: [
      { category: "counter", Icon: ShoppingCart, title: "Sales counter", features: ["Barcode, SKU & IMEI scan", "Part & split payments"] },
      { category: "counter", Icon: RotateCcw, title: "Returns & refunds", features: ["Stock restored on return", "Ledger adjusted or refund"] },
      { category: "counter", Icon: Wrench, title: "Repair workshop", features: ["Ticket, technician & status", "Parts, labour & claim slip"] },
      { category: "counter", Icon: FileText, title: "Quotations", features: ["Estimate items & repairs", "Convert quote into sale"] },
      { category: "counter", Icon: Printer, title: "Barcode & QR labels", features: ["Product & IMEI labels", "Thermal printer, reprint"] },
    ],
  },
  {
    key: "stock",
    name: "Stock",
    image: "/module-stock.webp",
    label: "Stock (4)",
    modules: [
      { category: "stock", Icon: ScanBarcode, title: "Item & handset stock", features: ["SKU quantity, IMEI units", "Branch stock & value"] },
      { category: "stock", Icon: Package, title: "Accessories stock", features: ["Minimum & low-stock levels", "Opening stock with value"] },
      { category: "stock", Icon: Truck, title: "Purchases", features: ["Vendor & bulk intake", "Supplier balance updated"] },
      { category: "stock", Icon: ArrowLeftRight, title: "Branch transfers", features: ["Dispatch & in-transit stock", "Receiving confirms arrival"] },
    ],
  },
  {
    key: "money",
    name: "Money",
    image: "/module-money.webp",
    label: "Money (4)",
    modules: [
      { category: "money", Icon: BookOpen, title: "Ledgers (khata)", features: ["Customer & supplier khata", "Credit, ageing & advances"] },
      { category: "money", Icon: Wallet, title: "Cash register", features: ["Shift opening & cash in/out", "Denomination closing count"] },
      { category: "money", Icon: Receipt, title: "Expenses", features: ["Daily expenses by category", "Counted in profit reports"] },
      { category: "money", Icon: PieChart, title: "Partners & dividends", features: ["Capital & drawings tracked", "Profit share & payable saved"] },
    ],
  },
  {
    key: "owner",
    name: "Owner Control",
    image: "/module-owner.webp",
    label: "Owner control (5)",
    modules: [
      { category: "owner", Icon: BarChart3, title: "Reports & audit", features: ["Sales, margin & expenses", "Slow stock & audit log"] },
      { category: "owner", Icon: Store, title: "Branches", features: ["Own stock & counter each", "Owner sees all together"] },
      { category: "owner", Icon: Users, title: "Salaries & attendance", features: ["Attendance & advances", "Monthly salary payments"] },
      { category: "owner", Icon: ShieldCheck, title: "Roles & permissions", features: ["Only allowed modules shown", "Manager & cashier levels"] },
      { category: "owner", Icon: MessageSquare, title: "WhatsApp & SMS", features: ["Receipts & repair updates", "Payment reminders"] },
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

// Options shown/discussed in the 30s product video, point-wise beside it.
const VIDEO_POINTS = [
  "Scan IMEI / barcode and bill at counter",
  "Stock, branches and reports in one view",
  "Khata, dues and payments clear",
  "Repairs, returns and partner shares",
  "Branches, staff access and Day/Night",
];

// Pricing plans (owner-approved 24 Dec 2026): monthly prices, yearly is
// 11 months paid with 1 month free. Every plan includes 1 branch;
// multi-branch in any plan is contact-us.
const PRICING_PLANS = [
  {
    name: "Basic",
    monthly: 2500,
    yearly: 27500,
    features: [
      "1 branch",
      "Billing and receipts",
      "Stock by IMEI / barcode / SKU",
      "Customer khata",
      "Basic sales report",
    ],
  },
  {
    name: "Medium",
    monthly: 4000,
    yearly: 44000,
    popular: true,
    features: [
      "1 branch",
      "Everything in Basic",
      "Purchases and supplier khata",
      "Repairs and returns",
      "Expenses and profit & loss",
      "Staff roles and permissions",
    ],
  },
  {
    name: "Complete",
    monthly: 6000,
    yearly: 66000,
    features: [
      "1 branch",
      "Everything in Medium",
      "Partner shares and dividends",
      "Advance payment allocation",
      "Audit log",
      "All reports",
    ],
  },
];

// Contact form (owner-approved 24 Dec 2026): demo / information /
// complaint etc., saved for Top Admin only. No email is sent.
const CONTACT_TYPES = [
  ["demo", "Book a demo"],
  ["information", "Information"],
  ["complaint", "Complaint"],
  ["pricing", "Pricing / multi-branch"],
  ["other", "Other"],
];

const START_STEPS = [
  ["Company and branch", "Business details, branch and subscription modules."],
  ["Staff and roles", "Cashier, manager and technician access by role."],
  ["Opening stock and khata", "Items by barcode, SKU or IMEI, plus customer and supplier balances."],
  ["Counter work", "Sales, repairs, udhar, cash register and shift closing from day one."],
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
  const navClickLockRef = useRef(0);
  const shownNav = highlightedNav || activeNav;
  const shownNavRef = useRef(shownNav);
  shownNavRef.current = shownNav;

  // Jelly pill menu, contained: one teal pill travels slower than the
  // mouse at constant speed either direction with a small stretch and a
  // small jelly wobble on arrival. Every frame is clamped inside the menu
  // bounds, so the pill never moves beyond the menu area or materially
  // beyond the target item. Rapid hover cancels and retargets from the
  // pill's current computed position. Reduced motion places it instantly.
  useEffect(() => {
    const slider = navSliderRef.current;
    const menu = navRef.current;
    const link = navLinkRefs.current[shownNav];
    if (!slider || !menu || !link) return undefined;
    // Menu bounds: pill stays within the menu padding box at all times.
    const inset = 4;
    const menuWidth = menu.clientWidth;
    const clampFrame = (left, width) => {
      const clampedWidth = Math.max(0, Math.min(width, menuWidth - inset * 2));
      const clampedLeft = Math.max(inset, Math.min(left, menuWidth - inset - clampedWidth));
      return { left: clampedLeft, width: clampedWidth };
    };
    const target = clampFrame(link.offsetLeft, link.offsetWidth);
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
    // Retarget from where the pill actually is now, clamped to the menu.
    const computed = window.getComputedStyle(slider);
    const from = clampFrame(
      parseFloat(computed.left) || target.left,
      parseFloat(computed.width) || target.width,
    );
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
    // Small stretch only: at most 18px wider, centred on the travel path,
    // never spanning origin-to-target and never outside the menu.
    const stretchExtra = Math.min(18, distance * 0.18);
    const midLeft = from.left + (target.left - from.left) * 0.55;
    const stretch = clampFrame(
      midLeft - stretchExtra / 2,
      (from.width + target.width) / 2 + stretchExtra,
    );
    const wobbleA = clampFrame(target.left - direction * 1.5, target.width + 1.5);
    const wobbleB = clampFrame(target.left + direction * 1, target.width - 1);
    const frame = (pos, transform, offset, easing) => ({
      left: `${pos.left}px`, width: `${pos.width}px`, transform, offset, easing,
    });
    const animation = slider.animate(
      [
        frame(from, "scale(1, 1) skewX(0deg)", 0, "linear"),
        frame(stretch, `scale(1, 0.96) skewX(${-direction * 1}deg)`, stretchOffset, "linear"),
        frame(target, `scale(0.99, 1.03) skewX(${direction * 0.7}deg)`, arrivalOffset, "ease-out"),
        frame(wobbleA, "scale(1.01, 0.98) skewX(0deg)", arrivalOffset + (1 - arrivalOffset) * 0.4, "ease-in-out"),
        frame(wobbleB, "scale(0.995, 1.015) skewX(0deg)", arrivalOffset + (1 - arrivalOffset) * 0.7, "ease-in-out"),
        frame(target, "scale(1, 1) skewX(0deg)", 1, "ease-out"),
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

  // Scroll-spy: scrolling to a section highlights its menu item. The
  // active item is the last section whose top has passed under the
  // header; at page bottom the last item wins. A click locks the spy
  // briefly so intermediate sections do not steal the highlight while
  // the page scrolls to the clicked section.
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      if (Date.now() < navClickLockRef.current) return;
      const marker = window.scrollY + 120;
      let current = NAV_LINKS[0][0];
      for (const [href] of NAV_LINKS) {
        const section = document.getElementById(href.slice(1));
        if (section && section.offsetTop <= marker) current = href;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
        current = NAV_LINKS[NAV_LINKS.length - 1][0];
      }
      setActiveNav((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  const [openFaq, setOpenFaq] = useState(0);
  const [pricingPeriod, setPricingPeriod] = useState("monthly");
  const [contactForm, setContactForm] = useState({
    name: "",
    mobile: "",
    businessName: "",
    city: "",
    type: "demo",
    message: "",
    website: "",
  });
  const [contactState, setContactState] = useState({ status: "idle", text: "" });

  const submitContactForm = async (event) => {
    event.preventDefault();
    const name = contactForm.name.trim();
    const mobileDigits = contactForm.mobile.replace(/[^\d+]/g, "");
    const message = contactForm.message.trim();
    if (name.length < 2) {
      setContactState({ status: "error", text: "Please enter your name." });
      return;
    }
    if (!/^(03\d{9}|\+923\d{9}|923\d{9})$/.test(mobileDigits)) {
      setContactState({ status: "error", text: "Please enter a valid mobile / WhatsApp number (03XX-XXXXXXX)." });
      return;
    }
    if (message.length < 5) {
      setContactState({ status: "error", text: "Please write your message." });
      return;
    }
    setContactState({ status: "sending", text: "" });
    try {
      const result = await api.submitContactMessage({
        name,
        mobile: contactForm.mobile.trim(),
        businessName: contactForm.businessName.trim(),
        city: contactForm.city.trim(),
        type: contactForm.type,
        message,
        website: contactForm.website,
      });
      setContactForm({ name: "", mobile: "", businessName: "", city: "", type: "demo", message: "", website: "" });
      setContactState({
        status: "success",
        text: result?.message || "Thank you. Your message has been received. We will contact you soon.",
      });
    } catch (error) {
      setContactState({
        status: "error",
        text: error?.message || "Message could not be sent. Please try again.",
      });
    }
  };
  const [openModuleGroup, setOpenModuleGroup] = useState(null);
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

  // Starting a business: steps highlight one by one with a filling
  // progress line, then auto-loop while the section is on screen.
  // Phase 0..3 is the current step (earlier steps stay done), phase 4
  // holds all steps highlighted before the loop restarts. The loop
  // pauses off-screen and when the tab is hidden; it must NOT pause
  // on hover/focus, because scrolling the section under a stationary
  // cursor fires mouseenter and froze the loop while the owner
  // watched it (24 Dec 2026). Reduced motion shows all highlighted
  // with no loop at all.
  const startSectionRef = useRef(null);
  const [startInView, setStartInView] = useState(false);
  const [startReducedMotion, setStartReducedMotion] = useState(false);
  const [startTabHidden, setStartTabHidden] = useState(false);
  const [startPhase, setStartPhase] = useState(0);
  useEffect(() => {
    const el = startSectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setStartInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setStartInView(entry.isIntersecting),
      { threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setStartReducedMotion(query.matches);
    const onChange = (event) => setStartReducedMotion(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    const onVisibility = () => setStartTabHidden(document.hidden);
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    if (!startInView || startReducedMotion || startTabHidden) return undefined;
    const timer = setInterval(() => {
      setStartPhase((phase) => (phase + 1) % (START_STEPS.length + 1));
    }, 1400);
    return () => clearInterval(timer);
  }, [startInView, startReducedMotion, startTabHidden]);
  const startAllDone = startReducedMotion || startPhase >= START_STEPS.length;
  const startCurrent = startAllDone ? -1 : startPhase;
  const startProgress = startAllDone
    ? 100
    : (startPhase / (START_STEPS.length - 1)) * 100;

  // See it working: video bullets pop up top-to-bottom, ticked while
  // popped, then settle normal as the next point pops. Auto-loop only
  // while visible; pause off-screen / hidden tab only, never on hover
  // (same freeze lesson as starting steps). Reduced motion: all ticked.
  const videoSectionRef = useRef(null);
  const [videoInView, setVideoInView] = useState(false);
  const [videoPhase, setVideoPhase] = useState(0);
  useEffect(() => {
    const el = videoSectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVideoInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setVideoInView(entry.isIntersecting),
      { threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!videoInView || startReducedMotion || startTabHidden) return undefined;
    const timer = setInterval(() => {
      setVideoPhase((phase) => (phase + 1) % (VIDEO_POINTS.length + 1));
    }, 1400);
    return () => clearInterval(timer);
  }, [videoInView, startReducedMotion, startTabHidden]);
  const videoAllDone = startReducedMotion || videoPhase >= VIDEO_POINTS.length;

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
            <img src="/logo.webp" alt="" className="landing-brand-logo" />
            <span className="landing-brand-text">
              <span className="landing-brand-title">DigitalMarkaz360</span>
              <span className="landing-brand-tagline">پورا کاروبار، ایک مرکز</span>
            </span>
          </a>

          <nav
            className="landing-nav-links landing-nav-slider-menu"
            aria-label="Landing"
            ref={navRef}
            onMouseMove={(event) => {
              const menu = navRef.current;
              if (!menu) return;
              const x = event.clientX - menu.getBoundingClientRect().left;
              let nearest = null;
              let nearestDistance = Infinity;
              for (const [href] of NAV_LINKS) {
                const el = navLinkRefs.current[href];
                if (!el) continue;
                const centre = el.offsetLeft + el.offsetWidth / 2;
                const dist = Math.abs(centre - x);
                if (dist < nearestDistance) { nearestDistance = dist; nearest = href; }
              }
              if (nearest) setHighlightedNav(nearest);
            }}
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
                className={[litNav === href ? "is-highlighted" : "", activeNav === href ? "is-active" : ""].filter(Boolean).join(" ")}
                aria-current={activeNav === href ? "true" : undefined}
                onMouseEnter={() => setHighlightedNav(href)}
                onFocus={() => setHighlightedNav(href)}
                onClick={() => { navClickLockRef.current = Date.now() + 1200; setActiveNav(href); setHighlightedNav(href); }}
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
                onClick={() => { navClickLockRef.current = Date.now() + 1200; setActiveNav(href); setMobileMenuOpen(false); }}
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
                  <img src="/logo.webp" alt="" loading="lazy" decoding="async" />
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

        <section className="landing-section video-showcase-section" id="video-tour" ref={videoSectionRef}>
          <div className="section-container compact-video-layout">
            <div className="section-header">
              <h2 className="section-title">See it working</h2>
              <p className="section-subtitle">
                Counter billing, stock and reports, ledgers and repairs, branches and partner accounts in one short video.
              </p>
            </div>
            <div className="video-points-layout">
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
              <ul className="video-points">
                {VIDEO_POINTS.map((point, index) => {
                  const state = videoAllDone || index < videoPhase
                    ? "is-done"
                    : index === videoPhase
                      ? "is-current"
                      : "is-next";
                  return (
                    <li key={point} className={`video-point ${state}`}>
                      <span className="video-point-tick" aria-hidden="true">
                        <Check size={15} />
                      </span>
                      <span>{point}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>

        <section className="landing-section modules-section" id="modules">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Modules</h2>
            </div>
            <div className="module-boxes">
              {MODULE_GROUPS.map((group) => {
                const isOpen = openModuleGroup === group.key;
                const subsId = `module-subs-${group.key}`;
                return (
                  <article
                    key={group.key}
                    className={isOpen ? "module-box is-open" : "module-box"}
                    onMouseEnter={() => setOpenModuleGroup(group.key)}
                    onMouseLeave={() => setOpenModuleGroup((prev) => (prev === group.key ? null : prev))}
                    onFocus={() => setOpenModuleGroup(group.key)}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) {
                        setOpenModuleGroup((prev) => (prev === group.key ? null : prev));
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setOpenModuleGroup(null);
                    }}
                  >
                    <img
                      className="module-box-bg"
                      src={group.image}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      decoding="async"
                    />
                    <span className="module-box-overlay" aria-hidden="true" />
                    <button
                      type="button"
                      className="module-box-title"
                      aria-expanded={isOpen}
                      aria-controls={subsId}
                      aria-label={`${group.name}, ${group.modules.length} modules`}
                      onClick={() => {
                        const coarse = typeof window !== "undefined"
                          && typeof window.matchMedia === "function"
                          && window.matchMedia("(hover: none)").matches;
                        setOpenModuleGroup((prev) => (coarse && prev === group.key ? null : group.key));
                      }}
                    >
                      {group.name}
                    </button>
                    <div
                      className="module-subs"
                      id={subsId}
                      role="region"
                      aria-label={`${group.name} sub-modules`}
                      aria-hidden={!isOpen}
                    >
                      <div className="module-subs-inner">
                        <ul>
                          {group.modules.map((mod, index) => {
                            const Icon = mod.Icon;
                            return (
                              <li
                                key={mod.title}
                                data-category={mod.category}
                                className="module-sub"
                                style={{ "--sub-index": index }}
                              >
                                <strong><span className="module-icon"><Icon size={16} /></span>{mod.title}</strong>
                                <ul className="module-sub-features">
                                  {mod.features.map((feature) => (
                                    <li key={feature}><Check size={13} /> {feature}</li>
                                  ))}
                                </ul>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section
          className="landing-section onboarding-section"
          id="start"
          ref={startSectionRef}
        >
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Starting a business</h2>
              <p className="section-subtitle">Opening figures first, then daily counter work.</p>
            </div>
            <div
              className="onboarding-wrap"
              style={{ "--start-progress": `${startProgress}%` }}
            >
              <span className="onboarding-track" aria-hidden="true">
                <span className="onboarding-fill" />
              </span>
              <ol
                className="onboarding-steps"
                aria-label="Starting a business, step by step"
              >
              {START_STEPS.map(([title, text], index) => {
                const state = startAllDone || index < startPhase
                  ? "is-done"
                  : index === startCurrent
                    ? "is-current"
                    : "is-upcoming";
                return (
                  <li
                    key={title}
                    className={`onboarding-step ${state}`}
                    aria-current={index === startCurrent ? "step" : undefined}
                  >
                    <span className="onboarding-step-num" aria-hidden="true">{index + 1}</span>
                    <strong>{title}</strong>
                    <span>{text}</span>
                  </li>
                );
              })}
              </ol>
            </div>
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
            <div className="comparison-cards">
              <article className="comparison-card comparison-side">
                <h3>Paper register</h3>
                <ul>
                  {COMPARISON_ROWS.map(([capability, , , paper]) => (
                    <li key={capability}><X size={15} aria-hidden="true" /><span>{capability} — {paper.toLowerCase()}</span></li>
                  ))}
                </ul>
              </article>
              <article className="comparison-card comparison-ours">
                <span className="comparison-badge">DigitalMarkaz360</span>
                <h3>Poora Karobar, Ek Markaz</h3>
                <ul>
                  {COMPARISON_ROWS.map(([capability]) => (
                    <li key={capability}><Check size={16} aria-hidden="true" /><span>{capability}</span></li>
                  ))}
                </ul>
              </article>
              <article className="comparison-card comparison-side">
                <h3>Generic POS</h3>
                <ul>
                  {COMPARISON_ROWS.map(([capability, , generic]) => (
                    <li key={capability}><X size={15} aria-hidden="true" /><span>{capability} — {generic.toLowerCase()}</span></li>
                  ))}
                </ul>
              </article>
            </div>
          </div>
        </section>

        <section className="landing-section pricing-section" id="pricing">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Pricing plans</h2>
              <p className="section-subtitle">
                Each plan includes 1 branch. Yearly billing gives 1 month free.
              </p>
            </div>
            <div className="pricing-period-toggle" role="group" aria-label="Billing period">
              <button
                type="button"
                className={pricingPeriod === "monthly" ? "is-active" : ""}
                aria-pressed={pricingPeriod === "monthly"}
                onClick={() => setPricingPeriod("monthly")}
              >
                Monthly
              </button>
              <button
                type="button"
                className={pricingPeriod === "yearly" ? "is-active" : ""}
                aria-pressed={pricingPeriod === "yearly"}
                onClick={() => setPricingPeriod("yearly")}
              >
                Yearly
                <span className="pricing-free-tag">1 month free</span>
              </button>
            </div>
            <div className="pricing-plans-grid">
              {PRICING_PLANS.map((plan) => (
                <article
                  key={plan.name}
                  className={plan.popular ? "pricing-plan-card is-popular" : "pricing-plan-card"}
                >
                  {plan.popular && <span className="pricing-popular-badge">Popular</span>}
                  <h3>{plan.name}</h3>
                  <p className="pricing-plan-price">
                    <span className="pricing-plan-amount">
                      Rs. {(pricingPeriod === "yearly" ? plan.yearly : plan.monthly).toLocaleString()}
                    </span>
                    <span className="pricing-plan-period">
                      / {pricingPeriod === "yearly" ? "year" : "month"}
                    </span>
                  </p>
                  <p className="pricing-plan-note">
                    {pricingPeriod === "yearly"
                      ? "1 month free included"
                      : `or Rs. ${plan.yearly.toLocaleString()} / year, 1 month free`}
                  </p>
                  <ul>
                    {plan.features.map((feature) => (
                      <li key={feature}><Check size={16} aria-hidden="true" /><span>{feature}</span></li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
            <p className="pricing-multi-branch">
              Need more than one branch? For multi-branch in any plan, contact us.
            </p>
          </div>
        </section>

        <section className="landing-section contact-section" id="contact">
          <div className="section-container">
            <div className="section-header">
              <h2 className="section-title">Contact us</h2>
              <p className="section-subtitle">
                Demo, information or complaint — send us a message.
              </p>
            </div>
            <form className="contact-form" onSubmit={submitContactForm} noValidate>
              <div className="contact-form-row">
                <label>
                  Name
                  <input
                    type="text"
                    name="name"
                    autoComplete="name"
                    placeholder="Your name"
                    maxLength={120}
                    value={contactForm.name}
                    onChange={(event) => setContactForm({ ...contactForm, name: event.target.value })}
                  />
                </label>
                <label>
                  Mobile / WhatsApp
                  <input
                    type="tel"
                    name="mobile"
                    autoComplete="tel"
                    placeholder="03XX-XXXXXXX"
                    maxLength={30}
                    value={contactForm.mobile}
                    onChange={(event) => setContactForm({ ...contactForm, mobile: event.target.value })}
                  />
                </label>
              </div>
              <div className="contact-form-row">
                <label>
                  Business name
                  <input
                    type="text"
                    name="businessName"
                    autoComplete="organization"
                    placeholder="Shop / company"
                    maxLength={160}
                    value={contactForm.businessName}
                    onChange={(event) => setContactForm({ ...contactForm, businessName: event.target.value })}
                  />
                </label>
                <label>
                  City
                  <input
                    type="text"
                    name="city"
                    autoComplete="address-level2"
                    placeholder="City"
                    maxLength={80}
                    value={contactForm.city}
                    onChange={(event) => setContactForm({ ...contactForm, city: event.target.value })}
                  />
                </label>
              </div>
              <label>
                I want
                <select
                  name="type"
                  value={contactForm.type}
                  onChange={(event) => setContactForm({ ...contactForm, type: event.target.value })}
                >
                  {CONTACT_TYPES.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
              <label>
                Message
                <textarea
                  name="message"
                  rows={4}
                  maxLength={2000}
                  placeholder="Write your message"
                  value={contactForm.message}
                  onChange={(event) => setContactForm({ ...contactForm, message: event.target.value })}
                />
              </label>
              <div className="contact-honeypot" aria-hidden="true">
                <label>
                  Website
                  <input
                    type="text"
                    name="website"
                    tabIndex={-1}
                    autoComplete="off"
                    value={contactForm.website}
                    onChange={(event) => setContactForm({ ...contactForm, website: event.target.value })}
                  />
                </label>
              </div>
              {contactState.status === "success" && (
                <p className="contact-form-note is-success" role="status">
                  <Check size={16} aria-hidden="true" /> {contactState.text}
                </p>
              )}
              {contactState.status === "error" && (
                <p className="contact-form-note is-error" role="alert">{contactState.text}</p>
              )}
              <button
                type="submit"
                className="contact-submit-btn"
                disabled={contactState.status === "sending"}
              >
                {contactState.status === "sending" ? "Sending…" : "Send message"}
              </button>
            </form>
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

      </main>

      <footer className="landing-footer">
        <div className="footer-container compact-footer">
          <div className="footer-brand">
            <img src="/logo.webp" alt="" className="footer-logo" loading="lazy" decoding="async" />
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
