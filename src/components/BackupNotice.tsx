import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Alert, Button } from "./ui";
import * as api from "../lib/api";
import { formatTimestamp } from "../lib/format";
import type { BackupStatus } from "../lib/types";
import { useBackupStatus } from "../state/backup";
import { toast } from "../state/toast";

/** What is wrong with the backups, in one sentence. */
function describe(status: BackupStatus): string {
  const last = status.lastSuccessAt
    ? `آخر نسخة ناجحة: ${formatTimestamp(status.lastSuccessAt)}.`
    : "لا توجد نسخة ناجحة حتى الآن.";
  switch (status.health) {
    case "failed":
      return `فشلت آخر محاولة نسخ احتياطي. ${last}`;
    case "stale":
      return `توجد بيانات جديدة لم تُنسخ احتياطيًا منذ أسبوع أو أكثر. ${last}`;
    default:
      return "لم تُنشأ أي نسخة احتياطية من بياناتك حتى الآن.";
  }
}

/**
 * Tells the user when the backups failed or are out of date.
 *
 * The automatic backup runs before there is a window, so without this a
 * failure (a missing drive, a full disk) would go unnoticed.
 */
export function BackupNotice() {
  const navigate = useNavigate();
  const { status, dismissed, refresh, dismiss } = useBackupStatus();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!status || status.health === "ok" || dismissed) return null;

  const backUpNow = async () => {
    setBusy(true);
    try {
      await api.createBackup();
      toast("تم إنشاء النسخة الاحتياطية", "success");
    } catch (caught) {
      toast(api.errorMessage(caught), "error");
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  return (
    <Alert kind={status.health === "failed" ? "error" : "warning"}>
      <div className="stack" style={{ gap: 6, flex: 1 }}>
        <div>{describe(status)}</div>
        {status.error ? <div className="text-xs">{status.error}</div> : null}
        <div className="btn-row">
          <Button size="sm" variant="primary" onClick={backUpNow} loading={busy}>
            نسخ احتياطي الآن
          </Button>
          <Button size="sm" onClick={() => navigate("/settings")}>
            إعدادات النسخ
          </Button>
          <Button size="sm" variant="ghost" onClick={dismiss}>
            لاحقًا
          </Button>
        </div>
      </div>
    </Alert>
  );
}
