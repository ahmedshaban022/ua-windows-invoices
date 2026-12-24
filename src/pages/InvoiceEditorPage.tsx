import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Eye, PackagePlus, Plus, Printer, Save, Trash2 } from "lucide-react";

import { InvoicePreview } from "../components/InvoicePreview";
import { ProductCombobox } from "../components/ProductCombobox";
import { Alert, Button, Card, Field, IconButton, Loading, Modal, Select } from "../components/ui";
import * as api from "../lib/api";
import {
  formatMinor,
  formatThousandths,
  normalizeDigits,
  parseAmount,
  parseQuantity,
  todayIso,
} from "../lib/format";
import { useShortcuts } from "../lib/shortcuts";
import type {
  ComputedInvoice,
  DiscountInput,
  DiscountKind,
  Invoice,
  InvoiceDocument as DocumentModel,
  InvoiceInput,
  InvoiceLineInput,
  ProductSuggestion,
} from "../lib/types";
import { useSettings } from "../state/settings";
import { toast } from "../state/toast";

interface DraftLine {
  key: string;
  productId: number | null;
  name: string;
  quantity: string;
  unitPrice: string;
}

/** Everything the user can type in the editor. */
interface EditorForm {
  invoiceDate: string;
  customerName: string;
  customerPhone: string;
  notes: string;
  terms: string[];
  discountKind: DiscountKind;
  discountValue: string;
  lines: DraftLine[];
}

/** The autosaved working copy, as it is stored for crash recovery. */
interface WorkingCopy extends Partial<EditorForm> {
  /** The version of the stored invoice these edits were made on. */
  invoiceUpdatedAt?: string;
}

let lineCounter = 0;
function nextKey() {
  lineCounter += 1;
  return `line-${lineCounter}`;
}

function emptyLine(): DraftLine {
  return { key: nextKey(), productId: null, name: "", quantity: "1", unitPrice: "" };
}

/** The editor fields for a new invoice, or for the stored one being edited. */
function initialForm(invoice: Invoice | null, exponent: number): EditorForm {
  if (!invoice) {
    return {
      invoiceDate: todayIso(),
      customerName: "",
      customerPhone: "",
      notes: "",
      terms: [],
      discountKind: "amount",
      discountValue: "",
      lines: [emptyLine()],
    };
  }
  return {
    invoiceDate: invoice.invoiceDate,
    customerName: invoice.customerName,
    customerPhone: invoice.customerPhone ?? "",
    notes: invoice.notes ?? "",
    terms: invoice.terms,
    discountKind: invoice.discountKind,
    discountValue: discountText(invoice, exponent),
    lines: invoice.lines.map((line) => ({
      key: nextKey(),
      productId: line.productId,
      name: line.name,
      quantity: line.quantityDisplay,
      unitPrice: formatMinor(line.unitPriceMinor, exponent),
    })),
  };
}

/** The stored discount as the user would type it. */
function discountText(invoice: Invoice, exponent: number): string {
  if (invoice.discountValue === 0) return "";
  // A percentage is stored in hundredths, the formatter takes thousandths.
  return invoice.discountKind === "percent"
    ? formatThousandths(invoice.discountValue * 10)
    : formatMinor(invoice.discountValue, exponent);
}

/** A comparable form of the fields; the line keys are not user data. */
function fingerprint(form: EditorForm): string {
  return JSON.stringify({ ...form, lines: form.lines.map((line) => ({ ...line, key: "" })) });
}

/**
 * The problem with the typed discount that can be seen without the totals,
 * or `null` when the value can be applied at all.
 */
function discountShapeProblem(discount: DiscountInput, exponent: number): string | null {
  const value = discount.value.trim();
  if (value.length === 0) return null;

  if (discount.kind === "percent") {
    const cleaned = normalizeDigits(value).replace(/٫/g, ".").replace(/,/g, "");
    if (!/^\d*\.?\d*$/.test(cleaned)) return "نسبة الخصم غير صحيحة";
    const percent = Number(cleaned);
    if (!Number.isFinite(percent)) return "نسبة الخصم غير صحيحة";
    if (percent > 100) return "نسبة الخصم لا يمكن أن تتجاوز 100%";
    return null;
  }

  if (parseAmount(value, exponent) === null) return "قيمة الخصم غير صحيحة";
  return null;
}

