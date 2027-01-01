import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { isTopAdminMfaEnforced, isLocalDevTopAdminMfaOverrideActive } from "../services/topAdminMfaPolicy.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env from backend folder first, then fallback to current working directory
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config();

const isProduction = process.env.NODE_ENV === "production";
const jwtSecret = process.env.JWT_SECRET || (isProduction ? "" : "change-me-dev-only");

if (!jwtSecret && isProduction) {
  throw new Error("JWT_SECRET is required in production");
}

const databaseUrl =
  process.env.DATABASE_URL ||
  process.env.MYSQL_URL ||
  process.env.MYSQL_PUBLIC_URL ||
  null;

const dbHost = process.env.DB_HOST || process.env.MYSQLHOST || "127.0.0.1";
const isLocalOrPrivateHost =
  dbHost === "127.0.0.1" ||
  dbHost === "localhost" ||
  dbHost.endsWith(".railway.internal");

const dbSsl =
  process.env.DB_SSL !== undefined
    ? process.env.DB_SSL === "true"
    : Boolean(
        databaseUrl &&
          (databaseUrl.includes("ssl-mode=REQUIRED") ||
            databaseUrl.includes("ssl=true") ||
            (isProduction && !databaseUrl.includes(".railway.internal")))
      ) ||
      (isProduction && !isLocalOrPrivateHost && !dbHost.endsWith(".proxy.rlwy.net"));

export const env = {
  isProduction,
  port: Number(process.env.PORT || 4000),
  jwtSecret: jwtSecret || "change-me-dev-only",
  databaseUrl,
  dbHost,
  dbPort: Number(process.env.DB_PORT || process.env.MYSQLPORT || 3306),
  dbUser: process.env.DB_USER || process.env.MYSQLUSER || "root",
  dbPassword:
    process.env.DB_PASSWORD !== undefined
      ? process.env.DB_PASSWORD
      : process.env.MYSQLPASSWORD !== undefined
      ? process.env.MYSQLPASSWORD
      : "",
  dbName: process.env.DB_NAME || process.env.MYSQLDATABASE || "mobile_pos",
  dbSsl,
  // Top Admin MFA is mandatory by default; legacy ENFORCE_TOP_ADMIN_MFA is ignored.
  enforceTopAdminMfa: isTopAdminMfaEnforced(),
  localDevTopAdminMfaOverride: isLocalDevTopAdminMfaOverrideActive(),
  // MFA re-enabled for all portals (owner ruling 1 Jan 2027, ending the
  // 22 Dec 2026 temporary suspension). Default enforced; only an explicit
  // TOTP_SUSPENDED_COMPANY_EMPLOYEE=true suspends Company Admin / Employee
  // portals again (emergency kill-switch). Never applies to SaaS Top Admin.
  // If Railway still carries the old "true" value it must be set to
  // "false" (or removed) and the API redeployed.
  totpSuspendedCompanyEmployee:
    String(process.env.TOTP_SUSPENDED_COMPANY_EMPLOYEE ?? "false").trim().toLowerCase() === "true"
};

