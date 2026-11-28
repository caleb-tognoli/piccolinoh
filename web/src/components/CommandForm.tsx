// A picked command in the box, Discord-style: the command as a chip with its
// description, then one labelled field per option in a grid (two columns when
// the box is wide enough). Optional options are added from "+ name" buttons;
// Tab moves between fields and Enter runs it. Options whose choices depend on
// the room (/wrapped's periods, /relive's sessions) load them as a dropdown.
import { CornerDownLeft, LoaderCircle, Plus, X } from "lucide-preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { showReplayed } from "../lib/pastSessions";
import { playlists, request } from "../playlists";
import type { CommandChoice, CommandDone, CommandOption, SiteCommand } from "../protocol";
import { connected, hideToast, showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";

type Value = string | boolean;

const FIELD = "flex h-8 w-full min-w-0 items-center overflow-hidden rounded-md border border-line bg-raised text-sm focus-within:border-accent/60";
const FIELD_LABEL = "shrink-0 border-r border-line px-2 text-xs text-muted";
const FIELD_INPUT = "h-full min-w-0 flex-1 bg-transparent px-2 outline-none placeholder:text-muted/60";

/** The browser's time zones, for /settings: "default" puts back the server's. */
let zones: string[] | undefined;
function timeZones(): string[] {
  zones ??= ["default", "UTC", ...Intl.supportedValuesOf("timeZone").filter((z) => z !== "UTC")];
  return zones;
}

/** The arguments as the server wants them: numbers for integers, unset fields left out. */
function toArgs(command: SiteCommand, values: Record<string, Value>): Record<string, string | number | boolean> {
  const args: Record<string, string | number | boolean> = {};
  for (const opt of command.options) {
    const value = values[opt.name];
    if (value === undefined || value === "") continue;
    args[opt.name] = opt.type === "integer" && typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
  }
  return args;
}

/** How long a toast offering to open a Wrapped stays up. */
const OPEN_TOAST_MS = 10_000;

/** The toast after a command ran: plain, or offering to open its link or undo it. */
function showDone(done: CommandDone): void {
  const { text, open, undo } = done;
  if (undo === "relive") return showReplayed(text);
  if (!open) return showToast(text, { durationMs: 4000 });
  showToast(text, {
    durationMs: OPEN_TOAST_MS,
    action: {
      label: "Open",
      run: () => {
        hideToast(text);
        window.open(open, "_blank", "noopener");
      },
    },
  });
}

type Loaded = { choices: CommandChoice[] | null } | { error: string };

/**
 * The choices of `command`'s option `name`, asked of the server, again
 * whenever the other arguments change (/wrapped's periods follow `server`).
 * Undefined when the option's choices aren't loaded.
 */
function useLoadedChoices(
  command: SiteCommand | undefined,
  name: string,
  others: Record<string, string | number | boolean>,
): Loaded | undefined {
  const [loaded, setLoaded] = useState<Loaded>({ choices: null });
  const key = JSON.stringify(others);
  useEffect(() => {
    if (!command) return;
    let stale = false;
    setLoaded({ choices: null });
    void request<{ choices: CommandChoice[] }>({ kind: "commandChoices", name: command.name, option: name, args: others }).then((reply) => {
      if (stale) return;
      setLoaded(reply.ok ? { choices: reply.data?.choices ?? [] } : { error: reply.error });
    });
    return () => {
      stale = true;
    };
  }, [command?.name, name, key]);
  return command ? loaded : undefined;
}

function Field({
  option,
  value,
  onChange,
  onRemove,
  autoFocus,
  onBackOut,
  command,
  others,
  alone,
}: {
  option: CommandOption;
  value: Value | undefined;
  onChange: (value: Value) => void;
  /** For optional fields: take it back out. */
  onRemove?: () => void;
  autoFocus: boolean;
  /** Backspace in an empty first field: back to the command list. */
  onBackOut?: () => void;
  /** The command it belongs to, and its other arguments so far: what loaded choices depend on. */
  command: SiteCommand;
  others: Record<string, string | number | boolean>;
  /** The only field shown. */
  alone: boolean;
}) {
  const ref = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const listId = useId();
  const loaded = useLoadedChoices(option.type === "string" && option.loadChoices ? command : undefined, option.name, others);
  // A pick (or text typed after the command) that isn't among the new choices is let go.
  useEffect(() => {
    const choices = loaded && "choices" in loaded ? loaded.choices : null;
    if (choices && typeof value === "string" && value !== "" && !choices.some((c) => c.value === value)) onChange("");
  }, [loaded]);
  // Before paint, so keys typed right after picking the command land here.
  useLayoutEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, []);
  const label = (
    <span class={FIELD_LABEL} title={option.description}>
      {option.name}
    </span>
  );
  const remove = onRemove && (
    <button
      type="button"
      aria-label={`Remove ${option.name}`}
      class="flex h-full w-6 shrink-0 cursor-pointer items-center justify-center text-muted hover:text-ink"
      onClick={onRemove}
    >
      <X class="size-3.5" />
    </button>
  );
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Backspace" && onBackOut && (e.currentTarget as HTMLInputElement).value === "") {
      e.preventDefault();
      onBackOut();
    }
  };

  if (option.type === "boolean") {
    // A pair of buttons; a required one starts unset, so it has to be picked.
    return (
      <div class={FIELD} role="group" aria-label={`${option.name}: ${option.description}`}>
        {label}
        {[true, false].map((choice, i) => (
          <button
            key={String(choice)}
            ref={i === 0 ? (ref as never) : undefined}
            type="button"
            aria-pressed={value === choice}
            class={cn(
              "h-full flex-1 cursor-pointer px-2.5 text-xs font-medium",
              value === choice ? "bg-accent text-accent-ink" : "text-muted hover:text-ink",
            )}
            onClick={() => onChange(choice)}
          >
            {choice ? "Yes" : "No"}
          </button>
        ))}
        {remove}
      </div>
    );
  }

  if (loaded) {
    // Until they come, the list says why it's empty.
    const placeholder =
      "error" in loaded ? loaded.error : loaded.choices === null ? "Loading…" : loaded.choices.length === 0 && option.required ? "Nothing to pick yet" : null;
    const picked = typeof value === "string" ? value : "";
    // Its choices are long ("3 days ago · 34 tracks · 2 h 50 · opened with …"): alone, it takes the whole row.
    return (
      <label class={cn(FIELD, alone && "@md:col-span-2")}>
        {label}
        <select
          ref={ref}
          value={placeholder && option.required ? "" : picked}
          aria-label={`${option.name}: ${option.description}`}
          aria-busy={"choices" in loaded && loaded.choices === null}
          class={cn(FIELD_INPUT, "cursor-pointer pr-1")}
          onChange={(e) => onChange(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        >
          {option.required ? (
            <option value="" disabled>
              {placeholder ?? option.description}
            </option>
          ) : (
            <option value="">{option.description}</option>
          )}
          {"choices" in loaded &&
            loaded.choices?.map((c) => (
              <option key={c.value} value={c.value}>
                {c.name}
              </option>
            ))}
        </select>
        {remove}
      </label>
    );
  }

  if (option.type === "string" && option.choices) {
    return (
      <label class={FIELD}>
        {label}
        <select
          ref={ref}
          value={typeof value === "string" ? value : ""}
          aria-label={option.description}
          class={cn(FIELD_INPUT, "cursor-pointer pr-1")}
          onChange={(e) => onChange(e.currentTarget.value)}
        >
          {!option.required && <option value="">{option.description}</option>}
          {option.choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.name}
            </option>
          ))}
        </select>
        {remove}
      </label>
    );
  }

  const integer = option.type === "integer";
  return (
    <label class={FIELD}>
      {label}
      <input
        ref={ref}
        type="text"
        inputMode={integer ? "numeric" : undefined}
        value={typeof value === "string" ? value : ""}
        placeholder={integer ? [option.min, option.max].every((n) => n !== undefined) ? `${option.min}–${option.max}` : "number" : option.description}
        aria-label={`${option.name}: ${option.description}`}
        maxLength={option.type === "string" ? option.maxLength : undefined}
        list={option.type === "string" && option.autocomplete ? listId : undefined}
        class={FIELD_INPUT}
        onInput={(e) => onChange(e.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      {option.type === "string" && option.autocomplete && (
        <datalist id={listId}>
          {option.autocomplete === "playlist"
            ? playlists.value.map((p) => <option key={p.id} value={p.name} />)
            : timeZones().map((zone) => <option key={zone} value={zone} />)}
        </datalist>
      )}
      {remove}
    </label>
  );
}

/**
 * Fills in and runs `command`. `initial` is text typed after the command's
 * name, put in its first field. Done (with a toast) calls `onDone`.
 */
export function CommandForm({
  command,
  initial,
  onBack,
  onDone,
}: {
  command: SiteCommand;
  initial: string;
  /** Back to the command list, with "/name" typed. */
  onBack: () => void;
  onDone: () => void;
}) {
  const required = command.options.filter((o) => o.required);
  const first = command.options[0];
  const [values, setValues] = useState<Record<string, Value>>(() => (first && first.type !== "boolean" && initial ? { [first.name]: initial } : {}));
  // Optional options shown: the first one if something was typed for it.
  const [added, setAdded] = useState<string[]>(() => (first && !first.required && initial ? [first.name] : []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const shown = command.options.filter((o) => o.required || added.includes(o.name));
  const extra = command.options.filter((o) => !o.required && !added.includes(o.name));
  const missing = required.filter((o) => values[o.name] === undefined || values[o.name] === "");

  const run = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    if (missing.length > 0) {
      setError(`Fill in ${missing.map((o) => o.name).join(" and ")}.`);
      form.current?.querySelector<HTMLElement>(`[aria-label^="${missing[0]!.name}"]`)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    const reply = await request<CommandDone>({ kind: "command", name: command.name, args: toArgs(command, values) });
    setBusy(false);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    showDone(reply.data ?? { text: "Done" });
    onDone();
  };

  // With no fields to focus, the chip takes the keyboard (Enter runs, Backspace goes back).
  useEffect(() => {
    if (command.options.every((o) => !o.required) && !added.length) chip.current?.focus();
  }, []);

  // Escape goes back to the list first; the dialog closes on the next one.
  useEffect(() => {
    const el = form.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onBack();
    };
    el?.addEventListener("keydown", onKey);
    return () => el?.removeEventListener("keydown", onKey);
  }, [onBack]);

  return (
    <form ref={form} onSubmit={run} class="@container">
      <div class="flex items-start gap-2.5">
        <button
          type="button"
          class="flex h-8 shrink-0 cursor-pointer items-center rounded-md bg-accent/15 px-2 text-sm font-semibold text-accent hover:bg-accent/25"
          title="Pick another command"
          ref={chip}
          onClick={onBack}
          onKeyDown={(e) => {
            if (e.key === "Backspace") {
              e.preventDefault();
              onBack();
            } else if (e.key === "Enter") {
              e.preventDefault();
              form.current?.requestSubmit();
            }
          }}
        >
          /{command.name}
        </button>
        <p class="min-w-0 pt-1.5 text-sm text-muted">{command.description}</p>
      </div>
      {shown.length > 0 && (
        <div class="mt-2.5 grid grid-cols-1 gap-1.5 @md:grid-cols-2">
          {shown.map((option, i) => (
            <Field
              key={option.name}
              option={option}
              value={values[option.name]}
              onChange={(value) => {
                setValues((v) => ({ ...v, [option.name]: value }));
                setError(null);
              }}
              onRemove={
                option.required
                  ? undefined
                  : () => {
                      setAdded((a) => a.filter((n) => n !== option.name));
                      setValues(({ [option.name]: _gone, ...rest }) => rest);
                    }
              }
              // The first field takes focus on open; an optional one when it's added.
              autoFocus={option.required ? i === 0 : added.at(-1) === option.name}
              onBackOut={i === 0 ? onBack : undefined}
              command={command}
              alone={shown.length === 1}
              others={toArgs(command, Object.fromEntries(Object.entries(values).filter(([n]) => n !== option.name)))}
            />
          ))}
        </div>
      )}
      {error && (
        <p class="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
        {extra.map((option) => (
          <Button
            key={option.name}
            type="button"
            variant="ghost"
            size="xs"
            title={option.description}
            onClick={() => {
              setAdded((a) => [...a, option.name]);
              // Adding a yes/no option means "yes".
              if (option.type === "boolean") setValues((v) => ({ ...v, [option.name]: true }));
            }}
          >
            <Plus class="size-3.5" /> {option.name}
          </Button>
        ))}
        <Button type="submit" variant="primary" size="sm" class="ml-auto" disabled={busy || !connected.value}>
          Run
          {busy ? <LoaderCircle class="size-4 animate-spin" aria-hidden /> : <CornerDownLeft class="size-4" aria-hidden />}
        </Button>
      </div>
    </form>
  );
}
