# RhizoGuard — AI-Assisted Mangrove Health & Coastal Telemetry Platform

RhizoGuard is a Progressive Web App (PWA) for local government units (LGUs), coastal resource managers, and environmental researchers monitoring ***Rhizophora apiculata*** mangrove restoration sites. It combines real-time estuarine hydrology telemetry (**ESP32 DevKit V1** over Wi-Fi or 4G LTE SIM7600) with edge computer-vision diagnostics (**Raspberry Pi 5 + Pi Camera Module 3**).
[Download the hardware, AI, and software flowchart (PDF)](docs/RhizoGuard-Hardware-AI-Software-Flowchart.pdf) · [Tawsan Mangrove Forest Ecopark field deployment and evaluation](docs/Field-Deployment-and-Evaluation.md)


---

## Key Capabilities

1. **Command Overview Dashboard**
   - Live station header (`RHIZO-STN-01`) with connectivity mode (`Wi-Fi` / `4G LTE SIM7600`), solar/battery voltage telemetry, active mode indicator (`SIMULATION MODE` vs. `LIVE HARDWARE`), and live heartbeat timer.
   - Four calibrated KPI cards with raw-vs-offset readouts, safe-band progress bars, and trend deltas:
     - **Water pH** (`0–14 pH`, default safe band `6.5–8.5 pH`)
     - **Salinity & EC** (`ppt` and `mS/cm`, temperature-compensated to 25 °C)
     - **Water Temperature** (`°C`, DS18B20 submerged probe)
     - **Water Level / Tide Distance** (`cm`, JSN-SR04T ultrasonic sensor)
   - Interactive 24-hour Recharts hydrology area chart with toggleable parameters and dashed threshold warning lines.
   - Latest AI Vision capture card with toggleable SVG bounding boxes and classification confidence.

2. **AI Vision & Threat Monitor**
   - Filterable detection gallery (`All Captures`, `Canopy & Leaf Health`, `Human Presence`, `Physical Damage`).
   - Detailed inspection modal displaying high-resolution imagery, toggleable AI bounding boxes, synchronized ESP32 sensor snapshot at capture time, and an **LGU Verification & Thesis Evaluation Selector** (`Unverified`, `Confirmed Threat`, `False Positive`, `Resolved`) with officer remarks.

3. **Alerts, LGU Notifications & Thesis Evaluation Log**
   - Automated chronological alert feed triggered by sensor threshold breaches and AI vision threats.
   - LGU Webhook / SMS / Email dispatch simulator and live webhook caller recording delivery status (`Sent`, `Delivered`, `Acknowledged`) and round-trip latency (`ms`).
   - One-click **CSV Export** (telemetry logs, AI detections, and alerts) and **Printable LGU Incident & Thesis Evaluation Summary** showing received readings with complete values, mean dispatch response, and sighting review outcomes.

4. **Hardware Simulator, Calibration & API Console**
   - Interactive sliders and quick-trigger scenario buttons (`Normal Tide`, `Acidic pH Drop`, `Salinity Spike`, `Healthy Canopy`, `Leaf Discoloration`, `Human Presence Detected`, `Broken Branch / Root Damage`).
   - Real-time probe calibration offsets (`pH`, `Salinity ppt`, `EC mS/cm`) and editable min/max alert thresholds persisted in `localStorage`.
   - Seamless switching between **Simulation Mode** (`localStorage` + pre-seeded 24h dataset) and **Live Cloud Mode** (Supabase REST integration) plus copy-ready SQL schemas and ESP32 / Raspberry Pi 5 firmware snippets.

5. **Field-Ready PWA & Dual Theme**
   - **Estuarine Eco-Tech Dark Mode** (`#061217`) and **High-Contrast Daylight Mode** (`#F4F8F7`) for direct sunlight readability in coastal field patrols.
   - Installable on Android, iOS Safari, and Desktop via `vite-plugin-pwa` with offline asset caching and an offline status banner.

---

## Local Development

### Prerequisites
- Node.js 22 LTS (22.13 or later) or 24 LTS
- npm `>= 10`

### Setup & Run
```bash
git clone https://github.com/YOUR_USERNAME/rhizoguard.git
cd rhizoguard
npm install
npm run dev
```
Open `http://localhost:3000` in your browser.

