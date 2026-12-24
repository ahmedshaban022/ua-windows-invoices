//! Invoicing service (FR-01, FR-06, FR-08).
//!
//! Issuing an invoice allocates a permanent number from a durable counter
//! **inside the same transaction** as the invoice insert, and captures the
//! seller/brand snapshot so later setting changes cannot rewrite history.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::{digits_only, now};
use crate::domain::arabic::normalize_search;
use crate::domain::error::{AppError, AppResult};
use crate::domain::invoice::{compute_invoice, DiscountInput, InvoiceLineInput, SellerSnapshot};
use crate::domain::money::Currency;
use crate::domain::numbering::{draft_identifier, format_invoice_number};

/// Invoice status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InvoiceStatus {
    Draft,
    Issued,
}

impl InvoiceStatus {
    /// The value stored in the database.
    pub fn as_str(self) -> &'static str {
        match self {
            InvoiceStatus::Draft => "draft",
            InvoiceStatus::Issued => "issued",
        }
    }

    fn parse(text: &str) -> Self {
        match text {
            "issued" => InvoiceStatus::Issued,
            _ => InvoiceStatus::Draft,
        }
    }
}

/// A stored invoice line.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLine {
    pub id: i64,
    pub product_id: Option<i64>,
    pub name: String,
    pub quantity_thousandths: i64,
    pub quantity_display: String,
    pub unit_price_minor: i64,
    pub line_total_minor: i64,
    pub sort_order: i32,
}

/// A stored invoice.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Invoice {
    pub id: i64,
    pub invoice_number: Option<String>,
    /// The identifier shown to the user; a provisional id for drafts.
    pub display_number: String,
    pub invoice_date: String,
    pub customer_name: String,
    pub customer_phone: Option<String>,
    pub notes: Option<String>,
    /// The custom terms (بنود) the user attached to this invoice.
    pub terms: Vec<String>,
    pub status: InvoiceStatus,
    pub seller_snapshot: SellerSnapshot,
    /// How the discount was expressed: "amount" or "percent".
    pub discount_kind: String,
    /// The value the user typed: minor units for an amount, hundredths of a
    /// percent for a percentage.
    pub discount_value: i64,
    /// The discount that was applied, in minor units.
    pub discount_minor: i64,
    /// The amount due: the subtotal minus the discount.
    pub total_minor: i64,
    pub lines: Vec<StoredLine>,
    pub deleted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// When the invoice was last corrected after it was issued, if ever.
    pub edited_at: Option<String>,
}

/// Fields the user supplies when creating or issuing an invoice.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceInput {
    pub invoice_date: String,
    pub customer_name: String,
    #[serde(default)]
    pub customer_phone: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// The custom terms (بنود) to print at the end of the invoice. Optional,
    /// and more than one may be chosen.
    #[serde(default)]
    pub terms: Vec<String>,
    /// The discount applied to the whole invoice. Optional.
    #[serde(default)]
    pub discount: Option<DiscountInput>,
    pub lines: Vec<InvoiceLineInput>,
}

impl InvoiceInput {
    fn validate(&self) -> AppResult<()> {
        let name = self.customer_name.trim();
        if name.is_empty() {
            return Err(AppError::validation("اسم العميل مطلوب"));
        }
        if name.chars().count() > 300 {
            return Err(AppError::validation("اسم العميل طويل جدًا"));
        }
        if self.invoice_date.trim().is_empty() {
            return Err(AppError::validation("تاريخ الفاتورة مطلوب"));
        }
        if let Some(phone) = &self.customer_phone {
            let digits = phone.chars().filter(|c| c.is_ascii_digit()).count();
            if digits == 0 {
                return Err(AppError::validation("رقم الهاتف غير صحيح"));
            }
        }
        for term in &self.terms {
            if term.trim().chars().count() > 300 {
                return Err(AppError::validation("نص البند طويل جدًا"));
            }
        }
        Ok(())
    }
}

/// The terms of an invoice, cleaned and ready to store.
fn clean_terms(terms: &[String]) -> Vec<String> {
    terms
        .iter()
        .map(|term| term.trim().to_string())
        .filter(|term| !term.is_empty())
        .collect()
}

/// A page of invoices.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoicePage {
    pub items: Vec<Invoice>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

/// Filter for the invoice history screen (FR-06).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceFilter {
    #[serde(default)]
    pub query: String,
    /// Which invoices to list. The history shows the issued ones by default.
    #[serde(default)]
    pub status: Option<InvoiceStatus>,
    #[serde(default)]
    pub date_from: Option<String>,
    #[serde(default)]
    pub date_to: Option<String>,
    #[serde(default)]
    pub page: Option<i64>,
    #[serde(default)]
    pub page_size: Option<i64>,
}

