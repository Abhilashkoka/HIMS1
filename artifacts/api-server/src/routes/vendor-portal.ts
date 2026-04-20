import { requireAuth } from "../middleware/auth";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { eq, desc, and, sql, inArray } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { v4 as uuidv4 } from "uuid";
import QRCode from "qrcode";
import PDFDocument from "pdfkit";
import {
  invVendorPortalUsersTable,
  invVendorQrBatchesTable,
  invQrTemplatesTable,
  invQrScanLogsTable,
  invVendorDispatchNotesTable,
  invPurchaseOrdersTable,
  invPoItemsTable,
  invVendorsTable,
  invItemsTable,
  invGrnTable,
} from "@workspace/db";
import { requireVendorAuth, requireVendorRole, generateVendorToken, type VendorAuthPayload } from "../middleware/vendor-auth";
import { isLocked, shouldLock, lockUntil, LOCKOUT_POLICY, validatePassword } from "../lib/security";
import { loginLimiter, passwordChangeLimiter } from "../middleware/rate-limit";

const router = Router();
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

router.post("/vendor-portal/accept-invite", async (req, res) => {
  const body = z.object({
    token: z.string(),
    password: z.string(),
    name: z.string().optional(),
    phone: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [user] = await db.select().from(invVendorPortalUsersTable)
      .where(and(
        eq(invVendorPortalUsersTable.inviteToken, body.data.token),
        sql`${invVendorPortalUsersTable.inviteExpiresAt} > NOW()`,
      )).limit(1);

    if (!user) {
      res.status(400).json({ error: "Invalid or expired invite token" });
      return;
    }

    const pw = validatePassword(body.data.password, user.email);
    if (!pw.ok) { res.status(400).json({ error: "Password does not meet policy", details: pw.errors }); return; }

    const passwordHash = await bcrypt.hash(body.data.password, 12);
    const [updated] = await db.update(invVendorPortalUsersTable)
      .set({
        passwordHash,
        passwordChangedAt: new Date(),
        name: body.data.name || user.name,
        phone: body.data.phone || user.phone,
        isActive: true,
        inviteToken: null,
        inviteExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(invVendorPortalUsersTable.id, user.id))
      .returning();

    const [vendor] = await db.select().from(invVendorsTable).where(eq(invVendorsTable.id, updated.vendorId)).limit(1);

    const token = generateVendorToken({
      vendorUserId: updated.id,
      vendorId: updated.vendorId,
      orgId: updated.orgId,
      role: updated.role as VendorAuthPayload["role"],
      type: "vendor_portal",
    });

    res.json({
      token,
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        vendorName: vendor?.name,
      },
    });
  } catch (err) { dbError(res, err); }
});

router.post("/vendor-portal/login", loginLimiter, async (req, res) => {
  const body = z.object({
    email: z.string().email(),
    password: z.string(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [user] = await db.select().from(invVendorPortalUsersTable)
      .where(and(
        eq(invVendorPortalUsersTable.email, body.data.email),
        eq(invVendorPortalUsersTable.isActive, true),
      )).limit(1);

    if (!user || !user.passwordHash) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    if (isLocked(user.lockedUntil)) {
      const mins = Math.ceil((new Date(user.lockedUntil!).getTime() - Date.now()) / 60000);
      res.status(423).json({ error: `Account locked. Try again in ${mins} minute(s).`, code: "ACCOUNT_LOCKED" });
      return;
    }

    const valid = await bcrypt.compare(body.data.password, user.passwordHash);
    if (!valid) {
      const [updated] = await db.execute<{ locked_until: Date | null }>(sql`
        UPDATE inv_vendor_portal_users
           SET failed_login_attempts = CASE
                 WHEN failed_login_attempts + 1 >= ${LOCKOUT_POLICY.maxAttempts} THEN 0
                 ELSE failed_login_attempts + 1
               END,
               locked_until = CASE
                 WHEN failed_login_attempts + 1 >= ${LOCKOUT_POLICY.maxAttempts}
                   THEN NOW() + (${LOCKOUT_POLICY.lockMinutes} || ' minutes')::interval
                 ELSE NULL
               END
         WHERE id = ${user.id}
        RETURNING locked_until
      `).then(r => (r as any).rows ?? r);
      if (updated?.locked_until) {
        console.warn(`[SECURITY] Vendor account locked: email=${user.email}`);
        res.status(423).json({ error: `Account locked for ${LOCKOUT_POLICY.lockMinutes} minutes due to repeated failed logins.`, code: "ACCOUNT_LOCKED" });
        return;
      }
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    await db.update(invVendorPortalUsersTable)
      .set({ lastLoginAt: new Date(), failedLoginAttempts: 0, lockedUntil: null })
      .where(eq(invVendorPortalUsersTable.id, user.id));

    const [vendor] = await db.select().from(invVendorsTable).where(eq(invVendorsTable.id, user.vendorId)).limit(1);

    const token = generateVendorToken({
      vendorUserId: user.id,
      vendorId: user.vendorId,
      orgId: user.orgId,
      role: user.role as VendorAuthPayload["role"],
      type: "vendor_portal",
    });

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        vendorName: vendor?.name,
      },
    });
  } catch (err) { dbError(res, err); }
});

router.post("/vendor-portal/forgot-password", async (req, res) => {
  const body = z.object({ email: z.string().email() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [user] = await db.select().from(invVendorPortalUsersTable)
      .where(eq(invVendorPortalUsersTable.email, body.data.email)).limit(1);

    if (!user) {
      res.json({ message: "If the email is registered, a reset link will be sent" });
      return;
    }

    const resetToken = uuidv4();
    await db.update(invVendorPortalUsersTable)
      .set({
        inviteToken: resetToken,
        inviteExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        updatedAt: new Date(),
      })
      .where(eq(invVendorPortalUsersTable.id, user.id));

    res.json({ message: "If the email is registered, a reset link will be sent" });
  } catch (err) { dbError(res, err); }
});

router.use("/vendor-portal", requireVendorAuth);

router.get("/vendor-portal/dashboard", async (req, res) => {
  try {
    const vendorId = req.vendor!.vendorId;

    const openPOs = await db.select({ count: sql<number>`count(*)::int` })
      .from(invPurchaseOrdersTable)
      .where(and(
        eq(invPurchaseOrdersTable.vendorId, vendorId),
        sql`${invPurchaseOrdersTable.status} IN ('approved','partial_received')`,
      ));

    const pendingBatches = await db.select({ count: sql<number>`count(*)::int` })
      .from(invVendorQrBatchesTable)
      .where(and(
        eq(invVendorQrBatchesTable.vendorId, vendorId),
        sql`${invVendorQrBatchesTable.status} IN ('generated','printed')`,
      ));

    const dispatchedToday = await db.select({ count: sql<number>`count(*)::int` })
      .from(invVendorDispatchNotesTable)
      .where(and(
        eq(invVendorDispatchNotesTable.vendorId, vendorId),
        sql`${invVendorDispatchNotesTable.dispatchDate} = CURRENT_DATE`,
      ));

    const recentBatches = await db.select()
      .from(invVendorQrBatchesTable)
      .where(eq(invVendorQrBatchesTable.vendorId, vendorId))
      .orderBy(desc(invVendorQrBatchesTable.createdAt))
      .limit(5);

    res.json({
      stats: {
        open_purchase_orders: openPOs[0]?.count ?? 0,
        pending_qr_batches: pendingBatches[0]?.count ?? 0,
        dispatched_today: dispatchedToday[0]?.count ?? 0,
      },
      recentBatches,
    });
  } catch (err) { dbError(res, err); }
});

function poToSnake(po: any) {
  return {
    id: po.id,
    po_number: po.poNumber,
    branch_id: po.branchId,
    vendor_id: po.vendorId,
    indent_id: po.indentId,
    order_date: po.orderDate,
    po_date: po.orderDate,
    expected_delivery_date: po.expectedDeliveryDate,
    status: po.status,
    total_amount: po.totalAmount,
    gst_amount: po.gstAmount,
    grand_total: po.grandTotal,
    remarks: po.remarks,
    approved_by: po.approvedBy,
    approved_at: po.approvedAt,
    delivery_status: po.deliveryStatus,
    created_by: po.createdBy,
    created_at: po.createdAt,
  };
}

router.get("/vendor-portal/purchase-orders", async (req, res) => {
  try {
    const vendorId = req.vendor!.vendorId;
    const rows = await db.select({
      po: invPurchaseOrdersTable,
    })
      .from(invPurchaseOrdersTable)
      .where(eq(invPurchaseOrdersTable.vendorId, vendorId))
      .orderBy(desc(invPurchaseOrdersTable.createdAt));
    res.json(rows.map(r => poToSnake(r.po)));
  } catch (err) { dbError(res, err); }
});

router.get("/vendor-portal/purchase-orders/:poId", async (req, res) => {
  try {
    const vendorId = req.vendor!.vendorId;
    const poId = parseInt(req.params.poId);
    if (isNaN(poId)) { res.status(400).json({ error: "Invalid PO ID" }); return; }

    const [po] = await db.select().from(invPurchaseOrdersTable)
      .where(and(
        eq(invPurchaseOrdersTable.id, poId),
        eq(invPurchaseOrdersTable.vendorId, vendorId),
      )).limit(1);

    if (!po) { res.status(404).json({ error: "PO not found" }); return; }

    const rawItems = await db.select({
      poItem: invPoItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
    })
      .from(invPoItemsTable)
      .leftJoin(invItemsTable, eq(invPoItemsTable.itemId, invItemsTable.id))
      .where(eq(invPoItemsTable.poId, poId));

    const lineItems = rawItems.map(r => ({
      id: r.poItem.id,
      item_id: r.poItem.itemId,
      quantity: r.poItem.quantity,
      unit_rate: r.poItem.unitRate,
      gst_rate: r.poItem.gstRate,
      gst_amount: r.poItem.gstAmount,
      total_amount: r.poItem.totalAmount,
      received_qty: r.poItem.receivedQty,
      pending_qty: r.poItem.pendingQty,
      item_remarks: r.poItem.itemRemarks,
      item_name: r.itemName,
      item_code: r.itemCode,
      uom: r.unitOfMeasure,
    }));

    res.json({ ...poToSnake(po), lineItems });
  } catch (err) { dbError(res, err); }
});

router.get("/vendor-portal/purchase-orders/:poId/qr-template", async (req, res) => {
  try {
    const poId = parseInt(req.params.poId);
    if (isNaN(poId)) { res.status(400).json({ error: "Invalid PO ID" }); return; }

    const [po] = await db.select().from(invPurchaseOrdersTable)
      .where(and(
        eq(invPurchaseOrdersTable.id, poId),
        eq(invPurchaseOrdersTable.vendorId, req.vendor!.vendorId),
      )).limit(1);

    if (!po) { res.status(404).json({ error: "PO not found" }); return; }

    const rawItems = await db.select({
      poItem: invPoItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      categoryId: invItemsTable.categoryId,
    })
      .from(invPoItemsTable)
      .leftJoin(invItemsTable, eq(invPoItemsTable.itemId, invItemsTable.id))
      .where(eq(invPoItemsTable.poId, poId));

    const lineItems = rawItems.map(r => ({
      id: r.poItem.id,
      item_id: r.poItem.itemId,
      quantity: r.poItem.quantity,
      received_qty: r.poItem.receivedQty,
      item_name: r.itemName,
      item_code: r.itemCode,
      category_id: r.categoryId,
    }));

    let template = await db.select().from(invQrTemplatesTable)
      .where(and(
        eq(invQrTemplatesTable.isActive, true),
        eq(invQrTemplatesTable.isDefaultForCategory, true),
      ))
      .limit(1);

    if (!template.length) {
      template = await db.select().from(invQrTemplatesTable)
        .where(eq(invQrTemplatesTable.isActive, true))
        .limit(1);
    }

    const tpl = template[0] || null;
    const tplSnake = tpl ? {
      id: tpl.id,
      org_id: tpl.orgId,
      template_name: tpl.templateName,
      product_category: tpl.productCategory,
      qr_data_fields: tpl.qrDataFields,
      label_width_mm: tpl.labelWidthMm,
      label_height_mm: tpl.labelHeightMm,
      label_layout: tpl.labelLayout,
      sticker_count_rule: tpl.stickerCountRule,
      print_format: tpl.printFormat,
      labels_per_row: tpl.labelsPerRow,
      labels_per_page: tpl.labelsPerPage,
      gs1_compliant: tpl.gs1Compliant,
      is_default_for_category: tpl.isDefaultForCategory,
      is_active: tpl.isActive,
    } : null;

    res.json({ template: tplSnake, po: { ...poToSnake(po), lineItems }, lineItems });
  } catch (err) { dbError(res, err); }
});

router.post("/vendor-portal/qr-batches", requireVendorRole("admin", "dispatcher"), async (req, res) => {
  const body = z.object({
    purchaseOrderId: z.number(),
    poLineItemId: z.number(),
    qrTemplateId: z.number(),
    dispatchQty: z.string().or(z.number()).transform(String),
    batchNumber: z.string().optional().nullable(),
    lotNumber: z.string().optional().nullable(),
    manufacturedDate: z.string().optional().nullable(),
    expiryDate: z.string().optional().nullable(),
    serialNumbers: z.array(z.string()).optional().nullable().default([]),
    cartonCount: z.number().optional().nullable(),
    cartonQty: z.union([z.string(), z.number().transform(String), z.null()]).optional(),
    dispatchNoteNumber: z.string().optional().nullable(),
    invoiceNumber: z.string().optional().nullable(),
    invoiceDate: z.string().optional().nullable(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const { vendorId, vendorUserId, orgId } = req.vendor!;
    const d = body.data;

    const [po] = await db.select().from(invPurchaseOrdersTable)
      .where(and(
        eq(invPurchaseOrdersTable.id, d.purchaseOrderId),
        eq(invPurchaseOrdersTable.vendorId, vendorId),
      )).limit(1);
    if (!po) { res.status(404).json({ error: "PO not found or not yours" }); return; }

    const [lineItem] = await db.select({
      poItem: invPoItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
    })
      .from(invPoItemsTable)
      .leftJoin(invItemsTable, eq(invPoItemsTable.itemId, invItemsTable.id))
      .where(and(
        eq(invPoItemsTable.id, d.poLineItemId),
        eq(invPoItemsTable.poId, d.purchaseOrderId),
      )).limit(1);
    if (!lineItem) { res.status(404).json({ error: "PO line item not found or does not belong to this PO" }); return; }

    const [template] = await db.select().from(invQrTemplatesTable)
      .where(eq(invQrTemplatesTable.id, d.qrTemplateId)).limit(1);
    if (!template) { res.status(404).json({ error: "QR template not found" }); return; }

    const [vendor] = await db.select().from(invVendorsTable)
      .where(eq(invVendorsTable.id, vendorId)).limit(1);

    const serials = d.serialNumbers ?? [];

    let stickerCount = 1;
    const rule = template.stickerCountRule;
    const qty = parseFloat(d.dispatchQty);
    if (rule === "per_unit") stickerCount = Math.ceil(qty);
    else if (rule === "per_carton") stickerCount = d.cartonCount || 1;
    else if (rule === "per_item" && serials.length) stickerCount = serials.length;

    const qrCodes: any[] = [];
    for (let i = 0; i < stickerCount; i++) {
      const qrUid = `QR-${po.poNumber}-${d.poLineItemId}-${String(i + 1).padStart(3, "0")}`;
      const qrData: Record<string, any> = {
        qr_uid: qrUid,
        po_number: po.poNumber,
        item_name: lineItem.itemName,
        item_code: lineItem.itemCode,
        vendor_name: vendor?.name,
        batch_number: d.batchNumber,
        expiry_date: d.expiryDate,
        dispatch_qty: d.dispatchQty,
        uom: lineItem.unitOfMeasure,
        generated_date: new Date().toISOString().split("T")[0],
      };
      if (serials[i]) qrData.serial_number = serials[i];
      if (d.lotNumber) qrData.lot_number = d.lotNumber;

      qrCodes.push({
        qr_uid: qrUid,
        qr_data: qrData,
        qr_data_string: JSON.stringify(qrData),
        sticker_index: i + 1,
        scanned_in_grn: false,
        grn_id: null,
        grn_scanned_at: null,
      });
    }

    const [batch] = await db.insert(invVendorQrBatchesTable).values({
      purchaseOrderId: d.purchaseOrderId,
      poLineItemId: d.poLineItemId,
      vendorId,
      vendorPortalUserId: vendorUserId,
      orgId,
      qrTemplateId: d.qrTemplateId,
      dispatchQty: d.dispatchQty,
      batchNumber: d.batchNumber,
      lotNumber: d.lotNumber,
      manufacturedDate: d.manufacturedDate || null,
      expiryDate: d.expiryDate || null,
      serialNumbers: serials,
      cartonCount: d.cartonCount ?? null,
      cartonQty: d.cartonQty ?? null,
      dispatchNoteNumber: d.dispatchNoteNumber ?? null,
      invoiceNumber: d.invoiceNumber ?? null,
      invoiceDate: d.invoiceDate || null,
      qrCodes,
      status: "generated",
    }).returning();

    const qrImages: string[] = [];
    for (const qr of qrCodes) {
      const dataUrl = await QRCode.toDataURL(qr.qr_data_string, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 200,
      });
      qrImages.push(dataUrl);
    }

    res.status(201).json({ batch, qrImages });
  } catch (err) { dbError(res, err); }
});

router.get("/vendor-portal/qr-batches/:batchId", async (req, res) => {
  try {
    const batchId = parseInt(req.params.batchId);
    if (isNaN(batchId)) { res.status(400).json({ error: "Invalid batch ID" }); return; }

    const [batch] = await db.select().from(invVendorQrBatchesTable)
      .where(and(
        eq(invVendorQrBatchesTable.id, batchId),
        eq(invVendorQrBatchesTable.vendorId, req.vendor!.vendorId),
      )).limit(1);

    if (!batch) { res.status(404).json({ error: "QR batch not found" }); return; }

    const qrImages: string[] = [];
    const codes = (batch.qrCodes || []) as any[];
    for (const qr of codes) {
      const dataUrl = await QRCode.toDataURL(qr.qr_data_string, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 200,
      });
      qrImages.push(dataUrl);
    }

    res.json({ batch, qrImages });
  } catch (err) { dbError(res, err); }
});

router.get("/vendor-portal/qr-batches/:batchId/pdf", async (req, res) => {
  try {
    const batchId = parseInt(req.params.batchId);
    if (isNaN(batchId)) { res.status(400).json({ error: "Invalid batch ID" }); return; }

    const [batch] = await db.select().from(invVendorQrBatchesTable)
      .where(and(
        eq(invVendorQrBatchesTable.id, batchId),
        eq(invVendorQrBatchesTable.vendorId, req.vendor!.vendorId),
      )).limit(1);
    if (!batch) { res.status(404).json({ error: "QR batch not found" }); return; }

    const [template] = await db.select().from(invQrTemplatesTable)
      .where(eq(invQrTemplatesTable.id, batch.qrTemplateId)).limit(1);

    const codes = (batch.qrCodes || []) as any[];
    const labelsPerRow = template?.labelsPerRow || 3;
    const labelsPerPage = template?.labelsPerPage || 12;
    const labelWmm = parseFloat(String(template?.labelWidthMm || "70"));
    const labelHmm = parseFloat(String(template?.labelHeightMm || "40"));
    const labelW = labelWmm * 2.835;
    const labelH = labelHmm * 2.835;
    const qrSize = Math.min(labelW * 0.35, 70);
    const margin = 28;
    const gap = 6;

    const qrBuffers: Buffer[] = [];
    for (const qr of codes) {
      const buf = await QRCode.toBuffer(qr.qr_data_string, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 150,
        type: "png",
      });
      qrBuffers.push(buf);
    }

    const doc = new PDFDocument({ size: "A4", margin });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="labels-batch-${batch.id}.pdf"`);
    doc.pipe(res);

    const pageW = 595.28 - margin * 2;
    let col = 0;
    let row = 0;
    let labelIdx = 0;

    for (let i = 0; i < codes.length; i++) {
      const qr = codes[i];
      const data = qr.qr_data || {};

      const x = margin + col * (labelW + gap);
      const y = margin + row * (labelH + gap);

      if (y + labelH > 841.89 - margin) {
        doc.addPage();
        col = 0;
        row = 0;
      }

      const xPos = margin + col * (labelW + gap);
      const yPos = margin + row * (labelH + gap);

      doc.save();
      doc.rect(xPos, yPos, labelW, labelH).stroke("#cccccc");

      doc.image(qrBuffers[i], xPos + 4, yPos + 4, { width: qrSize, height: qrSize });

      const textX = xPos + qrSize + 10;
      const textW = labelW - qrSize - 16;
      let textY = yPos + 4;

      doc.font("Helvetica-Bold").fontSize(7);
      doc.text(data.item_name || "", textX, textY, { width: textW, lineBreak: true });
      textY += 10;

      doc.font("Helvetica").fontSize(6);
      const lines = [
        `SKU: ${data.item_code || ""}`,
        `Batch: ${data.batch_number || ""}`,
        `Exp: ${data.expiry_date || "N/A"}`,
        `PO: ${data.po_number || ""}`,
        `Qty: ${data.dispatch_qty || ""} ${data.uom || ""}`,
      ];
      for (const line of lines) {
        doc.text(line, textX, textY, { width: textW });
        textY += 8;
      }

      doc.fontSize(4.5).fillColor("#888888");
      doc.text(qr.qr_uid, textX, textY + 2, { width: textW });
      doc.fillColor("#000000");

      doc.restore();

      col++;
      if (col >= labelsPerRow) {
        col = 0;
        row++;
      }
      labelIdx++;
    }

    doc.end();
  } catch (err) { dbError(res, err); }
});

router.put("/vendor-portal/qr-batches/:batchId/mark-printed", requireVendorRole("admin", "dispatcher"), async (req, res) => {
  try {
    const batchId = parseInt(req.params.batchId as string);
    if (isNaN(batchId)) { res.status(400).json({ error: "Invalid batch ID" }); return; }

    const [batch] = await db.update(invVendorQrBatchesTable)
      .set({
        status: "printed",
        printedAt: new Date(),
        printCount: sql`${invVendorQrBatchesTable.printCount} + 1`,
        updatedAt: new Date(),
      })
      .where(and(
        eq(invVendorQrBatchesTable.id, batchId),
        eq(invVendorQrBatchesTable.vendorId, req.vendor!.vendorId),
      ))
      .returning();

    if (!batch) { res.status(404).json({ error: "QR batch not found" }); return; }
    res.json(batch);
  } catch (err) { dbError(res, err); }
});

router.put("/vendor-portal/qr-batches/:batchId/mark-dispatched", requireVendorRole("admin", "dispatcher"), async (req, res) => {
  try {
    const batchId = parseInt(req.params.batchId as string);
    if (isNaN(batchId)) { res.status(400).json({ error: "Invalid batch ID" }); return; }

    const [batch] = await db.update(invVendorQrBatchesTable)
      .set({
        status: "dispatched",
        dispatchedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(
        eq(invVendorQrBatchesTable.id, batchId),
        eq(invVendorQrBatchesTable.vendorId, req.vendor!.vendorId),
      ))
      .returning();

    if (!batch) { res.status(404).json({ error: "QR batch not found" }); return; }
    res.json(batch);
  } catch (err) { dbError(res, err); }
});

router.get("/vendor-portal/dispatch-notes", async (req, res) => {
  try {
    const rows = await db.select().from(invVendorDispatchNotesTable)
      .where(eq(invVendorDispatchNotesTable.vendorId, req.vendor!.vendorId))
      .orderBy(desc(invVendorDispatchNotesTable.createdAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.post("/vendor-portal/dispatch-notes", requireVendorRole("admin", "dispatcher"), async (req, res) => {
  const body = z.object({
    purchaseOrderId: z.number(),
    qrBatchIds: z.array(z.number()).default([]),
    dispatchDate: z.string(),
    vehicleNumber: z.string().optional(),
    driverName: z.string().optional(),
    estimatedArrival: z.string().optional(),
    invoiceNumber: z.string().optional(),
    invoiceDate: z.string().optional(),
    invoiceAmount: z.string().or(z.number()).transform(String).optional(),
    eWaybillNumber: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const vendorId = req.vendor!.vendorId;
    const d = body.data;

    const [po] = await db.select().from(invPurchaseOrdersTable)
      .where(and(
        eq(invPurchaseOrdersTable.id, d.purchaseOrderId),
        eq(invPurchaseOrdersTable.vendorId, vendorId),
      )).limit(1);
    if (!po) { res.status(404).json({ error: "PO not found or not yours" }); return; }

    const seq = await db.select({ count: sql<number>`count(*)::int` })
      .from(invVendorDispatchNotesTable)
      .where(eq(invVendorDispatchNotesTable.vendorId, vendorId));
    const num = (seq[0]?.count ?? 0) + 1;
    const dispatchUid = `DN-${new Date().getFullYear()}-${vendorId}-${String(num).padStart(4, "0")}`;

    const [note] = await db.insert(invVendorDispatchNotesTable).values({
      dispatchUid,
      vendorId,
      orgId: req.vendor!.orgId,
      purchaseOrderId: d.purchaseOrderId,
      qrBatchIds: d.qrBatchIds,
      dispatchDate: d.dispatchDate,
      vehicleNumber: d.vehicleNumber,
      driverName: d.driverName,
      estimatedArrival: d.estimatedArrival || null,
      invoiceNumber: d.invoiceNumber,
      invoiceDate: d.invoiceDate || null,
      invoiceAmount: d.invoiceAmount,
      eWaybillNumber: d.eWaybillNumber,
      status: "submitted",
      notes: d.notes,
    }).returning();

    if (d.qrBatchIds.length) {
      await db.update(invVendorQrBatchesTable)
        .set({ status: "dispatched", dispatchedAt: new Date(), updatedAt: new Date() })
        .where(and(
          inArray(invVendorQrBatchesTable.id, d.qrBatchIds),
          eq(invVendorQrBatchesTable.vendorId, vendorId),
        ));
    }

    res.status(201).json(note);
  } catch (err) { dbError(res, err); }
});

router.post("/vendor-portal/dispatch-notes/:dnId/upload-invoice", requireVendorRole("admin", "dispatcher"), async (req, res) => {
  try {
    const dnId = parseInt(req.params.dnId as string);
    if (isNaN(dnId)) { res.status(400).json({ error: "Invalid dispatch note ID" }); return; }

    const body = z.object({ invoiceFileUrl: z.string() }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

    const [note] = await db.update(invVendorDispatchNotesTable)
      .set({ invoiceFileUrl: body.data.invoiceFileUrl, updatedAt: new Date() })
      .where(and(
        eq(invVendorDispatchNotesTable.id, dnId),
        eq(invVendorDispatchNotesTable.vendorId, req.vendor!.vendorId),
      ))
      .returning();

    if (!note) { res.status(404).json({ error: "Dispatch note not found" }); return; }
    res.json(note);
  } catch (err) { dbError(res, err); }
});

router.get("/vendor-portal/profile", async (req, res) => {
  try {
    const [user] = await db.select({
      id: invVendorPortalUsersTable.id,
      name: invVendorPortalUsersTable.name,
      email: invVendorPortalUsersTable.email,
      phone: invVendorPortalUsersTable.phone,
      role: invVendorPortalUsersTable.role,
      vendorId: invVendorPortalUsersTable.vendorId,
      lastLoginAt: invVendorPortalUsersTable.lastLoginAt,
    }).from(invVendorPortalUsersTable)
      .where(eq(invVendorPortalUsersTable.id, req.vendor!.vendorUserId)).limit(1);

    if (!user) { res.status(404).json({ error: "User not found" }); return; }

    const [vendor] = await db.select().from(invVendorsTable)
      .where(eq(invVendorsTable.id, user.vendorId)).limit(1);

    res.json({ ...user, vendor });
  } catch (err) { dbError(res, err); }
});

router.put("/vendor-portal/profile", passwordChangeLimiter, async (req, res) => {
  const body = z.object({
    name: z.string().optional(),
    phone: z.string().optional(),
    currentPassword: z.string().optional(),
    newPassword: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const updates: Record<string, any> = { updatedAt: new Date() };
    if (body.data.name) updates.name = body.data.name;
    if (body.data.phone) updates.phone = body.data.phone;

    if (body.data.newPassword) {
      if (!body.data.currentPassword) {
        res.status(400).json({ error: "Current password required" });
        return;
      }
      const [user] = await db.select().from(invVendorPortalUsersTable)
        .where(eq(invVendorPortalUsersTable.id, req.vendor!.vendorUserId)).limit(1);
      if (!user?.passwordHash) { res.status(400).json({ error: "No password set" }); return; }

      const valid = await bcrypt.compare(body.data.currentPassword, user.passwordHash);
      if (!valid) { res.status(401).json({ error: "Current password incorrect" }); return; }

      const pw = validatePassword(body.data.newPassword, user.email);
      if (!pw.ok) { res.status(400).json({ error: "Password does not meet policy", details: pw.errors }); return; }

      updates.passwordHash = await bcrypt.hash(body.data.newPassword, 12);
      updates.passwordChangedAt = new Date();
    }

    const [updated] = await db.update(invVendorPortalUsersTable)
      .set(updates)
      .where(eq(invVendorPortalUsersTable.id, req.vendor!.vendorUserId))
      .returning();

    res.json({ id: updated.id, name: updated.name, email: updated.email, phone: updated.phone, role: updated.role });
  } catch (err) { dbError(res, err); }
});

export default router;
