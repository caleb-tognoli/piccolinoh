import { cn } from "../ui/cn";
import { PastSessions } from "./PastSessions";
import { Queue } from "./Queue";

/**
 * The queue, with what already played above it, and past sessions to replay under it. Beside the
 * player (below it in theater mode) on wide screens. On phones its cards join the page's grid: the
 * queue right under the Now playing card, past sessions at the bottom (SessionView sets the rest).
 */
export function Sidebar({ theater }: { theater?: boolean }) {
  return (
    <aside
      class={cn(
        "flex min-w-0 flex-col gap-4 max-lg:contents lg:col-start-3",
        theater ? "lg:row-start-2" : "lg:row-span-2 lg:row-start-1",
      )}
    >
      <div class="min-w-0 max-lg:order-2">
        <Queue />
      </div>
      <div class="min-w-0 max-lg:order-4">
        <PastSessions />
      </div>
    </aside>
  );
}
