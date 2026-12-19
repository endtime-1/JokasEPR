type AppEnvironment = {
  NODE_ENV: "development" | "test" | "production";
  DATABASE_URL: string;
  JWT_ACCESS_SECRET: string;
  JWT_REFRESH_SECRET: string;
  JWT_ACCESS_TTL: string;
  JWT_REFRESH_TTL_DAYS: string;
  API_PORT: string;
  API_PREFIX: string;
  API_VERSION: string;
  WEB_ORIGIN: string;
  UPLOAD_MAX_MB: string;
  AI_API_KEY?: string;        // legacy single-key fallback
  OPENROUTER_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  AI_MODEL?: string;
  AI_MODELS?: string;
  // Email (Nodemailer SMTP)
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM_ADDRESS?: string;
  SMTP_FROM_NAME?: string;
  // SMS (Twilio)
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM_NUMBER?: string;
  // WhatsApp (Twilio WhatsApp or Meta Cloud API)
  WHATSAPP_API_URL?: string;
  WHATSAPP_API_TOKEN?: string;
  WHATSAPP_FROM_NUMBER?: string;
  // QuickBooks Online Integration
  QB_CLIENT_ID?: string;
  QB_CLIENT_SECRET?: string;
  QB_REDIRECT_URI?: string;
  QB_ENVIRONMENT?: string;
  QB_TOKEN_ENCRYPTION_KEY?: string;
  QB_WEBHOOK_VERIFIER_TOKEN?: string;
  // Encrypts staff national ID, bank account, SSNIT and TIN numbers before they are stored. Its own secret: keep it safe and backed up
  // separately, because without it those values cannot be recovered from any backup. See docs/staff-data-protection.md.
  FIELD_ENCRYPTION_KEY?: string;
};

const defaults: Partial<AppEnvironment> = {
  NODE_ENV: "development",
  JWT_ACCESS_TTL: "15m",
  JWT_REFRESH_TTL_DAYS: "30",
  API_PORT: "4001",
  API_PREFIX: "api",
  API_VERSION: "1",
  UPLOAD_MAX_MB: "10",
  AI_MODEL: "deepseek/deepseek-chat"
};

export function validateEnvironment(config: Record<string, unknown>): AppEnvironment {
  const env = { ...defaults, ...config } as AppEnvironment;
  const missing = ["DATABASE_URL", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"].filter((key) => !env[key as keyof AppEnvironment]);

  // WEB_ORIGIN drives both CORS and cookie-scoping. A silent localhost default
  // in production would pass startup but reject every real browser request with
  // an opaque CORS error — fail fast instead so a missing env var is caught at
  // deploy time, not discovered by a user hitting a broken login.
  if (env.NODE_ENV === "production" && !env.WEB_ORIGIN) {
    missing.push("WEB_ORIGIN");
  } else if (!env.WEB_ORIGIN) {
    env.WEB_ORIGIN = "http://localhost:3000";
  }

  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}`);
  }

  if (!["development", "test", "production"].includes(env.NODE_ENV)) {
    throw new Error("NODE_ENV must be one of development, test, or production.");
  }

  if (env.JWT_ACCESS_SECRET.length < 32 || env.JWT_REFRESH_SECRET.length < 32) {
    throw new Error("JWT secrets must be at least 32 characters.");
  }

  // A short key would make every save of a staff record fail: say so when the server starts, not when someone saves.
  if (env.FIELD_ENCRYPTION_KEY && env.FIELD_ENCRYPTION_KEY.length < 32) {
    throw new Error("FIELD_ENCRYPTION_KEY must be at least 32 characters (generate one with: openssl rand -base64 48).");
  }
  if (env.NODE_ENV === "production" && !env.FIELD_ENCRYPTION_KEY) {
    console.warn("FIELD_ENCRYPTION_KEY is not set: staff national ID, bank account, SSNIT and TIN numbers are being stored as plain text. See docs/staff-data-protection.md.");
  }

  if (Number.isNaN(Number(env.API_PORT)) || Number(env.API_PORT) <= 0) {
    throw new Error("API_PORT must be a positive number.");
  }

  if (Number.isNaN(Number(env.JWT_REFRESH_TTL_DAYS)) || Number(env.JWT_REFRESH_TTL_DAYS) <= 0) {
    throw new Error("JWT_REFRESH_TTL_DAYS must be a positive number.");
  }

  return env;
}

