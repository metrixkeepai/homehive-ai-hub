import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId: "com.matrixkeep.app",
  appName: "MatrixKeep",
  webDir: "dist",
  ios: { path: "../ios", contentInset: "never" },
  android: { path: "../android", allowMixedContent: false },
  server: { androidScheme: "https" },
  loggingBehavior: "none",
  plugins: { Keyboard: { resize: "native" } },
};
export default config;
