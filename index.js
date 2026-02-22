require("dotenv").config();
const config = require("./config.json");
const db = require("./db");
const tracker = require("./tracker");

const {
  Client,
  GatewayIntentBits,
  PermissionsBitField,
  SlashCommandBuilder,
  REST,
  Routes,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
  ],
});

// ====== SETTINGS KEYS (SQLite) ======
const PANEL_KEY = "panel_message"; // "channelId:messageId"
const LOG_KEY = "log_channel";     // "channelId" (opcional)

// ✅ Link LIMPO (sem ?ex=...&is=...)
const PANEL_IMAGE_URL =
  "https://cdn.discordapp.com/attachments/702974680394629130/1474610846620713092/7b7013e6207dc3bfc0845b92e2dde81a.webp";

const PANEL_UPDATE_SECONDS = Math.max(10, Number(config.panelUpdateSeconds || 60));

// ====== Helpers ======
function formatDuration(totalSeconds) {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
}

function isTracked(channel) {
  if (!channel) return false;
  return (config.trackedVoiceChannelIds || []).includes(channel.id);
}

function getTrackedChannels(guild) {
  return (config.trackedVoiceChannelIds || [])
    .map((id) => guild.channels.cache.get(id))
    .filter((ch) => ch && ch.isVoiceBased());
}

// ====== Settings (DB) ======
function getSetting(guildId, key) {
  const row = db
    .prepare("SELECT value FROM settings WHERE guild_id=? AND key=?")
    .get(guildId, key);
  return row?.value ?? "";
}

function setSetting(guildId, key, value) {
  db.prepare(`
    INSERT INTO settings (guild_id, key, value)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id, key) DO UPDATE SET value=excluded.value
  `).run(guildId, key, value);
}

// ====== Log (opcional) ======
async function sendLog(guild, text) {
  const channelId = getSetting(guild.id, LOG_KEY) || config.logChannelId || "";
  if (!channelId) return;

  const ch = await guild.channels.fetch(channelId).catch(() => null);
  if (!ch || !ch.isTextBased()) return;

  await ch.send({ content: text }).catch(() => null);
}

// ====== Panel builders ======
function buildPanelEmbed(guild) {
  return new EmbedBuilder()
    .setTitle("⏱️ Bate-Ponto")
    .setDescription("Para consultar suas horas ou ranking, basta clicar nos botões abaixo.")
    .addFields(
      { name: "CONSULTAR HORA", value: "⏱️ Consultar Horas", inline: false },
      { name: "CONSULTAR RANKING", value: "🏆 Consultar Ranking", inline: false },
      { name: "USUÁRIOS CONECTADOS", value: "🟢 Conectados Agora", inline: false }
    )
    .setImage(PANEL_IMAGE_URL)
    .setFooter({ text: "Bate-Ponto • Voice Tracking" });
}

function buildPanelRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("bp_horas")
      .setLabel("Consultar Horas")
      .setEmoji("⏱️")
      .setStyle(ButtonStyle.Success),

    new ButtonBuilder()
      .setCustomId("bp_ranking")
      .setLabel("Consultar Ranking")
      .setEmoji("🏆")
      .setStyle(ButtonStyle.Primary),

    new ButtonBuilder()
      .setCustomId("bp_conectados")
      .setLabel("Conectados Agora")
      .setEmoji("🟢")
      .setStyle(ButtonStyle.Secondary)
  );
}

// ====== Fixed panel update ======
async function updateFixedPanel(guild) {
  const where = getSetting(guild.id, PANEL_KEY);
  if (!where) return;

  const [channelId, messageId] = where.split(":");
  if (!channelId || !messageId) return;

  const ch = await guild.channels.fetch(channelId).catch(() => null);
  if (!ch || !ch.isTextBased()) return;

  const msg = await ch.messages.fetch(messageId).catch(() => null);
  if (!msg) return;

  await msg.edit({
    embeds: [buildPanelEmbed(guild)],
    components: [buildPanelRow()],
  }).catch(() => null);
}

