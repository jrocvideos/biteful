import test from "node:test";
import assert from "node:assert/strict";
import {
  StartupSafetyError,
  assertExternalSideEffectAllowed,
  isTestAccount,
  resolveRuntimeConfig,
  runStartupSafely,
  verifyDatabaseIdentity,
} from "../src/environment-guard.js";

function env(overrides = {}) {
  return {
    APP_ENV: "staging",
    DATABASE_URL: "postgres://not-a-real-credential.invalid/staging",
    EXPECTED_DATABASE_NAME: "boufet_staging",
    EXPECTED_DATABASE_ID: "11111111-1111-4111-8111-111111111111",
    ...overrides,
  };
}

function poolWithIdentity(overrides = {}) {
  const databaseName = overrides.databaseName || "boufet_staging";
  const environment = overrides.environment || "staging";
  const databaseId = overrides.databaseId || "11111111-1111-4111-8111-111111111111";
  return {
    async query(sql) {
      if (sql.includes("current_database")) return { rows: [{ database_name: databaseName }] };
      if (sql.includes("boufet_runtime_identity")) return { rows: [{ environment, database_id: databaseId }] };
      throw new Error("Unexpected query");
    },
  };
}

function expectCode(code, callback) {
  return assert.rejects(callback, (error) => error instanceof StartupSafetyError && error.code === code);
}

test("APP_ENV is mandatory and cannot be inferred from NODE_ENV", () => {
  assert.throws(() => resolveRuntimeConfig(env({ APP_ENV: "", NODE_ENV: "production" })), (error) => error.code === "ENVIRONMENT_UNCLEAR");
});

test("unknown deployment identities fail closed", () => {
  assert.throws(() => resolveRuntimeConfig(env({ APP_ENV: "prod" })), (error) => error.code === "ENVIRONMENT_UNCLEAR");
});

test("DATABASE_URL has no unsafe localhost fallback", () => {
  assert.throws(() => resolveRuntimeConfig(env({ DATABASE_URL: "" })), (error) => error.code === "STARTUP_CONFIGURATION_REQUIRED");
});

test("expected database name and identity are mandatory", () => {
  assert.throws(() => resolveRuntimeConfig(env({ EXPECTED_DATABASE_NAME: "" })), (error) => error.code === "STARTUP_CONFIGURATION_REQUIRED");
  assert.throws(() => resolveRuntimeConfig(env({ EXPECTED_DATABASE_ID: "" })), (error) => error.code === "STARTUP_CONFIGURATION_REQUIRED");
});

test("migrations and backfills are independently opt-in", () => {
  const runtime = resolveRuntimeConfig(env({ RUN_MIGRATIONS: "true", RUN_BACKFILLS: "false" }));
  assert.equal(runtime.runMigrations, true);
  assert.equal(runtime.runBackfills, false);
});

test("only literal true enables write flags", () => {
  const runtime = resolveRuntimeConfig(env({ RUN_MIGRATIONS: "TRUE", RUN_BACKFILLS: "1" }));
  assert.equal(runtime.runMigrations, false);
  assert.equal(runtime.runBackfills, false);
});

test("staging external effects stay disabled even if an override is copied", () => {
  const runtime = resolveRuntimeConfig(env({ ALLOW_EXTERNAL_SIDE_EFFECTS: "true" }));
  assert.equal(runtime.externalSideEffects, false);
  assert.throws(() => assertExternalSideEffectAllowed(runtime), (error) => error.code === "EXTERNAL_SIDE_EFFECTS_DISABLED");
});

test("production live effects require an explicit opt-in", () => {
  assert.equal(resolveRuntimeConfig(env({ APP_ENV: "production" })).externalSideEffects, false);
  assert.equal(resolveRuntimeConfig(env({ APP_ENV: "production", ALLOW_EXTERNAL_SIDE_EFFECTS: "true" })).externalSideEffects, true);
});

test("test accounts are recognized by ID, email, or explicit flag", () => {
  const accountEnv = { TEST_ACCOUNT_IDS: "driver-1", TEST_ACCOUNT_EMAILS: "Test@Example.com" };
  assert.equal(isTestAccount({ id: "driver-1" }, accountEnv), true);
  assert.equal(isTestAccount({ email: "test@example.com" }, accountEnv), true);
  assert.equal(isTestAccount({ is_test_account: true }, accountEnv), true);
  assert.equal(isTestAccount({ id: "real-user" }, accountEnv), false);
});

