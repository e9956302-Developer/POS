import { query } from "./pool.js";
import { staleVoidDueNotificationCondition } from "../services/voidEffects.js";

// Void notifications cleanup (owner-approved 27 Dec 2026): due reminders for
// voided sales/purchases kept showing the voided amount because void deleted
// the receivable/payable but not the already-created notifications. This
// idempotent startup cleanup deletes only stale void due reminders: a
// receivable/payable due/overdue notification whose ledger row is gone or
// whose bill is voided. Live due, subscription, transfer and package
// notifications are untouched. Counts are logged before deletion so the
// deploy log shows exactly what was removed; later runs find zero.
export async function migrateVoidNotifications() {
  const stale = staleVoidDueNotificationCondition("n");
  const counts = await query(
    `SELECT n.notification_type, n.is_read, n.branch_id, COUNT(*) AS count
     FROM notifications n
     WHERE ${stale}
     GROUP BY n.notification_type, n.is_read, n.branch_id
     ORDER BY n.notification_type, n.is_read, n.branch_id`
  );
  const total = counts.reduce((sum, row) => sum + Number(row.count || 0), 0);
  if (total > 0) {
    console.log(
      `Void notifications cleanup: removing ${total} stale void due notification(s): ` +
        counts
          .map((row) => `${row.notification_type} branch=${row.branch_id} read=${row.is_read} count=${row.count}`)
          .join("; ")
    );
    const result = await query(`DELETE n FROM notifications n WHERE ${stale}`);
    const deleted = Number(result?.affectedRows || 0);
    console.log(`Void notifications cleanup: deleted ${deleted} stale void due notification(s).`);
    return { total, deleted, counts };
  }
  return { total: 0, deleted: 0, counts: [] };
}

if (process.argv[1] && process.argv[1].endsWith("migrateVoidNotifications.js")) {
  migrateVoidNotifications()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}
