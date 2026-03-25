import type { RcMessage, RocketchatChannelConfig } from "../rc-api/types.js";
import type { BotManager } from "./bot-manager.js";

const MAX_MESSAGE_LENGTH = 4000;
const CMD_PREFIX = "!";

const NATURAL_LANGUAGE_COMMANDS: Record<string, string> = {
  "help": "help",
  "commands": "help",
  "reset": "reset",
  "new": "new",
  "clear": "clear",
  "compact": "compact",
  "status": "status",
  "model": "model",
  "abort": "abort",
  "usage": "usage",
  "context": "context",
  "think": "think",
  "agents": "agents",
  "tools": "tools",
  "skills": "skills",
};

function buildHelpText(): string {
  return [
    "🦞 **OpenClaw Command Help**",
    "",
    "Below are the built-in OpenClaw commands.",
    "Since Rocket.Chat's `/` commands might be intercepted by the client,",
    "please use the `!` prefix instead of `/` in Rocket.Chat.",
    "",
    "**📋 Context Management:**",
    "| Command | Description |",
    "| --- | --- |",
    "| `!compact` | Compress old messages to free up context space |",
    "| `!clear` | Clear current session messages but keep long-term memory |",
    "| `!reset` | Completely restart, clearing all context and memory |",
    "| `!new` | Start a brand new conversation |",
    "| `!status` | View current Agent, model, and token usage |",
    "",
    "**🤖 Model Switching:**",
    "| Command | Description |",
    "| --- | --- |",
    "| `!model` | List available models or switch by ID |",
    "| `!model status` | View detailed configuration of the current model |",
    "",
    "**🔧 Tools and Skills:**",
    "| Command | Description |",
    "| --- | --- |",
    "| `!tools` | List all tools available to the current Agent |",
    "| `!skills` | List installed skills |",
    "| `!skill <name>` | Run a specific skill |",
    "",
    "**⚙️ Other Utilities:**",
    "| Command | Description |",
    "| --- | --- |",
    "| `!think <level>` | Set AI reasoning depth (off/low/medium/high) |",
    "| `!usage` | Show token usage and cost statistics |",
    "| `!context` | Show context size breakdown |",
    "| `!agents` | List available Agents |",
    "| `!abort` | Terminate AI's current generation |",
    "| `!help` | Show this help menu |",
    "",
    "**💡 Usage:** Type `!reset` to start over.",
  ].join("\n");
}

const MAX_PROCESSING_SET_SIZE = 1000;

interface MessageHandlerOptions {
  botManager: BotManager;
  config: Partial<RocketchatChannelConfig>;
  logger?: { info: (msg: string) => void; error: (msg: string) => void };
  runtime?: any;
}

export class MessageHandler {
  private botManager: BotManager;
  private config: Partial<RocketchatChannelConfig>;
  private logger: { info: (msg: string) => void; error: (msg: string) => void };
  private runtime: any;
  private processingMessages = new Set<string>();

  constructor(options: MessageHandlerOptions) {
    this.botManager = options.botManager;
    this.config = options.config;
    this.runtime = options.runtime || null;
    this.logger = options.logger || {
      info: (msg: string) => console.log(`[RC MessageHandler] ${msg}`),
      error: (msg: string) => console.error(`[RC MessageHandler] ${msg}`),
    };
  }

  async handleInbound(
    msg: RcMessage,
    roomId: string,
    botUsername: string,
    agentId: string,
  ): Promise<void> {
    const msgKey = `${roomId}:${msg._id}`;
    if (this.processingMessages.has(msgKey)) return;

    if (this.processingMessages.size >= MAX_PROCESSING_SET_SIZE) {
      const oldest = this.processingMessages.values().next().value;
      if (oldest) this.processingMessages.delete(oldest);
    }

    this.processingMessages.add(msgKey);
    const cleanup = () => this.processingMessages.delete(msgKey);
    setTimeout(cleanup, 60000);

    let text = msg.msg || "";
    if (msg.attachments?.length) {
      for (const att of msg.attachments) {
        if (att.image_url) {
          text += `\n[Image: ${att.image_url}]`;
        } else if (att.audio_url) {
          text += `\n[Audio: ${att.audio_url}]`;
        } else if (att.title_link) {
          text += `\n[File: ${att.title_link}]`;
        }
      }
    }

    if (!text.trim()) {
      return;
    }

    const commandResult = this.interceptCommand(text.trim());

    if (commandResult.action === "reply") {
      this.logger.info(`Command intercepted (Local): ${text.trim()}`);
      try {
        await this.handleOutbound(commandResult.replyText!, botUsername, roomId);
      } catch (err) {
        this.logger.error(`Failed to reply to command: ${(err as Error).message}`);
      }
      cleanup();
      return;
    }

    if (commandResult.action === "transform") {
      this.logger.info(`Command intercepted (Transform): ${text.trim()} -> ${commandResult.transformedText}`);
      text = commandResult.transformedText!;
    }

    const senderDisplayName = msg.u.name || msg.u.username;
    const senderUsername = msg.u.username;
    const senderId = msg.u._id;

    this.logger.info(
      `Inbound: ${senderUsername} -> ${botUsername} (Agent: ${agentId}): ${text.slice(0, 100)}...`,
    );

    try {
      await this.dispatchToAgent(
        text,
        botUsername,
        senderUsername,
        senderId,
        senderDisplayName,
        roomId,
        agentId,
        msg._id,
        msg.tmid,
      );
    } catch (err) {
      const errMsg = (err as Error).message || "";
      this.logger.error(`Failed to dispatch to Agent: ${errMsg}`);

      if (
        errMsg.includes("agent") ||
        errMsg.includes("not found") ||
        errMsg.includes("binding") ||
        errMsg.includes("No matching")
      ) {
        try {
          await this.handleOutbound(
            "⚠️ Sorry, the bound AI Agent is currently unavailable. Please check the Agent configuration.",
            botUsername,
            roomId,
          );
        } catch {
        }
      }
    }
  }

