import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

const STOP_UPDATES_CHANNEL_ID = "stop-updates";
const STOP_UPDATES_NOTIFICATION_ID = "pietown-stop-updates";

let handlerConfigured = false;
let channelConfigured = false;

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

async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== "android" || channelConfigured) return;
  channelConfigured = true;
  try {
    if (typeof Notifications.setNotificationChannelAsync === "function") {
      await Notifications.setNotificationChannelAsync(STOP_UPDATES_CHANNEL_ID, {
        name: "Updated stop alerts",
        importance: Notifications.AndroidImportance.DEFAULT,
        description: "Alerts when a rider fix or hours update affects an upcoming resupply stop.",
      });
    }
  } catch {
    channelConfigured = false;
  }
}

function isPermissionGranted(status: Notifications.NotificationPermissionsStatus): boolean {
  return Boolean(
    status.granted ||
      status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL,
  );
}

/** Request permission to post local stop-update notifications. */
export async function requestAlertPermissions(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  ensureForegroundHandler();
  try {
    await ensureAndroidChannel();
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
    await ensureAndroidChannel();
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
