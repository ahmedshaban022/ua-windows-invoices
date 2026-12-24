/**
 * An in-memory stand-in for the Rust command layer.
 *
 * It exists so the UI can be exercised in a plain browser (the Playwright
 * end-to-end suite) without the Tauri runtime. It is **only** used when the
 * app is not running inside Tauri.
 *
 * The arithmetic mirrors the Rust domain layer exactly: money is an integer
 * count of minor units and quantities are integer thousandths.
 */
import { normalizeDigits, parseAmount } from "./format";
import type {
  AppSettings,
  BackupInfo,
  BackupStatus,
  ComputedInvoice,
  DiscountInput,
  DiscountKind,
  Invoice,
  InvoiceDocument,
  InvoiceFilter,
  InvoiceInput,
  InvoicePage,
  Product,
  ProductPage,
  SellerSnapshot,
} from "./types";

interface MockState {
  settings: AppSettings;
  products: Product[];
  invoices: Invoice[];
  drafts: Map<string, unknown>;
  sequence: number;
  backups: BackupAttempt[];
}

/** An entry of the backup history. */
interface BackupAttempt {
  result: "success" | "failed" | "restore";
  createdAt: string;
  error: string | null;
}

/** The payload the frontend sends to preview an unsaved invoice. */
interface PreviewPayload {
  invoiceId?: number | null;
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  customerPhone?: string | null;
  notes?: string | null;
  terms?: string[];
  discount?: DiscountInput | null;
  lines: InvoiceInput["lines"];
}

/** The logo the application ships with. */
const DEFAULT_LOGO_SVG =
  '<svg viewBox="0 0 40 40" width="40" height="40"><path fill="#0b68e6" d="M20 2 36 11v18L20 38 4 29V11z"/></svg>';

