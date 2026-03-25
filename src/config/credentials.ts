
import { readFile, writeFile, mkdir, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir, platform } from "node:os";
import { randomBytes } from "node:crypto";
import type { AdminCredentials, BotCredentials, UserRecord } from "../rc-api/types.js";

function getCredentialsDir(): string {
  return join(homedir(), ".openclaw", "credentials", "rocketchat");
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

async function writeSecureFile(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, "utf-8");
  if (platform() !== "win32") {
    await chmod(filePath, 0o600);
  }
}

export async function saveAdminCredentials(
  creds: AdminCredentials,
): Promise<void> {
  const dir = getCredentialsDir();
  await ensureDir(dir);
  await writeSecureFile(
    join(dir, "admin.json"),
    JSON.stringify(creds, null, 2),
  );
  await backupAdminToRcDir(creds);
}

export async function loadAdminCredentials(): Promise<AdminCredentials | null> {
  const file = join(getCredentialsDir(), "admin.json");
  if (!existsSync(file)) return null;
  try {
    const content = await readFile(file, "utf-8");
    return JSON.parse(content);
  } catch (err) {
    console.error(`[rocketchat] Failed to load admin credentials: ${(err as Error).message}`);
    return null;
  }
}

export async function saveBotCredentials(
  botUsername: string,
  userId: string,
  password: string,
): Promise<void> {
  const dir = getCredentialsDir();
  await ensureDir(dir);
  const file = join(dir, "bots.json");
  let bots: BotCredentials = {};
  if (existsSync(file)) {
    try {
      bots = JSON.parse(await readFile(file, "utf-8"));
    } catch {
      bots = {};
    }
  }
  bots[botUsername] = { userId, password };
  await writeSecureFile(file, JSON.stringify(bots, null, 2));
  await backupBotToRcDir(botUsername, userId, password);
}

export async function loadBotCredentials(): Promise<BotCredentials> {
  const file = join(getCredentialsDir(), "bots.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(await readFile(file, "utf-8"));
  } catch (err) {
    console.error(`[rocketchat] Failed to load bot credentials: ${(err as Error).message}`);
    return {};
  }
}

export async function removeBotCredential(
  botUsername: string,
): Promise<void> {
  const file = join(getCredentialsDir(), "bots.json");
  if (!existsSync(file)) return;
  try {
    const bots: BotCredentials = JSON.parse(await readFile(file, "utf-8"));
    delete bots[botUsername];
    await writeSecureFile(file, JSON.stringify(bots, null, 2));
  } catch {
  }
}

export async function saveUserRecord(
  username: string,
  permission: "full" | "readonly" = "full",
): Promise<void> {
  const dir = getCredentialsDir();
  await ensureDir(dir);
  const file = join(dir, "users.json");
  let users: UserRecord[] = [];
  if (existsSync(file)) {
    try {
      users = JSON.parse(await readFile(file, "utf-8"));
    } catch {
      users = [];
    }
  }
  const existing = users.find((u) => u.username === username);
  if (existing) {
    existing.permission = permission;
  } else {
    users.push({ username, createdAt: new Date().toISOString(), permission });
  }
  await writeSecureFile(file, JSON.stringify(users, null, 2));
}

export async function loadUserRecords(): Promise<UserRecord[]> {
  const file = join(getCredentialsDir(), "users.json");
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(await readFile(file, "utf-8"));
  } catch {
    return [];
  }
}

export async function removeUserRecord(username: string): Promise<void> {
  const file = join(getCredentialsDir(), "users.json");
  if (!existsSync(file)) return;
  try {
    let users: UserRecord[] = JSON.parse(await readFile(file, "utf-8"));
    users = users.filter((u) => u.username !== username);
    await writeSecureFile(file, JSON.stringify(users, null, 2));
  } catch {
  }
}

interface RcCredentialsBackup {
  admin?: AdminCredentials;
  bots?: BotCredentials;
  users?: Array<UserRecord & { password?: string }>;
  updatedAt?: string;
}

function getBackupPath(): string {
  return join(homedir(), "rocketchat", ".rc-credentials");
}

async function loadBackup(): Promise<RcCredentialsBackup> {
  const file = getBackupPath();
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(await readFile(file, "utf-8"));
  } catch {
    return {};
  }
}

async function saveBackup(data: RcCredentialsBackup): Promise<void> {
  const file = getBackupPath();
  const dir = join(homedir(), "rocketchat");
  if (!existsSync(dir)) return;
  data.updatedAt = new Date().toISOString();
  await writeSecureFile(file, JSON.stringify(data, null, 2));
}

export async function backupAdminToRcDir(creds: AdminCredentials): Promise<void> {
  try {
    const backup = await loadBackup();
    backup.admin = creds;
    await saveBackup(backup);
  } catch {
  }
}

export async function backupBotToRcDir(
  botUsername: string,
  userId: string,
  password: string,
): Promise<void> {
  try {
    const backup = await loadBackup();
    if (!backup.bots) backup.bots = {};
    backup.bots[botUsername] = { userId, password };
    await saveBackup(backup);
  } catch {
  }
}

export async function backupUserToRcDir(
  username: string,
  password: string,
): Promise<void> {
  try {
    const backup = await loadBackup();
    if (!backup.users) backup.users = [];
    const existing = backup.users.find((u) => u.username === username);
    if (existing) {
      existing.password = password;
    } else {
      backup.users.push({
        username,
        password,
        createdAt: new Date().toISOString(),
        permission: "full",
      });
    }
    await saveBackup(backup);
  } catch {
  }
}

export async function restoreAdminFromRcDir(): Promise<AdminCredentials | null> {
  try {
    const backup = await loadBackup();
    return backup.admin || null;
  } catch {
    return null;
  }
}

export async function restoreBotFromRcDir(botUsername: string): Promise<{ userId: string; password: string } | null> {
  try {
    const backup = await loadBackup();
    const bot = backup.bots?.[botUsername];
    if (bot?.password) return { userId: bot.userId, password: bot.password };
    return null;
  } catch {
    return null;
  }
}

export async function restoreUserFromRcDir(username: string): Promise<{ password: string } | null> {
  try {
    const backup = await loadBackup();
    const user = backup.users?.find((u) => u.username === username);
    if (user?.password) return { password: user.password };
    return null;
  } catch {
    return null;
  }
}

export function generatePassword(length = 24): string {
  const base = randomBytes(length).toString("base64url").slice(0, length - 4);
  return `${base}Ax1!`;
}

export function generateAdminUsername(): string {
  return `rc-admin-${randomBytes(4).toString("hex")}`;
}

export function isSetupDone(): boolean {
  return existsSync(join(getCredentialsDir(), "admin.json"));
}
