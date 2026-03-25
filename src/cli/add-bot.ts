
import { RocketChatRestClient } from "../rc-api/rest-client.js";
import { ConfigWriter } from "../config/writer.js";
import {
  loadAdminCredentials,
  saveBotCredentials,
  generatePassword,
  loadUserRecords,
  restoreBotFromRcDir,
} from "../config/credentials.js";
import {
  ask,
  select,
  heading,
  step,
  success,
  error,
  warn,
  info,
} from "./prompts.js";

export async function addBotCommand(configPath: string): Promise<void> {
  heading("Add Rocket.Chat Bot");

  const adminCreds = await loadAdminCredentials();
  if (!adminCreds) {
    error("Admin credentials not found! Please run: openclaw rocketchat setup");
    return;
  }

  const configWriter = new ConfigWriter(configPath);
  await configWriter.readConfig();
  const rcConfig = configWriter.getRocketchatConfig();

  if (!rcConfig?.serverUrl) {
    error("Rocket.Chat configuration not found! Please run: openclaw rocketchat setup");
    return;
  }

  const rc = new RocketChatRestClient(rcConfig.serverUrl);
  rc.setAuth(adminCreds.userId, adminCreds.authToken);

  const agents = await configWriter.getAgentsList();
  if (agents.length === 0) {
    error("No Agents found!");
    info("Please create an Agent first: openclaw agents add <name>");
    console.log("");
    info("An Agent is the AI 'brain' in OpenClaw. Different Agents have different personalities and capabilities.");
    info("Every bot must be bound to an Agent to function.");
    return;
  }

  const botUsername = await ask(
    "Bot Username\n  (The ID displayed in chat, e.g. molty, my-bot)",
  );

  if (!botUsername) {
    error("Username cannot be empty.");
    return;
  }

  if (!/^[a-zA-Z0-9._-]+$/.test(botUsername)) {
    error("Username can only contain letters, numbers, dots, underscores and hyphens.");
    return;
  }

  const existing = rcConfig.accounts?.[botUsername];
  if (existing) {
    warn(`Bot ${botUsername} already exists!`);
    return;
  }

  const displayName = await ask(
    "Display Name\n  (The name shown in the chat list, e.g. My Assistant)",
    botUsername,
  );

  const agentOptions = agents.map((a) => ({
    label: `${a.id}${a.default ? " (default)" : ""}${a.name ? ` - ${a.name}` : ""}`,
    value: a.id,
  }));

  console.log("");
  info("Which Agent should this bot bind to?");
  const agentId = await select("Choose an Agent", agentOptions);
  console.log("");

  step(`Creating bot user ${botUsername}...`);
  const botPassword = generatePassword();
  let botUserId = "";

  try {
    const botUser = await rc.createUser({
      name: displayName,
      email: `${botUsername}@openclaw.local`,
      password: botPassword,
      username: botUsername,
      roles: ["bot"],
      joinDefaultChannels: false,
      verified: true,
      requirePasswordChange: false,
    });
    botUserId = botUser._id;
    await saveBotCredentials(botUsername, botUserId, botPassword);
    success(`Bot user ${botUsername} created.`);
  } catch (err) {
    const msg = (err as Error).message || "";
    if (msg.includes("already in use") || msg.includes("already exists")) {
      warn(`Bot ${botUsername} already exists in Rocket.Chat. Attempting to recover credentials...`);
      const backup = await restoreBotFromRcDir(botUsername);
      if (backup) {
        info("Checking backup credentials...");
        try {
          const loginResult = await rc.login(botUsername, backup.password);
          botUserId = loginResult.userId;
          await saveBotCredentials(botUsername, botUserId, backup.password);
          success(`Credentials recovered for bot ${botUsername}.`);
        } catch {
          info("Backup password mismatch, resetting via admin...");
          try {
            const botInfo = await rc.getUserInfo(botUsername);
            if (botInfo) {
              botUserId = botInfo._id;
              await rc.updateUserPassword(botUserId, botPassword);
              await saveBotCredentials(botUsername, botUserId, botPassword);
              success(`Bot password reset for ${botUsername}.`);
            }
          } catch (resetErr) {
            error(`Failed to reset bot password: ${(resetErr as Error).message}`);
            return;
          }
        }
      } else {
        info("No backup found, resetting via admin...");
        try {
          const botInfo = await rc.getUserInfo(botUsername);
          if (botInfo) {
            botUserId = botInfo._id;
            await rc.updateUserPassword(botUserId, botPassword);
            await saveBotCredentials(botUsername, botUserId, botPassword);
            success(`Bot credentials recovered.`);
          }
        } catch (resetErr) {
          error(`Failed to recover bot: ${(resetErr as Error).message}`);
          return;
        }
      }
    } else {
      error(`Bot creation failed: ${msg}`);
      return;
    }
  }

  // Set up DM for each registered user
  const users = await loadUserRecords();
  if (users.length > 0) {
    for (const user of users) {
      if (user.permission === "readonly") continue;
      step(`Setting up DM between ${user.username} and ${botUsername}...`);
      try {
        await rc.createDirectMessage([user.username, botUsername]);
        success(`DM channel ${user.username} <-> ${botUsername} is ready.`);
      } catch (err) {
        warn(`Failed to create DM: ${(err as Error).message}`);
      }
    }
  }

  step("Updating configuration and bindings...");
  configWriter.addBotAccount(botUsername, botUsername, displayName);
  configWriter.addBinding(agentId, botUsername);
  await configWriter.saveAndReload();
  success("Configuration updated.");

  console.log("");
  success(`Bot ${botUsername} (${displayName}) successfully created!`);
  info(`  Bound to Agent: ${agentId}`);
  info("  Direct Message channel is ready.");
  console.log("");
  info("📱 How to start chatting:");
  info(`   Open the Rocket.Chat App. If ${displayName} is not in your list,`);
  info(`   tap the search icon and type "${botUsername}" to start a DM.`);
  console.log("");
}