/// Create a draft invoice. Drafts hold no permanent number (FR-08).
pub fn create_draft(
    conn: &Connection,
    input: &InvoiceInput,
    currency: &Currency,
    seller: &SellerSnapshot,
) -> AppResult<Invoice> {
    input.validate()?;
    let discount = crate::domain::invoice::Discount::parse(input.discount.as_ref(), currency)?;
    let computed = compute_invoice(&input.lines, &discount, currency)?;
    let timestamp = now();
    let seller_json = serde_json::to_string(seller)?;

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO invoices(invoice_number, invoice_date, customer_name, customer_phone, notes,
             terms_json, status, seller_snapshot_json, total_minor, created_at, updated_at,
             discount_kind, discount_value, discount_minor)
         VALUES (NULL, ?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?7, ?8, ?8, ?9, ?10, ?11)",
        params![
            input.invoice_date.trim(),
            input.customer_name.trim(),
            input
                .customer_phone
                .as_ref()
                .map(|p| p.trim())
                .filter(|p| !p.is_empty()),
            input
                .notes
                .as_ref()
                .map(|n| n.trim())
                .filter(|n| !n.is_empty()),
            serde_json::to_string(&clean_terms(&input.terms))?,
            seller_json,
            computed.total_minor,
            timestamp,
            computed.discount_kind,
            computed.discount_value,
            computed.discount_minor,
        ],
    )?;
    let invoice_id = tx.last_insert_rowid();

    insert_lines(&tx, invoice_id, &computed)?;
    tx.commit()?;

    get(conn, invoice_id)?.ok_or_else(|| AppError::internal("تعذّر إنشاء الفاتورة"))
}

/// Issue a draft: allocate a permanent number and freeze the snapshot.
pub fn issue(
    conn: &Connection,
    invoice_id: i64,
    _currency: &Currency,
    seller: &SellerSnapshot,
) -> AppResult<Invoice> {
    let seller_json = serde_json::to_string(seller)?;
    let tx = conn.unchecked_transaction()?;

    // Ensure the invoice exists and is still a draft.
    let status: Option<String> = tx
        .query_row(
            "SELECT status FROM invoices WHERE id = ?1 AND deleted_at IS NULL",
            [invoice_id],
            |row| row.get(0),
        )
        .optional()?;
    match status {
        None => {
            return Err(AppError::not_found("الفاتورة غير موجودة"));
        }
        Some(s) if s == "issued" => {
            return Err(AppError::conflict("الفاتورة صادرة بالفعل"));
        }
        _ => {}
    }

    // Allocate the number atomically with the issue.
    let sequence: i64 = tx.query_row(
        "UPDATE invoice_number_sequence SET value = value + 1 WHERE name = 'invoices' RETURNING value",
        [],
        |row| row.get(0),
    )?;
    let invoice_number = format_invoice_number(sequence);

    tx.execute(
        "UPDATE invoices SET invoice_number = ?2, status = 'issued',
             seller_snapshot_json = ?3, updated_at = ?4
         WHERE id = ?1",
        params![invoice_id, invoice_number, seller_json, now()],
    )?;
    tx.commit()?;

    get(conn, invoice_id)?.ok_or_else(|| AppError::internal("تعذّر إصدار الفاتورة"))
}

/// Update a draft in place.
pub fn update_draft(
    conn: &Connection,
    invoice_id: i64,
    input: &InvoiceInput,
    currency: &Currency,
) -> AppResult<Invoice> {
    overwrite(conn, invoice_id, input, currency, InvoiceStatus::Draft)
}

/// Correct an issued invoice in place.
///
/// The invoice keeps its number, its issue-time seller snapshot and its
/// creation time; only what the user typed is replaced. `edited_at` records
/// that the invoice no longer reads as it was issued.
pub fn update_issued(
    conn: &Connection,
    invoice_id: i64,
    input: &InvoiceInput,
    currency: &Currency,
) -> AppResult<Invoice> {
    overwrite(conn, invoice_id, input, currency, InvoiceStatus::Issued)
}

/// Replace the user-supplied part of an invoice that is in the `expected`
/// status, lines included, in one transaction.
fn overwrite(
    conn: &Connection,
    invoice_id: i64,
    input: &InvoiceInput,
    currency: &Currency,
    expected: InvoiceStatus,
) -> AppResult<Invoice> {
    input.validate()?;
    let discount = crate::domain::invoice::Discount::parse(input.discount.as_ref(), currency)?;
    let computed = compute_invoice(&input.lines, &discount, currency)?;
    let timestamp = now();

    let tx = conn.unchecked_transaction()?;
    let status: Option<String> = tx
        .query_row(
            "SELECT status FROM invoices WHERE id = ?1 AND deleted_at IS NULL",
            [invoice_id],
            |row| row.get(0),
        )
        .optional()?;
    let status = status
        .map(|text| InvoiceStatus::parse(&text))
        .ok_or_else(|| AppError::not_found("الفاتورة غير موجودة"))?;
    if status != expected {
        return Err(AppError::conflict(match status {
            InvoiceStatus::Issued => "الفاتورة صادرة بالفعل، افتحها من السجل لتعديلها",
            InvoiceStatus::Draft => "الفاتورة ما زالت مسودة ولم تصدر بعد",
        }));
    }
    let edited_at = (expected == InvoiceStatus::Issued).then(|| timestamp.clone());

    tx.execute(
        "UPDATE invoices SET invoice_date = ?2, customer_name = ?3, customer_phone = ?4,
             notes = ?5, terms_json = ?6, total_minor = ?7, updated_at = ?8,
             discount_kind = ?9, discount_value = ?10, discount_minor = ?11, edited_at = ?12
         WHERE id = ?1",
        params![
            invoice_id,
            input.invoice_date.trim(),
            input.customer_name.trim(),
            input
                .customer_phone
                .as_ref()
                .map(|p| p.trim())
                .filter(|p| !p.is_empty()),
            input
                .notes
                .as_ref()
                .map(|n| n.trim())
                .filter(|n| !n.is_empty()),
            serde_json::to_string(&clean_terms(&input.terms))?,
            computed.total_minor,
            timestamp,
            computed.discount_kind,
            computed.discount_value,
            computed.discount_minor,
            edited_at,
        ],
    )?;
    tx.execute(
        "DELETE FROM invoice_items WHERE invoice_id = ?1",
        [invoice_id],
    )?;
    insert_lines(&tx, invoice_id, &computed)?;
    tx.commit()?;

    get(conn, invoice_id)?.ok_or_else(|| AppError::internal("تعذّر تحديث الفاتورة"))
}

