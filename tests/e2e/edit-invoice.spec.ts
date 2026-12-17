import { expect, test, type Page } from "@playwright/test";

/**
 * Editing a stored invoice: an issued one keeps its number, a draft can be
 * reopened and issued later.
 */

const ITEM = "ابحث عن صنف أو اكتب اسمًا جديدًا";

async function fillInvoice(page: Page, customer: string, price: string) {
  await page.getByLabel("اسم العميل").fill(customer);
  await page.getByPlaceholder(ITEM).first().fill("منتج تجريبي");
  await page.getByLabel("الكمية").first().fill("2");
  await page.getByLabel("سعر الوحدة").first().fill(price);
}

async function issueNew(page: Page, customer: string, price: string) {
  await page.getByRole("link", { name: "فاتورة جديدة" }).click();
  await fillInvoice(page, customer, price);
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(page.getByText("صادرة", { exact: true })).toBeVisible();
}

async function showDrafts(page: Page) {
  await page.getByRole("link", { name: "سجل الفواتير" }).click();
  await page.locator("#history-status").click();
  await page.locator(".select__list").getByRole("option", { name: "المسودات" }).click();
  await expect(page.locator("#history-status")).toHaveText(/المسودات/);
}

const saveEdit = (page: Page) => page.getByRole("button", { name: "حفظ التعديلات" });
const grandTotal = (page: Page) =>
  page.locator(".invoice-page .invoice-table__totals--grand").first();

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "فاتورة جديدة" })).toBeVisible();
});

