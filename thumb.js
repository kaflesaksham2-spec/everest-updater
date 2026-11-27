// Draws the thumbnail. Test: node --env-file=.env thumb.js 3240
// Upload: node --env-file=.env thumb.js 3240 --upload
const fs = require("fs");
const sharp = require("sharp");
const { google } = require("googleapis");

const VIDEO_ID = process.env.VIDEO_ID;
const SUMMIT = 8849;

// Route from bottom-left up to the summit flag
const ROUTE = [
  [260, 680], [380, 560], [470, 470], [560, 390], [650, 290], [740, 200], [820, 125],
];

function pointAt(frac) {
  const lens = [];
  let total = 0;
  for (let i = 1; i < ROUTE.length; i++) {
    const d = Math.hypot(ROUTE[i][0] - ROUTE[i - 1][0], ROUTE[i][1] - ROUTE[i - 1][1]);
    lens.push(d);
    total += d;
  }
  let target = Math.max(0, Math.min(1, frac)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i]) {
      const t = target / lens[i];
      return [
        ROUTE[i][0] + (ROUTE[i + 1][0] - ROUTE[i][0]) * t,
        ROUTE[i][1] + (ROUTE[i + 1][1] - ROUTE[i][1]) * t,
      ];
    }
    target -= lens[i];
  }
  return ROUTE[ROUTE.length - 1];
}

function makeSvg(altitude) {
  const [cx, cy] = pointAt(altitude / SUMMIT);
  const routeStr = ROUTE.map((p) => p.join(",")).join(" ");
  const alt = altitude.toLocaleString("en-US");
  const summitText = altitude >= SUMMIT ? "SUMMIT!" : `${SUMMIT.toLocaleString("en-US")} m`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0b1320"/>
      <stop offset="0.6" stop-color="#1b2a41"/>
      <stop offset="1" stop-color="#ff7a18"/>
    </linearGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#sky)"/>
  <polygon points="0,720 300,500 500,420 700,230 820,120 900,190 1050,400 1280,720" fill="#f4f4f4"/>
  <polygon points="820,120 900,190 1050,400 1280,720 900,720 860,420" fill="#c9d3de"/>
  <polyline points="${routeStr}" fill="none" stroke="#ff7a18" stroke-width="6" stroke-dasharray="14 12"/>
  <line x1="820" y1="125" x2="820" y2="70" stroke="#ffffff" stroke-width="5"/>
  <polygon points="820,70 870,85 820,100" fill="#ff3b30"/>
  <circle cx="${cx}" cy="${cy}" r="20" fill="#ff7a18" stroke="#ffffff" stroke-width="6"/>
  <text x="60" y="190" font-family="Arial, sans-serif" font-weight="900" font-size="150" fill="#ffffff" stroke="#000000" stroke-width="6" paint-order="stroke">${alt} m</text>
  <text x="64" y="260" font-family="Arial, sans-serif" font-weight="700" font-size="52" fill="#ffd9a8">of ${summitText}</text>
  <text x="60" y="660" font-family="Arial, sans-serif" font-weight="800" font-size="50" fill="#ffffff" stroke="#000000" stroke-width="5" paint-order="stroke">1 VIEW = 10 METRES</text>
</svg>`;
}

async function main() {
  const altitude = Math.min(SUMMIT, Number(process.argv[2] || 0));
  const upload = process.argv.includes("--upload");

  await sharp(Buffer.from(makeSvg(altitude))).jpeg({ quality: 88 }).toFile("thumb.jpg");
  const size = fs.statSync("thumb.jpg").size;
  console.log(`Saved thumb.jpg (${Math.round(size / 1024)} KB)`);
  if (size > 2 * 1024 * 1024) {
    console.log("Too big (over 2 MB). Not uploading.");
    return;
  }
  if (!upload) {
    console.log("Open thumb.jpg to check it. Add --upload to send it to YouTube.");
    return;
  }

  const auth = new google.auth.OAuth2(process.env.CLIENT_ID, process.env.CLIENT_SECRET);
  auth.setCredentials({ refresh_token: process.env.REFRESH_TOKEN });
  const youtube = google.youtube({ version: "v3", auth });

  await youtube.thumbnails.set({
    videoId: VIDEO_ID,
    media: { mimeType: "image/jpeg", body: fs.createReadStream("thumb.jpg") },
  });
  console.log("Thumbnail uploaded.");
}

if (require.main === module) main().catch((e) => console.log("Error:", e.message));
module.exports = { makeSvg, pointAt, ROUTE };
