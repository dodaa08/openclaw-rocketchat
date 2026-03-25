
import express from "express";
import { RocketChatRestClient } from "../rc-api/rest-client.js";
import { BotManager } from "./bot-manager.js";
import { MessageHandler } from "./message-handler.js";
import {
  loadAdminCredentials,
  loadBotCredentials,
} from "../config/credentials.js";
import type { RocketchatChannelConfig, OpenClawBinding } from "../rc-api/types.js";

interface ChannelServiceOptions {
  config: Partial<RocketchatChannelConfig>;
  bindings?: OpenClawBinding[];
  logger?: { info: (msg: string) => void; error: (msg: string) => void };
  runtime?: any;
}

export class ChannelService {
  private config: Partial<RocketchatChannelConfig>;
  private bindings: OpenClawBinding[];
  private botManager: BotManager | null = null;
  private messageHandler: MessageHandler | null = null;
  private adminClient: RocketChatRestClient | null = null;
  private runtime: any;
  private logger: { info: (msg: string) => void; error: (msg: string) => void };
  private running = false;
  private httpServer: any = null;

  constructor(options: ChannelServiceOptions) {
    this.config = options.config;
    this.bindings = options.bindings || [];
    this.runtime = options.runtime || null;
    this.logger = options.logger || {
      info: (msg: string) => console.log(`[RC ChannelService] ${msg}`),
      error: (msg: string) => console.error(`[RC ChannelService] ${msg}`),
    };
  }

  async start(): Promise<void> {
    if (this.running) return;

    if (!this.config.enabled) {
      this.logger.info("Rocket.Chat plugin is not enabled, skipping startup.");
      return;
    }

    if (!this.config.serverUrl) {
      this.logger.error("serverUrl is not configured, cannot start.");
      return;
    }

    this.logger.info(`Connecting to Rocket.Chat: ${this.config.serverUrl}`);

    const adminCreds = await loadAdminCredentials();
    if (!adminCreds) {
      this.logger.error("Admin credentials not found, please run setup first.");
      return;
    }

    this.adminClient = new RocketChatRestClient(this.config.serverUrl);
    this.adminClient.setAuth(adminCreds.userId, adminCreds.authToken);

    try {
      await this.adminClient.serverInfo();
      this.logger.info("Rocket.Chat server connection successful.");
    } catch (err) {
      this.logger.error(
        `Failed to connect to Rocket.Chat: ${(err as Error).message}`,
      );
      return;
    }

    if (this.runtime?.channel?.reply) {
      this.logger.info("Plugin Runtime is ready.");
    } else {
      this.logger.error(
        "Plugin Runtime is unavailable, inbound messages cannot be routed to Agent.",
      );
    }

    this.botManager = new BotManager(this.config.serverUrl, this.logger);

    this.messageHandler = new MessageHandler({
      botManager: this.botManager,
      config: this.config,
      logger: this.logger,
      runtime: this.runtime,
    });

    this.botManager.onMessage((msg, roomId, botUsername, agentId) => {
      this.messageHandler!.handleInbound(msg, roomId, botUsername, agentId).catch((err) => {
        this.logger.error(`Message processing exception: ${(err as Error).message}`);
      });
    });

    await this.connectBots();
    this.startWebhookServer();

    this.running = true;
    this.logger.info("Rocket.Chat channel service started.");
  }

  stop(): void {
    if (!this.running) return;

    this.botManager?.disconnectAll();
    if (this.httpServer) {
      this.httpServer.close();
      this.httpServer = null;
    }
    this.running = false;
    this.logger.info("Rocket.Chat channel service stopped.");
  }

  getMessageHandler(): MessageHandler | null {
    return this.messageHandler;
  }

  getBotManager(): BotManager | null {
    return this.botManager;
  }

  private startWebhookServer(): void {
    const port = this.config.webhookPort || 3030;
    const app = express();

    app.use(express.json());

    app.post("/api/rocketchat/webhook", async (req, res) => {
      try {
        await this.handleWebhook(req.body);
        res.status(200).send("OK");
      } catch (err) {
        this.logger.error(`Webhook handling error: ${(err as Error).message}`);
        res.status(500).send("Internal Server Error");
      }
    });

    this.httpServer = app.listen(port, () => {
      this.logger.info(`Rocket.Chat Plugin Webhook listening on port ${port}`);
    });
  }

  private async handleWebhook(payload: any): Promise<void> {
    if (this.config.webhookToken && payload.token !== this.config.webhookToken) {
      this.logger.error("Invalid Webhook Token");
      return;
    }

    if (payload.bot) {
      return;
    }

    const rcMessage = {
      _id: payload.message_id,
      rid: payload.channel_id,
      msg: payload.text,
      u: {
        _id: payload.user_id,
        username: payload.user_name,
        name: payload.user_name,
      },
    };

    const botManager = this.getBotManager();
    if (!botManager) return;

    const connectedBots = botManager.getConnectedBots();
    if (connectedBots.length === 0) return;

    const botUsername = connectedBots[0];
    const agentId = botManager.getAgentId(botUsername);
    if (!agentId) return;

    const messageHandler = this.getMessageHandler();
    if (!messageHandler) return;

    await messageHandler.handleInbound(
      rcMessage as any,
      payload.channel_id,
      botUsername,
      agentId
    );
  }

  private async connectBots(): Promise<void> {
    const accounts = this.config.accounts || {};
    const botCreds = await loadBotCredentials();

    for (const [accountId, account] of Object.entries(accounts)) {
      const creds = botCreds[account.botUsername];
      if (!creds) {
        this.logger.error(
          `Bot account ${account.botUsername} has no credentials, skipping.`,
        );
        continue;
      }

      try {
        const binding = this.bindings.find(
          (b) => b.match?.channel === "rocketchat-dm" && b.match?.accountId === accountId,
        );
        const agentId = binding?.agentId || accountId;

        await this.botManager!.addBot(
          account.botUsername,
          creds.password,
          creds.userId,
          agentId,
          account.botDisplayName,
          creds.authToken,
        );

        await this.subscribeBotDMs(account.botUsername);
      } catch (err) {
        this.logger.error(
          `Bot ${account.botUsername} failed to start: ${(err as Error).message}`,
        );
      }
    }
  }

  private async subscribeBotDMs(botUsername: string): Promise<void> {
    const restClient = this.botManager!.getRestClient(botUsername);
    if (!restClient) return;

    try {
      const dms = await restClient.listDirectMessages();
      for (const dm of dms) {
        await this.botManager!.subscribeRoom(botUsername, dm._id);
      }
    } catch (err) {
      this.logger.error(
        `${botUsername}: Failed to get DM list: ${(err as Error).message}`,
      );
    }
  }
}
