import React, { useEffect, useState } from "react";
import {
  Bell,
  BellOff,
  Building2,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Globe,
  LogOut,
  Menu,
  Package,
  Pencil,
  ShieldCheck,
  TriangleAlert
} from "lucide-react";
import { LanguageSwitcher } from "../LanguageSwitcher.jsx";
import { DayNightSwitch } from "../DayNightSwitch.jsx";
import { useLanguage } from "../../context/LanguageContext.jsx";
import { SaleCounterShortcuts } from "../SaleCounterShortcuts.jsx";
import PurchaseHeaderShortcuts from "../PurchaseHeaderShortcuts.jsx";
import { formatRoleName } from "../../utils/roles.js";

// The one layout shell for every portal (SaaS Top Admin, Company Admin,
// Manager and Employee/cashier). Menu items and permissions arrive via
// `tabs`; the header carries Day/Night, notifications, profile and logout.
// The sidebar carries navigation only: no logout and no theme control there.

function NavIcon({ icon: Icon, size = 16 }) {
  if (!Icon || typeof Icon !== "function" && typeof Icon !== "object") return null;
  return (
    <span className="nav-icon" aria-hidden="true">
      <Icon size={size} strokeWidth={1.5} />
    </span>
  );
}

function notificationIcon(notif) {
  const type = notif.notification_type || notif.type;
  if (type === "package_changed" || notif.reference_type === "subscription") return Package;
  if (type === "low_stock") return TriangleAlert;
  if (type === "due_date") return CalendarClock;
  return Bell;
}