/** Replace every `#rrggbb` literal with the brand colour, like the Rust side. */
function recolorSvg(svg: string, brandColor: string): string {
  return svg.replace(/#[0-9a-f]{6}/gi, brandColor);
}

const state: MockState = {
  settings: {
    companyName: "",
    companyPhone: "",
    companyAddress: "",
    logoSvg: DEFAULT_LOGO_SVG,
    brandColor: "#0b68e6",
    currencyCode: "EGP",
    currencyExponent: 2,
    dateFormat: "dd/MM/yyyy",
    backupLocation: "",
    autoBackupEnabled: false,
    autoBackupRetention: 7,
    invoiceTerms: ["حقوق النشر محفوظة", "ضمان شركة الأبنودي لمدة ثلاث أعوام"],
  },
  products: [
    {
      id: 1,
      name: "حليب كامل الدسم",
      sku: "MILK-1",
      basePriceMinor: 2500,
      deletedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: 2,
      name: "أرز مصري فاخر",
      sku: "RICE-1",
      basePriceMinor: 8000,
      deletedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: 3,
      name: "زيت زيتون بكر",
      sku: "OIL-1",
      basePriceMinor: 15000,
      deletedAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ],
  invoices: [],
  drafts: new Map(),
  sequence: 1,
  // The catalog above is old, so without a backup the notice would be due.
  backups: [{ result: "success", createdAt: nowIso(), error: null }],
};

const STORAGE_KEY = "ua-invoice-mock-state";

interface PersistedState {
  products: Product[];
  invoices: Invoice[];
  drafts: [string, unknown][];
  sequence: number;
  backups: BackupAttempt[];
}

/** Restore the mock state from `localStorage` so a page reload keeps it. */
function restore(): void {
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as PersistedState;
    state.products = saved.products ?? state.products;
    state.invoices = saved.invoices ?? [];
    state.drafts = new Map(saved.drafts ?? []);
    state.sequence = saved.sequence ?? 1;
    state.backups = saved.backups ?? state.backups;
  } catch {
    // A corrupt entry simply starts from the defaults.
  }
}

/** Persist the mock state so it survives a reload. */
function persist(): void {
  if (typeof localStorage === "undefined") return;
  try {
    const payload: PersistedState = {
      products: state.products,
      invoices: state.invoices,
      drafts: [...state.drafts.entries()],
      sequence: state.sequence,
      backups: state.backups,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Storage may be unavailable (private mode); the mock still works.
  }
}

restore();

/** Normalize an Arabic string the way the Rust search does. */
function normalize(value: string): string {
  let out = "";
  let pendingSpace = false;

  for (const ch of value) {
    if (/\s/.test(ch)) {
      pendingSpace = out.length > 0;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    // tashkeel / harakat / superscript alef / quranic marks / tatweel
    if (
      (code >= 0x064b && code <= 0x0652) ||
      code === 0x0670 ||
      (code >= 0x0610 && code <= 0x061a) ||
      (code >= 0x06d6 && code <= 0x06ed) ||
      code === 0x0640
    ) {
      continue;
    }
    if (code >= 0x0660 && code <= 0x0669) {
      if (pendingSpace) {
        out += " ";
        pendingSpace = false;
      }
      out += String(code - 0x0660);
      continue;
    }
    if (code >= 0x06f0 && code <= 0x06f9) {
      if (pendingSpace) {
        out += " ";
        pendingSpace = false;
      }
      out += String(code - 0x06f0);
      continue;
    }
    const mapped = ((): string => {
      switch (code) {
        case 0x0622:
        case 0x0623:
        case 0x0625:
        case 0x0671:
        case 0x0672:
        case 0x0673:
          return "ا";
        case 0x0649:
          return "ي";
        case 0x0629:
          return "ه";
        case 0x0624:
          return "و";
        case 0x0626:
          return "ي";
        default:
          return ch;
      }
    })();
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    out += mapped.toLowerCase();
  }
  return out;
}

/** Parse a typed percentage into hundredths of a percent, e.g. "10.5" -> 1050. */
function parsePercent(text: string): number | null {
  const cleaned = normalizeDigits(text).trim().replace(/٫/g, ".").replace(/,/g, "");
  if (cleaned.length === 0) return 0;
  if (!/^\d*\.?\d*$/.test(cleaned)) return null;
  const [intPart = "0", fracPart = ""] = cleaned.split(".");
  const intValue = Number(intPart || "0");
  if (!Number.isFinite(intValue)) return null;
  const frac = (fracPart + "00").slice(0, 2);
  return intValue * 100 + Number(frac);
}

/** Format hundredths of a percent, e.g. 1050 -> "10.5%". */
function formatPercent(hundredths: number): string {
  return `${percentText(hundredths)}%`;
}

/** Format hundredths of a percent as a plain decimal, e.g. 1050 -> "10.5". */
function percentText(hundredths: number): string {
  const major = Math.trunc(hundredths / 100);
  const frac = hundredths % 100;
  if (frac === 0) return `${major}`;
  if (frac % 10 === 0) return `${major}.${frac / 10}`;
  return `${major}.${String(frac).padStart(2, "0")}`;
}

/** Parse a typed quantity into integer thousandths. */
function parseQuantity(text: string): number | null {
  const cleaned = text.trim().replace(/٫/g, ".");
  if (!/^\d*\.?\d*$/.test(cleaned)) return null;
  const [intPart = "0", fracPart = ""] = cleaned.split(".");
  const intValue = Number(intPart || "0");
  if (!Number.isFinite(intValue)) return null;
  const kept = (fracPart + "000").slice(0, 3);
  const value = intValue * 1000 + Number(kept || "0");
  return value > 0 ? value : null;
}

function formatMinor(minor: number, exponent = 2): string {
  const scale = 10 ** exponent;
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const major = Math.trunc(abs / scale);
  const frac = abs % scale;
  return `${negative ? "-" : ""}${major}.${String(frac).padStart(exponent, "0")}`;
}

function formatThousandths(thousandths: number): string {
  const major = Math.trunc(thousandths / 1000);
  const frac = thousandths % 1000;
  if (frac === 0) return `${major}`;
  if (frac % 100 === 0) return `${major}.${frac / 100}`;
  if (frac % 10 === 0) return `${major}.${String(frac / 10).padStart(2, "0")}`;
  return `${major}.${String(frac).padStart(3, "0")}`;
}

/** A validated discount, mirroring the Rust domain layer. */
interface AppliedDiscount {
  kind: DiscountKind;
  value: number;
  amountMinor: number;
}

/**
 * Validate the discount the user typed.
 *
 * An empty value means no discount. The amount never exceeds the subtotal,
 * so the total can never go negative.
 */
function applyDiscount(
  discount: DiscountInput | null | undefined,
  subtotal: number,
): AppliedDiscount {
  const kind: DiscountKind = discount?.kind === "percent" ? "percent" : "amount";
  const text = (discount?.value ?? "").trim();
  if (text.length === 0) return { kind, value: 0, amountMinor: 0 };

  if (kind === "percent") {
    const percent = parsePercent(text);
    if (percent === null) throw new Error("نسبة الخصم غير صحيحة");
    if (percent > 10_000) throw new Error("نسبة الخصم لا يمكن أن تتجاوز 100%");
    const amountMinor = Math.min(Math.floor((subtotal * percent + 5_000) / 10_000), subtotal);
    return { kind, value: percent, amountMinor: Math.max(amountMinor, 0) };
  }

  const minor = parseAmount(text, state.settings.currencyExponent);
  if (minor === null) throw new Error("قيمة الخصم غير صحيحة");
  return { kind, value: minor, amountMinor: Math.max(Math.min(minor, subtotal), 0) };
}

function computeLines(
  lines: InvoiceInput["lines"],
  discount?: DiscountInput | null,
): ComputedInvoice {
  const exponent = state.settings.currencyExponent;
  const computed = lines.map((line, index) => {
    const quantity = parseQuantity(line.quantity) ?? 0;
    const price = parseAmount(line.unitPrice, exponent) ?? 0;
    // half-up on quantity * price, both integers.
    const numerator = quantity * price;
    const total = Math.floor(numerator / 1000) + (numerator % 1000 >= 500 ? 1 : 0);
    return {
      productId: line.productId ?? null,
      name: line.name,
      quantityThousandths: quantity,
      quantityDisplay: formatThousandths(quantity),
      unitPriceMinor: price,
      lineTotalMinor: total,
      sortOrder: index,
    };
  });
  const subtotalMinor = computed.reduce((sum, line) => sum + line.lineTotalMinor, 0);
  const applied = applyDiscount(discount, subtotalMinor);
  return {
    lines: computed,
    subtotalMinor,
    discountMinor: applied.amountMinor,
    discountKind: applied.kind,
    discountValue: applied.value,
    totalMinor: subtotalMinor - applied.amountMinor,
    currencyCode: state.settings.currencyCode,
    currencyExponent: exponent,
  };
}

function buildDocument(
  invoiceNumber: string,
  input: InvoiceInput,
  computed: ComputedInvoice,
  isDraft: boolean,
  seller: Pick<SellerSnapshot, keyof InvoiceDocument["seller"]> = state.settings,
): InvoiceDocument {
  const settings = state.settings;
  const hasDiscount = computed.discountMinor > 0;
  return {
    invoiceNumber,
    isDraft,
    invoiceDate: input.invoiceDate,
    customerName: input.customerName,
    customerPhone: input.customerPhone ?? null,
    notes: input.notes ?? null,
    terms: (input.terms ?? []).map((term) => term.trim()).filter(Boolean),
    currencyCode: settings.currencyCode,
    currencyNameAr: "جنيه مصري",
    seller: {
      companyName: seller.companyName,
      companyPhone: seller.companyPhone,
      companyAddress: seller.companyAddress,
      logoSvg: seller.logoSvg,
      brandColor: seller.brandColor,
      dateFormat: seller.dateFormat,
    },
    lines: computed.lines.map((line) => ({
      name: line.name,
      quantityDisplay: line.quantityDisplay,
      unitPriceDisplay: formatMinor(line.unitPriceMinor, settings.currencyExponent),
      lineTotalDisplay: formatMinor(line.lineTotalMinor, settings.currencyExponent),
    })),
    subtotalDisplay: formatMinor(computed.subtotalMinor, settings.currencyExponent),
    discountDisplay: hasDiscount
      ? formatMinor(computed.discountMinor, settings.currencyExponent)
      : null,
    discountRateDisplay:
      hasDiscount && computed.discountKind === "percent"
        ? formatPercent(computed.discountValue)
        : null,
    totalDisplay: formatMinor(computed.totalMinor, settings.currencyExponent),
  };
}

/** The digits of a text, like `digits_only` on the Rust side. */
function digitsOnly(value: string): string {
  return normalize(value).replace(/[^0-9]/g, "");
}

/** Every invoice the history filter matches, newest first. */
function findInvoices(filter: InvoiceFilter): Invoice[] {
  const query = normalize(filter.query ?? "");
  const status = filter.status ?? "issued";
  const dateFrom = filter.dateFrom?.trim();
  const dateTo = filter.dateTo?.trim();
  // A short number would match nearly every phone, so it is not one.
  const digits = digitsOnly(query);
  const phone = /^[0-9 \-+()]+$/.test(query) && digits.length >= 3 ? digits : null;

  return state.invoices
    .filter((invoice) => {
      if (invoice.deletedAt || invoice.status !== status) return false;
      if (dateFrom && invoice.invoiceDate < dateFrom) return false;
      if (dateTo && invoice.invoiceDate > dateTo) return false;
      return (
        query.length === 0 ||
        normalize(invoice.customerName).includes(query) ||
        normalize(invoice.invoiceNumber ?? "").includes(query) ||
        invoice.lines.some((line) => normalize(line.name).includes(query)) ||
        (phone !== null && digitsOnly(invoice.customerPhone ?? "").includes(phone))
      );
    })
    .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate) || b.id - a.id);
}

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether the backups need attention, like `services::backup::status`. */
function backupStatus(): BackupStatus {
  const latest = state.backups.at(-1);
  const lastSuccessAt =
    state.backups.filter((attempt) => attempt.result !== "failed").at(-1)?.createdAt ?? null;
  if (latest?.result === "failed") {
    return { health: "failed", lastSuccessAt, error: latest.error };
  }

  const entries = [...state.invoices, ...state.products];
  const isOld = (time: number) => Date.now() - time >= STALE_AFTER_MS;
  let health: BackupStatus["health"] = "ok";
  if (lastSuccessAt) {
    const success = Date.parse(lastSuccessAt);
    const changed = entries.some((entry) => Date.parse(entry.updatedAt) > success);
    if (isOld(success) && changed) health = "stale";
  } else if (entries.some((entry) => isOld(Date.parse(entry.createdAt)))) {
    health = "never";
  }
  return { health, lastSuccessAt, error: null };
}

function nowIso() {
  return new Date().toISOString();
}

function makeInvoice(input: InvoiceInput, status: "draft" | "issued"): Invoice {
  const computed = computeLines(input.lines, input.discount);
  const id = state.invoices.length + 1;
  const issued = status === "issued";
  const number = issued ? `INV-${String(state.sequence++).padStart(6, "0")}` : null;
  const invoice: Invoice = {
    id,
    invoiceNumber: number,
    displayNumber: number ?? `مسودة-${id}`,
    invoiceDate: input.invoiceDate,
    customerName: input.customerName,
    customerPhone: input.customerPhone ?? null,
    notes: input.notes ?? null,
    terms: (input.terms ?? []).map((term) => term.trim()).filter(Boolean),
    status,
    sellerSnapshot: {
      companyName: state.settings.companyName,
      companyPhone: state.settings.companyPhone,
      companyAddress: state.settings.companyAddress,
      logoSvg: state.settings.logoSvg,
      brandColor: state.settings.brandColor,
      currencyCode: state.settings.currencyCode,
      currencyExponent: state.settings.currencyExponent,
      dateFormat: state.settings.dateFormat,
    },
    discountKind: computed.discountKind,
    discountValue: computed.discountValue,
    discountMinor: computed.discountMinor,
    totalMinor: computed.totalMinor,
    lines: computed.lines.map((line, index) => ({
      id: index + 1,
      productId: line.productId,
      name: line.name,
      quantityThousandths: line.quantityThousandths,
      quantityDisplay: line.quantityDisplay,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
      sortOrder: line.sortOrder,
    })),
    deletedAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    editedAt: null,
  };
  state.invoices.push(invoice);
  persist();
  return invoice;
}

/** Replace the user-supplied part of an invoice that is in `expected` status. */
function overwriteInvoice(
  id: number,
  input: InvoiceInput,
  expected: "draft" | "issued",
): Promise<Invoice> {
  const invoice = state.invoices.find((item) => item.id === id && !item.deletedAt);
  if (!invoice) return Promise.reject(new Error("الفاتورة غير موجودة"));
  if (invoice.status !== expected) {
    return Promise.reject(
      new Error(
        expected === "draft"
          ? "الفاتورة صادرة بالفعل، افتحها من السجل لتعديلها"
          : "الفاتورة ما زالت مسودة ولم تصدر بعد",
      ),
    );
  }
  const computed = computeLines(input.lines, input.discount);
  const timestamp = nowIso();
  Object.assign(invoice, {
    invoiceDate: input.invoiceDate,
    customerName: input.customerName,
    customerPhone: input.customerPhone ?? null,
    notes: input.notes ?? null,
    terms: (input.terms ?? []).map((term) => term.trim()).filter(Boolean),
    discountKind: computed.discountKind,
    discountValue: computed.discountValue,
    discountMinor: computed.discountMinor,
    totalMinor: computed.totalMinor,
    lines: computed.lines.map((line, index) => ({ id: index + 1, ...line })),
    updatedAt: timestamp,
    editedAt: expected === "issued" ? timestamp : null,
  } satisfies Partial<Invoice>);
  persist();
  return Promise.resolve(invoice);
}

/** Dispatch a command to the mock backend. */
export function mockInvoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  switch (command) {
    case "get_settings":
      return Promise.resolve(state.settings);
    case "save_settings":
      state.settings = { ...state.settings, ...(args.settings as AppSettings) };
      return Promise.resolve(state.settings);

    case "get_brand_logo":
      return Promise.resolve({
        svg: state.settings.logoSvg,
        brandColor: state.settings.brandColor,
      });
    case "save_brand_logo": {
      const svg = String(args.svg ?? "");
      state.settings.logoSvg = svg;
      return Promise.resolve({ svg, brandColor: state.settings.brandColor });
    }
    case "import_brand_logo":
      // The browser mock cannot read a file from disk, so the logo stays.
      return Promise.resolve({
        svg: state.settings.logoSvg,
        brandColor: state.settings.brandColor,
      });
    case "reset_brand_logo":
      state.settings.logoSvg = DEFAULT_LOGO_SVG;
      return Promise.resolve({
        svg: DEFAULT_LOGO_SVG,
        brandColor: state.settings.brandColor,
      });
    case "apply_brand_color": {
      const svg = recolorSvg(state.settings.logoSvg, state.settings.brandColor);
      state.settings.logoSvg = svg;
      return Promise.resolve({ svg, brandColor: state.settings.brandColor });
    }

    case "list_products": {
      const query = normalize(String(args.query ?? ""));
      const page = Number(args.page ?? 1);
      const pageSize = Number(args.pageSize ?? 25);
      const includeDeleted = Boolean(args.includeDeleted);
      const filtered = state.products.filter((product) => {
        if (!includeDeleted && product.deletedAt) return false;
        if (query.length === 0) return true;
        return (
          normalize(product.name).includes(query) || normalize(product.sku ?? "").includes(query)
        );
      });
      const items = filtered.slice((page - 1) * pageSize, page * pageSize);
      return Promise.resolve({
        items,
        total: filtered.length,
        page,
        pageSize,
      } satisfies ProductPage);
    }
    case "get_product":
      return Promise.resolve(
        state.products.find((product) => product.id === Number(args.id)) ?? null,
      );
    case "create_product": {
      const input = args.input as { name: string; basePriceMinor: number; sku?: string | null };
      const product: Product = {
        id: Math.max(0, ...state.products.map((item) => item.id)) + 1,
        name: input.name,
        sku: input.sku ?? null,
        basePriceMinor: input.basePriceMinor,
        deletedAt: null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      state.products.push(product);
      persist();
      return Promise.resolve(product);
    }
    case "add_line_product": {
      const name = String(args.name ?? "").trim();
      const existing = state.products.find(
        (product) => !product.deletedAt && normalize(product.name) === normalize(name),
      );
      if (existing) return Promise.resolve({ product: existing, created: false });
      const price = parseAmount(String(args.unitPrice ?? ""), state.settings.currencyExponent);
      if (price === null) {
        return Promise.reject(new Error("اكتب سعر وحدة صحيحًا قبل إضافة الصنف"));
      }
      return mockInvoke("create_product", { input: { name, basePriceMinor: price } }).then(
        (product) => ({ product, created: true }),
      );
    }
    case "update_product": {
      const id = Number(args.id);
      const input = args.input as { name: string; basePriceMinor: number; sku?: string | null };
      const product = state.products.find((item) => item.id === id);
      if (!product) return Promise.reject(new Error("المنتج غير موجود"));
      Object.assign(product, input, { updatedAt: nowIso() });
      return Promise.resolve(product);
    }
    case "delete_product": {
      const product = state.products.find((item) => item.id === Number(args.id));
      if (product) product.deletedAt = nowIso();
      return Promise.resolve(undefined);
    }
    case "restore_product": {
      const product = state.products.find((item) => item.id === Number(args.id));
      if (product) product.deletedAt = null;
      return Promise.resolve(undefined);
    }
    case "suggest_products": {
      const query = normalize(String(args.query ?? ""));
      const limit = Number(args.limit ?? 10);
      const items = state.products
        .filter((product) => !product.deletedAt)
        .filter(
          (product) =>
            query.length === 0 ||
            normalize(product.name).includes(query) ||
            normalize(product.sku ?? "").includes(query),
        )
        .slice(0, limit)
        .map((product) => ({
          id: product.id,
          name: product.name,
          sku: product.sku,
          basePriceMinor: product.basePriceMinor,
        }));
      return Promise.resolve(items);
    }
    case "count_products":
      return Promise.resolve(state.products.filter((product) => !product.deletedAt).length);

    case "preview_invoice": {
      const lines = (args.lines ?? []) as InvoiceInput["lines"];
      const discount = (args.discount ?? null) as DiscountInput | null;
      return Promise.resolve(computeLines(lines, discount));
    }
    case "create_draft":
      return Promise.resolve(makeInvoice(args.input as InvoiceInput, "draft"));
    case "update_draft":
      return overwriteInvoice(Number(args.id), args.input as InvoiceInput, "draft");
    case "update_invoice":
      return overwriteInvoice(Number(args.id), args.input as InvoiceInput, "issued");
    case "issue_invoice": {
      const id = Number(args.id);
      const invoice = state.invoices.find((item) => item.id === id);
      if (!invoice) return Promise.reject(new Error("الفاتورة غير موجودة"));
      invoice.status = "issued";
      invoice.invoiceNumber = `INV-${String(state.sequence++).padStart(6, "0")}`;
      invoice.displayNumber = invoice.invoiceNumber;
      persist();
      return Promise.resolve(invoice);
    }
    case "list_invoices": {
      const filter = (args.filter ?? {}) as InvoiceFilter;
      const filtered = findInvoices(filter);
      const page = filter.page ?? 1;
      const pageSize = filter.pageSize ?? 25;
      return Promise.resolve({
        items: filtered.slice((page - 1) * pageSize, page * pageSize),
        total: filtered.length,
        page,
        pageSize,
      } satisfies InvoicePage);
    }
    case "get_invoice":
      return Promise.resolve(
        state.invoices.find((invoice) => invoice.id === Number(args.id)) ?? null,
      );
    case "delete_invoice": {
      const invoice = state.invoices.find((item) => item.id === Number(args.id));
      if (invoice) invoice.deletedAt = nowIso();
      persist();
      return Promise.resolve(undefined);
    }
    case "restore_invoice": {
      const invoice = state.invoices.find((item) => item.id === Number(args.id));
      if (invoice) invoice.deletedAt = null;
      persist();
      return Promise.resolve(undefined);
    }
    case "purge_invoice": {
      state.invoices = state.invoices.filter((item) => item.id !== Number(args.id));
      persist();
      return Promise.resolve(undefined);
    }
    case "list_trashed_invoices":
      return Promise.resolve(state.invoices.filter((invoice) => invoice.deletedAt));
    case "duplicate_invoice": {
      const source = state.invoices.find((item) => item.id === Number(args.id));
      if (!source) return Promise.reject(new Error("الفاتورة غير موجودة"));
      return Promise.resolve(
        makeInvoice(
          {
            invoiceDate: source.invoiceDate,
            customerName: source.customerName,
            customerPhone: source.customerPhone,
            notes: source.notes,
            terms: source.terms,
            discount: {
              kind: source.discountKind,
              value:
                source.discountKind === "percent"
                  ? percentText(source.discountValue)
                  : formatMinor(source.discountValue, state.settings.currencyExponent),
            },
            lines: source.lines.map((line) => ({
              productId: line.productId,
              name: line.name,
              quantity: line.quantityDisplay,
              unitPrice: formatMinor(line.unitPriceMinor, state.settings.currencyExponent),
            })),
          },
          "draft",
        ),
      );
    }

    case "excel_export_invoices": {
      const count = findInvoices((args.filter ?? {}) as InvoiceFilter).length;
      return count > 0
        ? Promise.resolve(count)
        : Promise.reject(new Error("لا توجد فواتير لتصديرها"));
    }
    case "export_invoice_pdf_to_folder": {
      const invoice = state.invoices.find((item) => item.id === Number(args.invoiceId));
      if (!invoice) return Promise.reject(new Error("الفاتورة غير موجودة"));
      return Promise.resolve(`${String(args.directory)}\\${invoice.displayNumber}.pdf`);
    }
    case "open_containing_folder":
      return Promise.resolve(undefined);

    case "create_backup": {
      const createdAt = nowIso();
      state.backups.push({ result: "success", createdAt, error: null });
      persist();
      return Promise.resolve({
        filePath: "invoice-backup.zip",
        sha256: "",
        sizeBytes: 1024,
        createdAt,
      } satisfies BackupInfo);
    }
    case "backup_status":
      return Promise.resolve(backupStatus());

    case "list_drafts":
      return Promise.resolve(
        [...state.drafts.entries()].map(([key, data]) => ({
          key,
          data,
          updatedAt: nowIso(),
        })),
      );
    case "save_draft":
      state.drafts.set(String(args.key), args.data);
      persist();
      return Promise.resolve({ key: args.key, data: args.data, updatedAt: nowIso() });
    case "delete_draft":
      state.drafts.delete(String(args.key));
      persist();
      return Promise.resolve(undefined);

    case "preview_document": {
      const payload =
        (args as unknown as { payload: PreviewPayload }).payload ??
        (args as unknown as PreviewPayload);
      const computed = computeLines(payload.lines ?? [], payload.discount ?? null);
      const issued = state.invoices.find(
        (item) => item.id === payload.invoiceId && item.status === "issued",
      );
      return Promise.resolve(
        buildDocument(
          issued?.displayNumber ?? payload.invoiceNumber,
          {
            invoiceDate: payload.invoiceDate,
            customerName: payload.customerName,
            customerPhone: payload.customerPhone ?? null,
            notes: payload.notes ?? null,
            terms: payload.terms ?? [],
            discount: payload.discount ?? null,
            lines: payload.lines ?? [],
          },
          computed,
          !issued,
          issued?.sellerSnapshot,
        ),
      );
    }
    case "invoice_document": {
      const invoice = state.invoices.find((item) => item.id === Number(args.invoiceId));
      if (!invoice) return Promise.reject(new Error("الفاتورة غير موجودة"));
      const computed = computeLines(
        invoice.lines.map((line) => ({
          productId: line.productId,
          name: line.name,
          quantity: line.quantityDisplay,
          unitPrice: formatMinor(line.unitPriceMinor, state.settings.currencyExponent),
        })),
        {
          kind: invoice.discountKind,
          value:
            invoice.discountKind === "percent"
              ? percentText(invoice.discountValue)
              : formatMinor(invoice.discountValue, state.settings.currencyExponent),
        },
      );
      return Promise.resolve(
        buildDocument(
          invoice.displayNumber,
          {
            invoiceDate: invoice.invoiceDate,
            customerName: invoice.customerName,
            customerPhone: invoice.customerPhone,
            notes: invoice.notes,
            terms: invoice.terms,
            discount: null,
            lines: [],
          },
          computed,
          invoice.status === "draft",
          invoice.sellerSnapshot,
        ),
      );
    }

    default:
      return Promise.reject(new Error(`الأمر «${command}» غير متاح في وضع المتصفح التجريبي`));
  }
}

/** Reset the mock state (used between tests). */
export function resetMock() {
  state.invoices = [];
  state.drafts.clear();
  state.sequence = 1;
  state.backups = [{ result: "success", createdAt: nowIso(), error: null }];
}
