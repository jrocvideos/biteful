const APP_ENVIRONMENTS = new Set(["production", "staging", "development", "test"]);

export class StartupSafetyError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "StartupSafetyError";
    this.code = code;
    this.status = code === "EXTERNAL_SIDE_EFFECTS_DISABLED" || code === "TEST_ACCOUNT_COMMERCIAL_ACTION_BLOCKED" ? 403 : 503;
    this.details = details;
  }
}

function enabled(value) {
  return value === true || value === "true";
}

function required(value, name) {
  const result = String(value || "").trim();
  if (!result) throw new StartupSafetyError("STARTUP_CONFIGURATION_REQUIRED", `${name} must be configured explicitly.`);
  return result;
}

export function resolveRuntimeConfig(env = process.env) {
  const appEnv = String(env.APP_ENV || "").trim().toLowerCase();
  if (!APP_ENVIRONMENTS.has(appEnv)) {
    throw new StartupSafetyError(
      "ENVIRONMENT_UNCLEAR",
      "APP_ENV must be one of production, staging, development, or test; NODE_ENV is not a deployment identity.",
    );
  }
  return Object.freeze({
    appEnv,
    databaseUrl: required(env.DATABASE_URL, "DATABASE_URL"),
    expectedDatabaseName: required(env.EXPECTED_DATABASE_NAME, "EXPECTED_DATABASE_NAME"),
    expectedDatabaseId: required(env.EXPECTED_DATABASE_ID, "EXPECTED_DATABASE_ID"),
    runMigrations: enabled(env.RUN_MIGRATIONS),
    runBackfills: enabled(env.RUN_BACKFILLS),
    perTripPolicyTopUp: enabled(env.BOUFET_PER_TRIP_POLICY_TOP_UP),
    keepalive: enabled(env.ENABLE_KEEPALIVE),
    externalSideEffects: appEnv === "production" && enabled(env.ALLOW_EXTERNAL_SIDE_EFFECTS),
  });
}

export async function verifyDatabaseIdentity(pool, runtime) {
  let databaseResult;
  try {
    databaseResult = await pool.query("SELECT current_database() AS database_name");
  } catch (error) {
    throw new StartupSafetyError("DATABASE_IDENTITY_UNVERIFIED", "The database identity could not be read; startup is blocked.");
  }
  const actualDatabaseName = databaseResult.rows[0]?.database_name;
  if (actualDatabaseName !== runtime.expectedDatabaseName) {
    throw new StartupSafetyError("DATABASE_IDENTITY_MISMATCH", "Connected database name does not match EXPECTED_DATABASE_NAME.", {
      expected: runtime.expectedDatabaseName,
      actual: actualDatabaseName || null,
    });
  }

  let markerResult;
  try {
    markerResult = await pool.query(
      "SELECT environment, database_id::text AS database_id FROM boufet_runtime_identity WHERE singleton = TRUE",
    );
  } catch (error) {
    throw new StartupSafetyError(
      "DATABASE_IDENTITY_UNVERIFIED",
      "The boufet_runtime_identity marker is missing or unreadable; startup is blocked.",
    );
  }
  if (markerResult.rows.length !== 1) {
    throw new StartupSafetyError("DATABASE_IDENTITY_UNVERIFIED", "Exactly one runtime identity marker is required.");
  }
  const marker = markerResult.rows[0];
  if (marker.environment !== runtime.appEnv) {
    throw new StartupSafetyError("DATABASE_ENVIRONMENT_MISMATCH", "The database marker does not match APP_ENV.", {
      expected: runtime.appEnv,
      actual: marker.environment,
    });
  }
  if (marker.database_id !== runtime.expectedDatabaseId) {
    throw new StartupSafetyError("DATABASE_IDENTITY_MISMATCH", "The database marker ID does not match EXPECTED_DATABASE_ID.");
  }
  return Object.freeze({
    appEnv: runtime.appEnv,
    databaseName: actualDatabaseName,
    databaseId: marker.database_id,
  });
}

export function isTestAccount(user, env = process.env) {
  if (!user) return false;
  if (user.is_test_account === true) return true;
  const ids = new Set(String(env.TEST_ACCOUNT_IDS || "").split(",").map((value) => value.trim()).filter(Boolean));
  const emails = new Set(String(env.TEST_ACCOUNT_EMAILS || "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
  return ids.has(String(user.id || "")) || emails.has(String(user.email || "").toLowerCase());
}

export function assertExternalSideEffectAllowed(runtime, { user = null, env = process.env } = {}) {
  if (isTestAccount(user, env)) {
    throw new StartupSafetyError(
      "TEST_ACCOUNT_COMMERCIAL_ACTION_BLOCKED",
      "Test accounts cannot create real charges, real driver offers, or unreviewed commercial deliveries.",
    );
  }
  if (!runtime.externalSideEffects) {
    throw new StartupSafetyError(
      "EXTERNAL_SIDE_EFFECTS_DISABLED",
      "This environment cannot perform live payments, messages, calls, driver offers, or keepalive requests.",
    );
  }
  return true;
}

export async function runStartupSafely({ env = process.env, pool, migrate, backfill, listen }) {
  const runtime = resolveRuntimeConfig(env);
  const identity = await verifyDatabaseIdentity(pool, runtime);
  if (runtime.runMigrations) {
    if (typeof migrate !== "function") throw new StartupSafetyError("MIGRATION_RUNNER_REQUIRED", "RUN_MIGRATIONS=true requires a migration runner.");
    await migrate();
  }
  if (runtime.runBackfills) {
    if (typeof backfill !== "function") throw new StartupSafetyError("BACKFILL_RUNNER_REQUIRED", "RUN_BACKFILLS=true requires a backfill runner.");
    await backfill();
  }
  if (typeof listen !== "function") throw new StartupSafetyError("LISTENER_REQUIRED", "A server listener is required.");
  await listen();
  return { runtime, identity };
}