fn insert_lines(
    conn: &Connection,
    invoice_id: i64,
    computed: &crate::domain::invoice::ComputedInvoice,
) -> AppResult<()> {
    for line in &computed.lines {
        conn.execute(
            "INSERT INTO invoice_items(invoice_id, product_id, name_snapshot, quantity_thousandths,
                 unit_price_minor, line_total_minor, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                invoice_id,
                line.product_id,
                line.name,
                line.quantity_thousandths,
                line.unit_price_minor,
                line.line_total_minor,
                line.sort_order,
            ],
        )?;
    }
    Ok(())
}

/// Fetch one invoice with its lines.
pub fn get(conn: &Connection, id: i64) -> AppResult<Option<Invoice>> {
    let invoice = conn
        .query_row(
            "SELECT id, invoice_number, invoice_date, customer_name, customer_phone, notes,
                    terms_json, status, seller_snapshot_json, total_minor, deleted_at, created_at, updated_at,
                    discount_kind, discount_value, discount_minor, edited_at
             FROM invoices WHERE id = ?1",
            [id],
            map_invoice,
        )
        .optional()?;
    match invoice {
        Some(mut invoice) => {
            invoice.lines = load_lines(conn, id)?;
            Ok(Some(invoice))
        }
        None => Ok(None),
    }
}

