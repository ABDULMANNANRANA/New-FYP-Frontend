import AsyncStorage from '@react-native-async-storage/async-storage';

import { apiClient } from './apiClient';

/**
 * Location (place-based) reminder helpers.
 *
 * Companion to utils/reminderScheduler.js — that file drives the TIME
 * alarms (ReminderAlarmScreen), this one drives the PLACE alarms
 * (LocationReminderAlarmScreen) raised by components/GeofenceWatcher
 * when the phone enters a Location Based task's geofence.
 *
 * Two snooze flavours, matching the alarm screen's buttons:
 *
 *   timer   "Remind me again in N minutes"
 *           -> POST /api/LocationReminder/{id}/snooze  { mode: "timer" }
 *              (backend logs a SnoozeLog row and returns the wake time)
 *           -> the wake time is kept locally too, so the geofence
 *              watcher can re-raise the alarm at the right moment
 *              even while the user is still standing inside the radius.
 *
 *   reenter "Next time I arrive"
 *           -> POST /api/LocationReminder/{id}/snooze  { mode: "reenter" }
 *           -> the watcher silences THIS visit; leaving the radius
 *              re-arms the alert for the next arrival.
 *
 * Neither ever moves the task's due date/time — same contract as the
 * fixed time-snooze.
 */

const SNOOZE_KEY = 'location_reminder_snoozes_v1';

// In-memory cache so the geofence watcher can read snoozes on every
// position tick without awaiting AsyncStorage each time.
// { [taskId]: { kind: 'timer', wakeAt } | { kind: 'reenter', at } }
let snoozes = {};
let loaded = false;

const persist = async () => {
  try {
    await AsyncStorage.setItem(SNOOZE_KEY, JSON.stringify(snoozes));
  } catch (writeFailure) {
    // Best effort — a lost write only means a snoozed alarm can fire early.
  }
};

/** Load the persisted snooze map. Safe to call repeatedly. */
export const loadLocationSnoozes = async () => {
  if (loaded) {
    return snoozes;
  }

  try {
    const stored = await AsyncStorage.getItem(SNOOZE_KEY);
    snoozes = stored ? JSON.parse(stored) : {};
  } catch (parseFailure) {
    snoozes = {};
  }

  loaded = true;
  return snoozes;
};

/** Current snooze entry for a task (null when none). */
export const getLocationSnooze = taskId => snoozes[String(taskId)] || null;

/**
 * Remove a task's snooze entry locally (called once a snooze has fired
 * or been superseded).
 */
export const forgetLocationSnooze = async taskId => {
  const key = String(taskId);

  if (!snoozes[key]) {
    return;
  }

  delete snoozes[key];
  await persist();
};

/**
 * Snooze the place reminder for a task.
 *
 *   mode = 'timer'   -> remind again in `minutes` minutes.
 *   mode = 'reenter' -> remind on the next arrival at the place.
 *
 * Returns:
 *   timer   -> wake time (ms epoch) for the next alarm
 *   reenter -> null
 *
 * Throws when the backend call fails (the caller shows the error);
 * the alarm screen must NOT close on a failed snooze.
 */
export const snoozeLocationReminder = async (taskId, minutes = 10, mode = 'timer') => {
  if (!taskId) {
    throw new Error('Missing task.');
  }

  await loadLocationSnoozes();

  const body =
    mode === 'reenter'
      ? { minutesToSnooze: 0, mode: 'reenter' }
      : { minutesToSnooze: minutes, mode: 'timer' };

  const data = await apiClient(`/LocationReminder/${taskId}/snooze`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

  if (mode === 'reenter') {
    snoozes[String(taskId)] = { kind: 'reenter', at: Date.now() };
    await persist();
    return null;
  }

  // Prefer the server's wake time; fall back to a local estimate.
  const serverWake = data?.wakeAt ? new Date(data.wakeAt).getTime() : null;
  const wakeAt = Number.isFinite(serverWake)
    ? serverWake
    : Date.now() + minutes * 60000;

  snoozes[String(taskId)] = { kind: 'timer', wakeAt, at: Date.now() };
  await persist();
  return wakeAt;
};

/**
 * Tell the backend the geofence fired, so the arrival lands in the
 * Notification inbox like every other reminder. Fire-and-forget: the
 * alarm screen must still open when the server is unreachable.
 */
export const logLocationArrival = async (
  taskId,
  { latitude = null, longitude = null, distanceMeters = null } = {},
) => {
  if (!taskId) {
    return null;
  }

  try {
    return await apiClient(`/LocationReminder/${taskId}/arrived`, {
      method: 'POST',
      body: JSON.stringify({ latitude, longitude, distanceMeters }),
    });
  } catch (failure) {
    return null;
  }
};
