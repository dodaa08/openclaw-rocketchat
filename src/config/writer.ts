
import { readFile, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import JSON5 from "json5";
import type {
  RocketchatChannelConfig,
  OpenClawAgent,
  OpenClawBinding,
} from "../rc-api/types.js";

interface OpenClawConfig {
  agents?: {
    list?: OpenClawAgent[];
  };
  bindings?: OpenClawBinding[];
  channels?: {
    "rocketchat-dm"?: Partial<RocketchatChannelConfig>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export class ConfigWriter {
  private configPath: string;
  private config: OpenClawConfig = {};
  private readonly CHANNEL_ID = "rocketchat-dm";

  constructor(configPath: string) {
    this.configPath = configPath;
  }

  async readConfig(): Promise<OpenClawConfig> {
    if (!existsSync(this.configPath)) {
      this.config = {};
      return this.config;
    }
    try {
      const content = await readFile(this.configPath, "utf-8");
      this.config = JSON5.parse(content);
    } catch (err) {
      throw new Error(
        `Failed to read openclaw.json: ${(err as Error).message}\nPath: ${this.configPath}`,
      );
    }
    return this.config;
  }

  async getAgentsList(): Promise<OpenClawAgent[]> {
    const fromConfig = this.config.agents?.list;
    if (fromConfig && fromConfig.length > 0) {
      return fromConfig;
    }
    const agentsDir = join(homedir(), ".openclaw", "agents");
    if (!existsSync(agentsDir)) return [];
    try {
      const entries = await readdir(agentsDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory())
        .map((e) => ({
          id: e.name,
          default: e.name === "main",
        }));
    } catch {
      return [];
    }
  }

  getRocketchatConfig(): Partial<RocketchatChannelConfig> | undefined {
    return this.config.channels?.[this.CHANNEL_ID];
  }

  getRocketchatBindings(): OpenClawBinding[] {
    return (this.config.bindings || []).filter(
      (b) => b.match?.channel === this.CHANNEL_ID,
    );
  }

  getAllBindings(): OpenClawBinding[] {
    return this.config.bindings || [];
  }

  setRocketchatChannel(serverUrl: string, port: number): void {
    const rc = this.ensureRocketchatConfig();
    rc.enabled = true;
    rc.serverUrl = serverUrl;
    rc.port = port;
    if (!rc.dmPolicy) {
      rc.dmPolicy = "pairing";
    }
    if (!rc.accounts) {
      rc.accounts = {};
    }
  }

  addBotAccount(
    accountId: string,
    botUsername: string,
    displayName?: string,
  ): void {
    const rc = this.ensureRocketchatConfig();
    if (!rc.accounts) {
      rc.accounts = {};
    }
    rc.accounts[accountId] = {
      botUsername,
      ...(displayName ? { botDisplayName: displayName } : {}),
    };
  }

  addBinding(agentId: string, accountId: string): void {
    if (!this.config.bindings) {
      this.config.bindings = [];
    }
    const exists = this.config.bindings.some(
      (b) =>
        b.agentId === agentId &&
        b.match?.channel === this.CHANNEL_ID &&
        b.match?.accountId === accountId,
    );
    if (!exists) {
      this.config.bindings.push({
        agentId,
        match: { channel: this.CHANNEL_ID, accountId },
      });
    }
  }

  removeBotAccount(accountId: string): void {
    const rc = this.config.channels?.[this.CHANNEL_ID];
    if (rc?.accounts) {
      delete rc.accounts[accountId];
    }
    if (this.config.bindings) {
      this.config.bindings = this.config.bindings.filter(
        (b) =>
          !(b.match?.channel === this.CHANNEL_ID && b.match?.accountId === accountId),
      );
    }
  }

  removeRocketchatConfig(): void {
    if (this.config.channels) {
      delete this.config.channels?.[this.CHANNEL_ID];
    }
    if (this.config.bindings) {
      this.config.bindings = this.config.bindings.filter(
        (b) => b.match?.channel !== this.CHANNEL_ID,
      );
    }
  }

  async save(): Promise<void> {
    const content = JSON.stringify(this.config, null, 2);
    const tmpPath = this.configPath + ".tmp";
    await writeFile(tmpPath, content + "\n", "utf-8");
    const { rename } = await import("node:fs/promises");
    await rename(tmpPath, this.configPath);
  }

  async saveAndReload(): Promise<void> {
    await this.save();
  }

  private ensureRocketchatConfig(): Partial<RocketchatChannelConfig> {
    if (!this.config.channels) {
      this.config.channels = {};
    }
    if (!this.config.channels[this.CHANNEL_ID]) {
      this.config.channels[this.CHANNEL_ID] = {};
    }
    return this.config.channels[this.CHANNEL_ID] as Partial<RocketchatChannelConfig>;
  }
}
