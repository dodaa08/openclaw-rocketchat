
import type {
  AuthResult,
  RcUser,
  RcRoom,
  RcMember,
  RcMessage,
  CreateUserParams,
  SendMessageOptions,
  ServerInfo,
} from "./types.js";

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1000;

export class RocketChatRestClient {
  private serverUrl: string;
  private userId = "";
  private authToken = "";

  constructor(serverUrl: string) {
    this.serverUrl = serverUrl.replace(/\/+$/, "");
    if (this.serverUrl.startsWith("https://")) {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    isFormData = false,
  ): Promise<T> {
    const url = `${this.serverUrl}/api/v1${path}`;
    const headers: Record<string, string> = {};

    if (this.authToken && this.userId) {
      headers["X-Auth-Token"] = this.authToken;
      headers["X-User-Id"] = this.userId;
    }

    if (!isFormData) {
      headers["Content-Type"] = "application/json";
    }

    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(url, {
          method,
          headers,
          body: isFormData
            ? (body as BodyInit)
            : body
              ? JSON.stringify(body)
              : undefined,
        });

        if (response.status === 429) {
          const retryAfter = response.headers.get("Retry-After");
          const parsed = retryAfter ? parseInt(retryAfter, 10) : NaN;
          const waitMs = Number.isFinite(parsed) && parsed > 0
            ? parsed * 1000
            : RETRY_BASE_MS * Math.pow(2, attempt);
          await this.sleep(waitMs);
          continue;
        }

        let data: T & { success?: boolean; error?: string; message?: string };
        try {
          data = (await response.json()) as T & {
            success?: boolean;
            error?: string;
            message?: string;
          };
        } catch {
          throw new Error(
            `Rocket.Chat API error: Response is not valid JSON (HTTP ${response.status} ${method} ${path})`,
          );
        }

        if (!response.ok || data.success === false) {
          const msg = data.error || data.message || `HTTP ${response.status}`;
          throw new Error(`Rocket.Chat API error: ${msg} (${method} ${path})`);
        }

        return data;
      } catch (err) {
        lastError = err as Error;
        if (
          (err as Error).message?.includes("Rocket.Chat API error") ||
          attempt === MAX_RETRIES
        ) {
          break;
        }
        await this.sleep(RETRY_BASE_MS * Math.pow(2, attempt));
      }
    }
    throw lastError || new Error("Request failed");
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  setAuth(userId: string, authToken: string): void {
    this.userId = userId;
    this.authToken = authToken;
  }

  async login(user: string, password: string): Promise<AuthResult> {
    const res = await this.request<{
      data: { userId: string; authToken: string };
    }>("POST", "/login", { user, password });
    this.userId = res.data.userId;
    this.authToken = res.data.authToken;
    return { userId: res.data.userId, authToken: res.data.authToken };
  }

  async createUser(params: CreateUserParams): Promise<RcUser> {
    const res = await this.request<{ user: RcUser }>("POST", "/users.create", {
      name: params.name,
      email: params.email,
      password: params.password,
      username: params.username,
      roles: params.roles || ["user"],
      joinDefaultChannels:
        params.joinDefaultChannels !== undefined
          ? params.joinDefaultChannels
          : false,
      verified: params.verified !== undefined ? params.verified : true,
      requirePasswordChange:
        params.requirePasswordChange !== undefined
          ? params.requirePasswordChange
          : false,
    });
    return res.user;
  }

  async getUserInfo(username: string): Promise<RcUser | null> {
    try {
      const res = await this.request<{ user: RcUser }>(
        "GET",
        `/users.info?username=${encodeURIComponent(username)}`,
      );
      return res.user;
    } catch {
      return null;
    }
  }

  async listUsers(): Promise<RcUser[]> {
    const res = await this.request<{ users: RcUser[] }>(
      "GET",
      "/users.list?count=200",
    );
    return res.users;
  }

  async deleteUser(userId: string, confirmRelinquish = true): Promise<void> {
    await this.request("POST", "/users.delete", {
      userId,
      confirmRelinquish,
    });
  }

  async updateUserPassword(userId: string, newPassword: string): Promise<void> {
    await this.request("POST", "/users.update", {
      userId,
      data: { password: newPassword },
    });
  }

  async createDirectMessage(usernames: string[]): Promise<RcRoom> {
    const res = await this.request<{ room: RcRoom }>("POST", "/im.create", {
      usernames: usernames.join(","),
    });
    return res.room;
  }

  async listDirectMessages(): Promise<RcRoom[]> {
    const res = await this.request<{ ims: RcRoom[] }>(
      "GET",
      "/im.list?count=200",
    );
    return res.ims;
  }

  async getChannelInfo(roomName: string): Promise<RcRoom | null> {
    try {
      const res = await this.request<{ channel: RcRoom }>(
        "GET",
        `/channels.info?roomName=${encodeURIComponent(roomName)}`,
      );
      return res.channel;
    } catch {
      return null;
    }
  }

  async deleteChannel(roomId: string): Promise<void> {
    await this.request("POST", "/channels.delete", { roomId });
  }

  async sendMessage(
    roomId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<RcMessage> {
    const res = await this.request<{ message: RcMessage }>(
      "POST",
      "/chat.sendMessage",
      {
        message: {
          rid: roomId,
          msg: text,
          ...options,
        },
      },
    );
    return res.message;
  }

  async uploadFile(
    roomId: string,
    fileBuffer: Buffer,
    filename: string,
    description?: string,
  ): Promise<void> {
    const formData = new FormData();
    const blob = new Blob([new Uint8Array(fileBuffer)]);
    formData.append("file", blob, filename);
    if (description) {
      formData.append("description", description);
    }
    await this.request(
      "POST",
      `/rooms.upload/${encodeURIComponent(roomId)}`,
      formData,
      true,
    );
  }

  async setSetting(settingId: string, value: unknown): Promise<void> {
    await this.request("POST", `/settings/${encodeURIComponent(settingId)}`, { value });
  }

  async serverInfo(): Promise<ServerInfo> {
    try {
      const res = await this.request<{ info: { version: string }; success: boolean }>(
        "GET",
        "/info",
      );
      return { version: res.info?.version || "unknown", success: true };
    } catch {
    }
    try {
      const res = await fetch(`${this.serverUrl}/api/info`);
      if (res.ok) {
        const data = (await res.json()) as { version?: string; info?: { version?: string } };
        const ver = data.version || data.info?.version;
        if (ver) return { version: ver, success: true };
      }
    } catch {
    }
    return { version: "unknown", success: true };
  }

  async getServerVersion(): Promise<string> {
    const info = await this.serverInfo();
    return info.version;
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  getUserId(): string {
    return this.userId;
  }
}
