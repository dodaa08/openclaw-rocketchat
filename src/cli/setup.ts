
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { RocketChatRestClient } from "../rc-api/rest-client.js";
import { ConfigWriter } from "../config/writer.js";
import {
  saveAdminCredentials,
  loadAdminCredentials,
  saveUserRecord,
  generatePassword,
  generateAdminUsername,
  isSetupDone,
  backupAdminToRcDir,
  backupUserToRcDir,
  restoreUserFromRcDir,
  restoreAdminFromRcDir,
} from "../config/credentials.js";
import {
  ask,
  askPassword,
  confirm,
  select,
  heading,
  step,
  success,
  error,
  warn,
  info,
} from "./prompts.js";

interface RcInfo {
  serverUrl?: string;
  adminUser?: string;
  adminPass?: string;
  domain?: string;
  publicIp?: string;
  installDir?: string;
}

function tryLoadRcInfo(): RcInfo | null {
  const candidates = [
    join(homedir(), "rocketchat", ".rc-info"),
    "/root/rocketchat/.rc-info",
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const content = readFileSync(path, "utf-8");
      const info: RcInfo = {};
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx < 0) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        switch (key) {
          case "SERVER_URL": info.serverUrl = val; break;
          case "ADMIN_USER": info.adminUser = val; break;
          case "ADMIN_PASS": info.adminPass = val; break;
          case "DOMAIN": info.domain = val; break;
          case "PUBLIC_IP": info.publicIp = val; break;
          case "INSTALL_DIR": info.installDir = val; break;
        }
      }
      if (info.serverUrl) return info;
    } catch {
    }
  }
  return null;
}

export async function setupCommand(configPath: string): Promise<void> {
  heading("Rocket.Chat Configuration Wizard");

  if (isSetupDone()) {
    warn("Rocket.Chat configuration already exists.");
    const proceed = await confirm("Do you want to reconfigure? (This will overwrite existing settings)");
    if (!proceed) {
      info("Setup cancelled.");
      return;
    }
  }

  const rcInfo = tryLoadRcInfo();
  let autoMode = false;
  let externalDomain: string | undefined;
  let serverUrl: string;

  if (rcInfo) {
    success("Local Rocket.Chat installation detected.");
    if (rcInfo.domain) info(`  Domain: ${rcInfo.domain}`);
    if (rcInfo.adminUser) info(`  Admin: ${rcInfo.adminUser}`);
    console.log("");
    autoMode = true;
    serverUrl = "https://127.0.0.1";
    externalDomain = rcInfo.domain;
    info(`Local deployment, using ${serverUrl} for connection.`);
  } else {
    console.log("");
    info("This tool connects your Rocket.Chat server to the OpenClaw plugin.");
    
    const deployMode = await select("Connection Mode", [
      { label: "Local (Rocket.Chat is on this server)", value: "local" },
      { label: "Remote (Rocket.Chat is on another server)", value: "remote" },
    ]);

    if (deployMode === "local") {
      serverUrl = await ask(
        "Rocket.Chat server address (default http://localhost:3000)",
        "http://localhost:3000",
      ) || "http://localhost:3000";
    } else {
      serverUrl = await ask("Rocket.Chat server address", "https://") || "";
    }
  }

  if (!serverUrl) {
    error("Server address cannot be empty.");
    return;
  }

  if (!/^https?:\/\/.+/i.test(serverUrl)) {
    error("Invalid address format. Please start with http:// or https://");
    return;
  }

  const cleanUrl = serverUrl.replace(/\/+$/, "");
  step(`Testing connection to ${cleanUrl} ...`);

  const rc = new RocketChatRestClient(cleanUrl);
  let rcVersion = "";

  try {
    rcVersion = await rc.getServerVersion();
    success(`Connected successfully! Rocket.Chat version: ${rcVersion}`);
  } catch (err) {
    error(`Could not connect to ${cleanUrl}: ${(err as Error).message}`);
    return;
  }

  if (autoMode) {
    const adminCreated = await createAdminAccount(rc, cleanUrl, rcInfo);
    if (!adminCreated) return;
  } else {
    console.log("");
    info("An admin account is required to manage bots and users.");
    const adminMode = await select("Admin Credentials", [
      {
        label: "Create new admin (Recommended for new installations)",
        value: "create",
      },
      {
        label: "Use existing admin account",
        value: "existing",
      },
    ]);

    if (adminMode === "create") {
      const adminCreated = await createAdminAccount(rc, cleanUrl, rcInfo);
      if (!adminCreated) return;
    } else {
      const existingAdminUser = await ask("Admin Username");
      const existingAdminPass = await askPassword("Admin Password");

      if (!existingAdminUser || !existingAdminPass) {
        error("Username and password cannot be empty.");
        return;
      }

      step("Verifying admin credentials...");
      try {
        const authResult = await rc.login(existingAdminUser, existingAdminPass);
        await saveAdminCredentials({
          userId: authResult.userId,
          authToken: authResult.authToken,
          username: existingAdminUser,
          password: existingAdminPass,
        });
        success("Admin verified successfully.");
      } catch (err) {
        error(`Login failed: ${(err as Error).message}`);
        return;
      }
    }
  }

  // Cleanup default general channel if exists
  try {
    const general = await rc.getChannelInfo("general");
    if (general) {
      await rc.deleteChannel(general._id);
      info("Default #general channel removed.");
    }
  } catch {
  }

  console.log("");
  const { username, password } = await promptUserAccount();
  if (!username) return;

  await createPersonalAccount(rc, username, password!);

  step("Saving configuration to openclaw.json...");
  let port = 3030;
  try {
    const url = new URL(cleanUrl);
    port = url.port ? parseInt(url.port, 10) : (cleanUrl.startsWith("https") ? 443 : 80);
  } catch {
  }

  try {
    const configWriter = new ConfigWriter(configPath);
    await configWriter.readConfig();
    configWriter.setRocketchatChannel(cleanUrl, port);
    await configWriter.save();
    success("Configuration saved.");
  } catch (err) {
    error(`Failed to save configuration: ${(err as Error).message}`);
    return;
  }

  printFinishBanner(cleanUrl, username, port, externalDomain);
}

