import { expect, test, type Page } from "@playwright/test";

/**
 * The history search and exports, the backup notice, adding a typed item to the
 * catalog, and the keyboard shortcuts.
 */

const ITEM = "ابحث عن صنف أو اكتب اسمًا جديدًا";
const DAY = 24 * 60 * 60 * 1000;

interface NewInvoice {
  customer: string;
  phone?: string;
  item?: string;
  date?: string;
}

async function issue(page: Page, { customer, phone, item = "بند", date }: NewInvoice) {
  await page.getByRole("link", { name: "فاتورة جديدة" }).click();
  await page.getByLabel("اسم العميل").fill(customer);
  if (phone) await page.getByLabel("رقم الهاتف").fill(phone);
  if (date) await page.getByLabel("تاريخ الفاتورة").fill(date);
  await page.getByPlaceholder(ITEM).first().fill(item);
  await page.getByLabel("سعر الوحدة").first().fill("10");
  await page.getByRole("button", { name: "إصدار الفاتورة" }).click();
  await expect(page.getByText("صادرة", { exact: true })).toBeVisible();
}

const openHistory = (page: Page) => page.getByRole("link", { name: "سجل الفواتير" }).click();
const rows = (page: Page) => page.locator("tbody tr");

/**
 * Answer the file dialogs, which the browser does not have.
 *
 * It is installed after the page has loaded, so the application itself has
 * already settled on the mock backend.
 */
async function answerDialogs(page: Page, path: string | null) {
  await page.evaluate((answer) => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: () => Promise.resolve(answer) } });
  }, path);
}

/** Start with a backup history; the products of the mock are months old. */
async function startWithBackups(
  page: Page,
  backups: { result: string; createdAt: string; error: string | null }[],
  updatedAt = new Date(0).toISOString(),
) {
  await page.addInitScript(
    ([attempts, updated]) => {
      const product = {
        id: 1,
        name: "صنف",
        sku: null,
        basePriceMinor: 100,
        deletedAt: null,
        createdAt: updated,
        updatedAt: updated,
      };
      localStorage.setItem(
        "ua-invoice-mock-state",
        JSON.stringify({
          products: [product],
          invoices: [],
          drafts: [],
          sequence: 1,
          backups: attempts,
        }),
      );
    },
    [backups, updatedAt] as const,
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "فاتورة جديدة" })).toBeVisible();
}

test.describe("سجل الفواتير", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("يبحث بالعميل والصنف والهاتف مهما اختلفت الكتابة", async ({ page }) => {
    await issue(page, { customer: "أحمد مصطفى", phone: "0100-123-4567", item: "مدرسة خشب" });
    await issue(page, { customer: "سارة", phone: "01119876543", item: "كرسي" });
    await openHistory(page);
    await expect(rows(page)).toHaveCount(2);

    const search = page.locator("#history-search");
    await search.fill("احمد");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("أحمد مصطفى");
    await expect(rows(page)).not.toContainText("الصنف:");

    // The row says which item matched, as nothing else in it does.
    await search.fill("مدرسه");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("الصنف: مدرسة خشب");

    await search.fill("٠١١١٩٨٧");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("سارة");
  });

  test("يصدّر نتائج البحث إلى Excel", async ({ page }) => {
    await issue(page, { customer: "عميل قديم", date: "2026-01-10" });
    await issue(page, { customer: "عميل جديد", date: "2026-02-10" });
    await issue(page, { customer: "عميل أحدث", date: "2026-02-20" });
    await openHistory(page);
    await page.locator("#history-from").fill("2026-02-01");
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first()).toContainText("عميل أحدث");

    const exportButton = page.getByRole("button", { name: "تصدير Excel" });
    await answerDialogs(page, "C:\\out\\invoices.xlsx");
    await exportButton.click();
    await expect(page.getByText("تم تصدير الفواتير إلى Excel، العدد: 2")).toBeVisible();

    // Nothing to export, nothing to click.
    await page.locator("#history-from").fill("2027-01-01");
    await expect(page.getByText("لا توجد فواتير")).toBeVisible();
    await expect(exportButton).toBeDisabled();
  });

  test("يصدّر الفواتير المحددة إلى PDF", async ({ page }) => {
    for (const customer of ["عميل أول", "عميل ثان", "عميل ثالث"]) await issue(page, { customer });
    await openHistory(page);
    await expect(rows(page)).toHaveCount(3);

    await page.getByLabel("تحديد كل الصفحة").check();
    await expect(page.getByText("الفواتير المحددة: 3")).toBeVisible();
    await page.getByLabel("تحديد INV-000002").uncheck();
    await expect(page.getByText("الفواتير المحددة: 2")).toBeVisible();
    await expect(page.getByLabel("تحديد كل الصفحة")).not.toBeChecked();

    // Closing the folder dialog changes nothing.
    await answerDialogs(page, null);
    await page.getByRole("button", { name: "تصدير PDF" }).click();
    await expect(page.getByText("الفواتير المحددة: 2")).toBeVisible();

    await answerDialogs(page, "C:\\out");
    await page.getByRole("button", { name: "تصدير PDF" }).click();
    await expect(page.getByText("تم إنشاء ملفات PDF، العدد: 2")).toBeVisible();
    await expect(page.getByText("الفواتير المحددة")).toHaveCount(0);

    // A selection never outlives the search it was made in.
    await page.getByLabel("تحديد INV-000001").check();
    await page.locator("#history-search").fill("ثالث");
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByText("الفواتير المحددة")).toHaveCount(0);
  });
});

