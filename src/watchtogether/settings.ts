// A server's own settings, set by its admins with /settings: the time zone its
// stats and Wrapped count days in, an optional DJ role (rights.ts), and what
// guests on the site (no Discord identity) may do. Kept in guild_settings;
// a server without a row has the defaults.
import type { DatabaseSync } from "node:sqlite";
import { config, isTimeZone } from "../config.js";

export type GuestLevel = "control" | "view";

export interface GuildSettings {
  /** An IANA zone; absent means the host's default (STATS_TIMEZONE). */
  timeZone?: string;
  /** Only members with this role (or Manage Server) may skip, seek, clear… */
  djRoleId?: string;
  guests: GuestLevel;
}

export const DEFAULT_SETTINGS: GuildSettings = Object.freeze({ guests: "control" });

let db: DatabaseSync | undefined;
const cache = new Map<string, GuildSettings>();

type ChangeListener = (guildId: string, settings: GuildSettings) => void;
const listeners = new Set<ChangeListener>();

export function onSettingsChange(fn: ChangeListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function openSettings(database: DatabaseSync): void {
  db = database;
  cache.clear();
}

export function closeSettings(): void {
  db = undefined;
  cache.clear();
}

interface Row {
  time_zone: string | null;
  dj_role_id: string | null;
  guests: GuestLevel;
}

export function getSettings(guildId: string): GuildSettings {
  const hit = cache.get(guildId);
  if (hit) return hit;
  const row = db?.prepare("SELECT time_zone, dj_role_id, guests FROM guild_settings WHERE guild_id = ?").get(guildId) as Row | undefined;
  const settings: GuildSettings = row
    ? {
        // A zone the host no longer knows falls back to the default.
        ...(row.time_zone && isTimeZone(row.time_zone) ? { timeZone: row.time_zone } : {}),
        ...(row.dj_role_id ? { djRoleId: row.dj_role_id } : {}),
        guests: row.guests,
      }
    : DEFAULT_SETTINGS;
  if (db) cache.set(guildId, settings);
  return settings;
}

/** The zone a server's stats and Wrapped count days, months and hours in. */
export function zoneFor(guildId: string): string {
  return getSettings(guildId).timeZone ?? config.STATS_TIMEZONE;
}

/** What /settings changes: a value sets it, null puts back the default, absent leaves it. */
export interface SettingsChange {
  timeZone?: string | null;
  djRoleId?: string | null;
  guests?: GuestLevel;
}

/** Applies `change` and tells listeners; returns the settings now. */
export function updateSettings(guildId: string, change: SettingsChange, byUserId?: string, nowMs = Date.now()): GuildSettings {
  const before = getSettings(guildId);
  const next: GuildSettings = { guests: change.guests ?? before.guests };
  const timeZone = change.timeZone === undefined ? before.timeZone : change.timeZone;
  const djRoleId = change.djRoleId === undefined ? before.djRoleId : change.djRoleId;
  if (timeZone) next.timeZone = timeZone;
  if (djRoleId) next.djRoleId = djRoleId;
  db?.prepare(
    `INSERT INTO guild_settings (guild_id, time_zone, dj_role_id, guests, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (guild_id) DO UPDATE SET time_zone = excluded.time_zone, dj_role_id = excluded.dj_role_id,
       guests = excluded.guests, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(guildId, next.timeZone ?? null, next.djRoleId ?? null, next.guests, nowMs, byUserId ?? null);
  cache.set(guildId, next);
  for (const fn of listeners) fn(guildId, next);
  return next;
}

/** A role was deleted in Discord: a server whose DJ role it was has none any more. */
export function roleDeleted(guildId: string, roleId: string): void {
  if (getSettings(guildId).djRoleId === roleId) updateSettings(guildId, { djRoleId: null });
}

/** The bot left the server. */
export function forgetGuildSettings(guildId: string): void {
  db?.prepare("DELETE FROM guild_settings WHERE guild_id = ?").run(guildId);
  cache.delete(guildId);
}