async function promptUserAccount(): Promise<{ username: string; password: string | null }> {
  info("Create your personal account for the Rocket.Chat App");
  console.log("");

  const username = await ask("Username");
  if (!username) {
    error("Username cannot be empty.");
    return { username: "", password: null };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(username)) {
    error("Username can only contain letters, numbers, dots, underscores and hyphens.");
    return { username: "", password: null };
  }

  const password = await askPassword("Password");
  if (!password) {
    error("Password cannot be empty.");
    return { username: "", password: null };
  }
  if (password.length < 6) {
    error("Password must be at least 6 characters.");
    return { username: "", password: null };
  }

  const confirmPwd = await askPassword("Confirm Password");
  if (password !== confirmPwd) {
    error("Passwords do not match.");
    return { username: "", password: null };
  }

  return { username, password };
}

async function createAdminAccount(
  rc: RocketChatRestClient,
  serverUrl: string,
  rcInfo?: RcInfo | null,
): Promise<boolean> {
  step("Setting up admin account (used internally)...");

  async function tryLogin(
    user: string,
    pass: string,
    label: string,
  ): Promise<boolean> {
    try {
      const result = await rc.login(user, pass);
      info(`${label} - Login successful.`);
      await saveAdminCredentials({
        userId: result.userId,
        authToken: result.authToken,
        username: user,
        password: pass,
      });
      rc.setAuth(result.userId, result.authToken);
      return true;
    } catch {
      return false;
    }
  }

  try {
    const savedCreds = await loadAdminCredentials();
    if (savedCreds?.username && savedCreds?.password) {
      if (await tryLogin(savedCreds.username, savedCreds.password, "Using saved credentials")) {
        return true;
      }
    }

    const backupCreds = await restoreAdminFromRcDir();
    if (backupCreds?.username && backupCreds?.password) {
      if (await tryLogin(backupCreds.username, backupCreds.password, "Restoring from backup")) {
        return true;
      }
    }

    if (rcInfo?.adminUser && rcInfo?.adminPass) {
      if (await tryLogin(rcInfo.adminUser, rcInfo.adminPass, "Using installation info")) {
        return true;
      }
    }

    // Try default admin/admin
    try {
      const adminResult = await rc.login("admin", "admin");
      rc.setAuth(adminResult.userId, adminResult.authToken);
      const strongPassword = generatePassword();
      try {
        await rc.updateUserPassword(adminResult.userId, strongPassword);
        info("Default admin password updated to a secure random password.");
        await saveAdminCredentials({
          userId: adminResult.userId,
          authToken: adminResult.authToken,
          username: "admin",
          password: strongPassword,
        });
        return true;
      } catch {
        warn("Failed to update default admin password. Please change it manually.");
        return true;
      }
    } catch {
    }

    // Create a new admin
    const adminUsername = generateAdminUsername();
    const adminPassword = generatePassword();
    const adminEmail = `${adminUsername}@openclaw.local`;

    const response = await fetch(`${serverUrl}/api/v1/users.register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: adminUsername,
        email: adminEmail,
        pass: adminPassword,
        name: "Claw Admin",
      }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(`Failed to create admin account: ${errorData.error || response.statusText}`);
    }

    const loginResult = await rc.login(adminUsername, adminPassword);
    await saveAdminCredentials({
      userId: loginResult.userId,
      authToken: loginResult.authToken,
      username: adminUsername,
      password: adminPassword,
    });
    rc.setAuth(loginResult.userId, loginResult.authToken);

    try {
      await rc.setSetting("Accounts_RegistrationForm", "Disabled");
      info("Public registration disabled for security.");
    } catch {
    }

    success("Admin account created.");
    return true;
  } catch (err) {
    error(`Admin setup failed: ${(err as Error).message}`);
    return false;
  }
}

async function createPersonalAccount(
  rc: RocketChatRestClient,
  username: string,
  password: string,
): Promise<boolean> {
  step(`Creating user account ${username}...`);
  try {
    await rc.createUser({
      name: username,
      email: `${username}@openclaw.local`,
      password: password,
      username: username,
      roles: ["user"],
      joinDefaultChannels: false,
      verified: true,
      requirePasswordChange: false,
    });
    await saveUserRecord(username);
    await backupUserToRcDir(username, password);
    success(`Account ${username} created.`);
    return true;
  } catch (err) {
    const msg = (err as Error).message || "";
    if (msg.includes("already in use") || msg.includes("already exists")) {
      warn(`Username ${username} already exists.`);
      // Try to verify with provided password
      try {
        await rc.login(username, password);
        await saveUserRecord(username);
        success(`Account ${username} verified.`);
        return true;
      } catch {
        info("Password mismatch, attempting to reset via admin...");
        try {
          const userInfo = await rc.getUserInfo(username);
          if (userInfo) {
            await rc.updateUserPassword(userInfo._id, password);
            await saveUserRecord(username);
            success(`Password reset for ${username}.`);
            return true;
          }
        } catch {
        }
      }
    }
    error(`Failed to create user: ${msg}`);
    return false;
  }
}

function printFinishBanner(
  serverUrl: string,
  username: string,
  _port: number,
  externalDomain?: string,
): void {
  const isLocal = /localhost|127\.0\.0\.1/.test(serverUrl);
  console.log("");
  console.log("╔══════════════════════════════════════════╗");
  console.log("║          🎉 Setup Complete!              ║");
  console.log("╚══════════════════════════════════════════╝");
  console.log("");
  info("Mobile App Setup:");
  info(`   1. Download "Rocket.Chat" from the App Store / Play Store.`);
  
  if (isLocal && externalDomain) {
    info(`   2. Server URL: https://${externalDomain}`);
  } else if (isLocal) {
    info(`   2. Server URL: use your server's public IP or domain.`);
  } else {
    info(`   2. Server URL: ${serverUrl}`);
  }

  if (username) {
    info(`   3. Username: ${username}`);
    info("   4. Password: The password you just set.");
  }
  
  console.log("");
  info("Next Step: Add your first bot by running:");
  info("   openclaw rocketchat add-bot");
  console.log("");
}
