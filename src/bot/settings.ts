// /settings in Discord: the shared command (settingsSpec.ts), offered only to
// people with Manage Server (server admins can change that under Integrations),
// with time zones and the server's roles suggested as they type.
import { type AutocompleteInteraction, PermissionFlagsBits } from "discord.js";
import { type Command, runSpec, sharedSlash } from "./commands.js";
import { roleChoices, settingsSpec, zoneChoices } from "./settingsSpec.js";

const AUTOCOMPLETE_LIMIT = 25;

export const settingsCommand: Command = {
  data: sharedSlash("settings").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  execute: (interaction, session) => runSpec(interaction, session, settingsSpec),
  autocomplete(interaction: AutocompleteInteraction<"cached">) {
    const focused = interaction.options.getFocused(true);
    const choices = focused.name === "timezone" ? zoneChoices(focused.value) : roleChoices(interaction.guildId, focused.value);
    return interaction.respond(choices.slice(0, AUTOCOMPLETE_LIMIT));
  },
};
