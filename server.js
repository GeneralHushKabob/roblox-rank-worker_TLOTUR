const express = require("express");
const axios = require("axios");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const ROBLOX_API_KEY = process.env.ROBLOX_API_KEY;
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK;
const WORKER_SHARED_SECRET = process.env.WORKER_SHARED_SECRET;

if (!ROBLOX_API_KEY || !WORKER_SHARED_SECRET) {
  throw new Error("Missing required environment variables.");
}

async function sendDiscord(message) {
  if (!DISCORD_WEBHOOK) return;
  try {
    await axios.post(DISCORD_WEBHOOK, { content: message });
  } catch (err) {
    console.error("Discord log failed:", err.response?.data || err.message);
  }
}

function authOk(req) {
  return req.headers["x-worker-secret"] === WORKER_SHARED_SECRET;
}

async function listMembershipsForUser(groupId, userId) {
  const url =
    `https://apis.roblox.com/cloud/v2/groups/${groupId}/memberships` +
    `?maxPageSize=10&filter=${encodeURIComponent(`user == 'users/${userId}'`)}`;

  const res = await axios.get(url, {
    headers: {
      "x-api-key": ROBLOX_API_KEY,
      "Content-Type": "application/json",
    },
    timeout: 15000,
  });

  const items =
    res.data.groupMemberships || res.data.memberships || res.data.results || [];

  if (!items.length) {
    throw new Error(`No membership found for user ${userId} in group ${groupId}`);
  }

  return items[0];
}

function parseMembershipId(membership) {
  const raw = membership.path || membership.name || "";
  const match = raw.match(/\/memberships\/([^/]+)$/);
  if (!match) throw new Error(`Could not parse membership ID from ${raw}`);
  return match[1];
}

async function updateMembershipRole(groupId, userId, targetRoleId) {
  const membership = await listMembershipsForUser(groupId, userId);
  const membershipId = parseMembershipId(membership);

  const url = `https://apis.roblox.com/cloud/v2/groups/${groupId}/memberships/${membershipId}`;

  const body = {
    role: `groups/${groupId}/roles/${targetRoleId}`,
  };

  await axios.patch(url, body, {
    headers: {
      "x-api-key": ROBLOX_API_KEY,
      "Content-Type": "application/json",
    },
    timeout: 15000,
  });
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/rank-action", async (req, res) => {
  if (!authOk(req)) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const { userId, username, groupId, action, targetRoleId } = req.body || {};

  if (!userId || !username || !groupId || !action || !targetRoleId) {
    return res.status(400).json({ ok: false, error: "Missing required fields" });
  }

  if (!["promote", "demote"].includes(action)) {
    return res.status(400).json({ ok: false, error: "Invalid action" });
  }

  try {
    await updateMembershipRole(groupId, userId, targetRoleId);
    await sendDiscord(
      `✅ ${action.toUpperCase()} succeeded for ${username} (${userId}) in group ${groupId} -> role ${targetRoleId}`
    );
    res.json({
      ok: true,
      success: true,
      message: `${action} succeeded for ${username} in group ${groupId}`,
    });
  } catch (err) {
    const details = err.response?.data || err.message;
    await sendDiscord(
      `❌ ${action.toUpperCase()} failed for ${username} (${userId}) in group ${groupId}: ${JSON.stringify(details)}`
    );
    res.status(502).json({
      ok: false,
      success: false,
      error: details,
    });
  }
});

app.listen(PORT, () => {
  console.log(`Worker listening on ${PORT}`);
});