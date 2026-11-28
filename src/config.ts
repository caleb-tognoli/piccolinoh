import "dotenv/config";
import { z } from "zod";

const optional = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.string().min(1).optional(),
);

/** Whether `zone` is an IANA time zone this host knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const schema = z
  .object({
    DISCORD_TOKEN: z.string().min(1, "DISCORD_TOKEN is required"),
    DISCORD_GUILD_ID: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().regex(/^\d{17,20}$/, "DISCORD_GUILD_ID must be a snowflake").optional(),
    ),
    HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
    JOIN_TOKEN_SECRET: z.string().min(32, "JOIN_TOKEN_SECRET must be at least 32 characters"),
    DATA_DIR: z.string().min(1).default("data"),
    /** Signing in on the site with Discord: the application's OAuth2 secret turns it on. */
    DISCORD_CLIENT_SECRET: optional,
    /** The application's id, when it isn't the bot's own (it almost always is). */
    DISCORD_CLIENT_ID: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().regex(/^\d{17,20}$/, "DISCORD_CLIENT_ID must be a snowflake").optional(),
    ),
    SPOTIFY_CLIENT_ID: optional,
    SPOTIFY_CLIENT_SECRET: optional,
    VIMEO_TOKEN: optional,
    /** Where Wrapped's months, days and hours start (an IANA zone); the host's zone when empty. */
    STATS_TIMEZONE: z.preprocess(
      (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : Intl.DateTimeFormat().resolvedOptions().timeZone),
      z.string().refine(isTimeZone, "STATS_TIMEZONE must be an IANA time zone like Europe/Paris"),
    ),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  })
  .refine((c) => !!c.SPOTIFY_CLIENT_ID === !!c.SPOTIFY_CLIENT_SECRET, {
    message: "SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET must both be set or both empty",
    path: ["SPOTIFY_CLIENT_ID"],
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const config = Object.freeze(parsed.data);
