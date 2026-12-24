import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Copy,
  Eye,
  FileSpreadsheet,
  FileText,
  Pencil,
  Printer,
  Search,
  Trash2,
} from "lucide-react";

import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Loading,
  Pagination,
  Select,
} from "../components/ui";
import * as api from "../lib/api";
import { normalizeSearch } from "../lib/arabic";
import { formatDate, formatMinor, formatTimestamp } from "../lib/format";
import type { Invoice, InvoiceStatus } from "../lib/types";
import { useSettings } from "../state/settings";
import { toast } from "../state/toast";

const PAGE_SIZE = 25;

/**
 * The item that brought the invoice up, when nothing else in the row shows why
 * it matches the search.
 */
function matchedItem(invoice: Invoice, query: string): string | null {
  const text = normalizeSearch(query);
  if (!text) return null;
  const visible = [invoice.customerName, invoice.invoiceNumber ?? ""];
  if (visible.some((value) => normalizeSearch(value).includes(text))) return null;
  return invoice.lines.find((line) => normalizeSearch(line.name).includes(text))?.name ?? null;
}

export function HistoryPage() {
  const navigate = useNavigate();
  const settings = useSettings((state) => state.settings);
  const exponent = settings?.currencyExponent ?? 2;
  const currencyCode = settings?.currencyCode ?? "EGP";

  // The filter lives in the address, so coming back from a draft lands on the
  // drafts again.
  const [searchParams, setSearchParams] = useSearchParams();
  const status: InvoiceStatus = searchParams.get("status") === "draft" ? "draft" : "issued";

  const [query, setQuery] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Invoice[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  // The invoices picked for the PDF export: id → number. The selection spans
  // the pages of one search and is dropped when the search changes.
  const [selected, setSelected] = useState<ReadonlyMap<number, string>>(new Map());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stopRequested = useRef(false);
  const working = exporting || progress !== null;

  /** Go back to the first page of a changed search. */
  const restart = () => {
    setPage(1);
    setSelected(new Map());
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.listInvoices({
        query,
        status,
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
        page,
        pageSize: PAGE_SIZE,
      });
      setItems(result.items);
      setTotal(result.total);
    } catch (caught) {
      setError(api.errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [query, status, dateFrom, dateTo, page]);

  useEffect(() => {
    const handle = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(handle);
  }, [load]);

  const duplicate = async (invoice: Invoice) => {
    setBusyId(invoice.id);
    try {
      const draft = await api.duplicateInvoice(invoice.id);
      toast("تم إنشاء مسودة من الفاتورة", "success");
      navigate(`/preview/${draft.id}`);
    } catch (caught) {
      toast(api.errorMessage(caught), "error");
    } finally {
      setBusyId(null);
    }
  };

  const printInvoice = async (invoice: Invoice) => {
    setBusyId(invoice.id);
    try {
      await api.printInvoice(invoice.id);
    } catch (caught) {
      toast(api.errorMessage(caught), "error");
    } finally {
      setBusyId(null);
    }
  };

  const toggle = (invoice: Invoice) => {
    setSelected((current) => {
      const next = new Map(current);
      if (!next.delete(invoice.id)) next.set(invoice.id, invoice.displayNumber);
      return next;
    });
  };

  const pageSelected = items.length > 0 && items.every((invoice) => selected.has(invoice.id));

  const togglePage = () => {
    setSelected((current) => {
      const next = new Map(current);
      for (const invoice of items) {
        if (pageSelected) next.delete(invoice.id);
        else next.set(invoice.id, invoice.displayNumber);
      }
      return next;
    });
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      const target = await save({
        defaultPath: status === "draft" ? "المسودات.xlsx" : "الفواتير.xlsx",
        filters: [{ name: "Excel", extensions: ["xlsx"] }],
      });
      if (!target) return;
      const count = await api.excelExportInvoices(target, {
        query,
        status,
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
      });
      toast(`تم تصدير الفواتير إلى Excel، العدد: ${count}`, "success");
      await api.openContainingFolder(target).catch(() => undefined);
    } catch (caught) {
      toast(api.errorMessage(caught), "error");
    } finally {
      setExporting(false);
    }
  };

  /** Export the picked invoices one after the other, one PDF for each. */
  const exportPdfs = async () => {
    const picked = [...selected];
    setProgress({ done: 0, total: picked.length });
    stopRequested.current = false;
    const files: string[] = [];
    const failed = new Map<number, string>();
    let firstError = "";
    try {
      const folder = await open({ directory: true, multiple: false, title: "اختر مجلد الحفظ" });
      if (typeof folder !== "string") return;
      for (const [id, number] of picked) {
        if (stopRequested.current) break;
        try {
          files.push(await api.exportInvoicePdfToFolder(id, folder));
        } catch (caught) {
          // One invoice that fails must not cost the user the other ones.
          failed.set(id, number);
          firstError ||= api.errorMessage(caught);
        }
        setProgress({ done: files.length + failed.size, total: picked.length });
      }
      if (files.length > 0) {
        toast(`تم إنشاء ملفات PDF، العدد: ${files.length}`, "success");
      }
      if (failed.size > 0) {
        toast(`تعذّر تصدير: ${[...failed.values()].join("، ")}. ${firstError}`, "error");
      }
      // What was not exported stays picked, ready for another try.
      const attempted = new Set(picked.slice(0, files.length + failed.size).map(([id]) => id));
      setSelected(new Map(picked.filter(([id]) => failed.has(id) || !attempted.has(id))));
      if (files[0]) await api.openContainingFolder(files[0]).catch(() => undefined);
    } catch (caught) {
      toast(api.errorMessage(caught), "error");
    } finally {
      setProgress(null);
    }
  };

  const remove = async (invoice: Invoice) => {
    if (!window.confirm(`هل تريد نقل الفاتورة ${invoice.displayNumber} إلى المحذوفات؟`)) return;
    setBusyId(invoice.id);
    try {
      await api.deleteInvoice(invoice.id);
      toast("تم نقل الفاتورة إلى المحذوفات", "success");
      setSelected((current) => new Map([...current].filter(([id]) => id !== invoice.id)));
      void load();
    } catch (caught) {
      toast(api.errorMessage(caught), "error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <div className="page__header">
        <div>
          <h1 className="page__heading">سجل الفواتير</h1>
          <p className="page__subheading">
            {status === "draft"
              ? "المسودات لم تصدر بعد وليس لها رقم نهائي. افتح المسودة لتعديلها أو إصدارها."
              : "الفواتير الصادرة. أرقام الفواتير لا تُعاد حتى بعد الحذف."}
          </p>
        </div>
        <div className="page__actions">
          <Button
            onClick={exportExcel}
            loading={exporting}
            disabled={working || loading || total === 0}
          >
            <FileSpreadsheet size={16} aria-hidden="true" /> تصدير Excel
          </Button>
        </div>
      </div>

      <Card>
        <div className="grid grid--4">
          <div className="field">
            <label className="field__label" htmlFor="history-status">
              الحالة
            </label>
            <Select
              id="history-status"
              value={status}
              onChange={(value) => {
                setSearchParams(value === "draft" ? { status: "draft" } : {}, { replace: true });
                restart();
              }}
              options={[
                { value: "issued", label: "الصادرة" },
                { value: "draft", label: "المسودات" },
              ]}
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="history-search">
              بحث
            </label>
            <div style={{ position: "relative" }}>
              <Search
                size={16}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  insetInlineStart: 10,
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "var(--text-muted)",
                  pointerEvents: "none",
                }}
              />
              <input
                id="history-search"
                className="input"
                style={{ paddingInlineStart: 34 }}
                value={query}
                placeholder="عميل، هاتف، صنف، رقم"
                onChange={(event) => {
                  setQuery(event.target.value);
                  restart();
                }}
              />
            </div>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="history-from">
              من تاريخ
            </label>
            <input
              id="history-from"
              className="input"
              type="date"
              value={dateFrom}
              onChange={(event) => {
                setDateFrom(event.target.value);
                restart();
              }}
            />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="history-to">
              إلى تاريخ
            </label>
            <input
              id="history-to"
              className="input"
              type="date"
              value={dateTo}
              onChange={(event) => {
                setDateTo(event.target.value);
                restart();
              }}
            />
          </div>
        </div>
      </Card>

      {error ? <Alert kind="error">{error}</Alert> : null}

      {selected.size > 0 || progress ? (
        <Alert>
          <div className="row" style={{ flex: 1 }}>
            <span aria-live="polite">
              {progress
                ? `جارٍ التصدير: ${progress.done} من ${progress.total}`
                : `الفواتير المحددة: ${selected.size}`}
            </span>
            <div className="spacer" />
            <Button
              size="sm"
              variant="primary"
              onClick={exportPdfs}
              loading={progress !== null}
              disabled={working}
            >
              <FileText size={15} aria-hidden="true" /> تصدير PDF
            </Button>
            {progress ? (
              <Button size="sm" onClick={() => (stopRequested.current = true)}>
                إيقاف
              </Button>
            ) : (
              <Button size="sm" onClick={() => setSelected(new Map())}>
                إلغاء التحديد
              </Button>
            )}
          </div>
        </Alert>
      ) : null}

      <Card flush>
        {loading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState
            title={status === "draft" ? "لا توجد مسودات" : "لا توجد فواتير"}
            description={
              status === "draft"
                ? "تظهر هنا الفواتير المحفوظة كمسودة والمنسوخة."
                : "أصدر أول فاتورة من شاشة «فاتورة جديدة»."
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th className="table__check">
                      <input
                        type="checkbox"
                        aria-label="تحديد كل الصفحة"
                        checked={pageSelected}
                        onChange={togglePage}
                        disabled={working}
                      />
                    </th>
                    <th>رقم الفاتورة</th>
                    <th>التاريخ</th>
                    <th>العميل</th>
                    <th>الإجمالي</th>
                    <th>الحالة</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {items.map((invoice) => (
                    <tr key={invoice.id}>
                      <td className="table__check">
                        <input
                          type="checkbox"
                          aria-label={`تحديد ${invoice.displayNumber}`}
                          checked={selected.has(invoice.id)}
                          onChange={() => toggle(invoice)}
                          disabled={working}
                        />
                      </td>
                      <td className="ltr">{invoice.displayNumber}</td>
                      <td className="ltr">
                        {formatDate(invoice.invoiceDate, settings?.dateFormat)}
                      </td>
                      <td>
                        {invoice.customerName}
                        {matchedItem(invoice, query) ? (
                          <div className="muted text-xs">الصنف: {matchedItem(invoice, query)}</div>
                        ) : null}
                      </td>
                      <td className="table__numeric">
                        {formatMinor(invoice.totalMinor, exponent)} {currencyCode}
                      </td>
                      <td>
                        <Badge kind={invoice.status === "issued" ? "success" : "warning"}>
                          {invoice.status === "issued" ? "صادرة" : "مسودة"}
                        </Badge>
                        {invoice.editedAt ? (
                          <span title={`آخر تعديل: ${formatTimestamp(invoice.editedAt)}`}>
                            {" "}
                            <Badge kind="brand">معدّلة</Badge>
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <div className="table__actions">
                          <IconButton
                            label="عرض"
                            onClick={() => navigate(`/preview/${invoice.id}`)}
                          >
                            <Eye size={16} aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label="تعديل"
                            onClick={() => navigate(`/edit/${invoice.id}`)}
                            disabled={working || busyId === invoice.id}
                          >
                            <Pencil size={16} aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label="طباعة"
                            onClick={() => printInvoice(invoice)}
                            disabled={working || busyId === invoice.id}
                          >
                            <Printer size={16} aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label="نسخ"
                            onClick={() => duplicate(invoice)}
                            disabled={working || busyId === invoice.id}
                          >
                            <Copy size={16} aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label="حذف"
                            onClick={() => remove(invoice)}
                            disabled={working || busyId === invoice.id}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
