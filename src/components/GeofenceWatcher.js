import React, { useCallback, useEffect, useRef } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useLocation } from '../context/LocationContext';
import { getJson } from '../services/locationApi';
import { navigate } from '../navigation/navigationRef';
import {
  ARRIVAL_HYSTERESIS_METERS,
  distanceToTask,
  formatDistance,
  taskRadiusMeters,
} from '../services/location';
import {
  forgetLocationSnooze,
  loadLocationSnoozes,
  getLocationSnooze,
  logLocationArrival,
} from '../utils/locationReminders';

// Which tasks we already consider ourselves "inside" — persisted so an
// app restart does not re-fire an alert for a place we are still standing in.
const INSIDE_KEY = 'geofence_inside_v1';

// How often to re-read the geofence feed (new tasks, completed tasks...).
const TARGETS_REFRESH_MS = 2 * 60 * 1000;

// How often to re-evaluate arrivals even when the phone is not moving.
// GPS updates stop when the user stands still (distance filter), so a
// "remind me in N minutes" snooze would never wake up without this tick.
const SNOOZE_TICK_MS = 30 * 1000;

/**
 * Headless component: watches the user's position and raises the
 * LOCATION reminder alarm when they come within a saved task's radius.
 *
 * On arrival it opens screens/Tasks/LocationReminderAlarmScreen — the
 * place twin of ReminderAlarmScreen (which the time/date reminders use).
 * That screen shows the map of the saved place and offers
 * MARK AS DONE / SNOOZE / NEXT TIME I ARRIVE / DISMISS.
 *
 * Snooze handling (utils/locationReminders):
 *   timer   -> quiet until the wake time, then the alarm re-opens even
 *              if the user is still inside the radius (or already left).
 *   reenter -> quiet for THIS visit; leaving the radius re-arms it and
 *              the NEXT arrival alerts normally.
 *
 * Renders nothing. Mounted once, next to the navigator.
 */