test("يعدّل فاتورة صادرة من السجل ويبقى رقمها كما هو", async ({ page }) => {
  await issueNew(page, "عميل قديم", "50.00");
  await page.getByRole("link", { name: "سجل الفواتير" }).click();
  await page.getByRole("button", { name: "تعديل" }).click();

  // Everything that was stored is back in the fields.
  await expect(page.getByRole("heading", { name: /تعديل الفاتورة INV-000001/ })).toBeVisible();
  await expect(page.getByLabel("اسم العميل")).toHaveValue("عميل قديم");
  await expect(page.getByPlaceholder(ITEM)).toHaveValue("منتج تجريبي");
  await expect(page.getByLabel("الكمية")).toHaveValue("2");
  await expect(page.getByLabel("سعر الوحدة")).toHaveValue("50.00");
  await expect(page.locator(".totals").getByText("100.00 EGP")).toBeVisible();

  // Nothing changed yet, so there is nothing to save — not even after a field
  // was merely visited.
  await page.getByPlaceholder(ITEM).focus();
  await page.getByLabel("اسم العميل").focus();
  await page.waitForTimeout(200);
  await expect(saveEdit(page)).toBeDisabled();

  await page.getByLabel("اسم العميل").fill("عميل جديد");
  await page.getByLabel("الكمية").fill("3");
  await page.getByRole("button", { name: "بند جديد" }).click();
  await page.getByPlaceholder(ITEM).nth(1).fill("بند مضاف");
  await page.getByLabel("سعر الوحدة").nth(1).fill("25");
  await expect(page.locator(".totals").getByText("175.00 EGP")).toBeVisible();

  // The preview of the edit is the issued invoice, not a draft.
  await page.getByRole("button", { name: "معاينة الفاتورة" }).click();
  const dialog = page.getByRole("dialog", { name: "معاينة الفاتورة" });
  await expect(dialog.locator(".invoice-page").first()).toContainText("INV-000001");
  await expect(dialog.locator(".invoice-page").first()).not.toContainText("مسودة");
  await dialog.locator(".modal__footer").getByRole("button", { name: "إغلاق" }).click();

  await saveEdit(page).click();
  await expect(page.getByRole("heading", { name: /INV-000001/ })).toContainText("معدّلة");
  await expect(grandTotal(page)).toContainText("175.00");

  // One invoice in the history, with the new numbers; the sequence goes on.
  await page.getByRole("button", { name: "رجوع" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText("عميل جديد");
  await expect(page.locator("tbody tr")).toContainText("175.00");
  await expect(page.locator("tbody tr")).toContainText("معدّلة");
  // Every value sits under its own header.
  const header = await page.getByRole("columnheader", { name: "العميل" }).boundingBox();
  const value = await page.getByRole("cell", { name: "عميل جديد" }).boundingBox();
  expect(Math.abs((header?.x ?? 0) - (value?.x ?? 999))).toBeLessThanOrEqual(1);
  await issueNew(page, "عميل ثالث", "10.00");
  await expect(page.getByRole("heading", { name: /INV-000002/ })).toBeVisible();
});

test("يعيد الخصم والبنود المختارة إلى شاشة التعديل", async ({ page }) => {
  await fillInvoice(page, "عميل", "50.00");
  await page.locator("#discount-kind").click();
  await page.locator(".select__list").getByRole("option", { name: "نسبة %" }).click();
  await page.getByLabel("قيمة الخصم").fill("10.5");
  await page.locator(".term-picker__item").filter({ hasText: "حقوق النشر" }).click();
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(grandTotal(page)).toContainText("89.50");

  await page.getByRole("button", { name: "تعديل" }).click();
  await expect(page.locator("#discount-kind")).toHaveText(/نسبة %/);
  await expect(page.getByLabel("قيمة الخصم")).toHaveValue("10.5");
  const term = page.locator(".term-picker__item").filter({ hasText: "حقوق النشر" });
  await expect(term.getByRole("checkbox")).toBeChecked();

  // Both can be taken off again.
  await term.click();
  await page.getByLabel("قيمة الخصم").fill("");
  await expect(page.locator(".totals").getByText("100.00 EGP")).toBeVisible();
  await saveEdit(page).click();
  await expect(grandTotal(page)).toContainText("100.00");
  await expect(page.locator(".invoice-page .invoice-terms__item")).toHaveCount(0);
});

test("يبقي البند المحذوف من الإعدادات ظاهرًا في الفاتورة التي تحمله", async ({ page }) => {
  await fillInvoice(page, "عميل", "50.00");
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(page.getByRole("heading", { name: /INV-000001/ })).toBeVisible();

  // The invoice carries a term the settings do not know (any more).
  await page.evaluate(() => {
    const key = "ua-invoice-mock-state";
    const state = JSON.parse(localStorage.getItem(key) ?? "{}");
    state.invoices[0].terms = ["بند قديم"];
    localStorage.setItem(key, JSON.stringify(state));
  });
  await page.reload();
  await page.getByRole("button", { name: "تعديل" }).click();
  const term = page.locator(".term-picker__item").filter({ hasText: "بند قديم" });
  await expect(term.getByRole("checkbox")).toBeChecked();
  await page.getByLabel("اسم العميل").fill("عميل معدّل");
  await saveEdit(page).click();
  await expect(page.locator(".invoice-page .invoice-terms__item")).toHaveText(["بند قديم"]);
});

test("يرفض حفظ تعديل غير صالح", async ({ page }) => {
  await issueNew(page, "عميل", "50.00");
  await page.getByRole("button", { name: "تعديل" }).click();
  await page.getByLabel("اسم العميل").fill("");
  await saveEdit(page).click();
  await expect(page.getByText("اكتب اسم العميل")).toBeVisible();
  await expect(page.getByRole("heading", { name: /تعديل الفاتورة/ })).toBeVisible();
});

test("يلغي التعديل ويترك الفاتورة كما كانت", async ({ page }) => {
  await issueNew(page, "عميل", "50.00");
  await page.getByRole("button", { name: "تعديل" }).click();
  await page.getByLabel("سعر الوحدة").fill("99.00");
  await page.waitForTimeout(1200);

  // Declining the question keeps the user in the editor with the edits.
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.getByRole("button", { name: "إلغاء" }).click();
  await expect(page.getByLabel("سعر الوحدة")).toHaveValue("99.00");

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "إلغاء" }).click();
  await expect(grandTotal(page)).toContainText("100.00");
  await expect(page.getByText("معدّلة")).toHaveCount(0);

  // The abandoned edits are not offered again.
  await page.getByRole("button", { name: "تعديل" }).click();
  await expect(page.getByLabel("سعر الوحدة")).toHaveValue("50.00");
  await page.waitForTimeout(300);
  await expect(page.getByText("يوجد تعديلات على هذه الفاتورة لم تُحفظ")).toHaveCount(0);
});

