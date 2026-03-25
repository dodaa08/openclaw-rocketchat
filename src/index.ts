
import { resolve } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { ChannelService } from "./service/channel.js";
import { setupCommand } from "./cli/setup.js";
import { addBotCommand } from "./cli/add-bot.js";

let configFilePath = "";
let channelService: ChannelService | null = null;
let pluginRuntime: any = null;

const CHANNEL_ID = "rocketchat-dm";

function getConfigPath(): string {
  if (configFilePath) return configFilePath;
  const homeConfig = resolve(homedir(), ".openclaw", "openclaw.json");
  if (existsSync(homeConfig)) {
    configFilePath = homeConfig;
    return homeConfig;
  }
  return resolve(process.cwd(), "openclaw.json");
}

async function sendOutbound(
  text: string,
  accountId: string | null | undefined,
  to: string,
  logger: { info: (msg: string) => void; error: (msg: string) => void },
  threadId?: string | number | null,
): Promise<{ ok: boolean }> {
  if (!channelService) {
    logger.error("Channel service not started, cannot send outbound message");
    return { ok: false };
  }
  const handler = channelService.getMessageHandler();
  if (!handler) {
    logger.error("Message handler not initialized");
    return { ok: false };
  }

  let botUsername = accountId || "";
  let roomId = to || "";

  if (!botUsername && roomId.includes(":")) {
    const colonIdx = roomId.indexOf(":");
    const prefix = roomId.slice(0, colonIdx);
    const suffix = roomId.slice(colonIdx + 1);
    if (/^[a-f0-9]{17,24}$/i.test(suffix)) {
      botUsername = prefix;
      roomId = suffix;
    }
  }

  if (roomId.startsWith("rocketchat-dm:") || roomId.startsWith("rocketchat:")) {
    const parts = roomId.split(":");
    if (parts[1] === "dm" && parts[2]) {
      if (!botUsername) botUsername = parts[2];
    }
  }

  if (!botUsername) {
    const botManager = channelService.getBotManager();
    const bots = botManager?.getConnectedBots?.() || [];
    if (bots.length > 0) {
      botUsername = bots[0];
    }
  }

  if (!botUsername || !roomId) {
    logger.error(`Outbound message missing accountId(${botUsername}) or target(${roomId})`);
    return { ok: false };
  }

  if (!text.trim()) {
    return { ok: true };
  }

  const tmid = threadId != null ? String(threadId) : undefined;

  try {
    await handler.handleOutbound(text, botUsername, roomId, tmid);
    return { ok: true };
  } catch (err) {
    logger.error(`Outbound send failed: ${(err as Error).message}`);
    return { ok: false };
  }
}