// ====== Commands register ======
async function registerCommands() {
  const cmds = [
    new SlashCommandBuilder()
      .setName("bateponto")
      .setDescription("Cria/atualiza o painel fixo do Bate-Ponto neste canal."),

    new SlashCommandBuilder()
      .setName("setlog")
      .setDescription("Define o canal de log do bate-ponto.")
      .addChannelOption((o) =>
        o.setName("canal").setDescription("Canal de texto").setRequired(true)
      ),

    new SlashCommandBuilder()
      .setName("rankgeral")
      .setDescription("Ranking geral (TOP 15) acumulado."),

    new SlashCommandBuilder()
      .setName("rankmes")
      .setDescription("Ranking do mês atual (TOP 15)."),

    new SlashCommandBuilder()
      .setName("resetarhoras")
      .setDescription("ADMIN: zera as horas (todos ou um usuário).")
      .addUserOption((o) =>
        o.setName("usuario").setDescription("Zera só desse usuário").setRequired(false)
      ),
  ];

  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

  await rest.put(
    Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
    { body: cmds.map((c) => c.toJSON()) }
  );

  console.log("✅ Comandos registrados!");
}

// ====== Ready ======
client.once("clientReady", async () => {
  console.log(`✅ Logado como ${client.user.tag}`);
  await registerCommands();

  setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      await updateFixedPanel(guild);
    }
  }, PANEL_UPDATE_SECONDS * 1000);
});

// ====== Voice tracking + logs ======
client.on("voiceStateUpdate", async (oldState, newState) => {
  const guild = newState.guild;
  const guildId = guild.id;
  const userId = newState.id;

  const oldCh = oldState.channel;
  const newCh = newState.channel;

  const wasTracked = isTracked(oldCh);
  const isNowTracked = isTracked(newCh);

  // saiu
  if (wasTracked && !isNowTracked) {
    tracker.endSession(guildId, userId);
    await sendLog(guild, `⏹️ <@${userId}> saiu da call monitorada (**${oldCh.name}**)`);
    return;
  }

  // entrou
  if (!wasTracked && isNowTracked) {
    tracker.startSession(guildId, userId, newCh.id);
    await sendLog(guild, `▶️ <@${userId}> entrou na call monitorada (**${newCh.name}**)`);
    return;
  }

  // trocou
  if (wasTracked && isNowTracked && oldCh?.id !== newCh?.id) {
    tracker.endSession(guildId, userId);
    tracker.startSession(guildId, userId, newCh.id);
    await sendLog(guild, `🔁 <@${userId}> trocou (**${oldCh.name} → ${newCh.name}**)`);
  }
});