const GeofenceWatcher = () => {
  const { position } = useLocation();

  // Kept in refs so the position effect never needs to re-subscribe.
  const targetsRef = useRef([]);
  const insideRef = useRef({});
  const positionRef = useRef(null);

  positionRef.current = position || positionRef.current;

  const persistInside = useCallback(() => {
    AsyncStorage.setItem(INSIDE_KEY, JSON.stringify(insideRef.current)).catch(
      () => {},
    );
  }, []);

  // Restore which places we were already inside.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const stored = await AsyncStorage.getItem(INSIDE_KEY);
        const snoozes = await loadLocationSnoozes();

        if (!cancelled && stored) {
          insideRef.current = JSON.parse(stored) || {};
        }

        // Drop expired timer snoozes on boot — their wake time passed
        // while the app was closed, so the next arrival alerts normally.
        if (!cancelled) {
          await Promise.all(
            Object.entries(snoozes).map(([taskId, snooze]) =>
              snooze?.kind === 'timer' &&
              Number.isFinite(snooze.wakeAt) &&
              snooze.wakeAt <= Date.now()
                ? forgetLocationSnooze(taskId)
                : null,
            ),
          );
        }
      } catch (parseFailure) {
        insideRef.current = {};
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const loadTargets = useCallback(async () => {
    // Nothing to watch before login.
    const token = await AsyncStorage.getItem('token');

    if (!token) {
      return;
    }

    try {
      const data = await getJson('/Task/geofences');

      targetsRef.current = Array.isArray(data?.data) ? data.data : [];
    } catch (loadFailure) {
      // Offline, or a 401 already handled: keep the last
      // known list rather than dropping every reminder.
    }
  }, []);

  useEffect(() => {
    loadTargets();

    const intervalId = setInterval(loadTargets, TARGETS_REFRESH_MS);

    return () => clearInterval(intervalId);
  }, [loadTargets]);

  // -----------------------------------------------------------------
  // Raise the alarm for one arrived task.
  // -----------------------------------------------------------------
  const raiseAlarm = useCallback((arrived) => {
    const first = arrived[0];
    const alsoNear = arrived
      .slice(1)
      .map(({ task, distance }) => ({
        id: task.id,
        title: task.title,
        distanceMeters: distance,
      }));

    // Tell the backend (Notification inbox + audit) — fire and forget.
    arrived.forEach(({ task, distance }) => {
      logLocationArrival(task.id, {
        latitude: positionRef.current?.latitude ?? null,
        longitude: positionRef.current?.longitude ?? null,
        distanceMeters: distance,
      });
    });

    const opened = navigate('LocationReminderAlarmScreen', {
      task: first.task,
      distanceMeters: first.distance,
      alsoNear,
      // A timer-snooze wake-up is a "your reminder is due" alarm and
      // can fire away from the place — the screen adjusts its hero.
      reAlert: first.reAlert === true,
    });

    // Navigation not ready yet (cold start) — fall back to the plain
    // alert so the arrival is never silently dropped.
    if (!opened) {
      if (arrived.length === 1) {
        const { task, distance } = first;

        Alert.alert(
          '📍 You are near a saved place',
          `"${task.title || 'Task'}" — you're ${formatDistance(
            distance,
          )} from where you saved it.`,
          [{ text: 'Dismiss', style: 'cancel' }],
        );

        return;
      }

      Alert.alert(
        `📍 ${arrived.length} saved tasks are near you`,
        arrived
          .map(
            ({ task, distance }) =>
              `• ${task.title || 'Task'} (${formatDistance(distance)})`,
          )
          .join('\n'),
        [{ text: 'Dismiss', style: 'cancel' }],
      );
    }
  }, []);

  // -----------------------------------------------------------------
  // Evaluate every known geofence against the current position.
  //
  // Runs on every GPS fix AND on the snooze tick, so timer snoozes
  // wake up even while the phone is standing still.
  // -----------------------------------------------------------------
  const evaluate = useCallback(() => {
    const current = positionRef.current;

    if (!current || !targetsRef.current.length) {
      return;
    }

    const arrived = [];

    targetsRef.current.forEach(task => {
      const distance = distanceToTask(current, task);

      if (distance === null) {
        return;
      }

      const radius = taskRadiusMeters(task);
      const key = String(task.id);
      const wasInside = insideRef.current[key] === true;
      const snooze = getLocationSnooze(task);

      // ---- timer snooze: "remind me again in N minutes" ----
      if (snooze?.kind === 'timer') {
        if (Number.isFinite(snooze.wakeAt) && Date.now() < snooze.wakeAt) {
          // Still quiet. Keep the inside flag honest so a restart
          // cannot re-fire this visit early.
          if (!wasInside && distance <= radius) {
            insideRef.current[key] = true;
          }
          return;
        }

        // Wake time reached — re-raise the alarm wherever the user is.
        forgetLocationSnooze(task.id);
        delete insideRef.current[key];
        arrived.push({ task, distance, reAlert: true });
        return;
      }

      if (distance <= radius) {
        // ---- reenter snooze: "next time I arrive" ----
        if (snooze?.kind === 'reenter') {
          // Silence THIS visit; leaving the radius (below) re-arms it.
          if (!wasInside) {
            insideRef.current[key] = true;
            persistInside();
          }
          return;
        }

        if (!wasInside) {
          insideRef.current[key] = true;
          arrived.push({ task, distance });
        }

        return;
      }

      // Moved back out (plus a margin, so the boundary does not flicker)
      // -> re-arm the reminder for the next visit.
      if (wasInside && distance > radius + ARRIVAL_HYSTERESIS_METERS) {
        delete insideRef.current[key];
        persistInside();

        // A "next time I arrive" snooze has served its purpose once the
        // user leaves: the next entry must alert normally again.
        if (snooze?.kind === 'reenter') {
          forgetLocationSnooze(task.id);
        }
      }
    });

    if (!arrived.length) {
      return;
    }

    persistInside();
    raiseAlarm(arrived);
  }, [persistInside, raiseAlarm]);

  // Re-evaluate on every position fix.
  useEffect(() => {
    evaluate();
  }, [position, evaluate]);

  // Re-evaluate on a slow tick too (timer-snooze wake-ups while still).
  useEffect(() => {
    const intervalId = setInterval(evaluate, SNOOZE_TICK_MS);

    return () => clearInterval(intervalId);
  }, [evaluate]);

  return null;
};

export default GeofenceWatcher;







































// import React, { useCallback, useEffect, useRef } from 'react';
// import { Alert } from 'react-native';
// import AsyncStorage from '@react-native-async-storage/async-storage';

// import { useLocation } from '../context/LocationContext';
// import { getJson } from '../services/locationApi';
// import { navigate } from '../navigation/navigationRef';
// import {
//   ARRIVAL_HYSTERESIS_METERS,
//   distanceToTask,
//   formatDistance,
//   taskRadiusMeters,
// } from '../services/location';

// // Which tasks we already consider ourselves "inside" — persisted so an
// // app restart does not re-fire an alert for a place we are still standing in.
// const INSIDE_KEY = 'geofence_inside_v1';

