import { clearSession } from './session';
import { stopSelfTaskReminders } from './reminderScheduler';

// One place for logout: stop the reminder scheduler (so the old account's
// alarms cannot keep running), then clear the stored session.
export const performLogout = async () => {
  stopSelfTaskReminders();
  await clearSession();
};