/**
 * The problem with the typed discount, or `null` when it can be used.
 *
 * A percentage may not exceed 100%, and an amount may not exceed the
 * subtotal — a discount larger than the invoice itself is never what the
 * user meant.
 */
function discountProblem(
  discount: DiscountInput,
  subtotalMinor: number,
  exponent: number,
): string | null {
  const shape = discountShapeProblem(discount, exponent);
  if (shape) return shape;
  if (discount.kind === "amount" && discount.value.trim().length > 0) {
    const amount = parseAmount(discount.value.trim(), exponent);
    if (amount !== null && amount > subtotalMinor) {
      return "الخصم أكبر من إجمالي الفاتورة";
    }
  }
  return null;
}

/** Compose a new invoice. */
export function NewInvoicePage() {
  return <InvoiceEditor invoice={null} />;
}

/** Edit a stored invoice: a draft, or one that was already issued. */
export function EditInvoicePage() {
  const { id } = useParams();
  const invoiceId = Number(id);
  const navigate = useNavigate();
  const settings = useSettings((state) => state.settings);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setInvoice(null);
    setError(null);
    api
      .getInvoice(invoiceId)
      .then((found) => {
        if (cancelled) return;
        if (!found) setError("الفاتورة غير موجودة");
        else if (found.deletedAt) setError("الفاتورة في المحذوفات. استعدها أولًا لتعديلها.");
        else setInvoice(found);
      })
      .catch((caught) => {
        if (!cancelled) setError(api.errorMessage(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [invoiceId]);

  if (error) {
    return (
      <Alert kind="error">
        <div className="stack" style={{ gap: 8 }}>
          <div>{error}</div>
          <Button onClick={() => navigate("/history")}>العودة إلى السجل</Button>
        </div>
      </Alert>
    );
  }
  // The stored amounts are turned into text with the currency's precision, so
  // the editor waits for the settings as well.
  if (!settings || !invoice) return <Loading label="جارٍ تحميل الفاتورة…" />;

  // Keyed, so nothing typed for one invoice can ever leak into another.
  return <InvoiceEditor key={invoice.id} invoice={invoice} />;
}

function InvoiceEditor({ invoice }: { invoice: Invoice | null }) {
  const navigate = useNavigate();
  const issued = invoice?.status === "issued";
  const draftKey = invoice ? `edit-invoice-${invoice.id}` : "new-invoice";
  const settings = useSettings((state) => state.settings);
  const exponent = settings?.currencyExponent ?? 2;
  const currencyCode = settings?.currencyCode ?? "EGP";

  const [initial] = useState(() => initialForm(invoice, exponent));
  const [invoiceDate, setInvoiceDate] = useState(initial.invoiceDate);
  const [customerName, setCustomerName] = useState(initial.customerName);
  const [customerPhone, setCustomerPhone] = useState(initial.customerPhone);
  const [notes, setNotes] = useState(initial.notes);
  const [terms, setTerms] = useState<string[]>(initial.terms);
  const [discountKind, setDiscountKind] = useState<DiscountKind>(initial.discountKind);
  const [discountValue, setDiscountValue] = useState(initial.discountValue);
  const [lines, setLines] = useState<DraftLine[]>(initial.lines);
  const [computed, setComputed] = useState<ComputedInvoice | null>(null);
  const [preview, setPreview] = useState<DocumentModel | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recovered, setRecovered] = useState<WorkingCopy | null>(null);
  // The line whose name field takes the focus once it is on screen.
  const [focusKey, setFocusKey] = useState<string | null>(null);

  // What is stored right now: the fields, to tell whether there is anything to
  // save, and the version, to recognize a working copy that went stale.
  const [savedFields, setSavedFields] = useState(() => fingerprint(initial));
  const [savedVersion, setSavedVersion] = useState(invoice?.updatedAt);
  const hasWorkingCopy = useRef(false);

  const form = useMemo<EditorForm>(
    () => ({
      invoiceDate,
      customerName,
      customerPhone,
      notes,
      terms,
      discountKind,
      discountValue,
      lines,
    }),
    [invoiceDate, customerName, customerPhone, notes, terms, discountKind, discountValue, lines],
  );
  const dirty = fingerprint(form) !== savedFields;

  // A term that was removed from the settings is still offered on an invoice
  // that carries it, otherwise it could be neither seen nor taken off.
  const availableTerms = useMemo(
    () => [
      ...new Set(
        [...(settings?.invoiceTerms ?? []), ...initial.terms]
          .map((term) => term.trim())
          .filter(Boolean),
      ),
    ],
    [settings, initial],
  );

  /* ------------------------------------------------- crash recovery (FR-08) */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const drafts = await api.listDrafts();
        if (cancelled) return;
        const match = drafts.find((draft) => draft.key === draftKey);
        if (!match?.data) return;
        const copy = match.data as WorkingCopy;
        if (copy.invoiceUpdatedAt !== invoice?.updatedAt) {
          // The invoice was saved after these edits were typed.
          await api.deleteDraft(draftKey);
          return;
        }
        setRecovered(copy);
      } catch {
        /* A missing draft is not an error. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draftKey, invoice]);

  const applyRecovered = useCallback(() => {
    const data = recovered;
    if (!data) return;
    // A field the user emptied is an edit too, so only a missing one is skipped.
    if (data.invoiceDate !== undefined) setInvoiceDate(data.invoiceDate);
    if (data.customerName !== undefined) setCustomerName(data.customerName);
    if (data.customerPhone !== undefined) setCustomerPhone(data.customerPhone);
    if (data.notes !== undefined) setNotes(data.notes);
    if (data.terms !== undefined) setTerms(data.terms);
    if (data.discountKind !== undefined) setDiscountKind(data.discountKind);
    if (data.discountValue !== undefined) setDiscountValue(data.discountValue);
    if (data.lines && data.lines.length > 0) {
      // The stored keys come from an earlier session and may be handed out
      // again, which would tie two lines together.
      setLines(data.lines.map((line) => ({ ...line, key: nextKey() })));
    }
    hasWorkingCopy.current = true;
    setRecovered(null);
    toast(
      invoice ? "تم استعادة التعديلات غير المحفوظة" : "تم استعادة المسودة غير المحفوظة",
      "success",
    );
  }, [recovered, invoice]);

  const discardRecovered = useCallback(async () => {
    setRecovered(null);
    try {
      await api.deleteDraft(draftKey);
    } catch {
      /* Ignore: the banner simply disappears. */
    }
  }, [draftKey]);

  /* ------------------------------------------------------ live Rust totals */
  const lineInputs: InvoiceLineInput[] = useMemo(
    () =>
      lines.map((line) => ({
        productId: line.productId,
        name: line.name,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
      })),
    [lines],
  );

  /** The discount the user typed, as the Rust layer expects it. */
  const discount = useMemo<DiscountInput>(
    () => ({ kind: discountKind, value: discountValue.trim() }),
    [discountKind, discountValue],
  );

  /**
   * The discount the totals are computed with.
   *
   * A discount that cannot be applied at all is left out, so the totals stay
   * live and the hint beside the field explains the problem.
   */
  const usableDiscount = useMemo<DiscountInput | null>(
    () => (discountShapeProblem(discount, exponent) ? null : discount),
    [discount, exponent],
  );

  useEffect(() => {
    let cancelled = false;
    const handle = window.setTimeout(async () => {
      const meaningful = lineInputs.filter((line) => line.name.trim().length > 0);
      if (meaningful.length === 0) {
        setComputed(null);
        setPreview(null);
        return;
      }
      try {
        const result = await api.previewInvoice(meaningful, usableDiscount);
        if (!cancelled) setComputed(result);
      } catch {
        if (!cancelled) setComputed(null);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [lineInputs, usableDiscount]);

  /* ----------------------------------------------- autosave the working copy */
  useEffect(() => {
    const handle = window.setTimeout(() => {
      const worthKeeping = invoice
        ? dirty
        : form.customerName.trim().length > 0 ||
          form.notes.trim().length > 0 ||
          form.discountValue.trim().length > 0 ||
          form.lines.some((line) => line.name.trim().length > 0);
      if (worthKeeping) {
        hasWorkingCopy.current = true;
        api
          .saveDraft(draftKey, { ...form, invoiceUpdatedAt: savedVersion } satisfies WorkingCopy)
          .catch(() => undefined);
      } else if (invoice && hasWorkingCopy.current) {
        // The user typed the stored values back, so nothing is left to recover.
        hasWorkingCopy.current = false;
        api.deleteDraft(draftKey).catch(() => undefined);
      }
    }, 900);
    return () => window.clearTimeout(handle);
  }, [form, dirty, invoice, draftKey, savedVersion]);

  /* ------------------------------------------------------- document preview */
  useEffect(() => {
    if (!computed) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const document = await api.previewDocument({
          invoiceId: invoice?.id ?? null,
          invoiceNumber: invoice?.displayNumber ?? "مسودة",
          invoiceDate,
          customerName: customerName || "العميل",
          customerPhone: customerPhone || null,
          notes: notes || null,
          terms,
          discount: usableDiscount,
          lines: lineInputs.filter((line) => line.name.trim().length > 0),
        });
        if (!cancelled) setPreview(document);
      } catch {
        if (!cancelled) setPreview(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    invoice,
    computed,
    invoiceDate,
    customerName,
    customerPhone,
    notes,
    terms,
    usableDiscount,
    lineInputs,
  ]);

  /* --------------------------------------------------------------- actions */
  const updateLine = (key: string, patch: Partial<DraftLine>) => {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  /**
   * Apply a product selection to a line.
   *
   * The update is functional so a late callback can never re-apply a stale
   * copy of the line and undo an edit the user made in the meantime.
   */
  const applyProduct = (key: string, name: string, product: ProductSuggestion | null) => {
    setLines((current) =>
      current.map((line) => {
        if (line.key !== key) return line;
        return {
          ...line,
          name,
          productId: product?.id ?? null,
          unitPrice:
            product && line.unitPrice === ""
              ? formatMinor(product.basePriceMinor, exponent)
              : line.unitPrice,
        };
      }),
    );
  };

  const removeLine = (key: string) => {
    setLines((current) => {
      const next = current.filter((line) => line.key !== key);
      return next.length > 0 ? next : [emptyLine()];
    });
  };

  const addLine = () => setLines((current) => [...current, emptyLine()]);

  /** Add a line from the keyboard and continue typing in it. */
  const addLineAndFocus = () => {
    const line = emptyLine();
    setLines((current) => [...current, line]);
    setFocusKey(line.key);
  };

  useEffect(() => {
    if (!focusKey) return;
    document.getElementById(`item-${focusKey}`)?.focus();
    setFocusKey(null);
  }, [focusKey]);

  /** Add a line that was typed by hand to the catalog and link it. */
  const saveLineProduct = async (line: DraftLine) => {
    const name = line.name.trim();
    setBusy(true);
    try {
      const { product, created } = await api.addLineProduct(name, line.unitPrice);
      setLines((current) =>
        current.map((item) =>
          // The user may have typed another name in the meantime.
          item.key === line.key && item.name.trim() === name
            ? { ...item, productId: product.id }
            : item,
        ),
      );
      toast(
        created
          ? `تمت إضافة «${product.name}» إلى الأصناف`
          : `«${product.name}» موجود بالفعل في الأصناف، ولم يتغير سعره`,
        "success",
      );
    } catch (error) {
      toast(api.errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const validate = (): boolean => {
    const meaningful = lines.filter((line) => line.name.trim().length > 0);
    if (meaningful.length === 0) {
      toast("أضف بندًا واحدًا على الأقل", "error");
      return false;
    }
    for (const line of meaningful) {
      if (parseQuantity(line.quantity) === null) {
        toast("الكمية يجب أن تكون رقمًا أكبر من صفر", "error");
        return false;
      }
      if (parseAmount(line.unitPrice, exponent) === null) {
        toast(`سعر الوحدة غير صحيح للبند: ${line.name}`, "error");
        return false;
      }
    }
    if (customerName.trim().length === 0) {
      toast("اكتب اسم العميل", "error");
      return false;
    }
    const problem = discountProblem(discount, computed?.subtotalMinor ?? 0, exponent);
    if (problem) {
      toast(problem, "error");
      return false;
    }
    return true;
  };

  const buildInput = (): InvoiceInput => ({
    invoiceDate,
    customerName: customerName.trim(),
    customerPhone: customerPhone.trim() || null,
    notes: notes.trim() || null,
    terms,
    discount,
    lines: lines
      .filter((line) => line.name.trim().length > 0)
      .map((line) => ({
        productId: line.productId,
        name: line.name.trim(),
        quantity: line.quantity,
        unitPrice: line.unitPrice,
      })),
  });

  /** Validate, then run one of the header actions. */
  const run = async (action: () => Promise<void>) => {
    if (!validate()) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast(api.errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const dropWorkingCopy = async () => {
    hasWorkingCopy.current = false;
    await api.deleteDraft(draftKey).catch(() => undefined);
  };

  /** Store the fields as a draft: a new one, or the one being edited. */
  const storeDraft = async (): Promise<Invoice> => {
    const input = buildInput();
    const draft = invoice ? await api.updateDraft(invoice.id, input) : await api.createDraft(input);
    if (invoice) {
      setSavedFields(fingerprint(form));
      setSavedVersion(draft.updatedAt);
    }
    await dropWorkingCopy();
    return draft;
  };

  /**
   * Continue on the stored draft once a new invoice has been saved.
   *
   * Staying on the "new invoice" screen would make the next click store the
   * same invoice a second time.
   */
  const continueOnDraft = (draft: Invoice) => {
    if (!invoice) navigate(`/edit/${draft.id}`, { replace: true });
  };

  const saveDraftInvoice = () =>
    run(async () => {
      const draft = await storeDraft();
      toast("تم حفظ المسودة", "success");
      navigate(`/preview/${draft.id}`);
    });

  const issueInvoice = () =>
    run(async () => {
      const draft = await storeDraft();
      try {
        const result = await api.issueInvoice(draft.id);
        toast(`تم إصدار الفاتورة رقم ${result.displayNumber}`, "success");
        navigate(`/preview/${result.id}`);
      } catch (error) {
        continueOnDraft(draft);
        throw error;
      }
    });

  const printDraft = () =>
    run(async () => {
      const draft = await storeDraft();
      continueOnDraft(draft);
      await api.printInvoice(draft.id);
      toast("تم فتح نافذة الطباعة", "success");
    });

  const saveIssuedInvoice = () =>
    run(async () => {
      if (!invoice) return;
      const result = await api.updateInvoice(invoice.id, buildInput());
      await dropWorkingCopy();
      toast(`تم حفظ تعديلات الفاتورة رقم ${result.displayNumber}`, "success");
      navigate(`/preview/${result.id}`);
    });

  const cancelEdit = async () => {
    if (!invoice) return;
    if (dirty && !window.confirm("هل تريد تجاهل التعديلات التي لم تُحفظ؟")) return;
    await dropWorkingCopy();
    navigate(`/preview/${invoice.id}`);
  };

  useShortcuts({
    save: () => {
      if (busy) return;
      if (!issued) void saveDraftInvoice();
      else if (dirty) void saveIssuedInvoice();
    },
    print: () => {
      if (!busy && !issued) void printDraft();
    },
    addLine: addLineAndFocus,
  });

  if (!settings) return <Loading label="جارٍ تحميل الإعدادات…" />;

  const totalMinor = computed?.totalMinor ?? 0;
  const subtotalMinor = computed?.subtotalMinor ?? 0;
  const discountMinor = computed?.discountMinor ?? 0;
  const hasDiscount = discountMinor > 0;
  const discountHint = discountProblem(discount, subtotalMinor, exponent);
  const totalQuantity = formatThousandths(
    computed ? computed.lines.reduce((sum, line) => sum + line.quantityThousandths, 0) : 0,
  );

  return (
    <>
      <div className="page__header">
        <div>
          <h1 className="page__heading">
            {invoice ? (
              <>
                {issued ? "تعديل الفاتورة" : "تعديل المسودة"}{" "}
                <span className="ltr">{invoice.displayNumber}</span>
              </>
            ) : (
              "فاتورة جديدة"
            )}
          </h1>
          <p className="page__subheading">
            {issued
              ? "يبقى رقم الفاتورة وبيانات الشركة وقت الإصدار كما هي، وتحل البيانات الجديدة محل القديمة."
              : "اكتب بيانات العميل والبنود. الإجمالي يُحسب داخل البرنامج مباشرة."}
          </p>
        </div>
        <div className="page__actions">
          <Button onClick={() => setPreviewOpen(true)}>
            <Eye size={16} aria-hidden="true" /> معاينة الفاتورة
          </Button>
          {invoice ? (
            <Button onClick={cancelEdit} disabled={busy}>
              إلغاء
            </Button>
          ) : null}
          {issued ? (
            <Button
              variant="primary"
              onClick={saveIssuedInvoice}
              loading={busy}
              disabled={busy || !dirty}
              title="Ctrl+S"
            >
              <Save size={16} aria-hidden="true" /> حفظ التعديلات
            </Button>
          ) : (
            <>
              <Button variant="soft" onClick={printDraft} loading={busy} title="Ctrl+P">
                <Printer size={16} aria-hidden="true" /> طباعة
              </Button>
              <Button onClick={saveDraftInvoice} loading={busy} title="Ctrl+S">
                <Save size={16} aria-hidden="true" /> حفظ كمسودة
              </Button>
              <Button variant="primary" onClick={issueInvoice} loading={busy}>
                إصدار الفاتورة
              </Button>
            </>
          )}
        </div>
      </div>

      {recovered ? (
        <Alert kind="warning">
          <div className="stack" style={{ gap: 6, flex: 1 }}>
            <div>
              {invoice
                ? "يوجد تعديلات على هذه الفاتورة لم تُحفظ. هل تريد استعادتها؟"
                : "يوجد مسودة غير محفوظة من جلسة سابقة. هل تريد استعادتها؟"}
            </div>
            <div className="btn-row">
              <Button size="sm" variant="primary" onClick={applyRecovered}>
                {invoice ? "استعادة التعديلات" : "استعادة المسودة"}
              </Button>
              <Button size="sm" onClick={discardRecovered}>
                تجاهل
              </Button>
            </div>
          </div>
        </Alert>
      ) : null}

      <Card title="بيانات الفاتورة">
        <div className="meta-row">
          <Field label="تاريخ الفاتورة" htmlFor="invoice-date">
            <input
              id="invoice-date"
              className="input"
              type="date"
              value={invoiceDate}
              onChange={(event) => setInvoiceDate(event.target.value)}
            />
          </Field>
          <Field label="اسم العميل" htmlFor="customer-name">
            <input
              id="customer-name"
              className="input"
              value={customerName}
              placeholder="اسم العميل"
              onChange={(event) => setCustomerName(event.target.value)}
            />
          </Field>
          <Field label="رقم الهاتف" htmlFor="customer-phone">
            <input
              id="customer-phone"
              className="input ltr"
              value={customerPhone}
              placeholder="01xxxxxxxxx"
              onChange={(event) => setCustomerPhone(event.target.value)}
            />
          </Field>
        </div>
      </Card>

      <Card
        title="بنود الفاتورة"
        flush
        actions={
          <Button size="sm" variant="soft" onClick={addLine} title="Ctrl+Enter">
            <Plus size={15} aria-hidden="true" /> بند جديد
          </Button>
        }
        footer={
          <div className="totals">
            <div className="totals__row totals__row--discount">
              <label className="totals__label" htmlFor="discount-kind">
                الخصم
              </label>
              <Select
                id="discount-kind"
                className="totals__select"
                value={discountKind}
                onChange={(value) => setDiscountKind(value as DiscountKind)}
                options={[
                  { value: "amount", label: "مبلغ" },
                  { value: "percent", label: "نسبة %" },
                ]}
              />
              <input
                id="discount-value"
                className="input input--numeric totals__discount-input"
                value={discountValue}
                inputMode="decimal"
                placeholder="0"
                onChange={(event) => setDiscountValue(event.target.value)}
                aria-label="قيمة الخصم"
              />
              {hasDiscount ? (
                <span className="totals__stat">
                  <span className="totals__label">قيمة الخصم</span>
                  <span className="totals__value ltr">
                    {formatMinor(discountMinor, exponent)} {currencyCode}
                  </span>
                </span>
              ) : null}
              {discountHint ? (
                <span className="totals__hint" role="alert">
                  {discountHint}
                </span>
              ) : null}
            </div>
            <div className="totals__row">
              <div className="totals__stat">
                <span className="totals__label">عدد البنود</span>
                <span className="totals__value">{computed?.lines.length ?? 0}</span>
              </div>
              <div className="totals__stat">
                <span className="totals__label">الكمية الإجمالية</span>
                <span className="totals__value ltr">{totalQuantity}</span>
              </div>
              <div className="spacer" />
              {hasDiscount ? (
                <div className="totals__stat">
                  <span className="totals__label">المجموع</span>
                  <span className="totals__value">
                    {formatMinor(subtotalMinor, exponent)} {currencyCode}
                  </span>
                </div>
              ) : null}
              <div className="totals__stat totals__stat--total">
                <span className="totals__label">الإجمالي</span>
                <span className="totals__value">
                  {formatMinor(totalMinor, exponent)} {currencyCode}
                </span>
              </div>
            </div>
            {issued ? null : (
              <p className="totals__note">
                يُحفظ رقم الفاتورة نهائيًا عند الإصدار فقط، ولا يُعاد استخدامه أبدًا.
              </p>
            )}
          </div>
        }
      >
        <table className="sheet">
          <colgroup>
            <col />
            <col className="sheet__col-qty" />
            <col className="sheet__col-price" />
            <col className="sheet__col-total" />
            <col className="sheet__col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">البند</th>
              <th scope="col">الكمية</th>
              <th scope="col">سعر الوحدة</th>
              <th scope="col">الإجمالي</th>
              <th scope="col">
                <span className="sr-only">إجراءات</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const quantity = parseQuantity(line.quantity);
              const price = parseAmount(line.unitPrice, exponent);
              const lineTotal =
                quantity !== null && price !== null ? Math.round((quantity * price) / 1000) : null;
              return (
                <tr key={line.key}>
                  <td className="sheet__item">
                    <ProductCombobox
                      id={`item-${line.key}`}
                      value={line.name}
                      exponent={exponent}
                      currencyCode={currencyCode}
                      onSelect={(name, product) => applyProduct(line.key, name, product)}
                    />
                  </td>
                  <td>
                    <input
                      className="input input--numeric"
                      value={line.quantity}
                      inputMode="decimal"
                      onChange={(event) => updateLine(line.key, { quantity: event.target.value })}
                      aria-label="الكمية"
                    />
                  </td>
                  <td>
                    <input
                      className="input input--numeric"
                      value={line.unitPrice}
                      inputMode="decimal"
                      placeholder="0.00"
                      onChange={(event) => updateLine(line.key, { unitPrice: event.target.value })}
                      aria-label="سعر الوحدة"
                    />
                  </td>
                  <td className="sheet__total">
                    {lineTotal === null ? (
                      <span className="sheet__total--empty">—</span>
                    ) : (
                      `${formatMinor(lineTotal, exponent)} ${currencyCode}`
                    )}
                  </td>
                  <td>
                    <div className="table__actions">
                      {line.productId === null && line.name.trim().length > 0 ? (
                        <IconButton
                          label="إضافة إلى الأصناف"
                          onClick={() => void saveLineProduct(line)}
                          disabled={busy}
                        >
                          <PackagePlus size={16} aria-hidden="true" />
                        </IconButton>
                      ) : null}
                      <IconButton
                        label="حذف البند"
                        onClick={() => removeLine(line.key)}
                        disabled={lines.length === 1}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <Card title="ملاحظات">
        <textarea
          className="textarea textarea--note"
          value={notes}
          placeholder="ملاحظات تظهر في الفاتورة المطبوعة"
          onChange={(event) => setNotes(event.target.value)}
        />
      </Card>

      {availableTerms.length > 0 ? (
        <Card title="بنود الفاتورة">
          <div className="stack">
            <p className="muted text-sm">
              اختر البنود التي تريدها في آخر الفاتورة. الاختيار اختياري، ويمكن اختيار أكثر من بند.
            </p>
            <div className="term-picker">
              {availableTerms.map((term) => {
                const checked = terms.includes(term);
                return (
                  <label className="term-picker__item" key={term}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setTerms((current) =>
                          checked ? current.filter((item) => item !== term) : [...current, term],
                        )
                      }
                    />
                    <span>{term}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </Card>
      ) : null}

      <Modal
        open={previewOpen}
        title="معاينة الفاتورة"
        onClose={() => setPreviewOpen(false)}
        size="wide"
        footer={<Button onClick={() => setPreviewOpen(false)}>إغلاق</Button>}
      >
        {preview ? (
          <InvoicePreview document={preview} />
        ) : (
          <div className="muted text-sm">أضف بنودًا لعرض معاينة الفاتورة.</div>
        )}
      </Modal>
    </>
  );
}
