const { 
    Client, 
    GatewayIntentBits, 
    Partials 
} = require("discord.js");

require("dotenv").config();

// Criação do cliente
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers
    ],
    partials: [Partials.Channel]
});

// Quando o bot ligar
client.once("ready", () => {
    console.log(`✅ Bot online como ${client.user.tag}`);
});

// Evento de mensagem
client.on("messageCreate", async (message) => {

    if (message.author.bot) return;

    // Exemplo de comando simples
    if (message.content === "!ping") {
        message.reply("🏓 Pong!");
    }

});

// 🔑 Login usando variável do Railway
client.login(process.env.TOKEN);
