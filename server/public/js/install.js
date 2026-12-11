// Progressive enhancement for Hammerhead Companion App sideloading on mobile browsers:
// opens the phone's native share sheet with the direct latest APK URL so riders can pick
// "Hammerhead Companion" in one tap (in addition to long-pressing the .apk link).
const APK_URL = "https://github.com/dstn-c/pie-town/releases/latest/download/pie-town.apk";

const shareBtn = document.getElementById("shareKaroo");
if (shareBtn && typeof navigator !== "undefined" && typeof navigator.share === "function") {
  shareBtn.hidden = false;
  const hint = document.getElementById("shareKarooHint");
  if (hint) hint.hidden = false;
  shareBtn.addEventListener("click", async () => {
    try {
      await navigator.share({
        title: "Pie Town for Hammerhead Karoo",
        url: APK_URL,
      });
    } catch {
      // User dismissed share sheet; no error needed.
    }
  });
}
