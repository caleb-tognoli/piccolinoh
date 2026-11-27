import { thumbUrl } from "../lib/media";
import { cn } from "../ui/cn";

/** A still for the track: YouTube's 320×180 one, or the SoundCloud artwork / Vimeo still. */
export function Thumbnail({ videoId, class: className }: { videoId: string; class?: string }) {
  return (
    <img
      src={thumbUrl(videoId)}
      alt=""
      loading="lazy"
      class={cn("aspect-video shrink-0 rounded-md bg-raised object-cover", className)}
    />
  );
}
