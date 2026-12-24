import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.worldview.android',
  appName: 'Gods Eye View',
  webDir: 'dist',
  // The default bridge logging writes plugin results, SecureStorage values
  // included, to logcat in debug builds.
  loggingBehavior: 'none',
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