fn load_lines(conn: &Connection, invoice_id: i64) -> AppResult<Vec<StoredLine>> {
    let mut stmt = conn.prepare(
        "SELECT id, product_id, name_snapshot, quantity_thousandths, unit_price_minor,
                line_total_minor, sort_order
         FROM invoice_items WHERE invoice_id = ?1 ORDER BY sort_order ASC",
    )?;
    let lines = stmt
        .query_map([invoice_id], |row| {
            let quantity_thousandths: i64 = row.get(3)?;
            Ok(StoredLine {
                id: row.get(0)?,
                product_id: row.get(1)?,
                name: row.get(2)?,
                quantity_thousandths,
                quantity_display: format_quantity(quantity_thousandths),
                unit_price_minor: row.get(4)?,
                line_total_minor: row.get(5)?,
                sort_order: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(lines)
}

fn format_quantity(thousandths: i64) -> String {
    let major = thousandths / 1000;
    let frac = thousandths % 1000;
    if frac == 0 {
        format!("{major}")
    } else if frac % 100 == 0 {
        format!("{major}.{}", frac / 100)
    } else if frac % 10 == 0 {
        format!("{major}.{:02}", frac / 10)
    } else {
        format!("{major}.{frac:03}")
    }
}

fn map_invoice(row: &rusqlite::Row<'_>) -> rusqlite::Result<Invoice> {
    let id: i64 = row.get(0)?;
    let invoice_number: Option<String> = row.get(1)?;
    let status_text: String = row.get(7)?;
    let seller_json: String = row.get(8)?;
    let terms_json: String = row.get(6)?;
    let seller_snapshot: SellerSnapshot = serde_json::from_str(&seller_json).unwrap_or_default();
    let display_number = invoice_number
        .clone()
        .unwrap_or_else(|| draft_identifier(id));
    let terms: Vec<String> = serde_json::from_str(&terms_json).unwrap_or_default();

    Ok(Invoice {
        id,
        invoice_number,
        display_number,
        invoice_date: row.get(2)?,
        customer_name: row.get(3)?,
        customer_phone: row.get(4)?,
        notes: row.get(5)?,
        terms,
        status: InvoiceStatus::parse(&status_text),
        seller_snapshot,
        discount_kind: row.get(13)?,
        discount_value: row.get(14)?,
        discount_minor: row.get(15)?,
        total_minor: row.get(9)?,
        lines: Vec::new(),
        deleted_at: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        edited_at: row.get(16)?,
    })
}

/// Search the invoice history.
pub fn list(conn: &Connection, filter: &InvoiceFilter) -> AppResult<InvoicePage> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(25).clamp(1, 200);
    let (where_sql, params) = build_where(filter);

    let total_sql = format!("SELECT COUNT(*) FROM invoices {where_sql}");
    let mut count_stmt = conn.prepare(&total_sql)?;
    let total: i64 =
        count_stmt.query_row(rusqlite::params_from_iter(params.iter()), |r| r.get(0))?;

    let list_sql = format!(
        "SELECT id, invoice_number, invoice_date, customer_name, customer_phone, notes,
                terms_json, status, seller_snapshot_json, total_minor, deleted_at, created_at, updated_at,
                discount_kind, discount_value, discount_minor, edited_at
         FROM invoices {where_sql}
         ORDER BY invoice_date DESC, id DESC LIMIT ? OFFSET ?"
    );
    let mut list_params = params.clone();
    list_params.push(rusqlite::types::Value::Integer(page_size));
    list_params.push(rusqlite::types::Value::Integer((page - 1) * page_size));

    let mut stmt = conn.prepare(&list_sql)?;
    let mut items = stmt
        .query_map(rusqlite::params_from_iter(list_params.iter()), map_invoice)?
        .collect::<Result<Vec<_>, _>>()?;

    for invoice in items.iter_mut() {
        invoice.lines = load_lines(conn, invoice.id)?;
    }

    Ok(InvoicePage {
        items,
        total,
        page,
        page_size,
    })
}

/// Every invoice the filter matches, newest first and without paging.
///
/// The lines are not loaded: the history export needs the totals only.
pub fn find_all(conn: &Connection, filter: &InvoiceFilter) -> AppResult<Vec<Invoice>> {
    let (where_sql, params) = build_where(filter);
    let mut stmt = conn.prepare(&format!(
        "SELECT id, invoice_number, invoice_date, customer_name, customer_phone, notes,
                terms_json, status, seller_snapshot_json, total_minor, deleted_at, created_at, updated_at,
                discount_kind, discount_value, discount_minor, edited_at
         FROM invoices {where_sql}
         ORDER BY invoice_date DESC, id DESC"
    ))?;
    let invoices = stmt
        .query_map(rusqlite::params_from_iter(params.iter()), map_invoice)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(invoices)
}

/// The fewest digits that are searched for as a part of a phone number. A
/// shorter number would match nearly every phone in the history.
const MIN_PHONE_DIGITS: usize = 3;

/// The query as a phone number, when that is what it looks like.
fn phone_query(query: &str) -> Option<String> {
    let looks_like_phone = query
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, ' ' | '-' | '+' | '(' | ')'));
    let digits = digits_only(query);
    (looks_like_phone && digits.len() >= MIN_PHONE_DIGITS).then_some(digits)
}

/// The WHERE clause of the history filter, with its parameters.
///
/// The text is looked for in the customer name, the invoice number, the names
/// of the items and, when it is a number, the customer's phone.
fn build_where(filter: &InvoiceFilter) -> (String, Vec<rusqlite::types::Value>) {
    use rusqlite::types::Value;

    let status = filter.status.unwrap_or(InvoiceStatus::Issued);
    let mut clause = "WHERE deleted_at IS NULL AND status = ?1".to_string();
    let mut params = vec![Value::Text(status.as_str().to_string())];

    let query = normalize_search(&filter.query);
    if !query.is_empty() {
        let phone = phone_query(&query);
        params.push(Value::Text(query));
        // `instr` rather than `LIKE`: the text has no wildcards to escape.
        clause.push_str(
            " AND (instr(normalize_search(customer_name), ?2) > 0
                   OR instr(normalize_search(invoice_number), ?2) > 0
                   OR EXISTS (SELECT 1 FROM invoice_items
                              WHERE invoice_items.invoice_id = invoices.id
                                AND instr(normalize_search(name_snapshot), ?2) > 0)",
        );
        if let Some(digits) = phone {
            params.push(Value::Text(digits));
            clause.push_str(" OR instr(digits_only(customer_phone), ?3) > 0");
        }
        clause.push(')');
    }

    let dates = build_date_clause(filter, &mut params);
    clause.push_str(&dates);
    (clause, params)
}

fn build_date_clause(filter: &InvoiceFilter, params: &mut Vec<rusqlite::types::Value>) -> String {
    let mut clause = String::new();
    if let Some(from) = filter.date_from.as_ref().filter(|d| !d.trim().is_empty()) {
        params.push(rusqlite::types::Value::Text(from.trim().to_string()));
        clause.push_str(&format!(" AND invoice_date >= ?{}", params.len()));
    }
    if let Some(to) = filter.date_to.as_ref().filter(|d| !d.trim().is_empty()) {
        params.push(rusqlite::types::Value::Text(to.trim().to_string()));
        clause.push_str(&format!(" AND invoice_date <= ?{}", params.len()));
    }
    clause
}

/// Soft-delete an issued invoice (FR-06). The number is never reused.
pub fn soft_delete(conn: &Connection, id: i64) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE invoices SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
        params![id, now()],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("الفاتورة غير موجودة"));
    }
    Ok(())
}

/// Restore a soft-deleted invoice.
pub fn restore(conn: &Connection, id: i64) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE invoices SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL",
        params![id, now()],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("لا توجد فاتورة محذوفة بهذا المعرّف"));
    }
    Ok(())
}

/// Permanently delete an invoice and its lines.
pub fn purge(conn: &Connection, id: i64) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM invoice_items WHERE invoice_id = ?1", [id])?;
    let changed = tx.execute("DELETE FROM invoices WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(AppError::not_found("الفاتورة غير موجودة"));
    }
    tx.commit()?;
    Ok(())
}

