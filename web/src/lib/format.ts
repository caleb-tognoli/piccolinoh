/** Listening time: "45 min", "3.5 h", "120 h". Mirrors formatListened in src/watchtogether/stats.ts. */
export function formatListened(sec: number): string {
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  const h = sec / 3600;
  return h < 10 ? `${(Math.round(h * 10) / 10).toString()} h` : `${Math.round(h)} h`;
}

/** 75 -> "1:15", 3716 -> "1:01:56" */
export function formatSec(n: number): string {
  const total = Math.max(0, Math.floor(n));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = (total % 60).toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${s}` : `${m}:${s}`;
}