export default function register(api: any): void {
  const logger = api.logger || {
    info: (msg: string) => console.log(`[RC-DM] ${msg}`),
    error: (msg: string) => console.error(`[RC-DM] ${msg}`),
  };

  pluginRuntime = api.runtime || null;

  logger.info("Rocket.Chat (DM) plugin loaded");

  api.registerChannel({
    plugin: {
      id: CHANNEL_ID,
      meta: {
        id: CHANNEL_ID,
        label: "Rocket.Chat (DM)",
        selectionLabel: "Rocket.Chat (DM Only)",
        docsPath: "/channels/rocketchat",
        blurb: "Self-hosted DM-only integration for Rocket.Chat.",
        aliases: ["rcdm", "rc"],
      },
      capabilities: {
        chatTypes: ["direct"],
      },
      config: {
        listAccountIds: (cfg: any): string[] => {
          const accounts = cfg?.accounts || {};
          return Object.keys(accounts);
        },
        resolveAccount: (cfg: any, accountId?: string): any => {
          if (!accountId) {
            const ids = Object.keys(cfg?.accounts || {});
            accountId = ids[0];
          }
          return cfg?.accounts?.[accountId] || null;
        },
      },
      messaging: {
        targetResolver: {
          hint: "Use a Rocket.Chat room ID (24-char hex), or @username for direct messages.",
          looksLikeId: (raw: string, _normalized: string): boolean => {
            const trimmed = raw.trim();
            if (/^[a-f0-9]{17,24}$/i.test(trimmed)) {
              return true;
            }
            if (/^(user):/i.test(trimmed)) {
              return true;
            }
            if (/^[@]/.test(trimmed)) {
              return true;
            }
            if (/^[^:]+:[a-f0-9]{17,24}$/i.test(trimmed)) {
              return true;
            }
            if (/^(rocketchat-dm|rocketchat):/i.test(trimmed)) {
              return true;
            }
            return false;
          },
        },
      },
      outbound: {
        deliveryMode: "direct" as const,
        textChunkLimit: 4000,
        sendText: async (ctx: {
          cfg: any;
          to: string;
          text: string;
          accountId?: string | null;
          replyToId?: string | null;
          threadId?: string | number | null;
          silent?: boolean;
        }): Promise<{ channel: string; ok: boolean }> => {
          const result = await sendOutbound(ctx.text, ctx.accountId, ctx.to, logger, ctx.threadId);
          return { channel: CHANNEL_ID, ...result };
        },
        sendMedia: async (ctx: {
          cfg: any;
          to: string;
          text: string;
          mediaUrl?: string;
          accountId?: string | null;
          replyToId?: string | null;
          threadId?: string | number | null;
          silent?: boolean;
        }): Promise<{ channel: string; ok: boolean }> => {
          if (ctx.text?.trim()) {
            await sendOutbound(ctx.text, ctx.accountId, ctx.to, logger, ctx.threadId);
          }

          if (ctx.mediaUrl) {
            let uploaded = false;
            try {
              if (/^https?:\/\//i.test(ctx.mediaUrl) && channelService) {
                const resp = await fetch(ctx.mediaUrl, {
                  signal: AbortSignal.timeout(30000),
                });
                if (resp.ok) {
                  const arrayBuf = await resp.arrayBuffer();
                  const buf = Buffer.from(arrayBuf);
                  const urlPath = new URL(ctx.mediaUrl).pathname;
                  const filename = urlPath.split("/").pop() || "file";

                  const botManager = channelService.getBotManager();
                  let botUsername = ctx.accountId || "";
                  let roomId = ctx.to || "";

                  if (!botUsername && roomId.includes(":")) {
                    const ci = roomId.indexOf(":");
                    const suffix = roomId.slice(ci + 1);
                    if (/^[a-f0-9]{17,24}$/i.test(suffix)) {
                      botUsername = roomId.slice(0, ci);
                      roomId = suffix;
                    }
                  }

                  if (!botUsername) {
                    const bots = botManager?.getConnectedBots?.() || [];
                    if (bots.length > 0) botUsername = bots[0];
                  }

                  if (botManager && botUsername && roomId) {
                    await botManager.uploadFile(botUsername, roomId, buf, filename);
                    uploaded = true;
                  }
                }
              }
            } catch (err) {
              logger.error(`Media upload failed, falling back to link: ${(err as Error).message}`);
            }

            if (!uploaded) {
              await sendOutbound(`📎 ${ctx.mediaUrl}`, ctx.accountId, ctx.to, logger, ctx.threadId);
            }
          }

          return { channel: CHANNEL_ID, ok: true };
        },
      },
    },
  });

  api.registerCli(
    ({ program }: { program: any }) => {
      const rc = program
        .command("rocketchat-dm")
        .alias("rcdm")
        .description("Rocket.Chat (DM Only) channel management");

      rc.command("setup")
        .description("Connect Rocket.Chat server + create admin credentials")
        .action(async () => {
          await setupCommand(getConfigPath());
        });

      rc.command("add-bot")
        .description("Add a bot (bind to Agent + setup private DM)")
        .action(async () => {
          await addBotCommand(getConfigPath());
        });
    },
    {
      commands: [
        "rocketchat-dm",
        "rocketchat-dm setup",
        "rocketchat-dm add-bot",
      ],
    },
  );

  api.registerService({
    id: "rocketchat-dm-service",
    start: async () => {
      const { ConfigWriter } = await import("./config/writer.js");
      const cw = new ConfigWriter(getConfigPath());
      await cw.readConfig();
      const rcConfig = cw.getRocketchatConfig();

      if (!rcConfig?.enabled) {
        logger.info("Rocket.Chat (DM) not enabled, background service not starting");
        return;
      }

      const bindings = cw.getRocketchatBindings();

      channelService = new ChannelService({
        config: rcConfig as any,
        bindings,
        logger,
        runtime: pluginRuntime,
      });

      try {
        await channelService.start();
      } catch (err) {
        logger.error(`Background service start failed: ${(err as Error).message}`);
      }
    },
    stop: () => {
      channelService?.stop();
      channelService = null;
    },
  });

  logger.info("Rocket.Chat (DM) plugin registration complete");
}