The Node server saves accounts and the research archive under `.rhizoguard` by default. Mount a durable directory with `RHIZOGUARD_DATA_DIR` for a field deployment. The archive supports authenticated station and date filters, historical photo comparison, and review of archived evidence.


### Notify LGU by email and SMS

When creating an account, select **Station 01 (RHIZO-STN-01)** or **Station 02 (RHIZO-STN-02)** and enter a Gmail address and mobile number. An Admin can reassign an existing user under **Staff accounts → Edit contacts**. Existing users with a legacy station can select a fixed station in **Notification contacts**.

Admins manage independent alert recipient lists under **Devices & setup → Station contacts**. **Notify LGU** uses the Gmail and mobile numbers saved for the alert’s source station. A station without saved contacts needs setup before its alerts can be sent. Use **Send email** to send by email only.

- **Gmail** uses `RHIZOGUARD_GMAIL_USER` and `RHIZOGUARD_GMAIL_APP_PASSWORD` in the server environment. Enable 2-Step Verification and create a [Google app password](https://support.google.com/accounts/answer/185833) for the sending account. Keep the password in the private server environment. Gmail takes precedence when its settings are complete.
- **Resend** can also send email using `RESEND_API_KEY` and `RHIZOGUARD_ALERT_EMAIL_FROM` with a [verified sending domain](https://resend.com/docs/dashboard/domains/introduction).
- **SMS** uses `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and either `TWILIO_MESSAGING_SERVICE_SID` or `TWILIO_FROM_NUMBER`.

Restart the server after changing environment variables.

The alert log shows provider acceptance as **Sent** and tracks each channel separately. If a provider is unavailable, Notify LGU offers a prefilled draft for that channel. Sending from your mail or SMS app stays manual. Sending requires the RhizoGuard API and does not use the simulator's webhook delivery records.

### Built-in analysis

In **Sightings**, RhizoGuard estimates visible mangrove health indicators from photo colors and canopy features. In **Devices & setup**, **Run Site Assessment** summarizes your telemetry and recorded sightings using built-in rules. Neither workflow requires an API key. Set `RHIZOGUARD_AI_MODE=local` in the server environment to disable outbound AI provider requests.

**Sighting Review** compares water readings with the station's configured ranges. Choose the photo-time snapshot or the latest available station reading. The app projects one hour from the selected timestamp using a linear trend over up to three hours of readings at the same station. It withholds estimates when the reading history is sparse or stale.

#### Rhizophora apiculata photo references

- Figure 3 in the Palawan study compares intact and spotted leaves from the same species. [Manalo-Cadigal and Gonzales-Plasus, 2022](https://journalajfar.com/index.php/AJFAR/article/view/393)
- The Malaysian report documents leaf blight examples identified as *R. apiculata*. [Sahibu et al., 2024](https://doi.org/10.1002/ndr2.12287)
- Figure 1 in the drought study shows normal and progressively wilted *R. apiculata* seedlings. [Estomata and Abit](https://atr.vsu.edu.ph/index.php/ATR/article/download/318/309/599#page=8)
- The open Mangrove Leaves collection includes 1,000 images labeled *R. apiculata* by species. Its labels support species identification. Training and validating a health classifier would also require independent health labels and enough examples across trees, sites, and lighting conditions. [Asnur, 2025](https://data.mendeley.com/datasets/fc5sm4x88c/1)

The plant health classifier uses color and canopy rules. New uploads and replacement photos also use the COCO-SSD object detector in the browser to look for people. For older sightings, open the photo and select **Scan for people**. Person detection marks visible presence for review. The official TensorFlow COCO-SSD Lite model weights are served with RhizoGuard under `public/models/person/`. The installed app caches them after the first scan.

### Run Unit Tests & Type Checking
```bash
npx tsx --test src/utils/telemetryLogic.test.ts
npm run lint
npm run build
```

---

## Connecting Live Hardware & Supabase (Production Cloud Mode)

RhizoGuard works out-of-the-box in **Simulation Mode** with realistic 24-hour coastal telemetry and `localStorage` persistence. To connect physical ESP32 and Raspberry Pi 5 hardware:

1. **Create a Supabase Project**
   - Sign in at [supabase.com](https://supabase.com) and create a new free project.
   - Open the **SQL Editor** in Supabase, copy the `supabase_schema.sql` script from the app's **Simulator & API** tab, and run it to create `sensor_readings`, `ai_detections`, and `incident_alerts`.

2. **Connect RhizoGuard to Supabase**
   - In the RhizoGuard web app, open **Simulator & API**.
   - Open **Supabase telemetry** and paste your **Supabase Project URL** and **publishable key**. A legacy anon key also works.
   - Select **Connect Supabase** to verify access, then **Pull Live Telemetry**. The optional simulator webhook uses its own settings.
   - The included SQL policies grant public reads and writes and are suitable only for an isolated demo. Use scoped access policies for a deployed database.

3. **Configure Field Hardware**
   - Flash your **ESP32 DevKit V1** (C++) and **Raspberry Pi 5** (Python) using the payload contract shown below (also copyable inside the **Simulator & API** tab):

```json
{
  "station_id": "RHIZO-STN-01",
  "timestamp": "2026-12-10T03:15:00Z",
  "connection_type": "4G_LTE_SIM7600",
  "power": { "battery_voltage": 12.6, "battery_percent": 88, "solar_charging": true },
  "esp32_sensors": { "ph": 7.42, "ec_ms_cm": 38.4, "salinity_ppt": 24.5, "water_temp_c": 28.3, "water_level_cm": 64.2 },
  "rpi5_vision": {
    "event_type": "SCHEDULED_HEALTH_CHECK",
    "mangrove_status": "LEAF_DISCOLORATION",
    "confidence": 0.91,
    "human_detected": false,
    "physical_damage_detected": false,
    "detections": [{ "label": "leaf_discoloration", "confidence": 0.91, "bbox": [120, 85, 340, 290] }],
    "image_url": ""
  }
}
```

---

## Deploying to GitHub & Static/Edge Hosting

### 1. Push to GitHub
```bash
git init
git add .
git commit -m "Initial RhizoGuard mangrove telemetry PWA"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/rhizoguard.git
git push -u origin main
```

### 2. Deploy Anywhere (Vercel / Netlify / Cloudflare Pages)
Because RhizoGuard is a client-side Vite React PWA that connects directly to Supabase REST and LGU webhooks, it deploys as a static bundle with zero backend server maintenance:

- **Vercel**
  1. Import your GitHub repository in [vercel.com](https://vercel.com).
  2. Framework Preset: **Vite** | Build Command: `npm run build` | Output Directory: `dist`.
  3. Deploy — HTTPS is provisioned automatically (required for Service Worker / PWA installation).

- **Netlify**
  1. Connect your GitHub repository in [netlify.com](https://netlify.com).
  2. Build Command: `npm run build` | Publish Directory: `dist`.
  3. Add a `_redirects` rule (`/* /index.html 200`) if custom routes are added later.

- **GitHub Pages**
  - Run `npm run build` and publish `dist/` via GitHub Actions (`actions/deploy-pages`).

---

## Project Structure

```text
├── public/
│   ├── icon.svg
│   ├── apple-touch-icon.png
│   ├── pwa-192x192.png
│   ├── pwa-512x512.png
│   └── pwa-maskable-512x512.png
├── src/
│   ├── assets/images/           # Mangrove field captures
│   ├── components/
│   │   ├── AlertDrawer.tsx
│   │   ├── AlertsLogView.tsx
│   │   ├── HardwareConsoleView.tsx
│   │   ├── OverviewDashboard.tsx
│   │   ├── PWAInstallButton.tsx
│   │   ├── ToastContainer.tsx
│   │   ├── VisionBoundingBoxOverlay.tsx
│   │   └── VisionMonitorView.tsx
│   ├── hooks/
│   │   └── usePWAInstall.ts
│   ├── services/
│   │   ├── dataService.ts
│   │   └── seedData.ts
│   ├── types/
│   │   └── telemetry.ts
│   ├── utils/
│   │   ├── telemetryLogic.ts
│   │   └── telemetryLogic.test.ts
│   ├── App.tsx
│   ├── index.css
│   └── main.tsx
├── index.html
├── package.json
└── vite.config.ts
```
