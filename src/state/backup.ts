/** Whether the backups need the user's attention, shared by every screen. */
import { create } from "zustand";

import * as api from "../lib/api";
import type { BackupStatus } from "../lib/types";

interface BackupState {
  status: BackupStatus | null;
  /** The user closed the notice; it comes back at the next launch. */
  dismissed: boolean;
  refresh: () => Promise<void>;
  dismiss: () => void;
}

export const useBackupStatus = create<BackupState>((set) => ({
  status: null,
  dismissed: false,
  refresh: async () => {
    try {
      set({ status: await api.backupStatus() });
    } catch {
      // The notice is an extra: it must never get in the way of the work.
      set({ status: null });
    }
  },
  dismiss: () => set({ dismissed: true }),
}));