// ====== Interactions ======
client.on("interactionCreate", async (interaction) => {
  try {
    // Slash commands
    if (interaction.isChatInputCommand()) {
      const guild = interaction.guild;

      // /bateponto (painel fixo via reply)
      if (interaction.commandName === "bateponto") {
        await interaction.reply({
          embeds: [buildPanelEmbed(guild)],
          components: [buildPanelRow()],
        });

        const msg = await interaction.fetchReply();
        setSetting(guild.id, PANEL_KEY, `${msg.channel.id}:${msg.id}`);
        return;
      }

      // /setlog
      if (interaction.commandName === "setlog") {
        await interaction.deferReply({ ephemeral: true });
        const ch = interaction.options.getChannel("canal", true);
        setSetting(guild.id, LOG_KEY, ch.id);
        await interaction.editReply(`✅ Canal de log definido para: <#${ch.id}>`);
        return;
      }

      // /rankgeral (TOP 15 geral)
      if (interaction.commandName === "rankgeral") {
        await interaction.deferReply({ ephemeral: true });
        const top = tracker.getTopAllTime(guild.id, 15);

        if (!top.length) {
          await interaction.editReply("Ainda não há dados de horas.");
          return;
        }

        const lines = top.map(
          (r, i) => `**${i + 1}.** <@${r.user_id}> — **${formatDuration(r.total_seconds)}**`
        );

        await interaction.editReply(`🏆 **Ranking Geral (TOP 15)**\n\n${lines.join("\n")}`);
        return;
      }

      // /rankmes (TOP 15 mês atual)
      if (interaction.commandName === "rankmes") {
        await interaction.deferReply({ ephemeral: true });
        const yyyymm = tracker.monthKey();
        const top = tracker.getTopMonth(guild.id, yyyymm, 15);

        if (!top.length) {
          await interaction.editReply("Ainda não há dados de horas neste mês.");
          return;
        }

        const lines = top.map(
          (r, i) => `**${i + 1}.** <@${r.user_id}> — **${formatDuration(r.total_seconds)}**`
        );

        await interaction.editReply(`📅 **Ranking do Mês (${yyyymm}) (TOP 15)**\n\n${lines.join("\n")}`);
        return;
      }

      // /resetarhoras (admin)
      if (interaction.commandName === "resetarhoras") {
        if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
          await interaction.reply({
            content: "❌ Você precisa de **Gerenciar Servidor** para usar isso.",
            ephemeral: true,
          });
          return;
        }

        await interaction.deferReply({ ephemeral: true });
        const user = interaction.options.getUser("usuario", false);

        if (user) {
          tracker.resetUser(guild.id, user.id);
          await interaction.editReply(`✅ Zerei as horas de <@${user.id}> (geral + mensal + sessão).`);
          return;
        }

        tracker.resetAll(guild.id);
        await interaction.editReply("✅ Zerei as horas de **todo mundo** (geral + mensal + sessões).");
        return;
      }
    }

    // Buttons
    if (!interaction.isButton()) return;
    await interaction.deferReply({ ephemeral: true });

    const guild = interaction.guild;
    const guildId = guild.id;
    const now = Math.floor(Date.now() / 1000);

    // 🟢 Consultar Horas
    if (interaction.customId === "bp_horas") {
      const userId = interaction.user.id;

      const base = tracker.getTotalSeconds(guildId, userId);
      const session = tracker.getSession(guildId, userId);
      const extra = session ? Math.max(0, now - session.join_ts) : 0;

      const yyyymm = tracker.monthKey();
      const monthBase = tracker.getMonthSeconds(guildId, userId, yyyymm);

      await interaction.editReply(
        `⏱️ <@${userId}> **suas horas**\n` +
          `• Total acumulado: **${formatDuration(base)}**\n` +
          `• No mês (${yyyymm}): **${formatDuration(monthBase)}**\n` +
          `• Tempo atual na call: **${formatDuration(extra)}**\n` +
          `• Total + atual: **${formatDuration(base + extra)}**`
      );
      return;
    }

    // ⚫ Conectados Agora (mencionando)
    if (interaction.customId === "bp_conectados") {
      const tracked = getTrackedChannels(guild);

      let lines = [];
      for (const ch of tracked) {
        const members = [...ch.members.values()];
        if (!members.length) continue;

        lines.push(`📞 **${ch.name}** (${members.length})`);
        for (const m of members) lines.push(`• <@${m.id}>`);
        lines.push("");
      }

      if (!lines.length) {
        await interaction.editReply("Agora não tem ninguém conectado nas calls monitoradas.");
        return;
      }

      await interaction.editReply(lines.join("\n"));
      return;
    }

    // 🔵 Ranking (conectados agora) mencionando
    if (interaction.customId === "bp_ranking") {
      const tracked = getTrackedChannels(guild);

      const connected = new Map(); // userId -> member
      for (const ch of tracked) for (const [mid, member] of ch.members) connected.set(mid, member);

      if (!connected.size) {
        await interaction.editReply("Agora não tem ninguém conectado nas calls monitoradas.");
        return;
      }

      const rows = [];
      for (const [mid, member] of connected) {
        const base = tracker.getTotalSeconds(guildId, mid);
        const session = tracker.getSession(guildId, mid);
        const extra = session ? Math.max(0, now - session.join_ts) : 0;
        rows.push({ member, seconds: base + extra });
      }

      rows.sort((a, b) => b.seconds - a.seconds);

      const top = rows.slice(0, 15).map(
        (r, i) => `**${i + 1}.** <@${r.member.id}> — **${formatDuration(r.seconds)}**`
      );

      await interaction.editReply(`🏆 **Ranking (conectados agora nas calls monitoradas)**\n\n${top.join("\n")}`);
      return;
    }
  } catch (err) {
    console.error("❌ Erro:", err);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: "Deu erro. Olha o terminal do bot.", ephemeral: true });
    }
  }
});

// Debug hard errors
process.on("unhandledRejection", (reason) => console.error("🔥 unhandledRejection:", reason));
process.on("uncaughtException", (err) => console.error("🔥 uncaughtException:", err));

client.login(process.env.DISCORD_TOKEN);