test.describe("تنبيه النسخ الاحتياطي", () => {
  test("يعرض سبب فشل آخر نسخة ويختفي بعد نسخة ناجحة", async ({ page }) => {
    await startWithBackups(page, [
      { result: "failed", createdAt: new Date().toISOString(), error: "القرص غير موجود" },
    ]);
    const notice = page.getByRole("alert").filter({ hasText: "فشلت آخر محاولة نسخ احتياطي" });
    await expect(notice).toContainText("القرص غير موجود");

    await notice.getByRole("button", { name: "نسخ احتياطي الآن" }).click();
    await expect(page.getByText("تم إنشاء النسخة الاحتياطية")).toBeVisible();
    await expect(notice).toHaveCount(0);
  });

  test("ينبّه إلى نسخة قديمة فقط إذا تغيّرت البيانات بعدها", async ({ page, context }) => {
    const old = new Date(Date.now() - 10 * DAY).toISOString();
    const recent = new Date(Date.now() - DAY).toISOString();
    const success = [{ result: "success", createdAt: old, error: null }];
    const text = "توجد بيانات جديدة لم تُنسخ احتياطيًا";

    await startWithBackups(page, success, recent);
    await expect(page.getByText(text)).toBeVisible();
    await page.getByRole("button", { name: "لاحقًا" }).click();
    await expect(page.getByText(text)).toHaveCount(0);

    const unchanged = await context.newPage();
    await startWithBackups(unchanged, success);
    await unchanged.waitForTimeout(300);
    await expect(unchanged.getByText(text)).toHaveCount(0);
  });
});

test("يضيف صنفًا مكتوبًا في الفاتورة إلى الأصناف مرة واحدة", async ({ page }) => {
  await page.goto("/");
  const name = page.getByPlaceholder(ITEM).first();
  const add = page.getByRole("button", { name: "إضافة إلى الأصناف" });
  await expect(add).toHaveCount(0);

  await name.fill("مدرسة خشب");
  await add.click();
  await expect(page.getByText("اكتب سعر وحدة صحيحًا قبل إضافة الصنف")).toBeVisible();

  await page.getByLabel("سعر الوحدة").first().fill("45.50");
  await add.click();
  await expect(page.getByText("تمت إضافة «مدرسة خشب» إلى الأصناف")).toBeVisible();
  await expect(add).toHaveCount(0);

  // Typed again in another spelling, at another price: it is the same item.
  await page.getByRole("button", { name: "بند جديد" }).click();
  await page.getByPlaceholder(ITEM).nth(1).fill("مدرسه خشب");
  await page.getByLabel("سعر الوحدة").nth(1).fill("99");
  await add.click();
  await expect(page.getByText("موجود بالفعل في الأصناف")).toBeVisible();
  await expect(page.getByLabel("سعر الوحدة").nth(1)).toHaveValue("99");

  await page.getByRole("link", { name: "الأصناف" }).click();
  await page.getByLabel("بحث الأصناف").fill("مدرسة");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("45.50");
});

test("يقرأ الفاصلة العشرية العربية في الفاتورة وفي الأصناف", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder(ITEM).first().fill("بند");
  await page.getByLabel("سعر الوحدة").first().fill("١٢٫٥٠");
  // The line total is worked out on screen, the grand total by the backend.
  await expect(page.locator(".sheet__total")).toHaveText("12.50 EGP");
  await expect(page.locator(".totals__stat--total")).toContainText("12.50 EGP");

  await page.getByRole("link", { name: "الأصناف" }).click();
  await page.getByRole("button", { name: "صنف جديد" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("اسم الصنف").fill("صنف بفاصلة");
  await dialog.getByLabel("السعر").fill("12,75");
  await dialog.getByRole("button", { name: "حفظ" }).click();
  await page.getByLabel("بحث الأصناف").fill("صنف بفاصلة");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("12.75");
});

test.describe("اختصارات لوحة المفاتيح", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("يضيف سطرًا وينقل المؤشر إليه دون اختيار صنف", async ({ page }) => {
    const names = page.getByPlaceholder(ITEM);
    await names.first().fill("حليب");
    await expect(page.locator(".combobox__list").first()).toBeVisible();
    await page.keyboard.press("Control+Enter");

    await expect(names).toHaveCount(2);
    await expect(names.nth(1)).toBeFocused();
    await expect(names.first()).toHaveValue("حليب");
  });

  test("يحفظ المسودة ثم يبدأ فاتورة جديدة", async ({ page }) => {
    await page.getByLabel("اسم العميل").fill("عميل");
    await page.getByPlaceholder(ITEM).first().fill("بند");
    await page.getByLabel("سعر الوحدة").first().fill("10");

    // The dialog on top is what the user is working in, so nothing is saved.
    await page.getByRole("button", { name: "معاينة الفاتورة" }).click();
    await page.keyboard.press("Control+s");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "فاتورة جديدة" })).toBeVisible();

    await page.keyboard.press("Control+s");
    await expect(page.getByText("تم حفظ المسودة")).toBeVisible();
    await expect(page.getByRole("heading", { name: /مسودة-1/ })).toBeVisible();

    await page.keyboard.press("Control+n");
    await expect(page.getByRole("heading", { name: "فاتورة جديدة" })).toBeVisible();
    await expect(page.getByLabel("اسم العميل")).toHaveValue("");
  });
});
