
import { RocketChatRestClient } from "../rc-api/rest-client.js";
import type { RcMessage, BotCredentials } from "../rc-api/types.js";

interface BotConnection {
  username: string;
  displayName?: string;
  agentId: string;
  restClient: RocketChatRestClient;
  connected: boolean;
}

type IncomingMessageHandler = (
  message: RcMessage,
  roomId: string,
  botUsername: string,
  agentId: string,
) => void;

export class BotManager {
  private serverUrl: string;
  private bots = new Map<string, BotConnection>();
  private messageHandler: IncomingMessageHandler | null = null;
  private logger: { info: (msg: string) => void; error: (msg: string) => void };

  constructor(
    serverUrl: string,
    logger?: { info: (msg: string) => void; error: (msg: string) => void },
  ) {
    this.serverUrl = serverUrl;
    this.logger = logger || {
      info: (msg: string) => console.log(`[RC BotManager] ${msg}`),
      error: (msg: string) => console.error(`[RC BotManager] ${msg}`),
    };
  }

  onMessage(handler: IncomingMessageHandler): void {
    this.messageHandler = handler;
  }

  async addBot(
    username: string,
    password: string | undefined,
    userId: string,
    agentId: string,
    displayName?: string,
    authToken?: string,
  ): Promise<void> {
    const key = username.toLowerCase();
    if (this.bots.has(key)) {
      this.logger.info(`Bot ${username} is already connected, skipping.`);
      return;
    }

    const restClient = new RocketChatRestClient(this.serverUrl);
    const conn: BotConnection = {
      username,
      displayName,
      agentId,
      restClient,
      connected: false,
    };
    this.bots.set(key, conn);

    try {
      if (authToken) {
        restClient.setAuth(userId, authToken);
      } else if (password) {
        const authResult = await restClient.login(username, password);
        restClient.setAuth(authResult.userId, authResult.authToken);
      } else {
        throw new Error(`No credentials available for bot ${username}`);
      }
      conn.connected = true;
      this.logger.info(`Bot ${username} connected (REST API)`);
    } catch (err) {
      this.logger.error(
        `Bot ${username} login failed: ${(err as Error).message}`
      );
      throw err;
    }
  }

  async subscribeRoom(botUsername: string, roomId: string): Promise<void> {
    const conn = this.bots.get(botUsername.toLowerCase());
    if (!conn) {
      throw new Error(`Bot ${botUsername} not found.`);
    }
    this.logger.info(`${conn.username}: Room ${roomId} registered.`);
  }

  async sendMessage(
    botUsername: string,
    roomId: string,
    text: string,
    options?: { tmid?: string },
  ): Promise<void> {
    const conn = this.bots.get(botUsername.toLowerCase());
    if (!conn) {
      throw new Error(`Bot ${botUsername} not found.`);
    }
    await conn.restClient.sendMessage(roomId, text, options);
  }

  async uploadFile(
    botUsername: string,
    roomId: string,
    fileBuffer: Buffer,
    filename: string,
  ): Promise<void> {
    const conn = this.bots.get(botUsername.toLowerCase());
    if (!conn) {
      throw new Error(`Bot ${botUsername} not found.`);
    }
    await conn.restClient.uploadFile(roomId, fileBuffer, filename);
  }

  async sendTyping(
    botUsername: string,
    roomId: string,
    typing: boolean,
  ): Promise<void> {
    // Typing indicator via REST API is not currently implemented in this version
  }

  getRestClient(botUsername: string): RocketChatRestClient | undefined {
    return this.bots.get(botUsername.toLowerCase())?.restClient;
  }

  getConnectedBots(): string[] {
    return [...this.bots.entries()]
      .filter(([, conn]) => conn.connected)
      .map(([username]) => username);
  }

  getAgentId(botUsername: string): string | undefined {
    return this.bots.get(botUsername.toLowerCase())?.agentId;
  }

  disconnectAll(): void {
    this.bots.clear();
  }

  private handleIncomingMessage(
    msg: RcMessage,
    roomId: string,
    botUsername: string,
    agentId: string,
  ): void {
    if (msg.u?.username?.toLowerCase() === botUsername.toLowerCase()) {
      return;
    }
    if (this.bots.has(msg.u?.username?.toLowerCase())) {
      return;
    }
    if (msg.t) {
      return;
    }

    if (this.messageHandler) {
      try {
        this.messageHandler(msg, roomId, botUsername, agentId);
      } catch (err) {
        this.logger.error(
          `Message processing error: ${(err as Error).message}`,
        );
      }
    }
  }
}
