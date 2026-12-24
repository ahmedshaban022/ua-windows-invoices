import type { ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Archive,
  FilePlus2,
  FileText,
  Package,
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";

import { BackupNotice } from "./BackupNotice";
import { useSettings } from "../state/settings";
import { displayCompanyName } from "../lib/format";
import { useShortcuts } from "../lib/shortcuts";

const NAV_ITEMS = [
  { to: "/", label: "فاتورة جديدة", icon: FilePlus2, end: true },
  { to: "/history", label: "سجل الفواتير", icon: FileText, end: false },
  { to: "/products", label: "الأصناف", icon: Package, end: false },
  { to: "/trash", label: "المحذوفات", icon: Trash2, end: false },
  { to: "/settings", label: "الإعدادات", icon: SettingsIcon, end: false },
];

const TITLES: Record<string, string> = {
  "/": "فاتورة جديدة",
  "/history": "سجل الفواتير",
  "/products": "الأصناف",
  "/trash": "المحذوفات",
  "/settings": "الإعدادات",
};

export function AppShell({ children }: { children: ReactNode }) {
  const settings = useSettings((state) => state.settings);
  const location = useLocation();
  const navigate = useNavigate();

  // Listening here also keeps the webview from printing or saving the page of
  // the application on a screen that has no use for the shortcut.
  useShortcuts({ new: () => navigate("/") });

  const title = location.pathname.startsWith("/preview")
    ? "عرض الفاتورة"
    : location.pathname.startsWith("/edit")
      ? "تعديل الفاتورة"
      : (TITLES[location.pathname] ?? "فاتورة");

  const logo = settings?.logoSvg ?? "";
  const companyName = displayCompanyName(settings);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar__brand">
          {/* The company name sits above the logo, on its own line. */}
          {companyName ? (
            <div className="sidebar__brand-text">
              <div className="sidebar__brand-name">{companyName}</div>
              <div className="sidebar__brand-sub">برنامج الفواتير</div>
            </div>
          ) : null}
          {logo ? (
            <div
              className="sidebar__brand-logo"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: logo }}
            />
          ) : (
            <Archive size={26} />
          )}
        </div>

        <nav className="sidebar__section" aria-label="التنقل الرئيسي">
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className="nav-item">
              <item.icon size={18} aria-hidden="true" />
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar__footer">
          <div className="row" style={{ gap: 6 }}>
            <Archive size={14} aria-hidden="true" />
            <span>البيانات محفوظة على هذا الجهاز فقط</span>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="topbar__title">{title}</div>
          <div className="topbar__spacer" />
          <div className="topbar__meta">
            {settings?.currencyCode ?? "EGP"}
            {companyName ? ` — ${companyName}` : ""}
          </div>
        </header>
        <main className="page">
          <div className="page__inner">
            <BackupNotice />
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