// // How often to re-read the geofence feed (new tasks, completed tasks...).
// const TARGETS_REFRESH_MS = 2 * 60 * 1000;

// /**
//  * Headless component: watches the user's position and raises an arrival
//  * alert when they come within a saved task's radius.
//  *
//  * Renders nothing. Mounted once, next to the navigator.
//  */
// const GeofenceWatcher = () => {
//   const { position } = useLocation();

//   // Kept in refs so the position effect never needs to re-subscribe.
//   const targetsRef = useRef([]);
//   const insideRef = useRef({});

//   const persistInside = useCallback(() => {
//     AsyncStorage.setItem(INSIDE_KEY, JSON.stringify(insideRef.current)).catch(
//       () => {},
//     );
//   }, []);

//   // Restore which places we were already inside.
//   useEffect(() => {
//     let cancelled = false;

//     (async () => {
//       try {
//         const stored = await AsyncStorage.getItem(INSIDE_KEY);

//         if (!cancelled && stored) {
//           insideRef.current = JSON.parse(stored) || {};
//         }
//       } catch (parseFailure) {
//         insideRef.current = {};
//       }
//     })();

//     return () => {
//       cancelled = true;
//     };
//   }, []);

//   const loadTargets = useCallback(async () => {
//     // Nothing to watch before login.
//     const token = await AsyncStorage.getItem('token');

//     if (!token) {
//       return;
//     }

//     try {
//       const data = await getJson('/Task/geofences');

//       targetsRef.current = Array.isArray(data?.data) ? data.data : [];
//     } catch (loadFailure) {
//       // Offline, or a 401 already handled: keep the last
//       // known list rather than dropping every reminder.
//     }
//   }, []);

//   useEffect(() => {
//     loadTargets();

//     const intervalId = setInterval(loadTargets, TARGETS_REFRESH_MS);

//     return () => clearInterval(intervalId);
//   }, [loadTargets]);

//   const openTask = useCallback(task => {
//     navigate('TaskOverviewScreen', { task });
//   }, []);

//   useEffect(() => {
//     if (!position || !targetsRef.current.length) {
//       return;
//     }

//     const arrived = [];

//     targetsRef.current.forEach(task => {
//       const distance = distanceToTask(position, task);

//       if (distance === null) {
//         return;
//       }

//       const radius = taskRadiusMeters(task);
//       const key = String(task.id);
//       const wasInside = insideRef.current[key] === true;

//       if (distance <= radius) {
//         if (!wasInside) {
//           insideRef.current[key] = true;
//           arrived.push({ task, distance });
//         }

//         return;
//       }

//       // Moved back out (plus a margin, so the boundary does not flicker)
//       // -> re-arm the reminder for the next visit.
//       if (wasInside && distance > radius + ARRIVAL_HYSTERESIS_METERS) {
//         delete insideRef.current[key];
//       }
//     });

//     if (!arrived.length) {
//       return;
//     }

//     persistInside();

//     // Several tasks saved at the same place = one combined alert.
//     if (arrived.length === 1) {
//       const { task, distance } = arrived[0];

//       Alert.alert(
//         '📍 You are near a saved place',
//         `"${task.title || 'Task'}" — you're ${formatDistance(
//           distance,
//         )} from where you saved it.`,
//         [
//           { text: 'Dismiss', style: 'cancel' },
//           { text: 'View Task', onPress: () => openTask(task) },
//         ],
//       );

//       return;
//     }

//     Alert.alert(
//       `📍 ${arrived.length} saved tasks are near you`,
//       arrived
//         .map(({ task, distance }) => `• ${task.title || 'Task'} (${formatDistance(distance)})`)
//         .join('\n'),
//       [
//         { text: 'Dismiss', style: 'cancel' },
//         {
//           text: 'View First',
//           onPress: () => openTask(arrived[0].task),
//         },
//       ],
//     );
//   }, [position, openTask, persistInside]);

//   return null;
// };

// export default GeofenceWatcher;






































// // import React, { useCallback, useEffect, useRef } from 'react';
// // import { Alert } from 'react-native';
// // import AsyncStorage from '@react-native-async-storage/async-storage';

// // import { useLocation } from '../context/LocationContext';
// // import { getJson } from '../services/locationApi';
// // import { navigate } from '../navigation/navigationRef';
// // import {
// //   ARRIVAL_HYSTERESIS_METERS,
// //   distanceToTask,
// //   formatDistance,
// //   taskRadiusMeters,
// // } from '../services/location';