test("test accounts cannot invoke production live effects", () => {
  const runtime = resolveRuntimeConfig(env({ APP_ENV: "production", ALLOW_EXTERNAL_SIDE_EFFECTS: "true", TEST_ACCOUNT_IDS: "test-driver" }));
  assert.throws(
    () => assertExternalSideEffectAllowed(runtime, { user: { id: "test-driver" }, env: env({ TEST_ACCOUNT_IDS: "test-driver" }) }),
    (error) => error.code === "TEST_ACCOUNT_COMMERCIAL_ACTION_BLOCKED",
  );
});

test("database name mismatch blocks startup", async () => {
  const runtime = resolveRuntimeConfig(env());
  await expectCode("DATABASE_IDENTITY_MISMATCH", () => verifyDatabaseIdentity(poolWithIdentity({ databaseName: "boufet_production" }), runtime));
});

test("staging cannot use a production database marker", async () => {
  const runtime = resolveRuntimeConfig(env());
  await expectCode("DATABASE_ENVIRONMENT_MISMATCH", () => verifyDatabaseIdentity(poolWithIdentity({ environment: "production" }), runtime));
});

test("database marker ID mismatch blocks startup", async () => {
  const runtime = resolveRuntimeConfig(env());
  await expectCode("DATABASE_IDENTITY_MISMATCH", () => verifyDatabaseIdentity(poolWithIdentity({ databaseId: "22222222-2222-4222-8222-222222222222" }), runtime));
});

test("an unreadable identity marker fails closed", async () => {
  const pool = { async query() { throw new Error("relation missing"); } };
  await expectCode("DATABASE_IDENTITY_UNVERIFIED", () => verifyDatabaseIdentity(pool, resolveRuntimeConfig(env())));
});

test("matching database identity returns non-secret proof", async () => {
  const identity = await verifyDatabaseIdentity(poolWithIdentity(), resolveRuntimeConfig(env()));
  assert.deepEqual(identity, {
    appEnv: "staging",
    databaseName: "boufet_staging",
    databaseId: "11111111-1111-4111-8111-111111111111",
  });
});

test("startup does not run migrations or backfills by default", async () => {
  const calls = [];
  await runStartupSafely({
    env: env(),
    pool: poolWithIdentity(),
    migrate: () => calls.push("migrate"),
    backfill: () => calls.push("backfill"),
    listen: () => calls.push("listen"),
  });
  assert.deepEqual(calls, ["listen"]);
});

test("startup verifies identity before migrations, backfills, and listener", async () => {
  const calls = [];
  const pool = {
    async query(sql) {
      calls.push(sql.includes("current_database") ? "verify-name" : "verify-marker");
      return poolWithIdentity().query(sql);
    },
  };
  await runStartupSafely({
    env: env({ RUN_MIGRATIONS: "true", RUN_BACKFILLS: "true" }),
    pool,
    migrate: () => calls.push("migrate"),
    backfill: () => calls.push("backfill"),
    listen: () => calls.push("listen"),
  });
  assert.deepEqual(calls, ["verify-name", "verify-marker", "migrate", "backfill", "listen"]);
});

test("identity failure prevents every write and listener", async () => {
  const calls = [];
  await expectCode("DATABASE_ENVIRONMENT_MISMATCH", () => runStartupSafely({
    env: env(),
    pool: poolWithIdentity({ environment: "production" }),
    migrate: () => calls.push("migrate"),
    backfill: () => calls.push("backfill"),
    listen: () => calls.push("listen"),
  }));
  assert.deepEqual(calls, []);
});

test("migration failure prevents backfill and listener", async () => {
  const calls = [];
  await assert.rejects(() => runStartupSafely({
    env: env({ RUN_MIGRATIONS: "true", RUN_BACKFILLS: "true" }),
    pool: poolWithIdentity(),
    migrate: () => { calls.push("migrate"); throw new Error("migration failed"); },
    backfill: () => calls.push("backfill"),
    listen: () => calls.push("listen"),
  }), /migration failed/);
  assert.deepEqual(calls, ["migrate"]);
});
