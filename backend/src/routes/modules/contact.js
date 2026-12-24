import { Router } from "express";
import { query, withTransaction } from "../../db/pool.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createAuditLog } from "../../services/audit.js";

// Contact form (owner-approved 24 Dec 2026): public landing form for
// demo / information / complaint / pricing-multi-branch / other.
// Submissions are saved in contact_messages and managed only by the
// SaaS Top Admin. No email is sent.

export const CONTACT_MESSAGE_TYPES = ["demo", "information", "complaint", "pricing", "other"];
export const CONTACT_MESSAGE_STATUSES = ["new", "read", "replied", "closed"];

const TYPE_LABELS = {
  demo: "Book a demo",
  information: "Information",
  complaint: "Complaint",
  pricing: "Pricing / multi-branch",
  other: "Other"
};

function getClientIp(req) {
  return (
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.ip ||
    req.socket?.remoteAddress ||
    "127.0.0.1"
  );
}

// In-memory rate limit: max 5 submissions per IP per hour. Honeypot
// hits also count, so bot floods trip the same limit.
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const submissionsByIp = new Map();

function rateLimitExceeded(ip) {
  const now = Date.now();
  const record = submissionsByIp.get(ip);
  if (!record || record.expiresAt <= now) {
    submissionsByIp.set(ip, { count: 1, expiresAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  record.count += 1;
  return record.count > RATE_LIMIT_MAX;
}

// Test hook: lets DB tests reset the in-memory limiter between cases.
export function resetContactRateLimit() {
  submissionsByIp.clear();
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

// Pakistani mobile: 03XX-XXXXXXX, also accepts +92 / 92 / spaces / dashes.
export function normalizeMobile(value) {
  const digits = String(value || "").replace(/[^\d+]/g, "");
  let local = digits;
  if (local.startsWith("+92")) local = `0${local.slice(3)}`;
  else if (local.startsWith("92") && local.length === 12) local = `0${local.slice(2)}`;
  return /^03\d{9}$/.test(local) ? local : null;
}

export function validateContactPayload(body = {}) {
  const errors = [];
  const name = cleanText(body.name, 120);
  const mobileRaw = cleanText(body.mobile, 30);
  const businessName = cleanText(body.businessName ?? body.business_name, 160);
  const city = cleanText(body.city, 80);
  const type = cleanText(body.type ?? body.messageType ?? body.message_type, 30).toLowerCase() || "information";
  const message = cleanText(body.message, 2000);

  if (name.length < 2) errors.push("Please enter your name.");
  const mobile = normalizeMobile(mobileRaw);
  if (!mobile) errors.push("Please enter a valid mobile / WhatsApp number (03XX-XXXXXXX).");
  if (!CONTACT_MESSAGE_TYPES.includes(type)) errors.push("Please choose what this message is about.");
  if (message.length < 5) errors.push("Please write your message.");

  return {
    errors,
    value: { name, mobile, businessName: businessName || null, city: city || null, type, message }
  };
}

export const contactPublicRouter = Router();

contactPublicRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const ip = getClientIp(req);
    if (rateLimitExceeded(ip)) {
      return res.status(429).json({ message: "Too many messages. Please try again later." });
    }

    // Honeypot: real visitors never fill the hidden "website" field.
    // Answer like a success so bots learn nothing, save nothing.
    if (cleanText(req.body?.website, 200)) {
      return res.status(201).json({ ok: true, message: "Thank you. Your message has been received." });
    }

    const { errors, value } = validateContactPayload(req.body || {});
    if (errors.length > 0) {
      return res.status(400).json({ message: errors[0], errors });
    }

    const result = await query(
      `INSERT INTO contact_messages
         (name, mobile, business_name, city, message_type, message, status, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?)`,
      [
        value.name,
        value.mobile,
        value.businessName,
        value.city,
        value.type,
        value.message,
        String(ip).slice(0, 45),
        String(req.headers["user-agent"] || "").slice(0, 255) || null
      ]
    );

    return res.status(201).json({
      ok: true,
      id: result.insertId,
      message: "Thank you. Your message has been received. We will contact you soon."
    });
  })
);

function requireTopAdmin(req, _res, next) {
  if (req.user?.role_name === "top_admin") return next();
  const error = new Error("Admin permission required");
  error.status = 403;
  return next(error);
}

function shapeMessage(row) {
  return {
    id: row.id,
    name: row.name,
    mobile: row.mobile,
    businessName: row.business_name,
    city: row.city,
    type: row.message_type,
    typeLabel: TYPE_LABELS[row.message_type] || row.message_type,
    message: row.message,
    status: row.status,
    handledBy: row.handled_by,
    handledByName: row.handled_by_name || null,
    handledAt: row.handled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export const contactAdminRouter = Router();
contactAdminRouter.use(requireTopAdmin);

contactAdminRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const search = cleanText(req.query.search, 120);
    const type = cleanText(req.query.type, 30).toLowerCase();
    const status = cleanText(req.query.status, 20).toLowerCase();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));

    const where = [];
    const params = [];
    if (CONTACT_MESSAGE_TYPES.includes(type)) {
      where.push("cm.message_type = ?");
      params.push(type);
    }
    if (CONTACT_MESSAGE_STATUSES.includes(status)) {
      where.push("cm.status = ?");
      params.push(status);
    }
    if (search) {
      where.push("(cm.name LIKE ? OR cm.mobile LIKE ? OR cm.business_name LIKE ? OR cm.city LIKE ? OR cm.message LIKE ?)");
      const like = `%${search}%`;
      params.push(like, like, like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [countRow] = await query(
      `SELECT COUNT(*) AS total FROM contact_messages cm ${whereSql}`,
      params
    );
    const total = Number(countRow?.total || 0);

    const rows = await query(
      `SELECT cm.*, u.full_name AS handled_by_name
       FROM contact_messages cm
       LEFT JOIN users u ON u.id = cm.handled_by
       ${whereSql}
       ORDER BY cm.created_at DESC, cm.id DESC
       LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params
    );

    const counts = await query(
      "SELECT status, COUNT(*) AS total FROM contact_messages GROUP BY status"
    );
    const statusCounts = { new: 0, read: 0, replied: 0, closed: 0 };
    for (const row of counts) {
      if (row.status in statusCounts) statusCounts[row.status] = Number(row.total);
    }

    return res.json({
      messages: rows.map(shapeMessage),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      statusCounts
    });
  })
);

contactAdminRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const [row] = await query(
      `SELECT cm.*, u.full_name AS handled_by_name
       FROM contact_messages cm
       LEFT JOIN users u ON u.id = cm.handled_by
       WHERE cm.id = ?`,
      [Number(req.params.id) || 0]
    );
    if (!row) return res.status(404).json({ message: "Message not found" });
    return res.json({ message: shapeMessage(row) });
  })
);

contactAdminRouter.put(
  "/:id/status",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const status = cleanText(req.body?.status, 20).toLowerCase();
    if (!CONTACT_MESSAGE_STATUSES.includes(status)) {
      return res.status(400).json({ message: "Please choose a valid status." });
    }
    const [existing] = await query("SELECT id, status FROM contact_messages WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ message: "Message not found" });

    await withTransaction(async (connection) => {
      await connection.execute(
        "UPDATE contact_messages SET status = ?, handled_by = ?, handled_at = NOW() WHERE id = ?",
        [status, req.user.id, id]
      );
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "contact_message_status",
        entityType: "contact_message",
        entityId: id,
        details: { from: existing.status, to: status }
      });
    });

    const [row] = await query(
      `SELECT cm.*, u.full_name AS handled_by_name
       FROM contact_messages cm
       LEFT JOIN users u ON u.id = cm.handled_by
       WHERE cm.id = ?`,
      [id]
    );
    return res.json({ message: shapeMessage(row) });
  })
);

contactAdminRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const [existing] = await query(
      "SELECT id, name, mobile, message_type, status FROM contact_messages WHERE id = ?",
      [id]
    );
    if (!existing) return res.status(404).json({ message: "Message not found" });

    await withTransaction(async (connection) => {
      await connection.execute("DELETE FROM contact_messages WHERE id = ?", [id]);
      await createAuditLog(connection, {
        userId: req.user.id,
        actionType: "contact_message_delete",
        entityType: "contact_message",
        entityId: id,
        details: {
          name: existing.name,
          mobile: existing.mobile,
          type: existing.message_type,
          status: existing.status
        }
      });
    });

    return res.json({ ok: true, message: "Message deleted" });
  })
);