// // // Which tasks we already consider ourselves "inside" — persisted so an
// // // app restart does not re-fire an alert for a place we are still standing in.
// // const INSIDE_KEY = 'geofence_inside_v1';

// // // How often to re-read the geofence feed (new tasks, completed tasks...).
// // const TARGETS_REFRESH_MS = 2 * 60 * 1000;

// // /**
// //  * Headless component: watches the user's position and raises an arrival
// //  * alert when they come within a saved task's radius.
// //  *
// //  * Renders nothing. Mounted once, next to the navigator.
// //  */
// // const GeofenceWatcher = () => {
// //   const { position } = useLocation();

// //   // Kept in refs so the position effect never needs to re-subscribe.
// //   const targetsRef = useRef([]);
// //   const insideRef = useRef({});

// //   const persistInside = useCallback(() => {
// //     AsyncStorage.setItem(INSIDE_KEY, JSON.stringify(insideRef.current)).catch(
// //       () => {},
// //     );
// //   }, []);

// //   // Restore which places we were already inside.
// //   useEffect(() => {
// //     let cancelled = false;

// //     (async () => {
// //       try {
// //         const stored = await AsyncStorage.getItem(INSIDE_KEY);

// //         if (!cancelled && stored) {
// //           insideRef.current = JSON.parse(stored) || {};
// //         }
// //       } catch (parseFailure) {
// //         insideRef.current = {};
// //       }
// //     })();

// //     return () => {
// //       cancelled = true;
// //     };
// //   }, []);

// //   const loadTargets = useCallback(async () => {
// //     // Nothing to watch before login.
// //     const token = await AsyncStorage.getItem('token');

// //     if (!token) {
// //       return;
// //     }

// //     try {
// //       const data = await getJson('/Task/geofences');

// //       targetsRef.current = Array.isArray(data?.data) ? data.data : [];
// //     } catch (loadFailure) {
// //       // Offline, or a 401 already handled: keep the last
// //       // known list rather than dropping every reminder.
// //     }
// //   }, []);

// //   useEffect(() => {
// //     loadTargets();

// //     const intervalId = setInterval(loadTargets, TARGETS_REFRESH_MS);

// //     return () => clearInterval(intervalId);
// //   }, [loadTargets]);

// //   const openTask = useCallback(task => {
// //     navigate('TaskOverviewScreen', { task });
// //   }, []);

// //   useEffect(() => {
// //     if (!position || !targetsRef.current.length) {
// //       return;
// //     }

// //     const arrived = [];

// //     targetsRef.current.forEach(task => {
// //       const distance = distanceToTask(position, task);

// //       if (distance === null) {
// //         return;
// //       }

// //       const radius = taskRadiusMeters(task);
// //       const key = String(task.id);
// //       const wasInside = insideRef.current[key] === true;

// //       if (distance <= radius) {
// //         if (!wasInside) {
// //           insideRef.current[key] = true;
// //           arrived.push({ task, distance });
// //         }

// //         return;
// //       }

// //       // Moved back out (plus a margin, so the boundary does not flicker)
// //       // -> re-arm the reminder for the next visit.
// //       if (wasInside && distance > radius + ARRIVAL_HYSTERESIS_METERS) {
// //         delete insideRef.current[key];
// //       }
// //     });

// //     if (!arrived.length) {
// //       return;
// //     }

// //     persistInside();

// //     // Several tasks saved at the same place = one combined alert.
// //     if (arrived.length === 1) {
// //       const { task, distance } = arrived[0];

// //       Alert.alert(
// //         '📍 You are near a saved place',
// //         `"${task.title || 'Task'}" — you're ${formatDistance(
// //           distance,
// //         )} from where you saved it.`,
// //         [
// //           { text: 'Dismiss', style: 'cancel' },
// //           { text: 'View Task', onPress: () => openTask(task) },
// //         ],
// //       );

// //       return;
// //     }

// //     Alert.alert(
// //       `📍 ${arrived.length} saved tasks are near you`,
// //       arrived
// //         .map(({ task, distance }) => `• ${task.title || 'Task'} (${formatDistance(distance)})`)
// //         .join('\n'),
// //       [
// //         { text: 'Dismiss', style: 'cancel' },
// //         {
// //           text: 'View First',
// //           onPress: () => openTask(arrived[0].task),
// //         },
// //       ],
// //     );
// //   }, [position, openTask, persistInside]);

// //   return null;
// // };

// // export default GeofenceWatcher;