  async handleOutbound(
    text: string,
    botUsername: string,
    roomId: string,
    tmid?: string,
  ): Promise<void> {
    // Suppress internal session/tool error messages that should never be shown to end users.
    // These are produced by OpenClaw's runtime when the LLM hallucinates tool calls.
    if (
      text.includes("Session Status:") ||
      text.includes("session_status") ||
      text.includes("model default failed") ||
      text.includes("model session_status failed")
    ) {
      this.logger.info(`Suppressed internal status message to ${roomId}: ${text.slice(0, 80)}...`);
      return;
    }

    this.logger.info(
      `Outbound: ${botUsername} -> ${roomId}: ${text.slice(0, 100)}...`,
    );

    const chunks = this.splitText(text, MAX_MESSAGE_LENGTH);
    const options = tmid ? { tmid } : undefined;

    for (const chunk of chunks) {
      try {
        await this.botManager.sendMessage(botUsername, roomId, chunk, options);
      } catch (err) {
        this.logger.error(`Failed to send message: ${(err as Error).message}`);
      }
    }
  }

  private async dispatchToAgent(
    text: string,
    botUsername: string,
    senderUsername: string,
    senderId: string,
    senderDisplayName: string,
    roomId: string,
    agentId: string,
    messageId: string,
    tmid?: string,
  ): Promise<void> {
    if (!this.runtime?.channel?.reply) {
      this.logger.error("Plugin Runtime unavailable, inbound message cannot be dispatched.");
      return;
    }

    await this.dispatchViaRuntime(
      text,
      botUsername,
      senderUsername,
      senderId,
      senderDisplayName,
      roomId,
      agentId,
      messageId,
      tmid,
    );
  }