/// List soft-deleted invoices (the Trash screen).
pub fn list_trashed(conn: &Connection) -> AppResult<Vec<Invoice>> {
    let mut stmt = conn.prepare(
        "SELECT id, invoice_number, invoice_date, customer_name, customer_phone, notes,
                terms_json, status, seller_snapshot_json, total_minor, deleted_at, created_at, updated_at,
                discount_kind, discount_value, discount_minor, edited_at
         FROM invoices WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC",
    )?;
    let mut items = stmt
        .query_map([], map_invoice)?
        .collect::<Result<Vec<_>, _>>()?;
    for invoice in items.iter_mut() {
        invoice.lines = load_lines(conn, invoice.id)?;
    }
    Ok(items)
}

/// Duplicate an invoice as a new draft (FR-06). The source is untouched and
/// the copy gets a fresh date and, on issue, a fresh number.
pub fn duplicate_as_new(
    conn: &Connection,
    id: i64,
    currency: &Currency,
    seller: &SellerSnapshot,
) -> AppResult<Invoice> {
    let source = get(conn, id)?.ok_or_else(|| AppError::not_found("الفاتورة غير موجودة"))?;
    let timestamp = now();
    let seller_json = serde_json::to_string(seller)?;

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO invoices(invoice_number, invoice_date, customer_name, customer_phone, notes,
             terms_json, status, seller_snapshot_json, total_minor, created_at, updated_at,
             discount_kind, discount_value, discount_minor)
         VALUES (NULL, ?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?7, ?8, ?8, ?9, ?10, ?11)",
        params![
            chrono::Local::now().format("%Y-%m-%d").to_string(),
            source.customer_name,
            source.customer_phone,
            source.notes,
            serde_json::to_string(&source.terms)?,
            seller_json,
            source.total_minor,
            timestamp,
            source.discount_kind,
            source.discount_value,
            source.discount_minor,
        ],
    )?;
    let new_id = tx.last_insert_rowid();

    for line in &source.lines {
        tx.execute(
            "INSERT INTO invoice_items(invoice_id, product_id, name_snapshot, quantity_thousandths,
                 unit_price_minor, line_total_minor, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                new_id,
                line.product_id,
                line.name,
                line.quantity_thousandths,
                line.unit_price_minor,
                line.line_total_minor,
                line.sort_order,
            ],
        )?;
    }
    tx.commit()?;
    let _ = currency;

    get(conn, new_id)?.ok_or_else(|| AppError::internal("تعذّر نسخ الفاتورة"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;
    use crate::domain::invoice::InvoiceLineInput;
    use crate::services::settings::AppSettings;

    fn line(name: &str, qty: &str, price: &str) -> InvoiceLineInput {
        InvoiceLineInput {
            product_id: None,
            name: name.into(),
            quantity: qty.into(),
            unit_price: price.into(),
        }
    }

    fn input() -> InvoiceInput {
        InvoiceInput {
            invoice_date: "2026-10-29".into(),
            customer_name: "عميل تجريبي".into(),
            customer_phone: Some("01001234567".into()),
            notes: None,
            terms: Vec::new(),
            discount: None,
            lines: vec![line("حليب", "2", "25.00")],
        }
    }

    fn seller() -> SellerSnapshot {
        let settings = AppSettings::default();
        SellerSnapshot {
            company_name: settings.company_name,
            company_phone: settings.company_phone,
            company_address: settings.company_address,
            logo_svg: settings.logo_svg,
            brand_color: settings.brand_color,
            currency_code: settings.currency_code,
            currency_exponent: settings.currency_exponent,
            date_format: settings.date_format,
        }
    }

    #[test]
    fn draft_has_no_permanent_number() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        assert!(draft.invoice_number.is_none());
        assert_eq!(draft.status, InvoiceStatus::Draft);
        assert!(draft.display_number.starts_with("مسودة-"));
    }

    #[test]
    fn issuing_allocates_sequential_numbers() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let issued = issue(&conn, draft.id, &egp, &seller()).unwrap();
        assert_eq!(issued.invoice_number.as_deref(), Some("INV-000001"));
        assert_eq!(issued.status, InvoiceStatus::Issued);

        let second = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let issued2 = issue(&conn, second.id, &egp, &seller()).unwrap();
        assert_eq!(issued2.invoice_number.as_deref(), Some("INV-000002"));
    }

    #[test]
    fn issuing_twice_is_rejected() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        issue(&conn, draft.id, &egp, &seller()).unwrap();
        assert!(issue(&conn, draft.id, &egp, &seller()).is_err());
    }

    #[test]
    fn deleted_numbers_are_not_reused() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let issued = issue(&conn, draft.id, &egp, &seller()).unwrap();
        soft_delete(&conn, issued.id).unwrap();

        let next = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let issued_next = issue(&conn, next.id, &egp, &seller()).unwrap();
        assert_eq!(issued_next.invoice_number.as_deref(), Some("INV-000002"));
    }

    #[test]
    fn snapshot_survives_product_and_settings_changes() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let product = crate::services::catalog::create(
            &conn,
            &crate::services::catalog::ProductInput {
                name: "حليب".into(),
                base_price_minor: 2500,
                sku: None,
            },
        )
        .unwrap();

        let mut input = input();
        input.lines[0].product_id = Some(product.id);
        let draft = create_draft(&conn, &input, &egp, &seller()).unwrap();
        let issued = issue(&conn, draft.id, &egp, &seller()).unwrap();

        // Change the product and the seller identity afterwards.
        crate::services::catalog::soft_delete(&conn, product.id).unwrap();
        let mut changed_seller = seller();
        changed_seller.company_name = "شركة أخرى".into();

        let reopened = get(&conn, issued.id).unwrap().unwrap();
        assert_eq!(reopened.lines[0].name, "حليب");
        assert_eq!(reopened.lines[0].unit_price_minor, 2500);
        // The company name was never filled in, so nothing was captured.
        assert_eq!(reopened.seller_snapshot.company_name, "");
    }

    #[test]
    fn stores_the_selected_terms_on_the_invoice() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let mut input = input();
        input.terms = vec![
            "حقوق النشر محفوظة".to_string(),
            "   ".to_string(),
            "ضمان شركة الأبنودي لمدة ثلاث أعوام".to_string(),
        ];

        let draft = create_draft(&conn, &input, &egp, &seller()).unwrap();
        assert_eq!(draft.terms.len(), 2);
        assert_eq!(draft.terms[0], "حقوق النشر محفوظة");

        let reopened = get(&conn, draft.id).unwrap().unwrap();
        assert_eq!(reopened.terms.len(), 2);
        assert_eq!(reopened.terms[1], "ضمان شركة الأبنودي لمدة ثلاث أعوام");
    }

    #[test]
    fn an_invoice_without_terms_has_none() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        assert!(draft.terms.is_empty());
    }

    #[test]
    fn stores_the_discount_on_the_invoice() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let mut input = input();
        input.discount = Some(DiscountInput {
            kind: "percent".into(),
            value: "10".into(),
        });

        let draft = create_draft(&conn, &input, &egp, &seller()).unwrap();
        // The line total is 50.00, so 10% is 5.00 and 45.00 is due.
        assert_eq!(draft.discount_kind, "percent");
        assert_eq!(draft.discount_value, 1000);
        assert_eq!(draft.discount_minor, 500);
        assert_eq!(draft.total_minor, 4500);

        let reopened = get(&conn, draft.id).unwrap().unwrap();
        assert_eq!(reopened.discount_minor, 500);
        assert_eq!(reopened.total_minor, 4500);
    }

    #[test]
    fn an_invoice_without_a_discount_has_none() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        assert_eq!(draft.discount_minor, 0);
        assert_eq!(draft.total_minor, 5000);
    }

    #[test]
    fn a_duplicate_keeps_the_discount() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let mut input = input();
        input.discount = Some(DiscountInput {
            kind: "amount".into(),
            value: "5.00".into(),
        });
        let draft = create_draft(&conn, &input, &egp, &seller()).unwrap();
        let issued = issue(&conn, draft.id, &egp, &seller()).unwrap();

        let copy = duplicate_as_new(&conn, issued.id, &egp, &seller()).unwrap();
        assert_eq!(copy.discount_kind, "amount");
        assert_eq!(copy.discount_minor, 500);
        assert_eq!(copy.total_minor, 4500);
    }

    #[test]
    fn duplicate_creates_new_draft_and_keeps_source() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let issued = issue(&conn, draft.id, &egp, &seller()).unwrap();

        let copy = duplicate_as_new(&conn, issued.id, &egp, &seller()).unwrap();
        assert_eq!(copy.status, InvoiceStatus::Draft);
        assert!(copy.invoice_number.is_none());
        assert_eq!(copy.lines.len(), 1);
        assert_eq!(copy.lines[0].name, issued.lines[0].name);

        // The source is untouched.
        let source = get(&conn, issued.id).unwrap().unwrap();
        assert_eq!(source.status, InvoiceStatus::Issued);
        assert_eq!(source.invoice_number.as_deref(), Some("INV-000001"));
    }

    #[test]
    fn search_filters_by_customer_and_number() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let mut first = input();
        first.customer_name = "محمد أحمد".into();
        let draft = create_draft(&conn, &first, &egp, &seller()).unwrap();
        issue(&conn, draft.id, &egp, &seller()).unwrap();

        let page = list(
            &conn,
            &InvoiceFilter {
                query: "محمد".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 1);

        let page = list(
            &conn,
            &InvoiceFilter {
                query: "INV-000001".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 1);

        let page = list(&conn, &InvoiceFilter::default()).unwrap();
        assert_eq!(page.total, 1);
    }

    /// Issue an invoice for the search tests and return it.
    fn issue_for(
        conn: &Connection,
        customer: &str,
        phone: &str,
        item: &str,
        date: &str,
    ) -> Invoice {
        let egp = Currency::egp();
        let mut input = input();
        input.customer_name = customer.into();
        input.customer_phone = Some(phone.into());
        input.invoice_date = date.into();
        input.lines = vec![line("بند ثابت", "1", "10"), line(item, "1", "20")];
        let draft = create_draft(conn, &input, &egp, &seller()).unwrap();
        issue(conn, draft.id, &egp, &seller()).unwrap()
    }

    /// The customers the history finds for a query.
    fn found(conn: &Connection, query: &str) -> Vec<String> {
        let filter = InvoiceFilter {
            query: query.into(),
            ..Default::default()
        };
        let page = list(conn, &filter).unwrap();
        assert_eq!(page.total as usize, page.items.len());
        page.items.into_iter().map(|i| i.customer_name).collect()
    }

    #[test]
    fn history_search_ignores_arabic_spelling_variants() {
        let conn = open_in_memory().unwrap();
        issue_for(&conn, "أحمد مصطفى", "01001234567", "مدرسة", "2026-10-01");
        issue_for(&conn, "سارة", "01119876543", "كرسي", "2026-10-02");

        for query in ["احمد", "آحمد", "أَحْمَد", "مصطفي", "  احمد   مصطفى "]
        {
            assert_eq!(found(&conn, query), ["أحمد مصطفى"], "query {query}");
        }
        assert_eq!(found(&conn, "inv-٠٠٠٠٠٢"), ["سارة"]);
    }

    #[test]
    fn history_search_finds_an_item_once_per_invoice() {
        let conn = open_in_memory().unwrap();
        issue_for(&conn, "عميل أول", "01001234567", "مدرسة خشب", "2026-10-01");
        issue_for(&conn, "عميل ثان", "01119876543", "كرسي", "2026-10-02");

        assert_eq!(found(&conn, "مدرسه"), ["عميل أول"]);
        // Both invoices carry this one; each is listed a single time.
        assert_eq!(found(&conn, "بند ثابت"), ["عميل ثان", "عميل أول"]);
    }

    #[test]
    fn history_search_finds_a_phone_however_it_is_typed() {
        let conn = open_in_memory().unwrap();
        issue_for(&conn, "عميل أول", "0100-123 4567", "أ", "2026-10-01");
        issue_for(&conn, "عميل ثان", "01119876543", "ب", "2026-10-02");

        for query in ["01001234567", "0100 123", "٠١٠٠١٢٣", "4567"] {
            assert_eq!(found(&conn, query), ["عميل أول"], "query {query}");
        }
        // Too short to be a phone, and no invoice number carries it either.
        assert!(found(&conn, "98").is_empty());
    }

    #[test]
    fn history_search_takes_wildcards_literally() {
        let conn = open_in_memory().unwrap();
        issue_for(&conn, "خصم 50% نقدا", "01001234567", "أ", "2026-10-01");
        issue_for(&conn, "عميل عادي", "01119876543", "ب", "2026-10-02");

        assert_eq!(found(&conn, "50%"), ["خصم 50% نقدا"]);
        assert!(found(&conn, "_").is_empty());
        assert!(found(&conn, "\\").is_empty());
    }

    #[test]
    fn find_all_applies_the_filter_and_is_not_paged() {
        let conn = open_in_memory().unwrap();
        for day in 1..=28 {
            let date = format!("2026-10-{day:02}");
            issue_for(&conn, "عميل", "01001234567", "أ", &date);
        }
        let filter = InvoiceFilter {
            query: "عميل".into(),
            date_from: Some("2026-10-02".into()),
            page_size: Some(1),
            ..Default::default()
        };
        let all = find_all(&conn, &filter).unwrap();
        assert_eq!(all.len(), 27);
        assert_eq!(all[0].invoice_date, "2026-10-28");
        assert_eq!(list(&conn, &filter).unwrap().total, 27);
    }

    /// What the user sends back after changing nearly everything.
    fn correction() -> InvoiceInput {
        InvoiceInput {
            invoice_date: "2026-11-01".into(),
            customer_name: "عميل معدّل".into(),
            customer_phone: None,
            notes: Some("بعد التصحيح".into()),
            terms: vec!["حقوق النشر محفوظة".into()],
            discount: Some(DiscountInput {
                kind: "percent".into(),
                value: "10".into(),
            }),
            lines: vec![line("خبز", "3", "10.00"), line("أرز", "1", "70.00")],
        }
    }

    fn issued_invoice(conn: &Connection) -> Invoice {
        let egp = Currency::egp();
        let draft = create_draft(conn, &input(), &egp, &seller()).unwrap();
        issue(conn, draft.id, &egp, &seller()).unwrap()
    }

    #[test]
    fn editing_an_issued_invoice_keeps_its_identity() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let mut original_seller = seller();
        original_seller.company_name = "شركة وقت الإصدار".into();
        let issued = issue(&conn, draft.id, &egp, &original_seller).unwrap();
        assert!(issued.edited_at.is_none());

        let edited = update_issued(&conn, issued.id, &correction(), &egp).unwrap();

        // The identity of the document does not move.
        assert_eq!(edited.id, issued.id);
        assert_eq!(edited.invoice_number, issued.invoice_number);
        assert_eq!(edited.status, InvoiceStatus::Issued);
        assert_eq!(edited.created_at, issued.created_at);
        assert_eq!(edited.seller_snapshot, original_seller);
        assert!(edited.edited_at.is_some());

        // Everything the user typed is replaced: 30.00 + 70.00, minus 10%.
        assert_eq!(edited.invoice_date, "2026-11-01");
        assert_eq!(edited.customer_name, "عميل معدّل");
        assert!(edited.customer_phone.is_none());
        assert_eq!(edited.notes.as_deref(), Some("بعد التصحيح"));
        assert_eq!(edited.terms, vec!["حقوق النشر محفوظة".to_string()]);
        assert_eq!(edited.discount_minor, 1000);
        assert_eq!(edited.total_minor, 9000);
        let names: Vec<&str> = edited.lines.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, ["خبز", "أرز"]);

        // It is still one invoice, and the next one takes the next number.
        assert_eq!(list(&conn, &InvoiceFilter::default()).unwrap().total, 1);
        assert_eq!(
            issued_invoice(&conn).invoice_number.as_deref(),
            Some("INV-000002")
        );
    }

    #[test]
    fn a_rejected_edit_leaves_the_invoice_as_it_was() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let issued = issued_invoice(&conn);

        let mut no_lines = correction();
        no_lines.lines.clear();
        let mut bad_price = correction();
        bad_price.lines[1].unit_price = "abc".into();
        let mut no_customer = correction();
        no_customer.customer_name = " ".into();
        for bad in [no_lines, bad_price, no_customer] {
            assert!(update_issued(&conn, issued.id, &bad, &egp).is_err());
        }

        let stored = get(&conn, issued.id).unwrap().unwrap();
        assert_eq!(stored.customer_name, issued.customer_name);
        assert_eq!(stored.total_minor, issued.total_minor);
        assert_eq!(stored.lines.len(), 1);
        assert!(stored.edited_at.is_none());
    }

    #[test]
    fn each_update_only_accepts_its_own_status() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        assert!(update_issued(&conn, draft.id, &correction(), &egp).is_err());

        let updated = update_draft(&conn, draft.id, &correction(), &egp).unwrap();
        assert_eq!(updated.total_minor, 9000);
        assert!(updated.invoice_number.is_none());
        assert!(updated.edited_at.is_none());

        issue(&conn, draft.id, &egp, &seller()).unwrap();
        assert!(update_draft(&conn, draft.id, &input(), &egp).is_err());
    }

    #[test]
    fn missing_and_trashed_invoices_cannot_be_edited() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        assert!(update_issued(&conn, 404, &correction(), &egp).is_err());

        let issued = issued_invoice(&conn);
        soft_delete(&conn, issued.id).unwrap();
        assert!(update_issued(&conn, issued.id, &correction(), &egp).is_err());

        restore(&conn, issued.id).unwrap();
        assert!(update_issued(&conn, issued.id, &correction(), &egp).is_ok());
    }

    #[test]
    fn an_edited_invoice_survives_the_trash_and_duplicates_as_edited() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let issued = issued_invoice(&conn);
        let edited = update_issued(&conn, issued.id, &correction(), &egp).unwrap();

        soft_delete(&conn, issued.id).unwrap();
        restore(&conn, issued.id).unwrap();
        let restored = get(&conn, issued.id).unwrap().unwrap();
        assert_eq!(restored.edited_at, edited.edited_at);
        assert_eq!(restored.total_minor, 9000);

        let copy = duplicate_as_new(&conn, issued.id, &egp, &seller()).unwrap();
        assert_eq!(copy.total_minor, 9000);
        assert_eq!(copy.lines.len(), 2);
        assert!(copy.edited_at.is_none());
    }

    #[test]
    fn drafts_are_listed_only_when_asked_for() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        issued_invoice(&conn);
        let mut other = input();
        other.customer_name = "صاحب المسودة".into();
        let draft = create_draft(&conn, &other, &egp, &seller()).unwrap();

        let issued_only = list(&conn, &InvoiceFilter::default()).unwrap();
        assert_eq!(issued_only.total, 1);
        assert_eq!(issued_only.items[0].status, InvoiceStatus::Issued);

        // The status, the search and the dates are numbered parameters of one
        // statement, so they are exercised together.
        let drafts = list(
            &conn,
            &InvoiceFilter {
                status: Some(InvoiceStatus::Draft),
                query: "المسودة".into(),
                date_from: Some("2026-10-01".into()),
                date_to: Some("2026-10-31".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(drafts.total, 1);
        assert_eq!(drafts.items[0].id, draft.id);
    }

    #[test]
    fn trash_list_and_purge() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let draft = create_draft(&conn, &input(), &egp, &seller()).unwrap();
        let issued = issue(&conn, draft.id, &egp, &seller()).unwrap();
        soft_delete(&conn, issued.id).unwrap();

        assert_eq!(list_trashed(&conn).unwrap().len(), 1);
        restore(&conn, issued.id).unwrap();
        assert_eq!(list_trashed(&conn).unwrap().len(), 0);

        soft_delete(&conn, issued.id).unwrap();
        purge(&conn, issued.id).unwrap();
        assert!(get(&conn, issued.id).unwrap().is_none());
    }

    #[test]
    fn rejects_invalid_input() {
        let conn = open_in_memory().unwrap();
        let egp = Currency::egp();
        let mut bad = input();
        bad.customer_name = "  ".into();
        assert!(create_draft(&conn, &bad, &egp, &seller()).is_err());

        let mut bad = input();
        bad.lines.clear();
        assert!(create_draft(&conn, &bad, &egp, &seller()).is_err());
    }
}
