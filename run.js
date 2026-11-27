// Main updater. Run: node --env-file=.env run.js
// Updates title + description + thumbnail together (max once per 30 min).
// Fake views for testing (PowerShell): $env:TEST_VIEWS=300   Clear: Remove-Item Env:TEST_VIEWS
const { google } = require("googleapis");
const sharp = require("sharp");
const { Readable } = require("stream");
const { makeSvg } = require("./thumb.js");

const VIDEO_ID = process.env.VIDEO_ID;
const METRES_PER_VIEW = 10;
const SUMMIT = 8849;
const COOLDOWN_MIN = 30; // minimum minutes between updates
const STEP_M = 100; // update every 100 m (= 10 views)
const BLOCKLIST = ["badword1", "badword2"]; // add words you don't want shown

const auth = new google.auth.OAuth2(process.env.CLIENT_ID, process.env.CLIENT_SECRET);
auth.setCredentials({ refresh_token: process.env.REFRESH_TOKEN });
const youtube = google.youtube({ version: "v3", auth });

function campName(alt) {
  if (alt >= SUMMIT) return "SUMMIT REACHED";
  if (alt >= 8000) return "Camp 4";
  if (alt >= 6000) return "Camp 3";
  if (alt >= 4000) return "Camp 2";
  if (alt >= 2000) return "Camp 1";
  return "Start";
}

function thumbMilestone(alt) {
  return alt >= SUMMIT ? SUMMIT : Math.floor(alt / 100) * 100;
}

function cleanName(raw) {
  const name = raw.replace(/[^\p{L}\p{N} .'-]/gu, "").trim();
  if (name.length < 2 || name.length > 20) return null;
  if (BLOCKLIST.some((w) => name.toLowerCase().includes(w))) return null;
  return name;
}

async function getTeam() {
  const res = await youtube.commentThreads.list({
    part: ["snippet"],
    videoId: VIDEO_ID,
    order: "time",
    maxResults: 100,
    textFormat: "plainText",
  });
  const threads = (res.data.items || []).reverse(); // oldest first
  const team = new Map(); // commenter id kept in memory only, never saved
  for (const t of threads) {
    const c = t.snippet.topLevelComment.snippet;
    const who = c.authorChannelId && c.authorChannelId.value;
    if (!who) continue;
    const text = (c.textDisplay || "").trim();
    if (/^remove me/i.test(text)) {
      team.delete(who);
      continue;
    }
    const m = text.match(/^add me\s*:\s*(.+)$/i);
    if (m && !team.has(who)) {
      const name = cleanName(m[1]);
      if (name) team.set(who, name);
    }
  }
  return [...team.values()];
}

function buildDescription(altitude, team, thumb) {
  const teamLines = team.length ? team.join("\n") : "(nobody yet - be first!)";
  return `${altitude.toLocaleString("en-US")} m of ${SUMMIT.toLocaleString("en-US")} m. This video climbs ${METRES_PER_VIEW} m per view. The title and thumbnail update automatically.

How it works: a small program reads this video's public view count every few minutes and updates the title, description and thumbnail.

JOIN THE SUMMIT TEAM: comment "ADD ME: your name". You agree that the name you type will appear below. Comment "REMOVE ME" and it will be taken off.

CURRENT CAMP: ${campName(altitude)}
Last thumbnail: ${thumb} m

SUMMIT TEAM (${team.length}):
${teamLines}

Counts can lag.
Last update: ${new Date().toISOString()}`;
}

function teamBlock(d) {
  const i = d.indexOf("SUMMIT TEAM (");
  if (i < 0) return "";
  const j = d.indexOf("\n\nCounts can lag.");
  return j < 0 ? d.slice(i) : d.slice(i, j);
}

async function main() {
  if (!VIDEO_ID || VIDEO_ID.startsWith("PASTE")) {
    console.log("VIDEO_ID missing in .env");
    return;
  }

  const res = await youtube.videos.list({ part: ["snippet", "statistics"], id: [VIDEO_ID] });
  const video = res.data.items[0];
  if (!video) {
    console.log("Video not found.");
    return;
  }

  const oldTitle = video.snippet.title;
  const oldDesc = video.snippet.description || "";

  // Last altitude is read from the title itself, so no database is needed
  const m = oldTitle.match(/Now at ([\d,]+) m/);
  const lastAlt = m ? Number(m[1].replace(/,/g, "")) : 0;

  const views = process.env.TEST_VIEWS
    ? Number(process.env.TEST_VIEWS)
    : Number(video.statistics.viewCount);
  const altitude = Math.max(lastAlt, Math.min(SUMMIT, views * METRES_PER_VIEW)); // never goes down

  const commentCount = Number(video.statistics.commentCount || 0);
  const team = commentCount > 0 ? await getTeam() : [];

  const oldThumb = Number((oldDesc.match(/Last thumbnail: (\d+) m/) || [])[1] ?? -1);
  const newThumb = thumbMilestone(altitude);

  const draftDesc = buildDescription(altitude, team, newThumb);
  const bigMove = altitude - lastAlt >= STEP_M;
  const teamChanged = teamBlock(oldDesc) !== teamBlock(draftDesc);

  const lastTs = Date.parse((oldDesc.match(/Last update: (\S+)/) || [])[1] || "");
  const cooling = lastTs && (Date.now() - lastTs) / 60000 < COOLDOWN_MIN && altitude < SUMMIT;
  const shouldWrite = (!m || bigMove || teamChanged) && !cooling;

  if (!shouldWrite) {
    console.log(`${new Date().toISOString()} No update (${altitude} m, team ${team.length}${cooling ? ", cooling down" : ""}).`);
    return;
  }

  // 1) Thumbnail
  let thumbToSave = oldThumb < 0 ? 0 : oldThumb;
  if (newThumb !== oldThumb) {
    try {
      const buf = await sharp(Buffer.from(makeSvg(newThumb))).jpeg({ quality: 88 }).toBuffer();
      await youtube.thumbnails.set({
        videoId: VIDEO_ID,
        media: { mimeType: "image/jpeg", body: Readable.from(buf) },
      });
      thumbToSave = newThumb;
      console.log("Thumbnail updated to", newThumb, "m");
    } catch (e) {
      console.log("Thumbnail failed (will retry next run):", e.message);
    }
  }

  // 2) Title + description (send back the FULL snippet so nothing gets wiped)
  const newTitle = `This Video Is Climbing Everest: Now at ${altitude.toLocaleString("en-US")} m (1 view = 10 m)`;
  const newDesc = buildDescription(altitude, team, thumbToSave);
  const snippet = video.snippet;
  snippet.title = newTitle;
  snippet.description = newDesc;
  await youtube.videos.update({ part: ["snippet"], requestBody: { id: VIDEO_ID, snippet } });

  console.log(`${new Date().toISOString()} Updated: ${newTitle} | team: ${team.length}`);
}

main().catch((e) => console.log("Error:", e.message));
