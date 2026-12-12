import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

const STOP_UPDATES_CHANNEL_ID = "stop-updates";
const STOP_UPDATES_NOTIFICATION_ID = "pietown-stop-updates";
const APPROACH_ALERTS_CHANNEL_ID = "approach-alerts";
const APPROACH_NOTIFICATION_PREFIX = "pietown-approach-";

let handlerConfigured = false;
let channelsConfigured = false;

function ensureForegroundHandler(): void {
  if (handlerConfigured || Platform.OS === "web") return;
  handlerConfigured = true;
  try {
    if (typeof Notifications.setNotificationHandler === "function") {
      Notifications.setNotificationHandler({
        handleNotification: async () => ({
          shouldShowBanner: true,
          shouldShowList: true,
          shouldPlaySound: true,
          shouldSetBadge: false,
        }),
      });
    }
  } catch {
    // Ignore in environments where foreground notification handler is unavailable (e.g. Expo Go / web).
  }
}

ensureForegroundHandler();

async function ensureAndroidChannels(): Promise<void> {
  if (Platform.OS !== "android" || channelsConfigured) return;
  channelsConfigured = true;
  try {
    if (typeof Notifications.setNotificationChannelAsync === "function") {
      await Notifications.setNotificationChannelAsync(STOP_UPDATES_CHANNEL_ID, {
        name: "Updated stop alerts",
        importance: Notifications.AndroidImportance.DEFAULT,
        description: "Alerts when a rider fix or hours update affects an upcoming resupply stop.",
      });
      await Notifications.setNotificationChannelAsync(APPROACH_ALERTS_CHANNEL_ID, {
        name: "Approaching stop alerts",
        importance: Notifications.AndroidImportance.HIGH,
        description: "Compact offline alerts as you approach food or water — mirrors to bike computers and watches.",
      });
    }
  } catch {
    channelsConfigured = false;
  }
}

function isPermissionGranted(status: Notifications.NotificationPermissionsStatus): boolean {
  return Boolean(
    status.granted ||
      status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL,
  );
}

/** Request permission to post local stop-update and approach notifications. */
export async function requestAlertPermissions(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  ensureForegroundHandler();
  try {
    await ensureAndroidChannels();
    const current = await Notifications.getPermissionsAsync();
    if (isPermissionGranted(current)) return true;
    const requested = await Notifications.requestPermissionsAsync();
    return isPermissionGranted(requested);
  } catch {
    return false;
  }
}

/** Fire an immediate local notification for updated upcoming stops when permitted. */
export async function sendStopUpdateNotification(title: string, body: string): Promise<boolean> {
  if (Platform.OS === "web") return false;
  ensureForegroundHandler();
  try {
    const perms = await Notifications.getPermissionsAsync();
    if (!isPermissionGranted(perms)) return false;
    await ensureAndroidChannels();
    await Notifications.scheduleNotificationAsync({
      identifier: STOP_UPDATES_NOTIFICATION_ID,
      content: {
        title,
        body,
        sound: "default",
      },
      trigger: Platform.OS === "android" ? { channelId: STOP_UPDATES_CHANNEL_ID } : null,
    });
    return true;
  } catch {
    // Never crash background or foreground sync if local notifications fail in unsupported runtimes.
    return false;
  }
}

/** Fire an immediate high-priority local notification for an approaching stop (mirrors to BT head units). */
export async function sendApproachNotification(id: string, title: string, body: string): Promise<boolean> {
  if (Platform.OS === "web") return false;
  ensureForegroundHandler();
  try {
    const perms = await Notifications.getPermissionsAsync();
    if (!isPermissionGranted(perms)) return false;
    await ensureAndroidChannels();
    await Notifications.scheduleNotificationAsync({
      identifier: `${APPROACH_NOTIFICATION_PREFIX}${id}`,
      content: {
        title,
        body,
        sound: "default",
      },
      trigger: Platform.OS === "android" ? { channelId: APPROACH_ALERTS_CHANNEL_ID } : null,
    });
    return true;
  } catch {
    // Never crash riding UI if local notifications fail in unsupported runtimes.
    return false;
  }
}
