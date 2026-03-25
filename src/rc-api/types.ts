
export interface AuthResult {
  userId: string;
  authToken: string;
}

export interface RcUser {
  _id: string;
  username: string;
  name?: string;
  emails?: { address: string; verified: boolean }[];
  roles?: string[];
  active?: boolean;
  type?: string;
  status?: string;
}

export interface RcRoom {
  _id: string;
  name?: string;
  fname?: string;
  t: "d" | "p" | "c" | "l"; 
  usernames?: string[];
  usersCount?: number;
  msgs?: number;
  lm?: string; 
}

export interface RcMember {
  _id: string;
  username: string;
  name?: string;
  roles?: string[];
  status?: string;
}

export interface RcMessage {
  _id: string;
  rid: string; 
  msg: string;
  ts: { $date: number } | string;
  u: {
    _id: string;
    username: string;
    name?: string;
  };
  mentions?: { _id: string; username: string }[];
  attachments?: RcAttachment[];
  file?: {
    _id: string;
    name: string;
    type: string;
  };
  t?: string; 
  tmid?: string;
  tshow?: boolean;
  editedAt?: string;
  editedBy?: { _id: string; username: string };
  urls?: { url: string; meta?: Record<string, string> }[];
}

export interface RcAttachment {
  title?: string;
  title_link?: string;
  image_url?: string;
  audio_url?: string;
  video_url?: string;
  type?: string;
  description?: string;
}

export interface CreateUserParams {
  name: string;
  email: string;
  password: string;
  username: string;
  roles?: string[];
  joinDefaultChannels?: boolean;
  verified?: boolean;
  requirePasswordChange?: boolean;
}

export interface SendMessageOptions {
  alias?: string;
  emoji?: string;
  avatar?: string;
  attachments?: RcAttachment[];
  tmid?: string;
}

export interface ServerInfo {
  version: string;
  success: boolean;
}

export interface AdminCredentials {
  userId: string;
  authToken: string;
  username: string;
  password: string;
}

export interface BotCredentials {
  [botUsername: string]: {
    userId: string;
    password?: string;
    authToken?: string;
  };
}

export interface UserRecord {
  username: string;
  createdAt: string;
  permission?: "full" | "readonly";
}

export interface RocketchatChannelConfig {
  enabled: boolean;
  serverUrl: string;
  port: number;
  webhookPort?: number;
  webhookToken?: string;
  dmPolicy: "pairing" | "allowlist" | "open";
  accounts: {
    [accountId: string]: {
      botUsername: string;
      botDisplayName?: string;
    };
  };
}

export interface OpenClawAgent {
  id: string;
  name?: string;
  default?: boolean;
}

export interface OpenClawBinding {
  agentId: string;
  match: {
    channel: string;
    accountId?: string;
    peer?: string;
  };
}