export function ClassicLayout({
  session = {},
  companyName,
  companyCode,
  companyLogo,
  isTopAdmin,
  isCompanyAdmin,
  isBranchPortal,
  canSwitchBranch,
  currentBranchId,
  currentBranchName,
  branches = [],
  handleSwitchBranch,
  activeTab = "dashboard",
  setActiveTab = () => {},
  activePurchaseSub = "new",
  setError = () => {},
  tabs = [],
  pageBreadcrumb = { isNested: false, current: "" },
  theme,
  hasLanguageAccess = true,
  handleToggleTheme,
  handleCycleTheme,
  notifications = [],
  unreadNotifCount = 0,
  notifDropdownOpen,
  setNotifDropdownOpen = () => {},
  notifBellRef,
  handleMarkAllRead,
  handleMarkNotifRead,
  userDropdownOpen,
  setUserDropdownOpen = () => {},
  userMenuRef,
  handleOpenEditProfile,
  setShowMfaModal = () => {},
  setShowLogoutConfirm = () => {},
  availedPackages = [],
  children
}) {
  const { isRtl, t } = useLanguage();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [reportMenuOpen, setReportMenuOpen] = useState(false);
  const [manuallyClosedGroups, setManuallyClosedGroups] = useState({});
  const [nestedOpenGroups, setNestedOpenGroups] = useState({});
  const isSalesPage = activeTab === "sales" || activeTab.startsWith("sales_");
  const isPurchaseCounter = activeTab === "purchases_new" || (activeTab === "purchases" && activePurchaseSub !== "history");
  const isSaleCounter = activeTab === "sales_new" || activeTab === "sales_checkout" || activeTab === "sales";
  const isCounter = isPurchaseCounter || isSaleCounter;
  const onToggleTheme = handleToggleTheme || handleCycleTheme;
  const ExpandIcon = isRtl ? ChevronLeft : ChevronRight;
  const CollapseIcon = isRtl ? ChevronRight : ChevronLeft;

  // Esc closes an open header/sidebar menu before the shared handler
  // clears a field or closes a popup.
  useEffect(() => {
    if (!notifDropdownOpen && !userDropdownOpen && !mobileMenuOpen && !reportMenuOpen) return;
    function handleKeyDown(e) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (notifDropdownOpen) setNotifDropdownOpen(false);
      else if (userDropdownOpen) setUserDropdownOpen(false);
      else if (reportMenuOpen) setReportMenuOpen(false);
      else if (mobileMenuOpen) setMobileMenuOpen(false);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [notifDropdownOpen, userDropdownOpen, mobileMenuOpen, reportMenuOpen, setNotifDropdownOpen, setUserDropdownOpen]);


  // Nested nav groups (Reports -> Ledgers -> Party Ledgers): a sub-item
  // may itself carry subItems. The head toggles open/closed without
  // navigating; it starts open when a descendant page is active.
  function isDescendantActive(item) {
    return item.key === activeTab || Boolean(item.subItems?.some((child) => isDescendantActive(child)));
  }

  function firstLeafKey(items = []) {
    for (const item of items) {
      if (!item.subItems?.length) return item.key;
      const leaf = firstLeafKey(item.subItems);
      if (leaf) return leaf;
    }
    return null;
  }

  function renderSubItems(items, tab, defaultSubKey) {
    return items.map((sub) => {
      if (sub.subItems && sub.subItems.length > 0) {
        const isSubGroupActive = isDescendantActive(sub);
        const isSubGroupOpen = nestedOpenGroups[sub.key] ?? isSubGroupActive;
        return (
          <div key={sub.key} className="nav-sub-group">
            <button
              type="button"
              className={`nav-item sub-nav-item nav-sub-group-head ${isSubGroupActive ? "active" : ""}`}
              aria-expanded={Boolean(isSubGroupOpen)}
              onClick={() =>
                setNestedOpenGroups((prev) => ({ ...prev, [sub.key]: !isSubGroupOpen }))
              }
              title={sub.label}
            >
              <NavIcon icon={sub.icon} />
              <span className="nav-label sub-nav-label">
                <span>{sub.label}</span>
                <ChevronRight
                  className="nav-arrow"
                  size={16}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  style={{ transform: isSubGroupOpen ? "rotate(90deg)" : (isRtl ? "rotate(180deg)" : "rotate(0deg)") }}
                />
              </span>
            </button>
            {isSubGroupOpen && (
              <div className="sub-nav-list nested-sub-nav-list">
                {renderSubItems(sub.subItems, tab, defaultSubKey)}
              </div>
            )}
          </div>
        );
      }
      const isSubActive =
        activeTab === sub.key ||
        (activeTab === tab.key && sub.key === defaultSubKey) ||
        (sub.key === "purchases_new" && isPurchaseCounter) ||
        (sub.key === "purchases_history" && activeTab === "purchases" && activePurchaseSub === "history");
      return (
        <button
          key={sub.key}
          type="button"
          className={`nav-item sub-nav-item ${isSubActive ? "active" : ""}`}
          onClick={() => {
            setError("");
            setActiveTab(sub.key);
            setMobileMenuOpen(false);
          }}
          title={sub.label}
        >
          <NavIcon icon={sub.icon} />
          <span className="nav-label sub-nav-label">{sub.label}</span>
        </button>
      );
    });
  }

  function toggleSidebar() {
    setIsCollapsed(!isCollapsed);
  }

  return (
    <div className={`app-shell layout-classic ${isCollapsed ? "sidebar-collapsed" : ""} ${isCounter ? "pos-counter-active" : ""} ${isPurchaseCounter ? "purchase-counter-active" : ""}`}>
      {/* Mobile topbar */}
      <div className="mobile-topbar">
        <button
          className="menu-toggle-btn"
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          aria-label="Toggle navigation"
        >
          <Menu size={18} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <div className="mobile-brand">
          <img src="/logo.webp" alt="DigitalMarkaz360" className="mobile-logo-img" />
          <span>{session.business_name || session.businessName || (isTopAdmin ? "SaaS Top Admin" : "DigitalMarkaz360")}</span>
        </div>
        {hasLanguageAccess && <LanguageSwitcher compact />}
        {onToggleTheme && <DayNightSwitch theme={theme} onToggle={onToggleTheme} />}
      </div>

      {mobileMenuOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileMenuOpen(false)} />
      )}

      <aside className={`sidebar ${isCollapsed ? "collapsed" : ""} ${mobileMenuOpen ? "mobile-open" : ""}`}>
        <div className="sidebar-header">
          <div className="brand-lockup">
            <img src="/logo.webp" alt="DigitalMarkaz360" className="sidebar-logo-img" title="DigitalMarkaz360" />
            <div className="brand-text">
              <h1>DigitalMarkaz360</h1>
              <p className="sidebar-tagline">Poora Karobar, Ek Markaz</p>
            </div>
          </div>
          <button
            className="collapse-toggle-btn"
            type="button"
            onClick={toggleSidebar}
            title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {isCollapsed
              ? <ExpandIcon size={16} strokeWidth={1.5} aria-hidden="true" />
              : <CollapseIcon size={16} strokeWidth={1.5} aria-hidden="true" />}
          </button>
        </div>

        <div className="sidebar-scrollable-body">
          <nav className="nav-list">
            {tabs.map((tab) => {
              const isTabActive =
                tab.key === activeTab ||
                activeTab.startsWith(`${tab.key}_`) ||
                isDescendantActive(tab);

              if (tab.subItems && tab.subItems.length > 0) {
                const defaultSubKey = firstLeafKey(tab.subItems);
                const isManualClosed = Boolean(manuallyClosedGroups[tab.key]);
                const isGroupOpen = Boolean(isTabActive && !isManualClosed);
                const activateGroup = () => {
                  setError("");
                  if (isCollapsed) setIsCollapsed(false);
                  if (!isTabActive) {
                    setManuallyClosedGroups({});
                    setActiveTab(defaultSubKey);
                    setMobileMenuOpen(false);
                  } else {
                    setManuallyClosedGroups((prev) => ({ ...prev, [tab.key]: !isManualClosed }));
                  }
                };

                return (
                  <div key={tab.key} className="nav-group">
                    <button
                      className={`nav-item ${isTabActive ? "active" : ""}`}
                      type="button"
                      aria-expanded={Boolean(isGroupOpen)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
                          e.preventDefault();
                          activateGroup();
                        }
                      }}
                      onClick={activateGroup}
                      title={tab.label}
                    >
                      <NavIcon icon={tab.icon} />
                      <span className="nav-label">
                        <span>{tab.label}</span>
                        {!isCollapsed && (
                          <ChevronRight
                            className="nav-arrow"
                            size={16}
                            strokeWidth={1.5}
                            aria-hidden="true"
                            style={{ transform: isGroupOpen ? "rotate(90deg)" : (isRtl ? "rotate(180deg)" : "rotate(0deg)") }}
                          />
                        )}
                      </span>
                    </button>

                    {isGroupOpen && !isCollapsed && (
                      <div className="sub-nav-list">
                        {renderSubItems(tab.subItems, tab, defaultSubKey)}
                      </div>
                    )}
                  </div>
                );
              }

              return (
                <button
                  key={tab.key}
                  className={tab.key === activeTab ? "nav-item active" : "nav-item"}
                  onClick={() => {
                    setError("");
                    setManuallyClosedGroups({});
                    setActiveTab(tab.key);
                    setMobileMenuOpen(false);
                  }}
                  title={tab.label}
                  type="button"
                >
                  <NavIcon icon={tab.icon} />
                  <span className="nav-label">{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {!isSalesPage && (hasLanguageAccess || availedPackages.length > 0) && (
          <div className="sidebar-footer">
            <div className="sidebar-footer-expanded">
              {!isSalesPage && (
                <>
                  <div className="theme-section">
                    {hasLanguageAccess && (
                      <>
                        <label className="sidebar-section-label">
                          Language / زبان
                        </label>
                        <LanguageSwitcher hasAccess={hasLanguageAccess} />
                      </>
                    )}
                  </div>

                  {availedPackages.length > 0 && (
                    <div className="sidebar-packages-card">
                      <div className="sidebar-packages-header">
                        <Package size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span className="sidebar-packages-label">Availing packages</span>
                      </div>
                      <div className="sidebar-packages-list">
                        {availedPackages.map((pkg, idx) => (
                          <div key={idx} className="sidebar-package-item">
                            <div className="sidebar-package-main">
                              <span className="sidebar-package-name" title={pkg.name}>
                                {pkg.name}
                              </span>
                              {!isBranchPortal && pkg.branchCount > 1 && (
                                <span className="sidebar-package-branches">({pkg.branchCount} br)</span>
                              )}
                            </div>
                            {pkg.statusLabel && pkg.statusLabel !== "Active" && (
                              <span className={`status-pill ${pkg.statusClass}`}>
                                {pkg.statusLabel}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="sidebar-footer-collapsed">
              {!isSalesPage && (
                <>
                  {hasLanguageAccess && <LanguageSwitcher compact />}
                  {availedPackages.length > 0 && (
                    <div
                      className="sidebar-package-collapsed-badge"
                      title={`Availing packages: ${availedPackages.map((p) => p.name).join(", ")}`}
                    >
                      <Package size={16} strokeWidth={1.5} aria-hidden="true" />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
          )}
        </div>
      </aside>

      <div className="main-viewport">
        <header className="top-navbar">
          <div className="top-navbar-left">
            <div className="top-identity-block">
              {companyLogo ? (
                <img src={companyLogo} alt={companyName} className="top-company-logo-img" />
              ) : (
                <div className="top-company-icon-box" aria-hidden="true">
                  {isTopAdmin
                    ? <Globe size={18} strokeWidth={1.5} />
                    : <Building2 size={18} strokeWidth={1.5} />}
                </div>
              )}

              <div className="top-identity-text">
                <div className="top-company-row">
                  <span className="top-company-name-text" title={companyName}>
                    {companyName}
                  </span>
                  {companyCode && (
                    <span className="top-company-code-badge" title={`Company code: ${companyCode}`}>
                      {companyCode}
                    </span>
                  )}
                </div>

              </div>
            </div>
          </div>

          <div className="top-navbar-right">
            {hasLanguageAccess && <LanguageSwitcher />}
            {onToggleTheme && <DayNightSwitch theme={theme} onToggle={onToggleTheme} />}

            {!isTopAdmin && (
              <div className="notification-bell-container" ref={notifBellRef}>
                <button
                  className="notification-bell-btn"
                  type="button"
                  onClick={() => setNotifDropdownOpen(!notifDropdownOpen)}
                  title={unreadNotifCount > 0 ? `${unreadNotifCount} unread notifications` : "Notifications"}
                  aria-label={unreadNotifCount > 0 ? `Notifications, ${unreadNotifCount} unread` : "Notifications"}
                >
                  <Bell size={18} strokeWidth={1.5} aria-hidden="true" />
                  {unreadNotifCount > 0 && (
                    <span className="notification-badge tabular-nums">{unreadNotifCount > 99 ? "99+" : unreadNotifCount}</span>
                  )}
                </button>

                {notifDropdownOpen && (
                  <div className="notification-dropdown">
                    <div className="notification-dropdown-header">
                      <span>Notifications</span>
                      {unreadNotifCount > 0 && (
                        <button className="mark-all-read" type="button" onClick={handleMarkAllRead}>
                          Mark all read
                        </button>
                      )}
                    </div>
                    {notifications.length === 0 ? (
                      <div className="notification-empty">
                        <BellOff size={18} strokeWidth={1.5} aria-hidden="true" />
                        <span>No notifications yet</span>
                      </div>
                    ) : (
                      notifications.slice(0, 20).map((notif) => {
                        const NotifIcon = notificationIcon(notif);
                        return (
                          <div
                            key={notif.id}
                            className={`notification-item ${!notif.is_read && !notif.isRead ? "unread" : ""}`}
                            onClick={() => handleMarkNotifRead(notif)}
                          >
                            <span className="notif-icon" aria-hidden="true">
                              <NotifIcon size={16} strokeWidth={1.5} />
                            </span>
                            <div className="notif-content">
                              <p className="notif-title">{notif.title}</p>
                              <p className="notif-message">{notif.message}</p>
                              {(notif.due_date || notif.created_at) && (
                                <span className="notif-time">
                                  {notif.due_date ? `Due: ${notif.due_date}` : notif.created_at}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            )}

            <button
              className="top-logout-btn"
              type="button"
              onClick={() => setShowLogoutConfirm(true)}
              title={`Logout (${session.full_name || session.fullName || ""})`}
            >
              <LogOut size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Logout</span>
            </button>

            <div className="top-user-menu-container" ref={userMenuRef}>
              <button
                type="button"
                className={`top-user-chip clickable ${userDropdownOpen ? "active" : ""}`}
                onClick={() => setUserDropdownOpen(!userDropdownOpen)}
                title="Account menu"
                aria-haspopup="menu"
                aria-expanded={Boolean(userDropdownOpen)}
              >
                <span className="top-user-avatar">
                  {(session.full_name || session.fullName || "U").charAt(0).toUpperCase()}
                </span>
                <span className="top-user-name">{session.full_name || session.fullName}</span>
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>

              {userDropdownOpen && (
                <div className="top-user-dropdown-menu">
                  <div className="top-user-dropdown-header">
                    <p className="top-user-dropdown-name">{session.full_name || session.fullName}</p>
                    <p className="top-user-dropdown-email">{session.email}</p>
                    <span className="top-user-dropdown-role">{formatRoleName(session.role_name || session.roleName || session.role)}</span>
                    {session.business_name && (
                      <p className="small muted top-user-dropdown-business">
                        {session.business_name}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    className="top-user-dropdown-item"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      setActiveTab("dashboard");
                    }}
                  >
                    <Bell size={16} strokeWidth={1.5} aria-hidden="true" /> View all notifications
                  </button>

                  <button
                    type="button"
                    className="top-user-dropdown-item"
                    onClick={handleOpenEditProfile}
                  >
                    <Pencil size={16} strokeWidth={1.5} aria-hidden="true" /> Edit profile
                  </button>

                  {!session?.totpSuspended && (
                  <button
                    type="button"
                    className="top-user-dropdown-item"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      setShowMfaModal(true);
                    }}
                    title="Configure multi-factor authentication"
                  >
                    <ShieldCheck size={16} strokeWidth={1.5} aria-hidden="true" />
                    <span className="top-user-dropdown-item-main">
                      <span>Two-factor auth</span>
                      <span className={`badge ${session.mfa_enabled || session.mfaEnabled ? "badge-success" : "badge-neutral"}`}>
                        {session.mfa_enabled || session.mfaEnabled ? "Active" : "Setup"}
                      </span>
                    </span>
                  </button>
                  )}

                  <button
                    type="button"
                    className="top-user-dropdown-item danger-item"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      setShowLogoutConfirm(true);
                    }}
                  >
                    <LogOut size={16} strokeWidth={1.5} aria-hidden="true" /> Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="page-breadcrumb-bar">
          <div className="page-breadcrumb-content">
            {pageBreadcrumb.isNested ? (
              <div className="breadcrumb-trail">
                <span className="breadcrumb-parent">
                  <NavIcon icon={pageBreadcrumb.parentIcon} />
                  <span>{pageBreadcrumb.parent}</span>
                </span>
                <span className="breadcrumb-separator" aria-hidden="true">
                  <ChevronRight size={16} strokeWidth={1.5} style={isRtl ? { transform: "rotate(180deg)" } : undefined} />
                </span>
                {pageBreadcrumb.middle && (
                  <>
                    <span className="breadcrumb-parent">
                      <NavIcon icon={pageBreadcrumb.middleIcon} />
                      <span>{pageBreadcrumb.middle}</span>
                    </span>
                    <span className="breadcrumb-separator" aria-hidden="true">
                      <ChevronRight size={16} strokeWidth={1.5} style={isRtl ? { transform: "rotate(180deg)" } : undefined} />
                    </span>
                  </>
                )}
                <span className="breadcrumb-current">
                  <NavIcon icon={pageBreadcrumb.currentIcon} />
                  <span>{pageBreadcrumb.current}</span>
                </span>
              </div>
            ) : (
              <div className="breadcrumb-trail">
                <span className="breadcrumb-current">
                  <NavIcon icon={pageBreadcrumb.currentIcon} />
                  <span>{pageBreadcrumb.current}</span>
                </span>
              </div>
            )}
            {pageBreadcrumb?.isSaleCounter && <SaleCounterShortcuts />}
            {((pageBreadcrumb && pageBreadcrumb.isPurchaseCounter) || isPurchaseCounter) && <PurchaseHeaderShortcuts isUrdu={isRtl} />}
          </div>
        </div>

        <main className="main-content">
          {children}
        </main>
      </div>
    </div>
  );
}

// One shell, named for what it is. ClassicLayout remains the file's export
// for existing imports; Executive/Modern re-export this same component.
export const AppShell = ClassicLayout;
export default ClassicLayout;
