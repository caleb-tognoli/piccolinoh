/**
 * A list row's action buttons: shown while the row is hovered or focused (or
 * one of its menus is open), floating over the row's right end so they take no
 * room from the title; a fade in the row's colour (`--row-bg`, raised by
 * default) keeps the text under them from ending in a hard cut. On touch
 * screens, where there's no hover, they're always shown and sit beside the
 * text instead. The row needs the `group` and `relative` classes.
 */
export const ROW_ACTIONS =
  "pointer-events-none absolute inset-y-0 right-0 flex items-center rounded-r-lg pr-[inherit] pl-6 row-fade *:pointer-events-auto " +
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 " +
  "pointer-coarse:static pointer-coarse:shrink-0 pointer-coarse:bg-none pointer-coarse:p-0 pointer-coarse:opacity-100";