test("يستعيد تعديلات لم تُحفظ دون خلطها بفاتورة جديدة", async ({ page }) => {
  await page.getByPlaceholder("ملاحظات تظهر في الفاتورة المطبوعة").fill("ملاحظة قديمة");
  await fillInvoice(page, "عميل", "50.00");
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await page.getByRole("button", { name: "تعديل" }).click();
  await page.getByLabel("سعر الوحدة").fill("60.00");
  await page.getByPlaceholder("ملاحظات تظهر في الفاتورة المطبوعة").fill("");
  await page.waitForTimeout(1300);
  await page.reload();

  await expect(page.getByLabel("سعر الوحدة")).toHaveValue("50.00");
  await page.getByRole("button", { name: "استعادة التعديلات" }).click();
  await expect(page.getByLabel("سعر الوحدة")).toHaveValue("60.00");
  // Emptying a field was an edit as well.
  await expect(page.getByPlaceholder("ملاحظات تظهر في الفاتورة المطبوعة")).toHaveValue("");

  // A recovered line and a fresh one are two separate lines.
  await page.getByRole("button", { name: "بند جديد" }).click();
  await page.getByPlaceholder(ITEM).nth(1).fill("بند ثان");
  await expect(page.getByPlaceholder(ITEM).first()).toHaveValue("منتج تجريبي");

  // The new-invoice screen knows nothing about any of this.
  await page.getByRole("link", { name: "فاتورة جديدة" }).click();
  await expect(page.getByRole("heading", { name: "فاتورة جديدة" })).toBeVisible();
  await expect(page.getByLabel("اسم العميل")).toHaveValue("");
  await page.waitForTimeout(300);
  await expect(page.getByRole("button", { name: "استعادة المسودة" })).toHaveCount(0);
});

test("يجد المسودة المحفوظة في السجل ويعدّلها ثم يصدرها", async ({ page }) => {
  await fillInvoice(page, "صاحب المسودة", "50.00");
  await page.getByRole("button", { name: "حفظ كمسودة" }).click();
  await expect(page.getByRole("heading", { name: /مسودة/ })).toBeVisible();

  await page.getByRole("link", { name: "سجل الفواتير" }).click();
  await expect(page.getByText("لا توجد فواتير")).toBeVisible();
  await showDrafts(page);
  await page.getByRole("button", { name: "تعديل" }).click();
  await page.getByLabel("سعر الوحدة").fill("70.00");
  await page.getByRole("button", { name: "حفظ كمسودة" }).click();
  await expect(grandTotal(page)).toContainText("140.00");

  // Back leads to the drafts it came from, still a single one.
  await page.getByRole("button", { name: "رجوع" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "تعديل" }).click();
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(page.getByRole("heading", { name: /INV-000001/ })).toBeVisible();
  await expect(page.getByText("معدّلة")).toHaveCount(0);
  await showDrafts(page);
  await expect(page.getByText("لا توجد مسودات")).toBeVisible();
});

test("ينسخ فاتورة ثم يصدر النسخة من شاشة العرض", async ({ page }) => {
  await issueNew(page, "عميل", "50.00");
  await page.getByRole("link", { name: "سجل الفواتير" }).click();
  await page.getByRole("button", { name: "نسخ" }).click();
  await expect(page.getByRole("heading", { name: /مسودة/ })).toBeVisible();
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(page.getByRole("heading", { name: /INV-000002/ })).toBeVisible();
  await page.getByRole("link", { name: "سجل الفواتير" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
});

test("لا ينشئ مسودة ثانية عند الطباعة قبل الإصدار", async ({ page }) => {
  await fillInvoice(page, "عميل", "50.00");
  // The browser mock has no printer, so this also covers a failed print.
  await page.getByRole("button", { name: "طباعة" }).click();
  await expect(page.getByRole("heading", { name: /تعديل المسودة/ })).toBeVisible();
  await page.getByRole("button", { name: "طباعة" }).click();
  await expect(page.getByLabel("اسم العميل")).toHaveValue("عميل");

  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(page.getByRole("heading", { name: /INV-000001/ })).toBeVisible();
  await showDrafts(page);
  await expect(page.getByText("لا توجد مسودات")).toBeVisible();
});

test("لا يفتح فاتورة محذوفة أو غير موجودة للتعديل", async ({ page }) => {
  await issueNew(page, "عميل", "50.00");
  await page.getByRole("link", { name: "سجل الفواتير" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "حذف" }).click();
  await expect(page.getByText("لا توجد فواتير")).toBeVisible();

  await page.goto("/#/edit/1");
  await expect(page.getByText("الفاتورة في المحذوفات")).toBeVisible();
  await page.goto("/#/edit/99");
  await expect(page.getByText("الفاتورة غير موجودة")).toBeVisible();
});