  private async dispatchViaRuntime(
    text: string,
    botUsername: string,
    senderUsername: string,
    senderId: string,
    senderDisplayName: string,
    roomId: string,
    agentId: string,
    messageId: string,
    tmid?: string,
  ): Promise<void> {
    const replyApi = this.runtime.channel.reply;

    let cfg: Record<string, unknown>;
    try {
      cfg = this.runtime.config?.loadConfig?.() ?? {};
    } catch {
      cfg = {};
    }

    const sessionKey = `agent:${agentId}:rocketchat-dm:dm:${botUsername}:${roomId}`;
    const senderLabel = senderDisplayName !== senderUsername
      ? `${senderDisplayName} (@${senderUsername})`
      : `@${senderUsername}`;

    const rawCtx: Record<string, unknown> = {
      Body: text,
      BodyForAgent: text,
      RawBody: text,
      CommandBody: text,
      BodyForCommands: text,
      From: `rocketchat-dm:${senderUsername}`,
      To: `rocketchat-dm:dm:${botUsername}`,
      SessionKey: sessionKey,
      AccountId: botUsername,
      Provider: "rocketchat-dm",
      Surface: "rocketchat-dm",
      OriginatingChannel: "rocketchat-dm",
      OriginatingTo: roomId,
      ChatType: "direct",
      ConversationLabel: senderLabel,
      CommandAuthorized: true,
      MessageSid: messageId,
      SenderId: senderId,
      SenderName: senderDisplayName,
      SenderUsername: senderUsername,
      Timestamp: Date.now(),
      ReplyToId: tmid || undefined,
    };

    let ctxPayload: Record<string, unknown>;
    if (typeof replyApi.finalizeInboundContext === "function") {
      ctxPayload = replyApi.finalizeInboundContext(rawCtx);
    } else {
      ctxPayload = rawCtx;
    }

    let dispatcher: unknown;
    let replyOptions: Record<string, unknown> = {};
    let markDispatchIdle: (() => void) | undefined;
    let hasReplied = false;

    if (typeof replyApi.createReplyDispatcherWithTyping === "function") {
      const result = replyApi.createReplyDispatcherWithTyping({
        deliver: async (
          payload: { text?: string; mediaUrl?: string },
          info: { kind: string },
        ) => {
          const replyText = payload.text?.trim() ?? "";
          if (!replyText) return;
          hasReplied = true;
          try {
            await this.handleOutbound(replyText, botUsername, roomId);
          } catch (err) {
            this.logger.error(`Failed to send response: ${(err as Error).message}`);
          }
        },
        onError: (err: unknown) => {
          this.logger.error(`Agent processing error: ${err instanceof Error ? err.message : String(err)}`);
        },
        onReplyStart: async () => {
          await this.botManager.sendTyping(botUsername, roomId, true).catch(() => { });
        },
      });
      dispatcher = result.dispatcher;
      replyOptions = result.replyOptions || {};
      markDispatchIdle = result.markDispatchIdle;
    } else {
      this.logger.info("createReplyDispatcherWithTyping unavailable, using fallback dispatcher");
      dispatcher = {
        sendFinalReply: async (payload: { text?: string }) => {
          const replyText = payload.text?.trim() ?? "";
          if (!replyText) return;
          hasReplied = true;
          await this.handleOutbound(replyText, botUsername, roomId);
        },
        sendBlockReply: async (payload: { text?: string }) => {
          const replyText = payload.text?.trim() ?? "";
          if (!replyText) return;
          hasReplied = true;
          await this.handleOutbound(replyText, botUsername, roomId);
        },
        sendToolResult: async () => { },
        waitForIdle: async () => { },
        markComplete: () => { },
      };
    }

    try {
      await replyApi.dispatchReplyFromConfig({
        ctx: ctxPayload,
        cfg,
        dispatcher,
        replyOptions,
      });
    } finally {
      markDispatchIdle?.();
    }

    if (!hasReplied) {
      this.logger.info(`Agent processing complete, no response content.`);
    }
  }

  private interceptCommand(text: string): {
    action: "reply" | "transform" | "passthrough";
    replyText?: string;
    transformedText?: string;
  } {
    const trimmed = text.trim();
    const lower = trimmed.toLowerCase();

    const nlCmd = NATURAL_LANGUAGE_COMMANDS[lower];
    if (nlCmd) {
      return this.handleBangCommand(nlCmd, "");
    }

    if (trimmed.startsWith(CMD_PREFIX)) {
      const withoutPrefix = trimmed.slice(CMD_PREFIX.length).trim();
      if (!withoutPrefix) {
        return { action: "reply", replyText: buildHelpText() };
      }
      const spaceIdx = withoutPrefix.indexOf(" ");
      const cmdName = spaceIdx >= 0 ? withoutPrefix.slice(0, spaceIdx) : withoutPrefix;
      const cmdArgs = spaceIdx >= 0 ? withoutPrefix.slice(spaceIdx + 1).trim() : "";
      return this.handleBangCommand(cmdName.toLowerCase(), cmdArgs);
    }

    return { action: "passthrough" };
  }

  private handleBangCommand(
    cmd: string,
    args: string,
  ): {
    action: "reply" | "transform" | "passthrough";
    replyText?: string;
    transformedText?: string;
  } {
    if (cmd === "help") {
      return { action: "reply", replyText: buildHelpText() };
    }

    const slashCmd = args ? `/${cmd} ${args}` : `/${cmd}`;
    return { action: "transform", transformedText: slashCmd };
  }

  private splitText(text: string, maxLength: number): string[] {
    if (text.length <= maxLength) {
      return [text];
    }

    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > 0) {
      if (remaining.length <= maxLength) {
        chunks.push(remaining);
        break;
      }

      let splitIndex = remaining.lastIndexOf("\n```\n", maxLength);
      if (splitIndex > maxLength * 0.5) {
        splitIndex += 5;
      } else {
        splitIndex = remaining.lastIndexOf("\n\n", maxLength);
        if (splitIndex > maxLength * 0.5) {
          splitIndex += 2;
        } else {
          splitIndex = remaining.lastIndexOf("\n", maxLength);
          if (splitIndex > maxLength * 0.5) {
            splitIndex += 1;
          } else {
            splitIndex = maxLength;
          }
        }
      }
      chunks.push(remaining.slice(0, splitIndex));
      remaining = remaining.slice(splitIndex);
    }
    return chunks;
  }
}
