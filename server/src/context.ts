import { Db } from './db.js';
import { smsFromEnv, type SmsProvider } from './sms.js';
import { Ledger } from './ledger.js';

export interface Ctx {
  db: Db;
  ledger: Ledger;
  config: Config;
}

export interface Config {
  /** Months a fuel lot stays redeemable after activation. */
  lotValidityMonths: number;
  /** Seconds an attendant's request stays open for approval. */
  redemptionTtlSeconds: number;
  /** Seconds between challenge QR rotations; the previous challenge stays valid one more period. */
  challengeRotateSeconds: number;
  /** Pump meter variance (absolute mgal) tolerated before the shift is held for review. */
  varianceToleranceMgal: number;
  /** POS vs charged variance (absolute minor units) tolerated before the shift is held. */
  varianceToleranceMinor: number;
  /** Offline terminals: max an employee can spend per terminal between syncs (minor units). */
  offlinePerEmployeeMinor: number;
  /** Offline terminals: max total a terminal can approve between syncs (minor units). */
  offlineTerminalMinor: number;
  /** Hours an offline pack stays usable after it was downloaded. */
  offlinePackHours: number;
  /** Failed PIN attempts before the wallet locks. */
  maxPinFailures: number;
  /**
   * Demo only: terminal keys are derived from the terminal id and activation codes stay reusable, so a
   * device stays signed in to its terminal when an in-memory demo database is re-seeded.
   */
  demoTerminals: boolean;
  /**
   * Distributor staff (admin, treasury, approver) must use two-step sign-in. On by default; the hosted demo
   * turns it off so testers can sign in with the published demo passwords (they can still turn it on).
   */
  requireTwoStep: boolean;
  /** The Android apps: oldest build still allowed to call the API, and where to download the current one. */
  apps: AppReleases;
  /** Where SMS go: by default nowhere (recorded only), see sms.ts. */
  sms: SmsProvider;
}

export interface AppRelease {
  /** Builds below this get "update required" (426). 0 lets every build in. */
  minBuild: number;
  /** Where drivers and stations download the APK. */
  downloadUrl: string;
}
export type AppReleases = Record<'wallet' | 'station', AppRelease>;

const RELEASES = 'https://github.com/judejbPB/Prepaid-fuel/releases/download/android-test';
const envInt = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);

/** MIN_WALLET_BUILD / MIN_STATION_BUILD and WALLET_APK_URL / STATION_APK_URL, read once at start. */
export function appReleasesFromEnv(env: Record<string, string | undefined> = process.env): AppReleases {
  return {
    wallet: { minBuild: envInt(env.MIN_WALLET_BUILD), downloadUrl: env.WALLET_APK_URL || `${RELEASES}/ALFA-Wallet.apk` },
    station: { minBuild: envInt(env.MIN_STATION_BUILD), downloadUrl: env.STATION_APK_URL || `${RELEASES}/ALFA-Station.apk` },
  };
}

export const defaultConfig: Config = {
  lotValidityMonths: 9,
  redemptionTtlSeconds: 180,
  challengeRotateSeconds: 30,
  varianceToleranceMgal: 2000,
  varianceToleranceMinor: 150000,
  maxPinFailures: 5,
  offlinePerEmployeeMinor: 500_000,
  offlineTerminalMinor: 10_000_000,
  offlinePackHours: 24,
  demoTerminals: false,
  requireTwoStep: true,
  apps: appReleasesFromEnv(),
  sms: smsFromEnv(),
};

export function createCtx(path = ':memory:', config: Partial<Config> = {}): Ctx {
  const db = new Db(path);
  return { db, ledger: new Ledger(db), config: { ...defaultConfig, ...config } };
}
