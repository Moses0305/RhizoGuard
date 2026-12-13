// src/server/alertDelivery.ts
import { randomUUID } from "node:crypto";

// src/server/gmailAlertSender.ts
import nodemailer from "nodemailer";
function createGmailAlertSender(env) {
  const user = env.RHIZOGUARD_GMAIL_USER?.trim();
  const pass = env.RHIZOGUARD_GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  if (!user || !/^[a-z0-9][a-z0-9._+-]*@(?:gmail|googlemail)\.com$/i.test(user) || !pass || !/^[a-z0-9]{16}$/i.test(pass)) return void 0;
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 8e3,
    greetingTimeout: 8e3,
    socketTimeout: 12e3,
    disableFileAccess: true,
    disableUrlAccess: true
  });
  return {
    verify: () => transport.verify(),
    async send(to, subject, text) {
      const result = await transport.sendMail({ from: { name: "RhizoGuard", address: user }, to, subject, text });
      return result.accepted.some((address) => address.toLowerCase() === to.toLowerCase());
    }
  };
}

// src/utils/alertMessage.ts
function buildAlertMessage(alert, accountStationId, appUrl) {
  const title = alert.title.replace(/[\r\n]+/g, " ").slice(0, 125);
  const subject = "RhizoGuard " + alert.severity + " alert: " + title;
  let evidence;
  if (appUrl && alert.capture_id) {
    try {
      const url = new URL(appUrl);
      if (url.protocol === "https:" || url.protocol === "http:") {
        url.searchParams.set("sighting", alert.capture_id);
        evidence = url.toString();
      }
    } catch {
    }
  }
  const body = [
    subject,
    "Source station: " + alert.station_id,
    ...accountStationId ? ["Account station: " + accountStationId] : [],
    "Alert ID: " + alert.id,
    "Recorded: " + alert.timestamp,
    "Source: " + alert.source,
    ...evidence ? ["Sighting evidence: " + evidence] : [],
    alert.description
  ].join("\n");
  return { subject, body, smsBody: body.slice(0, 720) };
}

// src/server/alertDelivery.ts
var ALERT_CHANNELS = ["Email", "SMS"];
function createAlertDelivery(env, alert, contacts, accountStationId) {
  const { RESEND_API_KEY, RHIZOGUARD_ALERT_EMAIL_FROM, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = env;
  const service = env.TWILIO_MESSAGING_SERVICE_SID?.trim();
  const from = env.TWILIO_FROM_NUMBER?.trim();
  const sender = service ? { MessagingServiceSid: service } : from && /^\+[1-9]\d{7,14}$/.test(from) ? { From: from } : void 0;
  const { subject, body, smsBody } = buildAlertMessage(alert, accountStationId, env.APP_URL);
  const channels = {};
  const gmail = createGmailAlertSender(env);
  if (gmail) {
    channels.Email = async () => ({ accepted: await gmail.send(contacts.gmail, subject, body) });
  } else if (RESEND_API_KEY && RHIZOGUARD_ALERT_EMAIL_FROM) {
    channels.Email = async () => providerResult("Email", await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: RHIZOGUARD_ALERT_EMAIL_FROM, to: [contacts.gmail], subject, text: body }),
      signal: AbortSignal.timeout(8e3),
      redirect: "error"
    }));
  }
  if (/^AC[a-f\d]{32}$/i.test(TWILIO_ACCOUNT_SID ?? "") && TWILIO_AUTH_TOKEN && sender) {
    const token = Buffer.from(TWILIO_ACCOUNT_SID + ":" + TWILIO_AUTH_TOKEN).toString("base64");
    channels.SMS = async () => providerResult("SMS", await fetch("https://api.twilio.com/2010-04-01/Accounts/" + TWILIO_ACCOUNT_SID + "/Messages.json", {
      method: "POST",
      headers: { Authorization: "Basic " + token, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...sender, To: contacts.phone, Body: smsBody }),
      signal: AbortSignal.timeout(8e3),
      redirect: "error"
    }));
  }
  return channels;
}
async function providerResult(channel, response) {
  if (!response.ok) return { accepted: false, httpStatus: response.status };
  const result = await response.json();
  const accepted = channel === "Email" ? Boolean(result.id) : Boolean(result.sid) && result.status !== "failed" && result.status !== "undelivered";
  return { accepted, httpStatus: response.status };
}
async function sendAlertChannel(alertId, channel, request, recipient) {
  const start = performance.now();
  let status = "Failed";
  let httpStatus;
  try {
    const result = await request();
    httpStatus = result.httpStatus;
    if (result.accepted) status = "Sent";
  } catch {
  }
  return {
    id: randomUUID(),
    alert_id: alertId,
    channel,
    recipient,
    dispatched_at: (/* @__PURE__ */ new Date()).toISOString(),
    status,
    latency_ms: Math.round(performance.now() - start),
    http_status: httpStatus
  };
}

// src/utils/stations.ts
var STATIONS = [
  { id: "RHIZO-STN-01", label: "Station 01" },
  { id: "RHIZO-STN-02", label: "Station 02" }
];
function getStationId(value) {
  const id = typeof value === "string" ? value.trim().toUpperCase() : "";
  return STATIONS.find((station) => station.id === id)?.id;
}

// src/utils/accountContacts.ts
function validateNotificationContact(input) {
  const gmail = typeof input.gmail === "string" ? input.gmail.trim().toLowerCase() : "";
  let phone = typeof input.phone === "string" ? input.phone.trim().replace(/[ ()-]/g, "") : "";
  if (/^09\d{9}$/.test(phone)) phone = "+63" + phone.slice(1);
  if (!/^[a-z0-9]+(?:\.[a-z0-9]+)*(?:\+[a-z0-9._-]+)?@gmail\.com$/.test(gmail) || gmail.length > 254) {
    return { ok: false, error: "Enter a valid Gmail address ending in @gmail.com." };
  }
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    return { ok: false, error: "Enter a mobile number with its country code, or a Philippine number beginning with 09." };
  }
  return { ok: true, contact: { gmail, phone } };
}
function validateAccountContacts(input) {
  const stationId = getStationId(input.stationId);
  if (!stationId) return { ok: false, error: "Choose Station 01 or Station 02." };
  const recipient = validateNotificationContact(input);
  if (!recipient.ok) return recipient;
  return { ok: true, contacts: { stationId, ...recipient.contact } };
}

// src/server/stationContacts.ts
import { createHash } from "node:crypto";
function stationContactRevision(contacts) {
  return createHash("sha256").update(JSON.stringify(contacts)).digest("hex");
}
function validateStationContacts(input) {
  if (!Array.isArray(input)) return { ok: false, error: "Provide a contact list for this station." };
  const contacts = [];
  const emails = /* @__PURE__ */ new Set();
  const phones = /* @__PURE__ */ new Set();
  for (const row of input) {
    const name = typeof row?.name === "string" ? row.name.trim() : "";
    if (!name || name.length > 80) return { ok: false, error: "Enter a name for each contact (up to 80 characters)." };
    const result = validateNotificationContact(row);
    if (!result.ok) return result;
    const { gmail, phone } = result.contact;
    if (emails.has(gmail) || phones.has(phone)) {
      return { ok: false, error: "Each contact at a station must have a different Gmail address and mobile number." };
    }
    emails.add(gmail);
    phones.add(phone);
    contacts.push({ name, ...result.contact });
  }
  return { ok: true, contacts };
}

// src/server/createApp.ts
import { createHash as createHash2 } from "node:crypto";
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
import express from "express";

// src/server/aiBridge.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI, Type } from "@google/genai";

// src/utils/telemetryLogic.ts
var DEFAULT_CALIBRATION = {
  ph_offset: 0,
  salinity_offset_ppt: 0,
  ec_offset_ms_cm: 0
};
var DEFAULT_THRESHOLDS = {
  ph: {
    min: 6.5,
    max: 8.5,
    source: "DENR DAO 2016-08 Class SC Marine/Estuarine Water Quality"
  },
  salinity_ppt: {
    min: 15,
    max: 35,
    source: "Kathiresan & Bingham (2001) \u2014 Rhizophora apiculata brackish tolerance"
  },
  water_temp_c: {
    min: 23,
    max: 33.5,
    source: "BFAR Estuarine Mangrove & Coastal Thermal Guidelines"
  },
  water_level_cm: {
    min: 25,
    max: 145,
    source: "Tawsan Ecopark Tidal Datum Reference (JSN-SR04T)"
  }
};
function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
function roundTo(value, decimals = 2) {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}
function calculateTemperatureCompensatedSalinity(rawEcMsCm, waterTempC) {
  const alpha = 0.02;
  const tempDiff = waterTempC - 25;
  const divisor = Math.max(0.5, 1 + alpha * tempDiff);
  const ec25 = Math.max(0, rawEcMsCm / divisor);
  const salinityPpt = roundTo(ec25 * 0.645, 2);
  return {
    compensatedEcMsCm: roundTo(ec25, 2),
    salinityPpt
  };
}
function applyCalibration(raw, calibration) {
  const calibratedPh = roundTo(clamp(raw.ph + calibration.ph_offset, 0, 14), 2);
  const calibratedEc = roundTo(Math.max(0, raw.ec_ms_cm + calibration.ec_offset_ms_cm), 2);
  const comp = calculateTemperatureCompensatedSalinity(calibratedEc, raw.water_temp_c);
  const baseSalinity = raw.salinity_ppt > 0 && raw.ec_ms_cm > 0 ? roundTo(
    Math.max(
      0,
      raw.salinity_ppt + calibration.salinity_offset_ppt + calibration.ec_offset_ms_cm * 0.645 - (raw.water_temp_c - 25) * 0.12
    ),
    2
  ) : roundTo(Math.max(0, comp.salinityPpt + calibration.salinity_offset_ppt), 2);
  return {
    ph: calibratedPh,
    ec_ms_cm: calibratedEc,
    salinity_ppt: baseSalinity,
    water_temp_c: roundTo(raw.water_temp_c, 2),
    water_level_cm: roundTo(Math.max(0, raw.water_level_cm), 1)
  };
}
function evaluateSensorThresholds(calibrated, thresholds) {
  const violations = [];
  if (calibrated.ph < thresholds.ph.min || calibrated.ph > thresholds.ph.max) {
    const isAcidic = calibrated.ph < thresholds.ph.min;
    const delta = isAcidic ? thresholds.ph.min - calibrated.ph : calibrated.ph - thresholds.ph.max;
    violations.push({
      metric_key: "ph",
      severity: delta >= 0.7 ? "critical" : "warning",
      title: isAcidic ? "Acidic Water pH Drop" : "Alkaline Water pH Spike",
      description: `Calibrated estuarine pH measured ${calibrated.ph.toFixed(2)} pH (safe band ${thresholds.ph.min.toFixed(1)}\u2013${thresholds.ph.max.toFixed(1)} pH).`,
      metric_value: calibrated.ph,
      threshold_summary: `${thresholds.ph.min.toFixed(1)}\u2013${thresholds.ph.max.toFixed(1)} pH`
    });
  }
  if (calibrated.salinity_ppt < thresholds.salinity_ppt.min || calibrated.salinity_ppt > thresholds.salinity_ppt.max) {
    const isLow = calibrated.salinity_ppt < thresholds.salinity_ppt.min;
    const delta = isLow ? thresholds.salinity_ppt.min - calibrated.salinity_ppt : calibrated.salinity_ppt - thresholds.salinity_ppt.max;
    violations.push({
      metric_key: "salinity_ppt",
      severity: delta >= 5 ? "critical" : "warning",
      title: isLow ? "Freshwater Dilution / Low Salinity" : "Hypersaline Estuarine Spike",
      description: `Temperature-compensated salinity reached ${calibrated.salinity_ppt.toFixed(2)} ppt (EC ${calibrated.ec_ms_cm.toFixed(1)} mS/cm).`,
      metric_value: calibrated.salinity_ppt,
      threshold_summary: `${thresholds.salinity_ppt.min.toFixed(1)}\u2013${thresholds.salinity_ppt.max.toFixed(1)} ppt`
    });
  }
  if (calibrated.water_temp_c < thresholds.water_temp_c.min || calibrated.water_temp_c > thresholds.water_temp_c.max) {
    const isHot = calibrated.water_temp_c > thresholds.water_temp_c.max;
    violations.push({
      metric_key: "water_temp_c",
      severity: Math.abs(calibrated.water_temp_c - (isHot ? thresholds.water_temp_c.max : thresholds.water_temp_c.min)) >= 2.5 ? "critical" : "warning",
      title: isHot ? "Elevated Water Temperature" : "Cold Estuarine Water Drop",
      description: `DS18B20 submerged probe recorded ${calibrated.water_temp_c.toFixed(1)} \xB0C outside configured range.`,
      metric_value: calibrated.water_temp_c,
      threshold_summary: `${thresholds.water_temp_c.min.toFixed(1)}\u2013${thresholds.water_temp_c.max.toFixed(1)} \xB0C`
    });
  }
  if (calibrated.water_level_cm < thresholds.water_level_cm.min || calibrated.water_level_cm > thresholds.water_level_cm.max) {
    const isHigh = calibrated.water_level_cm > thresholds.water_level_cm.max;
    violations.push({
      metric_key: "water_level_cm",
      severity: isHigh && calibrated.water_level_cm - thresholds.water_level_cm.max >= 15 ? "critical" : "warning",
      title: isHigh ? "High Tide Surge Warning" : "Extreme Low Tide Exposure",
      description: `JSN-SR04T ultrasonic level measured ${calibrated.water_level_cm.toFixed(1)} cm relative to datum.`,
      metric_value: calibrated.water_level_cm,
      threshold_summary: `${thresholds.water_level_cm.min.toFixed(0)}\u2013${thresholds.water_level_cm.max.toFixed(0)} cm`
    });
  }
  return violations;
}
function evaluateVisionThreat(capture) {
  const pct = Math.round(capture.confidence * 100);
  if (capture.human_detected || capture.mangrove_status === "HUMAN_PRESENCE") {
    return {
      shouldAlert: true,
      severity: "observation",
      title: "Human Presence Observation",
      description: `A person was detected near Rhizophora apiculata (${pct}% confidence). Review the activity in the photo before determining a cause or threat.`
    };
  }
  if (capture.physical_damage_detected || capture.mangrove_status === "PHYSICAL_DAMAGE") {
    return {
      shouldAlert: true,
      severity: "critical",
      title: "Visible Structural Damage Indicator",
      description: `Visual indicator of broken branches or severed prop roots flagged by Pi Camera Module 3 (${pct}% confidence).`
    };
  }
  if (capture.mangrove_status === "LEAF_LOSS" || capture.mangrove_status === "CANOPY_CHANGE") {
    return {
      shouldAlert: true,
      severity: capture.confidence >= 0.85 ? "critical" : "warning",
      title: capture.mangrove_status === "LEAF_LOSS" ? "Visible Canopy Thinning / Leaf Loss Indicator" : "Visible Canopy Structure Shift Indicator",
      description: `Visual indicator model flagged ${capture.mangrove_status.toLowerCase().replace("_", " ")} (${pct}% confidence) for ranger review.`
    };
  }
  if (capture.mangrove_status === "LEAF_DISCOLORATION") {
    return {
      shouldAlert: true,
      severity: capture.confidence >= 0.9 ? "warning" : "warning",
      title: "Visible Leaf Discoloration Indicator",
      description: `Visual indicator classifier flagged yellowing foliage on Rhizophora apiculata (${pct}% confidence) for human verification.`
    };
  }
  return {
    shouldAlert: false,
    severity: "observation",
    title: capture.mangrove_status === "UNASSESSED" ? "Plant condition unassessed" : "Healthy Canopy Visual Indicator",
    description: capture.mangrove_status === "UNASSESSED" ? "No plant condition result is available." : `Routine check recorded no detected visual stress (${pct}% confidence).`
  };
}
function shouldDebounceAlert(existingAlerts, matchKey, timestampIso, cooldownMinutes = 10) {
  const targetMs = Date.parse(timestampIso);
  if (Number.isNaN(targetMs)) return false;
  const windowMs = cooldownMinutes * 60 * 1e3;
  return existingAlerts.some((a) => {
    if (matchKey.station_id && a.station_id !== matchKey.station_id) return false;
    const sameTarget = matchKey.metric_key ? a.metric_key === matchKey.metric_key && a.title === matchKey.title : a.source === matchKey.source && a.title === matchKey.title;
    if (!sameTarget) return false;
    const prevMs = Date.parse(a.timestamp);
    return !Number.isNaN(prevMs) && Math.abs(targetMs - prevMs) <= windowMs;
  });
}
function validateIngestionPayload(input) {
  if (!input || typeof input !== "object") {
    return { valid: false, error: "Payload must be a JSON object." };
  }
  const obj = input;
  if (typeof obj.station_id !== "string" || !obj.station_id.trim()) {
    return { valid: false, error: "Missing required field: station_id." };
  }
  if (typeof obj.timestamp !== "string" || Number.isNaN(Date.parse(obj.timestamp))) {
    return { valid: false, error: "Invalid ISO-8601 timestamp." };
  }
  if (!obj.esp32_sensors || typeof obj.esp32_sensors !== "object") {
    return { valid: false, error: "Missing esp32_sensors telemetry object." };
  }
  const s = obj.esp32_sensors;
  const numericFields = ["ph", "ec_ms_cm", "salinity_ppt", "water_temp_c", "water_level_cm"];
  for (const field of numericFields) {
    if (typeof s[field] !== "number" || !Number.isFinite(s[field])) {
      return { valid: false, error: `esp32_sensors.${field} must be a finite number.` };
    }
  }
  return { valid: true, payload: input };
}
function formatHealthStatusLabel(status) {
  switch (status) {
    case "UNASSESSED":
      return "Plant condition unassessed";
    case "HEALTHY":
      return "No visible stress detected";
    case "LEAF_DISCOLORATION":
      return "Yellowing Leaves";
    case "LEAF_LOSS":
      return "Thinning Leaves";
    case "CANOPY_CHANGE":
      return "Canopy Shift";
    case "HUMAN_PRESENCE":
      return "Human Activity Spotted";
    case "PHYSICAL_DAMAGE":
      return "Broken Branch / Root";
  }
}
function getCertaintyLabel(confidence) {
  const pct = Math.round(confidence * 100);
  return Number.isFinite(pct) && pct > 0 ? `Model score ${pct}%` : "Model score unavailable";
}
function getRecommendedAction(status) {
  switch (status) {
    case "HUMAN_PRESENCE":
      return "Review the scene and record the activity observed. Escalate only when there is separate evidence of a threat.";
    case "PHYSICAL_DAMAGE":
      return "Inspect mangrove saplings and prop roots for snapped branches.";
    case "LEAF_DISCOLORATION":
      return "Check yellowing leaves for salt stress or acidic water runoff.";
    case "LEAF_LOSS":
    case "CANOPY_CHANGE":
      return "Verify canopy foliage density during next low-tide patrol.";
    case "UNASSESSED":
      return "Review the photo in the field to assess visible plant condition.";
    case "HEALTHY":
    default:
      return "Continue routine monitoring and compare future photos from the same viewpoint.";
  }
}
function getPlainMetricStatus(metricKey, value, thresholds) {
  const { min, max } = thresholds[metricKey];
  const range = Math.max(1, max - min);
  const isWithin = value >= min && value <= max;
  const overshoot = value < min ? min - value : value - max;
  const tone = isWithin ? "healthy" : overshoot >= range * 0.25 ? "critical" : "warning";
  if (metricKey === "ph") {
    if (isWithin) return { label: "Balanced Water", tone };
    return { label: value < min ? "Too Acidic" : "Too Alkaline", tone };
  }
  if (metricKey === "salinity_ppt") {
    if (isWithin) return { label: "Ideal Brackish Water", tone };
    return { label: value < min ? "Low Salt (Freshwater)" : "Too Salty", tone };
  }
  if (metricKey === "water_temp_c") {
    if (isWithin) return { label: "Comfortable Temp", tone };
    return { label: value < min ? "Cool Water" : "Warm Stress", tone };
  }
  if (isWithin) return { label: "Normal Tide Depth", tone };
  return { label: value < min ? "Very Low Tide" : "High Tide Surge", tone };
}
function getSanctuaryHealthSummary(latestReading, latestCapture, alerts, thresholds, deviceOnline = true) {
  if (!deviceOnline) {
    return {
      tone: "critical",
      headline: "Station Offline \u2014 Missed Gateway Heartbeat",
      subtext: "Raspberry Pi 5 gateway missed its scheduled heartbeat check. Offline SQLite buffering will sync queued telemetry when restored.",
      primaryActionLabel: "View Latest Alert",
      primaryActionTarget: "alerts"
    };
  }
  const openCritical = alerts.find((a) => !a.acknowledged && a.severity === "critical");
  if (openCritical) {
    return {
      tone: "critical",
      headline: `Urgent Alert \u2014 ${openCritical.title}`,
      subtext: openCritical.description,
      primaryActionLabel: openCritical.capture_id ? "Inspect Camera Photo" : "View Latest Alert",
      primaryActionTarget: openCritical.capture_id ? "vision" : "alerts",
      captureId: openCritical.capture_id
    };
  }
  if (latestReading) {
    const violations = evaluateSensorThresholds(latestReading.calibrated, thresholds);
    if (violations.length > 0) {
      const first = violations.find((violation) => violation.severity === "critical") ?? violations[0];
      return {
        tone: first.severity === "critical" ? "critical" : "attention",
        headline: first.severity === "critical" ? `Urgent Water Check Needed \u2014 ${first.title}` : `Water Condition Shift \u2014 ${first.title}`,
        subtext: first.description,
        primaryActionLabel: "View Latest Alert",
        primaryActionTarget: "alerts"
      };
    }
  }
  const openWarning = alerts.find((a) => !a.acknowledged && a.severity === "warning");
  if (openWarning) {
    return {
      tone: "attention",
      headline: `Mangrove Area Needs Attention \u2014 ${openWarning.title}`,
      subtext: openWarning.description,
      primaryActionLabel: openWarning.capture_id ? "Inspect Camera Photo" : "View Latest Alert",
      primaryActionTarget: openWarning.capture_id ? "vision" : "alerts",
      captureId: openWarning.capture_id
    };
  }
  const openObservation = alerts.find((a) => !a.acknowledged && a.severity === "observation");
  if (openObservation) {
    return {
      tone: "attention",
      headline: `Observation Logged \u2014 ${openObservation.title}`,
      subtext: openObservation.description,
      primaryActionLabel: openObservation.capture_id ? "Inspect Camera Photo" : "View Latest Alert",
      primaryActionTarget: openObservation.capture_id ? "vision" : "alerts",
      captureId: openObservation.capture_id
    };
  }
  if (latestCapture && latestCapture.mangrove_status !== "HEALTHY" && latestCapture.mangrove_status !== "UNASSESSED" && latestCapture.verification_status === "Unverified") {
    return {
      tone: latestCapture.physical_damage_detected ? "critical" : "attention",
      headline: `Mangrove Area Needs Attention \u2014 ${formatHealthStatusLabel(latestCapture.mangrove_status)}`,
      subtext: getRecommendedAction(latestCapture.mangrove_status),
      primaryActionLabel: "Inspect Camera Photo",
      primaryActionTarget: "vision"
    };
  }
  if (!latestReading) return {
    tone: "attention",
    headline: "Waiting for station readings",
    subtext: "A water assessment will appear after the first station reading.",
    primaryActionLabel: "View sightings",
    primaryActionTarget: "vision"
  };
  return {
    tone: "healthy",
    headline: "Latest water readings within range",
    subtext: "The most recent pH, salinity, temperature, and tide depth are within the configured ranges.",
    primaryActionLabel: "Inspect Camera Photo",
    primaryActionTarget: "vision"
  };
}

// src/utils/imageFeatureExtractor.ts
function classifyMangroveFromPixels(metrics, hints) {
  const urlLower = (hints?.imageUrl ?? "").toLowerCase();
  const noteLower = (hints?.notes ?? "").toLowerCase();
  if (!metrics) {
    if (urlLower.includes("human_intrusion") || /\b(person|intruder|boat|cutting|human)\b/.test(noteLower)) {
      return {
        predicted_condition: "UNHEALTHY",
        mangrove_status: "HUMAN_PRESENCE",
        discoloration_score: 0.14,
        leaf_count: 132,
        canopy_coverage_pct: 74,
        confidence: 0.87,
        human_detected: true,
        physical_damage_detected: false,
        detection_category: "HUMAN_PRESENCE",
        visual_indicators: [
          "Human activity or vessel presence detected near mangrove root zone (observation only)"
        ],
        summary: "Edge visual check flagged possible human presence near the mangrove plot (logged as low-severity observation for ranger review)."
      };
    }
    if (urlLower.includes("physical_damage") || /\b(broken|damage|snapped|cut|rope|scar|bark|root damage)\b/.test(noteLower)) {
      return {
        predicted_condition: "UNHEALTHY",
        mangrove_status: "PHYSICAL_DAMAGE",
        discoloration_score: 0.36,
        leaf_count: 74,
        canopy_coverage_pct: 46,
        confidence: 0.88,
        human_detected: false,
        physical_damage_detected: true,
        detection_category: "TRUNK_ROOT_DAMAGE",
        visual_indicators: [
          "Visible structural stress on stilt roots or lower branches",
          "Disrupted canopy silhouette around damaged stems"
        ],
        summary: "Edge visual check detected structural root or branch damage indicators requiring ranger inspection and clearing."
      };
    }
    if (urlLower.includes("leaf_loss") || /\b(bare|shedding|thinning|defoliat|sparse|missing leaves)\b/.test(noteLower)) {
      return {
        predicted_condition: "UNHEALTHY",
        mangrove_status: "LEAF_LOSS",
        discoloration_score: 0.32,
        leaf_count: 48,
        canopy_coverage_pct: 38,
        confidence: 0.86,
        human_detected: false,
        physical_damage_detected: false,
        detection_category: "LEAF_LOSS",
        visual_indicators: [
          "Reduced foliage density and exposed upper twigs",
          "Canopy openness above expected healthy baseline"
        ],
        summary: "Edge visual check detected sparse canopy coverage and leaf loss indicators."
      };
    }
    if (urlLower.includes("leaf_discoloration") || /\b(yellow|chlorosis|discolor|brown|spots|wilting|unhealthy)\b/.test(noteLower)) {
      return {
        predicted_condition: "UNHEALTHY",
        mangrove_status: "LEAF_DISCOLORATION",
        discoloration_score: 0.58,
        leaf_count: 96,
        canopy_coverage_pct: 61,
        confidence: 0.89,
        human_detected: false,
        physical_damage_detected: false,
        detection_category: "LEAF_DISCOLORATION",
        visual_indicators: [
          "Visible yellowing / chlorotic spotting across lower and mid-canopy leaves",
          "Moderate pigment stress compared with healthy green baseline"
        ],
        summary: "Edge visual check detected yellowing leaf discoloration indicators (not a disease diagnosis; ranger check advised)."
      };
    }
    return {
      predicted_condition: "HEALTHY",
      mangrove_status: "HEALTHY",
      discoloration_score: 0.08,
      leaf_count: 164,
      canopy_coverage_pct: 88,
      confidence: 0.9,
      human_detected: false,
      physical_damage_detected: false,
      detection_category: "HEALTHY_CANOPY",
      visual_indicators: [
        "Dense chlorophyll-rich green Rhizophora apiculata canopy",
        "Intact prop root lattice with minimal leaf discoloration"
      ],
      summary: "The photo shows dense green foliage with few visible stress indicators."
    };
  }
  const { greenRatio, yellowBrownRatio, darkShadowRatio } = metrics;
  const canopyCoveragePct = Math.min(
    96,
    Math.max(18, Math.round((greenRatio * 1.45 + yellowBrownRatio * 0.6) * 100))
  );
  const leafCount = Math.max(18, Math.round(canopyCoveragePct * 1.9));
  if (urlLower.includes("human_intrusion")) {
    return {
      predicted_condition: "UNHEALTHY",
      mangrove_status: "HUMAN_PRESENCE",
      discoloration_score: Number(Math.min(0.45, Math.max(0.08, yellowBrownRatio)).toFixed(2)),
      leaf_count: leafCount,
      canopy_coverage_pct: canopyCoveragePct,
      confidence: 0.88,
      human_detected: true,
      physical_damage_detected: false,
      detection_category: "HUMAN_PRESENCE",
      visual_indicators: [
        "Human activity or boat entry indicator near Rhizophora prop roots (observation only)"
      ],
      summary: "Visual check flagged possible human presence near the mangrove shoreline for low-severity ranger review."
    };
  }
  if (urlLower.includes("physical_damage")) {
    return {
      predicted_condition: "UNHEALTHY",
      mangrove_status: "PHYSICAL_DAMAGE",
      discoloration_score: Number(Math.min(0.65, Math.max(0.24, yellowBrownRatio * 1.2)).toFixed(2)),
      leaf_count: Math.min(leafCount, 84),
      canopy_coverage_pct: Math.min(canopyCoveragePct, 52),
      confidence: 0.89,
      human_detected: false,
      physical_damage_detected: true,
      detection_category: "TRUNK_ROOT_DAMAGE",
      visual_indicators: [
        "Broken branch or damaged prop root visual indicator detected",
        "Exposed brown woody stem area with reduced surrounding foliage"
      ],
      summary: "The photo or field notes suggest possible branch or root damage. Inspect the area to confirm."
    };
  }
  if (urlLower.includes("leaf_loss")) {
    return {
      predicted_condition: "UNHEALTHY",
      mangrove_status: "LEAF_LOSS",
      discoloration_score: Number(Math.min(0.55, Math.max(0.22, yellowBrownRatio * 1.1)).toFixed(2)),
      leaf_count: Math.min(leafCount, 64),
      canopy_coverage_pct: Math.min(canopyCoveragePct, 44),
      confidence: 0.87,
      human_detected: false,
      physical_damage_detected: false,
      detection_category: "LEAF_LOSS",
      visual_indicators: [
        "Thinning foliage density and exposed upper mangrove branches",
        "Canopy openness exceeds expected healthy Rhizophora baseline"
      ],
      summary: "The image suggests possible canopy thinning. Compare it with an earlier photo taken from the same viewpoint."
    };
  }
  const stressRatio = yellowBrownRatio / Math.max(0.05, greenRatio + yellowBrownRatio);
  const looksDamaged = darkShadowRatio > 0.38 || /\b(broken|damage|snapped|splintered|root|cut|rope|bark)\b/.test(noteLower);
  if (looksDamaged && greenRatio < 0.2 && yellowBrownRatio < 0.28) {
    return {
      predicted_condition: "UNHEALTHY",
      mangrove_status: "PHYSICAL_DAMAGE",
      discoloration_score: Number(Math.min(0.65, 0.24 + yellowBrownRatio).toFixed(2)),
      leaf_count: Math.min(leafCount, 76),
      canopy_coverage_pct: Math.min(canopyCoveragePct, 48),
      confidence: 0.87,
      human_detected: false,
      physical_damage_detected: true,
      detection_category: /\b(root|trunk|stem)\b/.test(noteLower) ? "TRUNK_ROOT_DAMAGE" : "BRANCH_DAMAGE",
      visual_indicators: [
        `Low healthy green foliage coverage (${Math.round(greenRatio * 100)}% green pixels)`,
        "Woody stem / dark root shadow exposure suggests structural damage"
      ],
      summary: "The image shows low green cover and exposed wood. Inspect the site to check for broken branches or roots."
    };
  }
  if (yellowBrownRatio >= 0.16 && (stressRatio >= 0.34 || greenRatio < 0.24)) {
    const disScore2 = Number(Math.min(0.92, Math.max(0.38, stressRatio * 0.95)).toFixed(2));
    return {
      predicted_condition: "UNHEALTHY",
      mangrove_status: "LEAF_DISCOLORATION",
      discoloration_score: disScore2,
      leaf_count: leafCount,
      canopy_coverage_pct: canopyCoveragePct,
      confidence: Number(Math.min(0.93, 0.78 + stressRatio * 0.2).toFixed(2)),
      human_detected: false,
      physical_damage_detected: false,
      detection_category: "LEAF_DISCOLORATION",
      visual_indicators: [
        `Elevated chlorotic yellow/brown foliage pixel ratio (${Math.round(yellowBrownRatio * 100)}%)`,
        `Chlorophyll green canopy share measured at ${Math.round(greenRatio * 100)}%`
      ],
      summary: `Possible yellowing or leaf discoloration (${Math.round(disScore2 * 100)}% discoloration index).`
    };
  }
  if (greenRatio < 0.14 && yellowBrownRatio < 0.16) {
    return {
      predicted_condition: "UNHEALTHY",
      mangrove_status: "LEAF_LOSS",
      discoloration_score: Number(Math.min(0.65, 0.26 + yellowBrownRatio).toFixed(2)),
      leaf_count: Math.min(leafCount, 72),
      canopy_coverage_pct: Math.min(canopyCoveragePct, 48),
      confidence: 0.84,
      human_detected: false,
      physical_damage_detected: false,
      detection_category: "LEAF_LOSS",
      visual_indicators: [
        `Low healthy green foliage coverage (${Math.round(greenRatio * 100)}% green pixels)`,
        "Sparse foliage density suggests leaf loss or canopy thinning"
      ],
      summary: "The photo shows sparse green foliage. Compare it with an earlier photo to check for canopy thinning."
    };
  }
  const disScore = Number(Math.min(0.24, Math.max(0.04, stressRatio * 0.45)).toFixed(2));
  const conf = Number(Math.min(0.95, 0.82 + Math.min(0.13, greenRatio * 0.25)).toFixed(2));
  return {
    predicted_condition: "HEALTHY",
    mangrove_status: "HEALTHY",
    discoloration_score: disScore,
    leaf_count: Math.max(120, leafCount),
    canopy_coverage_pct: Math.max(72, canopyCoveragePct),
    confidence: conf,
    human_detected: false,
    physical_damage_detected: false,
    detection_category: "HEALTHY_CANOPY",
    visual_indicators: [
      `Strong healthy green canopy signal (${Math.round(greenRatio * 100)}% green foliage pixels)`,
      `Low discoloration score (${disScore.toFixed(2)}) across visible Rhizophora leaves`
    ],
    summary: `The photo shows mostly green foliage with an estimated ${Math.max(72, canopyCoveragePct)}% canopy coverage.`
  };
}

// src/services/seedData.ts
var STATION_ID = STATIONS[0].id;
var VISION_IMAGE_PATHS = {
  HEALTHY: "/src/assets/images/mangrove_healthy_canopy_1796843616248.jpg",
  LEAF_DISCOLORATION: "/src/assets/images/mangrove_leaf_discoloration_1796843616295.jpg",
  HUMAN_PRESENCE: "/src/assets/images/mangrove_human_intrusion_1796843617460.jpg",
  PHYSICAL_DAMAGE: "/src/assets/images/mangrove_physical_damage_1796843616204.jpg",
  LEAF_LOSS: "/src/assets/images/mangrove_leaf_loss_1796843617040.jpg"
};
function createSeedSensorReadings(anchorIso = "2026-12-09T11:00:00Z") {
  const anchorMs = Date.parse(anchorIso);
  const readings = [];
  for (let i = 47; i >= 0; i--) {
    const ts = new Date(anchorMs - i * 30 * 60 * 1e3);
    const hourFrac = (47 - i) / 2;
    const tidePhase = hourFrac / 12.4 * Math.PI * 2;
    const waterLevelCm = roundTo(78 + Math.sin(tidePhase) * 34 + Math.cos(tidePhase * 0.5) * 6, 1);
    const tempPhase = (hourFrac - 4) / 24 * Math.PI * 2;
    const waterTempC = roundTo(28.4 + Math.sin(tempPhase) * 1.9, 2);
    const salinityPpt = roundTo(23.2 + Math.sin(tidePhase) * 2.9 + (i % 3 - 1) * 0.15, 2);
    const ecMsCm = roundTo(salinityPpt / 0.645 * (1 + 0.02 * (waterTempC - 25)), 2);
    const runoffDip = Math.abs(hourFrac - 6) < 1.5 ? -0.35 : 0;
    const ph = roundTo(7.42 + Math.sin(tidePhase * 0.8) * 0.16 + runoffDip, 2);
    const localHour = ts.getUTCHours();
    const isDaylight = localHour >= 6 && localHour <= 17;
    const batteryPercent = Math.min(98, Math.max(71, Math.round(82 + Math.sin(tempPhase) * 11)));
    const batteryVoltage = roundTo(12.1 + batteryPercent / 100 * 1.15, 2);
    const raw = {
      ph,
      ec_ms_cm: ecMsCm,
      salinity_ppt: salinityPpt,
      water_temp_c: waterTempC,
      water_level_cm: waterLevelCm
    };
    readings.push({
      id: `seed-rd-${48 - i}`,
      station_id: STATION_ID,
      timestamp: ts.toISOString(),
      connection_type: i % 5 === 0 ? "WIFI" : "4G_LTE_SIM7600",
      power: {
        battery_voltage: batteryVoltage,
        battery_percent: batteryPercent,
        solar_charging: isDaylight
      },
      raw,
      calibrated: applyCalibration(raw, DEFAULT_CALIBRATION),
      calibration_applied: { ...DEFAULT_CALIBRATION }
    });
  }
  return readings;
}
function createSeedVisionCaptures(anchorIso = "2026-12-09T11:00:00Z") {
  const anchorMs = Date.parse(anchorIso);
  const minsAgo = (m) => new Date(anchorMs - m * 60 * 1e3).toISOString();
  return [
    {
      id: "cap-106",
      station_id: STATION_ID,
      timestamp: minsAgo(14),
      event_type: "SCHEDULED_HEALTH_CHECK",
      mangrove_status: "LEAF_DISCOLORATION",
      confidence: 0.91,
      model_version: "rhizoguard-vis-v1.0-mock",
      discoloration_score: 0.38,
      leaf_count: 142,
      canopy_coverage_pct: 79,
      human_detected: false,
      physical_damage_detected: false,
      detections: [
        { label: "leaf_discoloration", confidence: 0.91, bbox: [175, 125, 475, 360] },
        { label: "healthy_foliage", confidence: 0.87, bbox: [410, 40, 625, 215] }
      ],
      image_url: VISION_IMAGE_PATHS.LEAF_DISCOLORATION,
      verification_status: "Unverified",
      sensor_snapshot: {
        ph: 7.31,
        ec_ms_cm: 41.2,
        salinity_ppt: 25.4,
        water_temp_c: 29.8,
        water_level_cm: 88.5
      }
    },
    {
      id: "cap-105",
      station_id: STATION_ID,
      timestamp: minsAgo(95),
      event_type: "MOTION_TRIGGER_OBSERVATION",
      mangrove_status: "HUMAN_PRESENCE",
      confidence: 0.95,
      model_version: "rhizoguard-vis-v1.0-mock",
      discoloration_score: 0.08,
      leaf_count: 118,
      canopy_coverage_pct: 74,
      human_detected: true,
      physical_damage_detected: false,
      detections: [
        { label: "human_presence", confidence: 0.95, bbox: [190, 140, 300, 315] },
        { label: "cutting_tool_detected", confidence: 0.86, bbox: [255, 222, 308, 296] },
        { label: "wooden_vessel", confidence: 0.89, bbox: [185, 108, 385, 188] }
      ],
      image_url: VISION_IMAGE_PATHS.HUMAN_PRESENCE,
      verification_status: "Confirmed Threat",
      verification_notes: "Bantay Dagat patrol confirmed unauthorized cutting activity after human review.",
      sensor_snapshot: {
        ph: 7.28,
        ec_ms_cm: 36.5,
        salinity_ppt: 22.1,
        water_temp_c: 28.9,
        water_level_cm: 41.2
      }
    },
    {
      id: "cap-104",
      station_id: STATION_ID,
      timestamp: minsAgo(210),
      event_type: "STRUCTURAL_ANOMALY_SCAN",
      mangrove_status: "PHYSICAL_DAMAGE",
      confidence: 0.89,
      model_version: "rhizoguard-vis-v1.0-mock",
      discoloration_score: 0.14,
      leaf_count: 96,
      canopy_coverage_pct: 68,
      human_detected: false,
      physical_damage_detected: true,
      detections: [
        { label: "broken_branch", confidence: 0.89, bbox: [270, 130, 465, 260] },
        { label: "damaged_prop_root", confidence: 0.84, bbox: [160, 240, 505, 405] }
      ],
      image_url: VISION_IMAGE_PATHS.PHYSICAL_DAMAGE,
      verification_status: "Confirmed Threat",
      verification_notes: "Sapling stilt roots snapped following boat wake intrusion.",
      sensor_snapshot: {
        ph: 7.39,
        ec_ms_cm: 38.1,
        salinity_ppt: 23.4,
        water_temp_c: 27.6,
        water_level_cm: 53.8
      }
    },
    {
      id: "cap-103",
      station_id: STATION_ID,
      timestamp: minsAgo(360),
      event_type: "CANOPY_DENSITY_SURVEY",
      mangrove_status: "LEAF_LOSS",
      confidence: 0.84,
      model_version: "rhizoguard-vis-v1.0-mock",
      discoloration_score: 0.22,
      leaf_count: 82,
      canopy_coverage_pct: 61,
      human_detected: false,
      physical_damage_detected: false,
      detections: [
        { label: "leaf_loss", confidence: 0.84, bbox: [140, 30, 580, 355] }
      ],
      image_url: VISION_IMAGE_PATHS.LEAF_LOSS,
      verification_status: "False Positive",
      verification_notes: "Seasonal wind-shed cluster on adjacent deadwood snag outside plot.",
      sensor_snapshot: {
        ph: 7.05,
        ec_ms_cm: 34.8,
        salinity_ppt: 21.3,
        water_temp_c: 26.9,
        water_level_cm: 62.4
      }
    },
    {
      id: "cap-102",
      station_id: STATION_ID,
      timestamp: minsAgo(540),
      event_type: "SCHEDULED_HEALTH_CHECK",
      mangrove_status: "HEALTHY",
      confidence: 0.97,
      model_version: "rhizoguard-vis-v1.0-mock",
      discoloration_score: 0.04,
      leaf_count: 164,
      canopy_coverage_pct: 91,
      human_detected: false,
      physical_damage_detected: false,
      detections: [
        { label: "healthy_canopy", confidence: 0.97, bbox: [200, 10, 630, 265] },
        { label: "prop_root_network", confidence: 0.93, bbox: [185, 220, 630, 465] }
      ],
      image_url: VISION_IMAGE_PATHS.HEALTHY,
      verification_status: "Resolved",
      verification_notes: "Baseline canopy chlorophyll visual indicator nominal.",
      sensor_snapshot: {
        ph: 7.46,
        ec_ms_cm: 39.2,
        salinity_ppt: 24.6,
        water_temp_c: 27.8,
        water_level_cm: 94.1
      }
    }
  ];
}
function createSeedAlerts(anchorIso = "2026-12-09T11:00:00Z") {
  const anchorMs = Date.parse(anchorIso);
  const minsAgo = (m) => new Date(anchorMs - m * 60 * 1e3).toISOString();
  return [
    {
      id: "alt-204",
      station_id: STATION_ID,
      timestamp: minsAgo(14),
      source: "RPI5_VISION",
      severity: "warning",
      title: "Visible Leaf Discoloration Indicator",
      description: "Visual indicator classifier flagged yellowing foliage on Rhizophora apiculata (91% confidence) for ranger review.",
      capture_id: "cap-106",
      acknowledged: false,
      verification_status: "Unverified",
      notifications: [
        {
          id: "ntf-304",
          alert_id: "alt-204",
          channel: "SMS + Email Webhook",
          recipient: "MENRO / Bantay Dagat Coastal Desk",
          dispatched_at: minsAgo(13.9),
          status: "Delivered",
          latency_ms: 940,
          http_status: 200
        }
      ]
    },
    {
      id: "alt-203",
      station_id: STATION_ID,
      timestamp: minsAgo(95),
      source: "RPI5_VISION",
      severity: "observation",
      title: "Human Presence Observation",
      description: "Raspberry Pi 5 visual detector logged human activity near Rhizophora apiculata (95% confidence). Logged as observation; confirmed on review by ranger.",
      capture_id: "cap-105",
      acknowledged: true,
      verification_status: "Confirmed Threat",
      notifications: [
        {
          id: "ntf-303",
          alert_id: "alt-203",
          channel: "SMS + Email Webhook",
          recipient: "MENRO / Bantay Dagat Coastal Desk",
          dispatched_at: minsAgo(94.98),
          status: "Acknowledged",
          latency_ms: 780,
          http_status: 200
        }
      ]
    },
    {
      id: "alt-202",
      station_id: STATION_ID,
      timestamp: minsAgo(210),
      source: "RPI5_VISION",
      severity: "critical",
      title: "Visible Structural Damage Indicator",
      description: "Visual indicator of broken branches and severed prop roots flagged by Pi Camera Module 3 (89% confidence).",
      capture_id: "cap-104",
      acknowledged: true,
      verification_status: "Confirmed Threat",
      notifications: [
        {
          id: "ntf-302",
          alert_id: "alt-202",
          channel: "SMS + Email Webhook",
          recipient: "MENRO / Bantay Dagat Coastal Desk",
          dispatched_at: minsAgo(209.98),
          status: "Acknowledged",
          latency_ms: 1120,
          http_status: 200
        }
      ]
    },
    {
      id: "alt-201",
      station_id: STATION_ID,
      timestamp: minsAgo(360),
      source: "RPI5_VISION",
      severity: "warning",
      title: "Visible Canopy Thinning / Leaf Loss Indicator",
      description: "Visual indicator segmentation flagged leaf loss on peripheral quadrant (84% confidence).",
      capture_id: "cap-103",
      acknowledged: true,
      verification_status: "False Positive",
      notifications: [
        {
          id: "ntf-301",
          alert_id: "alt-201",
          channel: "LGU Webhook",
          recipient: "MENRO / Bantay Dagat Coastal Desk",
          dispatched_at: minsAgo(359.98),
          status: "Delivered",
          latency_ms: 860,
          http_status: 200
        }
      ]
    }
  ];
}
function createSeedDeviceStatus(anchorIso = "2026-12-09T11:00:00Z") {
  return {
    device_id: STATION_ID,
    gateway_type: "Raspberry Pi 5 Gateway + ESP32 MQTT Node (Mock)",
    status: "ONLINE",
    last_heartbeat_at: anchorIso,
    offline_threshold_seconds: 120,
    firmware_mode: "MOCK_PRESENTATION"
  };
}
function createSeedAuditLogs(anchorIso = "2026-12-09T11:00:00Z") {
  const anchorMs = Date.parse(anchorIso);
  const minsAgo = (m) => new Date(anchorMs - m * 60 * 1e3).toISOString();
  return [
    {
      id: "aud-102",
      timestamp: minsAgo(90),
      actor_role: "PERSONNEL",
      action: "VERIFY_CAPTURE",
      target: "cap-105",
      details: "Marked human presence observation as Confirmed Threat after ranger patrol check."
    },
    {
      id: "aud-101",
      timestamp: minsAgo(350),
      actor_role: "PERSONNEL",
      action: "VERIFY_CAPTURE",
      target: "cap-103",
      details: "Marked leaf loss indicator as False Positive (seasonal wind-shed outside plot)."
    }
  ];
}

// src/utils/waterAssessment.ts
var HOUR_MS = 60 * 60 * 1e3;
function latestWaterReading(readings, stationId, now = Date.now()) {
  let latest;
  let latestTime = -Infinity;
  for (const reading of readings) {
    const time = Date.parse(reading.timestamp);
    if (reading.station_id === stationId && time > latestTime && time <= now) {
      latest = reading;
      latestTime = time;
    }
  }
  return latest;
}

// src/utils/personScan.ts
var PERSON_MODEL = "coco-ssd-lite-mobilenet-v2";
var PERSON_MIN_CONFIDENCE = 0.45;
function isPersonBox(box) {
  return box.category === "HUMAN_PRESENCE";
}
function parsePersonScan(value) {
  if (!value || typeof value !== "object") return void 0;
  const input = value;
  if (input.model !== PERSON_MODEL || !Array.isArray(input.detections)) return void 0;
  const detections = input.detections.slice(0, 12).flatMap((box) => {
    if (!box || typeof box.confidence !== "number" || box.confidence < PERSON_MIN_CONFIDENCE || box.confidence > 1 || !Number.isFinite(box.confidence) || !Array.isArray(box.bbox) || box.bbox.length !== 4 || !box.bbox.every(Number.isFinite)) return [];
    const [x1, y1, x2, y2] = box.bbox;
    if (x1 < 0 || y1 < 0 || x2 > 640 || y2 > 480 || x1 >= x2 || y1 >= y2) return [];
    return [{ label: "Person", category: "HUMAN_PRESENCE", confidence: box.confidence, bbox: [x1, y1, x2, y2] }];
  });
  return { model: PERSON_MODEL, detections };
}
function applyPersonScan(capture, scan) {
  if (!scan) return capture;
  const other = capture.detections.filter((box) => !isPersonBox(box));
  const previous = capture.person_scan_model ? [] : capture.detections.filter(isPersonBox);
  const people = scan.detections.length ? scan.detections : previous;
  return {
    ...capture,
    human_detected: people.length > 0 || !capture.person_scan_model && capture.human_detected,
    person_scan_model: scan.model,
    detections: [...other, ...people]
  };
}

// src/server/aiBridge.ts
function createInitialServerStore(anchorIso = (/* @__PURE__ */ new Date()).toISOString(), env = process.env) {
  const fieldMode = env.RHIZOGUARD_FIELD_MODE === "true";
  const readings = fieldMode ? [] : createSeedSensorReadings(anchorIso);
  const envSecret = (env.RHIZOGUARD_SESSION_SECRET ?? "").trim();
  return {
    readings,
    captures: fieldMode ? [] : createSeedVisionCaptures(anchorIso),
    deletedCaptureIds: /* @__PURE__ */ new Set(),
    alerts: fieldMode ? [] : createSeedAlerts(anchorIso),
    calibration: { ...DEFAULT_CALIBRATION },
    thresholds: {
      ph: { ...DEFAULT_THRESHOLDS.ph },
      salinity_ppt: { ...DEFAULT_THRESHOLDS.salinity_ppt },
      water_temp_c: { ...DEFAULT_THRESHOLDS.water_temp_c },
      water_level_cm: { ...DEFAULT_THRESHOLDS.water_level_cm }
    },
    auditLogs: fieldMode ? [] : createSeedAuditLogs(anchorIso),
    deviceStatus: { ...createSeedDeviceStatus(anchorIso), ...fieldMode ? { status: "OFFLINE" } : {} },
    stationDevices: {},
    seenReadingIds: new Set(readings.map((r) => r.id)),
    auth: {
      users: [],
      sessionSecret: envSecret || crypto.randomBytes(32).toString("hex")
    },
    lastSyncedAt: anchorIso
  };
}
var PRIVATE_OR_LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|169\.254\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/i;
function validateExternalBaseUrl(rawUrl, fallbackUrl) {
  const candidate = (rawUrl ?? "").trim();
  if (!candidate) return fallbackUrl;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return fallbackUrl;
    if (PRIVATE_OR_LOCAL_HOST_RE.test(parsed.hostname)) return fallbackUrl;
    return candidate.replace(/\/+$/, "");
  } catch {
    return fallbackUrl;
  }
}
function verifyAgentBearerToken(authHeader, expectedToken) {
  const expected = (expectedToken ?? "").trim();
  if (!expected) return true;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const provided = authHeader.slice("Bearer ".length).trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function verifyDeviceApiKey(providedKey, expectedKey) {
  const expected = (expectedKey ?? "").trim();
  if (!expected) return true;
  const provided = (providedKey ?? "").trim();
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function appendAuditLog(store, actorRole, action, target, details, actorName, actorUsername) {
  const entry = {
    id: `aud-${Date.now()}-${Math.floor(Math.random() * 1e3)}`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    actor_role: actorRole,
    actor_name: actorName,
    actor_username: actorUsername,
    action,
    target,
    details
  };
  store.auditLogs = [entry, ...store.auditLogs.slice(0, 119)];
  return entry;
}
function hashPasscode(passcode) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(passcode, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPasscodeHash(passcode, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(passcode, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
function verifyPasscodeAgainstEnvOrHash(passcode, envPasscode, storedHash) {
  const trimmedInput = passcode.trim();
  if (!trimmedInput) return false;
  const envSecret = (envPasscode ?? "").trim();
  if (envSecret.length > 0) {
    const a = Buffer.from(trimmedInput, "utf8");
    const b = Buffer.from(envSecret, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  if (!storedHash) return false;
  return verifyPasscodeHash(trimmedInput, storedHash);
}
function getAuthStatus(store, env) {
  const adminViaEnv = Boolean((env.RHIZOGUARD_ADMIN_PASSCODE ?? "").trim());
  const rangerViaEnv = Boolean((env.RHIZOGUARD_RANGER_PASSCODE ?? "").trim());
  const hasAdminAccount = store.auth.users.some((u) => u.role === "ADMIN");
  const hasRangerAccount = store.auth.users.some((u) => u.role === "PERSONNEL");
  return {
    adminConfigured: adminViaEnv || Boolean(store.auth.adminPasscodeHash) || hasAdminAccount,
    rangerConfigured: rangerViaEnv || Boolean(store.auth.rangerPasscodeHash) || hasRangerAccount,
    adminViaEnv,
    rangerViaEnv,
    hasAdminAccount,
    rangerInviteRequired: Boolean(env.RHIZOGUARD_RANGER_INVITE_CODE?.trim()),
    accountCount: store.auth.users.length
  };
}
function getDefaultLandingTabForRole(role) {
  if (role === "PERSONNEL") return "alerts";
  return "overview";
}
function getDefaultDisplayNameForRole(role) {
  if (role === "ADMIN") return "System Administrator";
  if (role === "VIEWER") return "Viewer";
  return "Bantay Dagat / MENRO Ranger";
}
function issueSessionToken(role, displayName, sessionSecret, ttlMs = 12 * 60 * 60 * 1e3, username) {
  const nowMs = Date.now();
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const landingTab = getDefaultLandingTabForRole(role);
  const claims = {
    sub: `${role.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
    role,
    displayName,
    username,
    landingTab,
    iat: nowMs,
    exp: nowMs + ttlMs
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const sigB64 = crypto.createHmac("sha256", sessionSecret).update(payloadB64).digest("base64url");
  return {
    token: `${payloadB64}.${sigB64}`,
    role,
    displayName,
    username,
    landingTab,
    issuedAt,
    expiresAt
  };
}
function verifySessionToken(authHeader, sessionSecret) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { valid: false };
  }
  const rawToken = authHeader.slice("Bearer ".length).trim();
  const parts = rawToken.split(".");
  if (parts.length !== 2) return { valid: false };
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { valid: false };
  const expectedSigB64 = crypto.createHmac("sha256", sessionSecret).update(payloadB64).digest("base64url");
  const a = Buffer.from(sigB64, "utf8");
  const b = Buffer.from(expectedSigB64, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }
  try {
    const claims = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (claims.role !== "ADMIN" && claims.role !== "PERSONNEL" && claims.role !== "VIEWER" || typeof claims.exp !== "number" || Date.now() > claims.exp) {
      return { valid: false };
    }
    return {
      valid: true,
      role: claims.role,
      displayName: typeof claims.displayName === "string" && claims.displayName.trim() ? claims.displayName : getDefaultDisplayNameForRole(claims.role),
      username: typeof claims.username === "string" ? claims.username : void 0,
      landingTab: claims.landingTab ?? getDefaultLandingTabForRole(claims.role),
      expiresAt: new Date(claims.exp).toISOString()
    };
  } catch {
    return { valid: false };
  }
}
function claimInitialPasscode(store, rawBody, env) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Invalid setup request body." };
  }
  const b = rawBody;
  if (b.role !== void 0 && b.role !== "ADMIN" && b.role !== "PERSONNEL") {
    return { ok: false, status: 400, error: "Shared passcodes are for Admin and Ranger roles." };
  }
  const role = b.role === "PERSONNEL" ? "PERSONNEL" : "ADMIN";
  const passcode = typeof b.passcode === "string" ? b.passcode.trim() : "";
  const displayName = typeof b.displayName === "string" && b.displayName.trim() ? b.displayName.trim().slice(0, 60) : getDefaultDisplayNameForRole(role);
  if (passcode.length < 6 || passcode.length > 128) {
    return {
      ok: false,
      status: 400,
      error: "Passcode must be between 6 and 128 characters."
    };
  }
  if (role === "ADMIN") {
    if ((env.RHIZOGUARD_ADMIN_PASSCODE ?? "").trim() || store.auth.adminPasscodeHash || store.auth.users.some((user) => user.role === "ADMIN")) {
      return {
        ok: false,
        status: 409,
        error: "Admin passcode is already configured. Sign in with your Admin passcode."
      };
    }
    store.auth.adminPasscodeHash = hashPasscode(passcode);
    appendAuditLog(
      store,
      "ADMIN",
      "AUTH_SETUP_ADMIN",
      STATION_ID,
      `Claimed initial Admin workspace passcode (${displayName}).`
    );
  } else {
    if (env.RHIZOGUARD_RANGER_INVITE_CODE?.trim() || env.RHIZOGUARD_ADMIN_PASSCODE?.trim() || store.auth.adminPasscodeHash || store.auth.users.some((user) => user.role === "ADMIN")) {
      return { ok: false, status: 403, error: "Ask the station Admin to enroll your Ranger account." };
    }
    if ((env.RHIZOGUARD_RANGER_PASSCODE ?? "").trim() || store.auth.rangerPasscodeHash) {
      return {
        ok: false,
        status: 409,
        error: "Ranger passcode is already configured. Sign in with your Ranger passcode."
      };
    }
    store.auth.rangerPasscodeHash = hashPasscode(passcode);
    appendAuditLog(
      store,
      "PERSONNEL",
      "AUTH_SETUP_RANGER",
      STATION_ID,
      `Claimed initial Ranger patrol passcode (${displayName}).`
    );
  }
  const session = issueSessionToken(role, displayName, store.auth.sessionSecret);
  return { ok: true, status: 200, session };
}
function updateRangerPasscodeByAdmin(store, rawBody, env) {
  if ((env.RHIZOGUARD_RANGER_PASSCODE ?? "").trim()) {
    return {
      ok: false,
      status: 409,
      error: "RHIZOGUARD_RANGER_PASSCODE environment secret overrides in-app passcodes."
    };
  }
  const b = rawBody && typeof rawBody === "object" ? rawBody : {};
  const passcode = typeof b.passcode === "string" ? b.passcode.trim() : "";
  if (passcode.length < 6 || passcode.length > 128) {
    return { ok: false, status: 400, error: "Ranger passcode must be 6\u2013128 characters." };
  }
  store.auth.rangerPasscodeHash = hashPasscode(passcode);
  appendAuditLog(
    store,
    "ADMIN",
    "AUTH_UPDATE_RANGER_PASSCODE",
    STATION_ID,
    "Updated Bantay Dagat / MENRO Ranger sign-in passcode."
  );
  return { ok: true, status: 200 };
}
function authenticateRoleLogin(store, rawBody, env) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Login body must be JSON." };
  }
  const b = rawBody;
  const rawRole = typeof b.role === "string" ? b.role.trim().toUpperCase() : "";
  if (rawRole !== "ADMIN" && rawRole !== "PERSONNEL") {
    return { ok: false, status: 400, error: "Role must be ADMIN or PERSONNEL (Ranger)." };
  }
  const role = rawRole;
  const displayName = typeof b.displayName === "string" && b.displayName.trim() ? b.displayName.trim().slice(0, 60) : getDefaultDisplayNameForRole(role);
  const passcode = typeof b.passcode === "string" ? b.passcode : "";
  const authStatus = getAuthStatus(store, env);
  if (role === "ADMIN") {
    if (!authStatus.adminConfigured) {
      return {
        ok: false,
        status: 403,
        setupRequired: true,
        error: "Admin passcode not set yet. Complete first-run Admin setup first."
      };
    }
    const valid2 = verifyPasscodeAgainstEnvOrHash(
      passcode,
      env.RHIZOGUARD_ADMIN_PASSCODE,
      store.auth.adminPasscodeHash
    );
    if (!valid2) {
      return { ok: false, status: 401, error: "Invalid Admin passcode." };
    }
    const session2 = issueSessionToken("ADMIN", displayName, store.auth.sessionSecret);
    appendAuditLog(store, "ADMIN", "AUTH_LOGIN", STATION_ID, `Admin signed in (${displayName}).`);
    return { ok: true, status: 200, session: session2 };
  }
  if (!authStatus.rangerConfigured) {
    return {
      ok: false,
      status: 403,
      setupRequired: true,
      error: "Ranger passcode not set yet. Complete first-run Ranger setup first."
    };
  }
  const valid = verifyPasscodeAgainstEnvOrHash(
    passcode,
    env.RHIZOGUARD_RANGER_PASSCODE,
    store.auth.rangerPasscodeHash
  );
  if (!valid) {
    return { ok: false, status: 401, error: "Invalid Ranger passcode." };
  }
  const session = issueSessionToken("PERSONNEL", displayName, store.auth.sessionSecret);
  appendAuditLog(store, "PERSONNEL", "AUTH_LOGIN", STATION_ID, `Ranger signed in (${displayName}).`);
  return { ok: true, status: 200, session };
}
function normalizeUsername(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}
function toSafeAccountSummary(record) {
  return {
    id: record.id,
    username: record.username,
    displayName: record.displayName,
    role: record.role,
    stationId: record.contacts?.stationId,
    createdAt: record.createdAt
  };
}
function listRegisteredAccounts(store) {
  return store.auth.users.map(toSafeAccountSummary);
}
function registerUserAccount(store, rawBody, env, actorRole) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Registration payload must be JSON." };
  }
  const b = rawBody;
  const displayName = typeof b.displayName === "string" ? b.displayName.trim() : "";
  const username = normalizeUsername(b.username);
  const password = typeof b.password === "string" ? b.password : "";
  const inviteCode = typeof b.inviteCode === "string" ? b.inviteCode.trim() : "";
  const rawRole = typeof b.role === "string" ? b.role.trim().toUpperCase() : "PERSONNEL";
  if (rawRole !== "ADMIN" && rawRole !== "PERSONNEL" && rawRole !== "VIEWER") {
    return { ok: false, status: 400, error: "Choose Admin, Ranger, or Viewer." };
  }
  const role = rawRole;
  if (role === "VIEWER" && actorRole !== "ADMIN") {
    return { ok: false, status: 403, error: "Ask an Admin to create a Viewer account." };
  }
  const rangerInviteCode = env.RHIZOGUARD_RANGER_INVITE_CODE?.trim();
  if (role === "PERSONNEL" && actorRole !== "ADMIN" && rangerInviteCode && !verifyPasscodeAgainstEnvOrHash(inviteCode, rangerInviteCode, void 0)) {
    return { ok: false, status: 403, error: "Enter the Ranger invite code or ask an Admin to add your account." };
  }
  if (displayName.length < 2 || displayName.length > 60) {
    return { ok: false, status: 400, error: "Full name must be between 2 and 60 characters." };
  }
  if (!/^[a-z0-9._@+-]{3,80}$/.test(username)) {
    return {
      ok: false,
      status: 400,
      error: "Email or username must be 3\u201380 characters (letters, numbers, ., _, -, +, @)."
    };
  }
  if (password.length < 6 || password.length > 128) {
    return { ok: false, status: 400, error: "Password must be between 6 and 128 characters." };
  }
  if (store.auth.users.some((u) => u.username === username)) {
    return {
      ok: false,
      status: 409,
      error: "An account with this email or username already exists. Log in instead."
    };
  }
  const contacts = validateAccountContacts(b);
  if (!contacts.ok) return { ...contacts, status: 400 };
  const hasExistingAdminAccount = store.auth.users.some((u) => u.role === "ADMIN");
  const hasStationAdminLock = hasExistingAdminAccount || Boolean(store.auth.adminPasscodeHash) || Boolean(env.RHIZOGUARD_ADMIN_PASSCODE?.trim());
  if (role === "ADMIN" && actorRole !== "ADMIN" && hasStationAdminLock) {
    const validCode = verifyPasscodeAgainstEnvOrHash(
      inviteCode,
      env.RHIZOGUARD_ADMIN_PASSCODE,
      store.auth.adminPasscodeHash
    );
    if (!validCode) {
      return {
        ok: false,
        status: 403,
        error: "An Admin already exists. Enter the Station Admin Code or ask an Admin to add your account."
      };
    }
  }
  const record = {
    id: `usr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
    username,
    displayName,
    role,
    passwordHash: hashPasscode(password),
    contacts: contacts.contacts,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  store.auth.users = [record, ...store.auth.users];
  appendAuditLog(
    store,
    actorRole ?? role,
    "AUTH_REGISTER",
    contacts.contacts.stationId,
    `Created ${role === "VIEWER" ? "Viewer" : role === "PERSONNEL" ? "Ranger" : "Admin"} account for ${displayName} (${username}).`,
    displayName,
    username
  );
  return { ok: true, status: 201, account: toSafeAccountSummary(record) };
}
function authenticateAccountLogin(store, rawBody) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Login body must be JSON." };
  }
  const b = rawBody;
  const username = normalizeUsername(b.username);
  const password = typeof b.password === "string" ? b.password : "";
  if (!username || !password) {
    return { ok: false, status: 400, error: "Enter your email or username and password." };
  }
  const user = store.auth.users.find((u) => u.username === username);
  if (!user || !verifyPasscodeHash(password, user.passwordHash)) {
    return {
      ok: false,
      status: 401,
      error: "Invalid email/username or password. If you have not registered on this host yet, click Create new account."
    };
  }
  const session = issueSessionToken(
    user.role,
    user.displayName,
    store.auth.sessionSecret,
    12 * 60 * 60 * 1e3,
    user.username
  );
  appendAuditLog(
    store,
    user.role,
    "AUTH_LOGIN",
    STATION_ID,
    `${user.role === "VIEWER" ? "Viewer" : user.role === "PERSONNEL" ? "Ranger" : "Admin"} logged in: ${user.displayName} (${user.username}).`,
    user.displayName,
    user.username
  );
  return { ok: true, status: 200, session: { ...session, stationId: user.contacts?.stationId } };
}
function recordLogoutAudit(store, authHeader) {
  const verified = verifySessionToken(authHeader, store.auth.sessionSecret);
  if (!verified.valid || !verified.role) {
    return { ok: true, logged: false };
  }
  const roleLabel = verified.role === "ADMIN" ? "Admin" : "Ranger";
  const name = verified.displayName || getDefaultDisplayNameForRole(verified.role);
  const entry = appendAuditLog(
    store,
    verified.role,
    "AUTH_LOGOUT",
    STATION_ID,
    `${roleLabel} logged out: ${name}${verified.username ? ` (${verified.username})` : ""}.`,
    name,
    verified.username
  );
  return { ok: true, logged: true, entry };
}
function updateAccountRoleByAdmin(store, accountId, rawBody) {
  const b = rawBody && typeof rawBody === "object" ? rawBody : {};
  const rawRole = typeof b.role === "string" ? b.role.trim().toUpperCase() : "";
  if (rawRole !== "ADMIN" && rawRole !== "PERSONNEL" && rawRole !== "VIEWER") {
    return { ok: false, status: 400, error: "Choose Admin, Ranger, or Viewer." };
  }
  const target = store.auth.users.find((u) => u.id === accountId);
  if (!target) {
    return { ok: false, status: 404, error: "Account not found." };
  }
  if (target.role === "ADMIN" && rawRole !== "ADMIN") {
    const remainingAdmins = store.auth.users.filter((u) => u.role === "ADMIN" && u.id !== target.id).length;
    if (remainingAdmins === 0) {
      return {
        ok: false,
        status: 409,
        error: "At least one Admin account must remain active."
      };
    }
  }
  target.role = rawRole;
  appendAuditLog(
    store,
    "ADMIN",
    "AUTH_UPDATE_ROLE",
    STATION_ID,
    `Updated ${target.displayName} (${target.username}) role to ${rawRole}.`
  );
  return { ok: true, status: 200, account: toSafeAccountSummary(target) };
}
var DEFAULT_OPENAI_MODEL = "gpt-6.1-terra";
async function requestOpenAiJson(env, model, systemPrompt, prompt, imageDataUrl) {
  const baseUrl = validateExternalBaseUrl(env.OPENAI_BASE_URL, "https://api.openai.com/v1");
  const content = imageDataUrl ? [
    { type: "text", text: prompt },
    { type: "image_url", image_url: { url: imageDataUrl } }
  ] : prompt;
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENAI_API_KEY?.trim()}`
    },
    signal: AbortSignal.timeout(3e4),
    body: JSON.stringify({
      model,
      store: false,
      max_completion_tokens: 2400,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content }
      ]
    })
  });
  if (!res.ok) return { status: res.status, text: null };
  const json = await res.json();
  return { status: res.status, text: json.choices?.[0]?.message?.content ?? "" };
}
function getAiCapabilities(env) {
  const localOnly = env.RHIZOGUARD_AI_MODE?.trim().toLowerCase() === "local";
  const geminiKey = (env.GEMINI_API_KEY ?? "").trim();
  const openaiKey = (env.OPENAI_API_KEY ?? "").trim();
  const anthropicKey = (env.ANTHROPIC_API_KEY ?? "").trim();
  const geminiModel = "gemini-4-hydrogen";
  const configuredOpenAiModel = env.OPENAI_MODEL?.trim() || env.GPT_ASTRA_MODEL?.trim();
  const openAiModel = configuredOpenAiModel && configuredOpenAiModel !== "gpt-astra" ? configuredOpenAiModel : DEFAULT_OPENAI_MODEL;
  const claudeOpusModel = (env.CLAUDE_OPUS_MODEL ?? "").trim() || "claude-opus-5-5";
  const providers = [
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      vendor: "Google",
      model: geminiModel,
      configured: !localOnly && geminiKey.length > 0 && !geminiKey.startsWith("MY_"),
      endpointPath: "/api/ai/analyze"
    },
    {
      id: "gpt-astra",
      label: "OpenAI",
      vendor: "OpenAI",
      model: openAiModel,
      configured: !localOnly && openaiKey.length > 0 && !openaiKey.startsWith("MY_"),
      endpointPath: "/api/ai/analyze"
    },
    {
      id: "claude-opus-5.5",
      label: "Claude Opus 5.5",
      vendor: "Anthropic",
      model: claudeOpusModel,
      configured: !localOnly && anthropicKey.length > 0 && !anthropicKey.startsWith("MY_"),
      endpointPath: "/api/ai/analyze"
    }
  ];
  return {
    providers,
    localOnly,
    agentEndpoints: {
      openapi: "/api/openapi.json",
      tools: "/api/ai/tools",
      mcp: "/api/ai/mcp",
      context: "/api/ai/context",
      analyze: "/api/ai/analyze",
      telemetryState: "/api/telemetry/state",
      telemetryIngest: "/api/telemetry/ingest"
    },
    agentAuthRequired: Boolean((env.RHIZOGUARD_AGENT_TOKEN ?? "").trim())
  };
}
function resolveEffectiveProvider(requested, capabilities) {
  if (capabilities.localOnly || requested === "local") return "local";
  if (requested === "gemini-4-hydrogen" || requested === "gpt-astra" || requested === "claude-opus-5.5") {
    return requested;
  }
  const configured = capabilities.providers.find((p) => p.configured);
  return configured ? configured.id : "local";
}
function validateAnalyzeInput(rawBody) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: true, data: { provider: "auto" } };
  }
  const body = rawBody;
  const providerRaw = typeof body.provider === "string" ? body.provider.trim() : "auto";
  const provider = providerRaw === "gemini-4-hydrogen" || providerRaw === "gpt-astra" || providerRaw === "claude-opus-5.5" || providerRaw === "local" || providerRaw === "auto" ? providerRaw : "auto";
  let modelOverride;
  if (typeof body.model === "string" && body.model.trim().length > 0) {
    const cleanModel = body.model.trim();
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(cleanModel)) {
      return { ok: false, error: "Invalid model identifier format." };
    }
    modelOverride = cleanModel;
  }
  const captureId = typeof body.captureId === "string" && body.captureId.trim().length > 0 ? body.captureId.trim().slice(0, 80) : void 0;
  const alertId = typeof body.alertId === "string" && body.alertId.trim().length > 0 ? body.alertId.trim().slice(0, 80) : void 0;
  const question = typeof body.question === "string" && body.question.trim().length > 0 ? body.question.trim().slice(0, 500) : void 0;
  return {
    ok: true,
    data: {
      provider,
      modelOverride,
      captureId,
      alertId,
      question
    }
  };
}
function buildAgentContextPayload(store) {
  const latest = store.readings[store.readings.length - 1];
  const latestCapture = store.captures[0];
  const activeAlerts = store.alerts.filter((a) => !a.acknowledged);
  const deviceOnline = store.deviceStatus.status === "ONLINE";
  const summary = getSanctuaryHealthSummary(
    latest,
    latestCapture,
    store.alerts,
    store.thresholds,
    deviceOnline
  );
  return {
    site_name: "Tawsan Mangrove Forest Ecopark",
    station_id: latest?.station_id ?? STATION_ID,
    species: "Rhizophora apiculata",
    generated_at: (/* @__PURE__ */ new Date()).toISOString(),
    device_status: store.deviceStatus,
    site_health_summary: summary,
    latest_hydrology: latest ? {
      timestamp: latest.timestamp,
      connection_type: latest.connection_type,
      power: latest.power,
      calibrated: latest.calibrated,
      raw: latest.raw,
      status_labels: {
        ph: getPlainMetricStatus("ph", latest.calibrated.ph, store.thresholds),
        salinity_ppt: getPlainMetricStatus(
          "salinity_ppt",
          latest.calibrated.salinity_ppt,
          store.thresholds
        ),
        water_temp_c: getPlainMetricStatus(
          "water_temp_c",
          latest.calibrated.water_temp_c,
          store.thresholds
        ),
        water_level_cm: getPlainMetricStatus(
          "water_level_cm",
          latest.calibrated.water_level_cm,
          store.thresholds
        )
      }
    } : null,
    thresholds: store.thresholds,
    calibration: store.calibration,
    recent_captures: store.captures.slice(0, 5).map((cap) => ({
      id: cap.id,
      timestamp: cap.timestamp,
      status: cap.mangrove_status,
      friendly_status: formatHealthStatusLabel(cap.mangrove_status),
      confidence: cap.confidence,
      certainty: getCertaintyLabel(cap.confidence),
      human_detected: cap.human_detected,
      physical_damage_detected: cap.physical_damage_detected,
      detections: cap.detections,
      verification_status: cap.verification_status,
      recommended_action: getRecommendedAction(cap.mangrove_status),
      sensor_snapshot: cap.sensor_snapshot
    })),
    active_alerts: activeAlerts.slice(0, 8),
    total_alerts: store.alerts.length
  };
}
function buildStructuredDiagnosticPrompt(store, input) {
  const ctx = buildAgentContextPayload(store);
  const targetCapture = input.captureId ? store.captures.find((c) => c.id === input.captureId) : store.captures[0];
  const targetAlert = input.alertId ? store.alerts.find((a) => a.id === input.alertId) : store.alerts.find((a) => !a.acknowledged);
  return [
    "You are an estuarine mangrove conservation and edge-telemetry specialist assisting Bantay Dagat rangers and LGU MENRO staff monitoring Rhizophora apiculata at Tawsan Mangrove Forest Ecopark.",
    "STRICT DOMAIN RULES:",
    '- Describe AI vision outputs strictly as "visual indicator" or "visible indicators" \u2014 NEVER claim a biological or disease "diagnosis".',
    "- Human presence is logged strictly as a low-severity observation for ranger review, never an automatic threat or identity claim.",
    "Analyze the live ESP32 water telemetry and Raspberry Pi 5 AI vision sighting below and reply ONLY with valid JSON matching this exact schema:",
    "{",
    '  "summary": "1-2 plain-English sentences for field caretakers",',
    '  "visual_indicator_summary": "assessment of visible leaf/canopy/root indicators alongside water conditions (no disease diagnosis)",',
    '  "hydrology_correlation": "how pH, brackish salinity (ppt), temperature, and tide depth affect this observation",',
    '  "urgency_level": "normal" | "attention" | "urgent",',
    '  "recommended_actions": ["action 1", "action 2", "action 3"],',
    '  "lgu_dispatch_note": "concise message ready for MENRO / Bantay Dagat radio or SMS"',
    "}",
    "",
    input.question ? `Operator question: ${input.question}` : "",
    `Site context JSON: ${JSON.stringify({
      station_id: ctx.station_id,
      latest_hydrology: ctx.latest_hydrology,
      thresholds: ctx.thresholds,
      focus_capture: targetCapture ? {
        id: targetCapture.id,
        timestamp: targetCapture.timestamp,
        status: targetCapture.mangrove_status,
        model_version: targetCapture.model_version ?? "rhizoguard-vis-v1.0-mock",
        confidence: targetCapture.confidence,
        detections: targetCapture.detections,
        verification_status: targetCapture.verification_status,
        sensor_snapshot: targetCapture.sensor_snapshot
      } : null,
      focus_alert: targetAlert ?? null
    })}`
  ].filter(Boolean).join("\n");
}
function parseStructuredAiJson(rawText) {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    const urgency = parsed.urgency_level === "urgent" || parsed.urgency_level === "attention" || parsed.urgency_level === "normal" ? parsed.urgency_level : "attention";
    const indicatorText = typeof parsed.visual_indicator_summary === "string" ? parsed.visual_indicator_summary : typeof parsed.ecological_diagnosis === "string" ? parsed.ecological_diagnosis : void 0;
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary : void 0,
      visual_indicator_summary: indicatorText,
      hydrology_correlation: typeof parsed.hydrology_correlation === "string" ? parsed.hydrology_correlation : void 0,
      urgency_level: urgency,
      recommended_actions: Array.isArray(parsed.recommended_actions) ? parsed.recommended_actions.filter((x) => typeof x === "string").slice(0, 6) : void 0,
      lgu_dispatch_note: typeof parsed.lgu_dispatch_note === "string" ? parsed.lgu_dispatch_note : void 0
    };
  } catch {
    return null;
  }
}
function buildDeterministicSynthesis(store, input, provider, model, integrationStatus, statusNote) {
  const latest = store.readings[store.readings.length - 1];
  const targetCapture = input.captureId ? store.captures.find((c) => c.id === input.captureId) : store.captures[0];
  const targetAlert = input.alertId ? store.alerts.find((a) => a.id === input.alertId) : store.alerts.find((a) => !a.acknowledged);
  const phVal = (targetCapture?.sensor_snapshot?.ph ?? latest?.calibrated.ph ?? 7.4).toFixed(2);
  const salVal = (targetCapture?.sensor_snapshot?.salinity_ppt ?? latest?.calibrated.salinity_ppt ?? 23).toFixed(1);
  const tempVal = (targetCapture?.sensor_snapshot?.water_temp_c ?? latest?.calibrated.water_temp_c ?? 28).toFixed(1);
  const tideVal = (targetCapture?.sensor_snapshot?.water_level_cm ?? latest?.calibrated.water_level_cm ?? 70).toFixed(1);
  const isCritical = Boolean(
    targetCapture?.physical_damage_detected || targetAlert?.severity === "critical"
  );
  const isAttention = !isCritical && Boolean(
    targetCapture && targetCapture.mangrove_status !== "HEALTHY" || targetAlert
  );
  const urgencyLevel = isCritical ? "urgent" : isAttention ? "attention" : "normal";
  const statusText = targetCapture ? formatHealthStatusLabel(targetCapture.mangrove_status) : "Healthy Mangroves";
  const summary = isCritical ? `Urgent sanctuary check advised: ${statusText} flagged (${targetCapture ? getCertaintyLabel(targetCapture.confidence) : "active alert"}) while estuary water reads pH ${phVal} and ${salVal} ppt salinity.` : isAttention ? `${statusText} visual indicator observed at ${STATION_ID}; brackish water conditions remain balanced (pH ${phVal}, ${salVal} ppt), pointing to localized foliage stress or human observation requiring ranger review.` : `Rhizophora apiculata sanctuary is healthy: canopy visual indicators are normal and water quality sits cleanly in the brackish safe zone (pH ${phVal}, ${salVal} ppt).`;
  const visualIndicatorSummary = targetCapture ? `Raspberry Pi 5 edge vision (${targetCapture.model_version ?? "rhizoguard-vis-v1.0-mock"}) recorded visual indicator "${statusText}" across ${targetCapture.detections.length} highlighted region(s) (${Math.round(targetCapture.confidence * 100)}% confidence, current LGU status: ${targetCapture.verification_status}).` : "No camera sighting selected; assessment reflects latest ESP32 coastal sensor array.";
  const hydrologyCorrelation = `At capture time, water pH measured ${phVal} (healthy ${store.thresholds.ph.min}\u2013${store.thresholds.ph.max}), brackish salinity ${salVal} ppt (optimal ${store.thresholds.salinity_ppt.min}\u2013${store.thresholds.salinity_ppt.max} ppt for Rhizophora apiculata), temperature ${tempVal} \xB0C, and tide depth ${tideVal} cm.`;
  const recommendedActions = targetCapture ? [
    getRecommendedAction(targetCapture.mangrove_status),
    `Verify pH (${phVal}) and salinity (${salVal} ppt) probes remain submerged and clear of biofouling during patrol.`,
    "Record ranger ground-truth verification in Camera & Sightings to update LGU evaluation metrics."
  ] : [
    "Continue routine scheduled camera and water telemetry checks.",
    "Inspect solar panel and JSN-SR04T ultrasonic mount during low tide."
  ];
  const lguDispatchNote = `[RhizoGuard ${STATION_ID}] ${urgencyLevel.toUpperCase()}: ${statusText} | pH ${phVal} | Sal ${salVal} ppt | Temp ${tempVal}\xB0C | Tide ${tideVal}cm`;
  return {
    ok: true,
    mode: "preview_synthesis",
    provider,
    model,
    latency_ms: 14,
    integration_status: integrationStatus,
    status_note: statusNote,
    summary,
    visual_indicator_summary: visualIndicatorSummary,
    hydrology_correlation: hydrologyCorrelation,
    urgency_level: urgencyLevel,
    recommended_actions: recommendedActions,
    lgu_dispatch_note: lguDispatchNote,
    generated_at: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function dispatchProviderInference(store, input, env) {
  const capabilities = getAiCapabilities(env);
  const provider = resolveEffectiveProvider(input.provider, capabilities);
  if (provider === "local") {
    return buildDeterministicSynthesis(store, input, "local", "rhizoguard-telemetry", "local");
  }
  const providerMeta = capabilities.providers.find((p) => p.id === provider);
  const model = input.modelOverride || providerMeta.model;
  if (!providerMeta.configured) {
    const envKeyName = provider === "gemini-4-hydrogen" ? "GEMINI_API_KEY" : provider === "gpt-astra" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    return buildDeterministicSynthesis(
      store,
      input,
      provider,
      model,
      "server_key_required",
      `Built-in sanctuary synthesis active (no AI subscription needed yet). Add ${envKeyName} in Secrets whenever you are ready for live ${providerMeta.label} (${model}) inference.`
    );
  }
  const prompt = buildStructuredDiagnosticPrompt(store, input);
  const startedAt = Date.now();
  try {
    if (provider === "gemini-4-hydrogen") {
      const ai = new GoogleGenAI({
        apiKey: env.GEMINI_API_KEY,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } }
      });
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: "application/json"
        }
      });
      const latencyMs2 = Math.max(1, Date.now() - startedAt);
      const rawText2 = response.text ?? "";
      const parsed2 = parseStructuredAiJson(rawText2);
      const fallback2 = buildDeterministicSynthesis(store, input, provider, model, "connected");
      return {
        ...fallback2,
        mode: "live_ai",
        latency_ms: latencyMs2,
        integration_status: "connected",
        summary: parsed2?.summary || rawText2.slice(0, 280) || fallback2.summary,
        visual_indicator_summary: parsed2?.visual_indicator_summary || fallback2.visual_indicator_summary,
        hydrology_correlation: parsed2?.hydrology_correlation || fallback2.hydrology_correlation,
        urgency_level: parsed2?.urgency_level || fallback2.urgency_level,
        recommended_actions: parsed2?.recommended_actions && parsed2.recommended_actions.length > 0 ? parsed2.recommended_actions : fallback2.recommended_actions,
        lgu_dispatch_note: parsed2?.lgu_dispatch_note || fallback2.lgu_dispatch_note
      };
    }
    if (provider === "gpt-astra") {
      const { status, text } = await requestOpenAiJson(
        env,
        model,
        "You are an estuarine mangrove conservation specialist. Return only valid JSON.",
        prompt
      );
      const latencyMs2 = Math.max(1, Date.now() - startedAt);
      if (text === null) {
        return buildDeterministicSynthesis(
          store,
          input,
          provider,
          model,
          "upstream_error",
          `OpenAI returned HTTP ${status}. Showing the built-in telemetry summary.`
        );
      }
      const parsed2 = parseStructuredAiJson(text);
      if (!parsed2?.summary) {
        return buildDeterministicSynthesis(
          store,
          input,
          provider,
          model,
          "upstream_error",
          "OpenAI returned no readable summary. Showing the built-in telemetry summary."
        );
      }
      const fallback2 = buildDeterministicSynthesis(store, input, provider, model, "connected");
      return {
        ...fallback2,
        mode: "live_ai",
        latency_ms: latencyMs2,
        integration_status: "connected",
        summary: parsed2.summary,
        visual_indicator_summary: parsed2?.visual_indicator_summary || fallback2.visual_indicator_summary,
        hydrology_correlation: parsed2?.hydrology_correlation || fallback2.hydrology_correlation,
        urgency_level: parsed2?.urgency_level || fallback2.urgency_level,
        recommended_actions: parsed2?.recommended_actions && parsed2.recommended_actions.length > 0 ? parsed2.recommended_actions : fallback2.recommended_actions,
        lgu_dispatch_note: parsed2?.lgu_dispatch_note || fallback2.lgu_dispatch_note
      };
    }
    const baseUrl = validateExternalBaseUrl(
      env.ANTHROPIC_BASE_URL,
      "https://api.anthropic.com/v1"
    );
    const res = await fetch(`${baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY ?? "",
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model,
        max_tokens: 900,
        temperature: 0.2,
        system: "You are an estuarine mangrove conservation specialist. Return only valid JSON. Never claim disease diagnosis; use visual indicator terminology.",
        messages: [{ role: "user", content: prompt }]
      })
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res.ok) {
      return buildDeterministicSynthesis(
        store,
        input,
        provider,
        model,
        "upstream_error",
        `Anthropic endpoint returned HTTP ${res.status}; showing deterministic telemetry synthesis.`
      );
    }
    const json = await res.json();
    const rawText = json.content?.find((c) => c.type === "text" && typeof c.text === "string")?.text ?? "";
    const parsed = parseStructuredAiJson(rawText);
    const fallback = buildDeterministicSynthesis(store, input, provider, model, "connected");
    return {
      ...fallback,
      mode: "live_ai",
      latency_ms: latencyMs,
      integration_status: "connected",
      summary: parsed?.summary || rawText.slice(0, 280) || fallback.summary,
      visual_indicator_summary: parsed?.visual_indicator_summary || fallback.visual_indicator_summary,
      hydrology_correlation: parsed?.hydrology_correlation || fallback.hydrology_correlation,
      urgency_level: parsed?.urgency_level || fallback.urgency_level,
      recommended_actions: parsed?.recommended_actions && parsed.recommended_actions.length > 0 ? parsed.recommended_actions : fallback.recommended_actions,
      lgu_dispatch_note: parsed?.lgu_dispatch_note || fallback.lgu_dispatch_note
    };
  } catch (err) {
    return buildDeterministicSynthesis(
      store,
      input,
      provider,
      model,
      "upstream_error",
      err instanceof Error ? err.message : "Unable to reach AI provider endpoint."
    );
  }
}
var RHIZOGUARD_AGENT_TOOLS = [
  {
    name: "get_sanctuary_status",
    description: "Retrieve current Rhizophora apiculata mangrove sanctuary health, calibrated ESP32 water quality (pH, salinity ppt, EC, water temp, tide depth), thresholds, and active alert count.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "list_vision_sightings",
    description: "List recent Raspberry Pi 5 camera detections including canopy health, leaf discoloration, human presence, and physical damage.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Maximum sightings to return (1-20)." }
      }
    }
  },
  {
    name: "list_incident_alerts",
    description: "List incident alerts triggered by water threshold violations or AI vision detections.",
    inputSchema: {
      type: "object",
      properties: {
        only_unacknowledged: {
          type: "boolean",
          description: "When true, return only alerts waiting for ranger check."
        }
      }
    }
  },
  {
    name: "verify_vision_sighting",
    description: "Record LGU ground-truth verification status for a camera sighting (Confirmed Threat, False Positive, Resolved, or Unverified).",
    inputSchema: {
      type: "object",
      properties: {
        capture_id: { type: "string", description: "Vision capture ID (e.g., cap-106)." },
        verification_status: {
          type: "string",
          enum: ["Unverified", "Confirmed Threat", "False Positive", "Resolved"]
        },
        notes: { type: "string", description: "Optional LGU field notes." }
      },
      required: ["capture_id", "verification_status"]
    }
  },
  {
    name: "acknowledge_incident_alert",
    description: "Mark an active incident alert as checked/acknowledged by an operator or agent.",
    inputSchema: {
      type: "object",
      properties: {
        alert_id: { type: "string", description: "Alert ID to acknowledge." }
      },
      required: ["alert_id"]
    }
  },
  {
    name: "ingest_telemetry_packet",
    description: "Ingest a new ESP32 sensor reading (and optional Raspberry Pi 5 vision event) into RhizoGuard.",
    inputSchema: {
      type: "object",
      properties: {
        station_id: { type: "string" },
        ph: { type: "number" },
        ec_ms_cm: { type: "number" },
        salinity_ppt: { type: "number" },
        water_temp_c: { type: "number" },
        water_level_cm: { type: "number" }
      },
      required: ["ph", "salinity_ppt", "water_temp_c", "water_level_cm"]
    }
  }
];
function buildOpenAiToolsSchema() {
  return RHIZOGUARD_AGENT_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    }
  }));
}
function buildAnthropicToolsSchema() {
  return RHIZOGUARD_AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema
  }));
}
function buildOpenApiSpec(serverOrigin) {
  return {
    openapi: "3.1.0",
    info: {
      title: "RhizoGuard Mangrove Telemetry & AI Bridge API",
      version: "1.0.0",
      description: "OpenAPI specification enabling GPT Astra Actions, Claude Opus 5.5 Tools/MCP, and hardware nodes to inspect mangrove health, hydrology telemetry, and LGU alerts."
    },
    servers: [{ url: serverOrigin }],
    paths: {
      "/api/ai/context": {
        get: {
          operationId: "getSanctuaryContext",
          summary: "Get unified mangrove sanctuary telemetry & vision snapshot",
          responses: { "200": { description: "Structured site telemetry context" } }
        }
      },
      "/api/ai/analyze": {
        post: {
          operationId: "analyzeMangroveSite",
          summary: "Run GPT Astra or Claude Opus 5.5 hydrology correlation & visual indicator review",
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    provider: {
                      type: "string",
                      enum: ["local", "auto", "gemini-4-hydrogen", "gpt-astra", "claude-opus-5.5"]
                    },
                    captureId: { type: "string" },
                    alertId: { type: "string" },
                    question: { type: "string" }
                  }
                }
              }
            }
          },
          responses: { "200": { description: "Structured ecological analysis JSON" } }
        }
      },
      "/api/telemetry/ingest": {
        post: {
          operationId: "ingestTelemetryPacket",
          summary: "Ingest ESP32 hydrology & RPi5 AI vision JSON payload",
          responses: { "200": { description: "Calibrated reading and generated alerts" } }
        }
      },
      "/api/telemetry/captures/{captureId}/verify": {
        post: {
          operationId: "verifyVisionCapture",
          summary: "Update LGU verification status for a camera sighting",
          parameters: [
            { name: "captureId", in: "path", required: true, schema: { type: "string" } }
          ],
          responses: { "200": { description: "Updated vision capture record" } }
        }
      },
      "/api/telemetry/alerts/{alertId}/acknowledge": {
        post: {
          operationId: "acknowledgeIncidentAlert",
          summary: "Acknowledge an active incident alert",
          parameters: [
            { name: "alertId", in: "path", required: true, schema: { type: "string" } }
          ],
          responses: { "200": { description: "Updated alert record" } }
        }
      }
    }
  };
}
function ingestServerPacket(store, rawPayload) {
  const validation = validateIngestionPayload(rawPayload);
  if (!validation.valid || !validation.payload) {
    return { ok: false, error: validation.error ?? "Invalid ingestion payload." };
  }
  const payload = validation.payload;
  const calibrated = applyCalibration(payload.esp32_sensors, store.calibration);
  const readingId = `srv-rd-${Date.now()}-${Math.floor(Math.random() * 1e3)}`;
  const reading = {
    id: readingId,
    station_id: payload.station_id,
    timestamp: payload.timestamp,
    connection_type: payload.connection_type,
    power: payload.power,
    raw: payload.esp32_sensors,
    calibrated,
    calibration_applied: { ...store.calibration }
  };
  store.seenReadingIds.add(readingId);
  store.readings = [...store.readings.slice(-95), reading];
  if (getStationId(payload.station_id)) processHeartbeat(store, { device_id: payload.station_id, firmware_mode: "GATEWAY_READY" });
  const newAlerts = [];
  const violations = evaluateSensorThresholds(calibrated, store.thresholds);
  for (const v of violations) {
    if (shouldDebounceAlert(
      [...newAlerts, ...store.alerts],
      { station_id: payload.station_id, metric_key: v.metric_key, source: "ESP32_HYDROLOGY", title: v.title },
      payload.timestamp,
      10
    )) {
      continue;
    }
    newAlerts.push({
      id: `srv-alt-${Date.now()}-${v.metric_key}`,
      station_id: payload.station_id,
      timestamp: payload.timestamp,
      source: "ESP32_HYDROLOGY",
      severity: v.severity,
      title: v.title,
      description: v.description,
      metric_key: v.metric_key,
      metric_value: v.metric_value,
      threshold_summary: v.threshold_summary,
      acknowledged: false,
      verification_status: "Unverified",
      notifications: []
    });
  }
  let capture;
  if (payload.rpi5_vision) {
    const v = payload.rpi5_vision;
    const fallbackImg = v.mangrove_status === "HUMAN_PRESENCE" ? VISION_IMAGE_PATHS.HUMAN_PRESENCE : v.mangrove_status === "PHYSICAL_DAMAGE" ? VISION_IMAGE_PATHS.PHYSICAL_DAMAGE : v.mangrove_status === "LEAF_DISCOLORATION" ? VISION_IMAGE_PATHS.LEAF_DISCOLORATION : v.mangrove_status === "LEAF_LOSS" || v.mangrove_status === "CANOPY_CHANGE" ? VISION_IMAGE_PATHS.LEAF_LOSS : VISION_IMAGE_PATHS.HEALTHY;
    capture = {
      id: `srv-cap-${Date.now()}`,
      station_id: payload.station_id,
      timestamp: payload.timestamp,
      event_type: v.event_type,
      mangrove_status: v.mangrove_status,
      confidence: v.confidence,
      model_version: "rhizoguard-vis-v1.0-mock",
      human_detected: v.human_detected,
      physical_damage_detected: v.physical_damage_detected,
      detections: v.detections,
      image_url: v.image_url && v.image_url.trim() ? v.image_url : fallbackImg,
      verification_status: "Unverified",
      sensor_snapshot: calibrated
    };
    store.captures = [capture, ...store.captures.slice(0, 59)];
    const threatEval = evaluateVisionThreat(v);
    if (threatEval.shouldAlert && !shouldDebounceAlert(
      [...newAlerts, ...store.alerts],
      { station_id: payload.station_id, source: "RPI5_VISION", title: threatEval.title },
      payload.timestamp,
      10
    )) {
      newAlerts.push({
        id: `srv-alt-${Date.now()}-vision`,
        station_id: payload.station_id,
        timestamp: payload.timestamp,
        source: "RPI5_VISION",
        severity: threatEval.severity,
        title: threatEval.title,
        description: threatEval.description,
        capture_id: capture.id,
        acknowledged: false,
        verification_status: "Unverified",
        notifications: []
      });
    }
  }
  if (newAlerts.length > 0) {
    store.alerts = [...newAlerts, ...store.alerts].slice(0, 100);
  }
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return { ok: true, reading, capture, newAlerts };
}
function ingestBatchReadings(store, rawBody) {
  if (!rawBody || typeof rawBody !== "object") {
    return {
      ok: false,
      error: "Body must be a JSON object.",
      ingestedCount: 0,
      deduplicatedCount: 0,
      flaggedFaults: 0,
      readings: [],
      newAlerts: []
    };
  }
  const obj = rawBody;
  const stationId = typeof obj.station_id === "string" && obj.station_id.trim() ? obj.station_id.trim() : STATION_ID;
  const items = Array.isArray(obj.readings) ? obj.readings : [obj];
  if (items.length === 0) {
    return {
      ok: false,
      error: "No readings provided in batch.",
      ingestedCount: 0,
      deduplicatedCount: 0,
      flaggedFaults: 0,
      readings: [],
      newAlerts: []
    };
  }
  const ingested = [];
  const newAlerts = [];
  let deduplicatedCount = 0;
  let flaggedFaults = 0;
  for (const item of items.slice(0, 100)) {
    if (!item || typeof item !== "object") continue;
    const row = item;
    const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : `gw-rd-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
    if (store.seenReadingIds.has(id) || store.hasArchivedReading?.(id)) {
      deduplicatedCount += 1;
      continue;
    }
    const timestamp = typeof row.timestamp === "string" && !Number.isNaN(Date.parse(row.timestamp)) ? row.timestamp : (/* @__PURE__ */ new Date()).toISOString();
    const sensors = row.esp32_sensors && typeof row.esp32_sensors === "object" ? row.esp32_sensors : row;
    const raw = {
      ph: Number(sensors.ph),
      ec_ms_cm: Number(sensors.ec_ms_cm ?? 38.4),
      salinity_ppt: Number(sensors.salinity_ppt),
      water_temp_c: Number(sensors.water_temp_c),
      water_level_cm: Number(sensors.water_level_cm)
    };
    if (!Number.isFinite(raw.ph) || !Number.isFinite(raw.salinity_ppt) || !Number.isFinite(raw.water_temp_c) || !Number.isFinite(raw.water_level_cm)) {
      flaggedFaults += 1;
      continue;
    }
    const isSensorFault = raw.ph < 0 || raw.ph > 14 || raw.salinity_ppt < 0 || raw.salinity_ppt > 70 || raw.water_temp_c < -5 || raw.water_temp_c > 60 || raw.water_level_cm < 0 || raw.water_level_cm > 500;
    if (isSensorFault) {
      flaggedFaults += 1;
      store.seenReadingIds.add(id);
      if (!shouldDebounceAlert(
        [...newAlerts, ...store.alerts],
        { station_id: stationId, source: "ESP32_HYDROLOGY", title: "Sensor Probe Fault Detected" },
        timestamp,
        10
      )) {
        newAlerts.push({
          id: `gw-fault-${stationId}-${id}`,
          station_id: stationId,
          timestamp,
          source: "ESP32_HYDROLOGY",
          severity: "warning",
          title: "Sensor Probe Fault Detected",
          description: `Gateway buffered reading ${id} contained out-of-physics value (pH ${raw.ph}, sal ${raw.salinity_ppt}, temp ${raw.water_temp_c}) and was quarantined.`,
          acknowledged: false,
          verification_status: "Unverified",
          notifications: []
        });
      }
      continue;
    }
    const calibrated = applyCalibration(raw, store.calibration);
    const power = row.power;
    const hasPower = Number.isFinite(power?.battery_voltage) && Number.isFinite(power?.battery_percent);
    const reading = {
      id,
      station_id: stationId,
      timestamp,
      connection_type: row.connection_type === "WIFI" ? "WIFI" : "4G_LTE_SIM7600",
      power: {
        measured: hasPower,
        battery_voltage: hasPower ? Number(power?.battery_voltage) : 0,
        battery_percent: hasPower ? Number(power?.battery_percent) : 0,
        solar_charging: hasPower && power?.solar_charging === true
      },
      raw,
      calibrated,
      calibration_applied: { ...store.calibration }
    };
    store.seenReadingIds.add(id);
    store.readings = [...store.readings.slice(-95), reading];
    ingested.push(reading);
    for (const v of evaluateSensorThresholds(calibrated, store.thresholds)) {
      if (shouldDebounceAlert(
        [...newAlerts, ...store.alerts],
        { station_id: stationId, metric_key: v.metric_key, source: "ESP32_HYDROLOGY", title: v.title },
        timestamp,
        10
      )) {
        continue;
      }
      newAlerts.push({
        id: `gw-alt-${stationId}-${id}-${v.metric_key}`,
        station_id: stationId,
        timestamp,
        source: "ESP32_HYDROLOGY",
        severity: v.severity,
        title: v.title,
        description: v.description,
        metric_key: v.metric_key,
        metric_value: v.metric_value,
        threshold_summary: v.threshold_summary,
        acknowledged: false,
        verification_status: "Unverified",
        notifications: []
      });
    }
  }
  if (newAlerts.length > 0) {
    store.alerts = [...newAlerts, ...store.alerts.slice(0, 99)];
  }
  processHeartbeat(store, { device_id: stationId, firmware_mode: "GATEWAY_READY" });
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return {
    ok: true,
    ingestedCount: ingested.length,
    deduplicatedCount,
    flaggedFaults,
    readings: ingested,
    newAlerts
  };
}
function registerCaptureStub(store, rawBody) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, error: "Invalid capture payload." };
  }
  const b = rawBody;
  const status = typeof b.mangrove_status === "string" ? b.mangrove_status : "UNASSESSED";
  const stationId = typeof b.station_id === "string" && b.station_id.trim() ? b.station_id.trim() : STATION_ID;
  const timestamp = typeof b.timestamp === "string" && Number.isFinite(Date.parse(b.timestamp)) ? b.timestamp : (/* @__PURE__ */ new Date()).toISOString();
  const latestReading = latestWaterReading(store.readings, stationId, Date.parse(timestamp));
  const capture = {
    id: typeof b.id === "string" && b.id.trim() ? b.id.trim() : `gw-cap-${Date.now()}`,
    station_id: stationId,
    timestamp,
    event_type: typeof b.event_type === "string" ? b.event_type : "SCHEDULED_HEALTH_CHECK",
    mangrove_status: status,
    confidence: Number(b.confidence ?? 0),
    model_version: typeof b.model_version === "string" ? b.model_version : "unassessed",
    human_detected: Boolean(b.human_detected),
    physical_damage_detected: Boolean(b.physical_damage_detected),
    detections: Array.isArray(b.detections) ? b.detections : [],
    image_url: typeof b.image_url === "string" && b.image_url.trim() ? b.image_url : VISION_IMAGE_PATHS.HEALTHY,
    verification_status: "Unverified",
    sensor_snapshot: latestReading && Date.parse(timestamp) - Date.parse(latestReading.timestamp) <= 36e5 ? latestReading.calibrated : void 0
  };
  if (store.deletedCaptureIds.has(capture.id)) {
    return { ok: false, error: "This capture was already removed." };
  }
  const existing = store.captures.find((item) => item.id === capture.id);
  if (existing) return { ok: true, capture: existing };
  store.captures = [capture, ...store.captures.slice(0, 59)];
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return { ok: true, capture };
}
function recordAiAssessment(store, rawBody) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, error: "Invalid assessment payload." };
  }
  const b = rawBody;
  const captureId = typeof b.capture_id === "string" ? b.capture_id : "";
  const target = store.captures.find((c) => c.id === captureId);
  if (!target) {
    return { ok: false, error: `Capture ${captureId} not found.` };
  }
  if (typeof b.model_version === "string") target.model_version = b.model_version;
  if (typeof b.discoloration_score === "number") target.discoloration_score = b.discoloration_score;
  if (typeof b.leaf_count === "number") target.leaf_count = b.leaf_count;
  if (typeof b.canopy_coverage_pct === "number") target.canopy_coverage_pct = b.canopy_coverage_pct;
  if (typeof b.confidence === "number") target.confidence = b.confidence;
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return { ok: true, capture: target };
}
function recordDetections(store, rawBody) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, error: "Invalid detection payload." };
  }
  const b = rawBody;
  const captureId = typeof b.capture_id === "string" ? b.capture_id : "";
  const target = store.captures.find((c) => c.id === captureId);
  if (!target) {
    return { ok: false, error: `Capture ${captureId} not found.` };
  }
  if (Array.isArray(b.detections)) {
    target.detections = b.detections;
  }
  if (typeof b.mangrove_status === "string") {
    target.mangrove_status = b.mangrove_status;
  }
  if (typeof b.human_detected === "boolean") target.human_detected = b.human_detected;
  if (typeof b.physical_damage_detected === "boolean") {
    target.physical_damage_detected = b.physical_damage_detected;
  }
  if (typeof b.confidence === "number") target.confidence = b.confidence;
  const findings = [evaluateVisionThreat({
    ...target,
    human_detected: false,
    mangrove_status: target.mangrove_status === "HUMAN_PRESENCE" ? "UNASSESSED" : target.mangrove_status
  })];
  if (target.human_detected || target.mangrove_status === "HUMAN_PRESENCE") {
    const personConfidence = target.detections.filter(isPersonBox).reduce((max, box) => Math.max(max, box.confidence), 0);
    findings.push(evaluateVisionThreat({ ...target, human_detected: true, confidence: personConfidence || target.confidence }));
  }
  const alerts = [];
  for (const finding of findings) {
    if (!finding.shouldAlert || store.alerts.some((alert) => alert.capture_id === target.id && alert.title === finding.title) || shouldDebounceAlert(store.alerts, { station_id: target.station_id, source: "RPI5_VISION", title: finding.title }, target.timestamp, 10)) continue;
    alerts.push({
      id: `gw-vis-alt-${target.id}-${findings.indexOf(finding)}`,
      station_id: target.station_id,
      timestamp: target.timestamp,
      source: "RPI5_VISION",
      severity: finding.severity,
      title: finding.title,
      description: finding.description,
      capture_id: target.id,
      acknowledged: false,
      verification_status: "Unverified",
      notifications: []
    });
  }
  store.alerts = [...alerts, ...store.alerts].slice(0, 100);
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return { ok: true, capture: target, alert: alerts[0], alerts };
}
function processHeartbeat(store, rawBody) {
  const b = rawBody && typeof rawBody === "object" ? rawBody : {};
  const stationId = getStationId(b.device_id ?? b.station_id ?? store.deviceStatus.device_id);
  if (!stationId) return { ok: false, deviceStatus: store.deviceStatus };
  const previous = store.stationDevices[stationId] ?? createSeedDeviceStatus((/* @__PURE__ */ new Date()).toISOString());
  const now = (/* @__PURE__ */ new Date()).toISOString();
  store.deviceStatus = store.stationDevices[stationId] = {
    ...previous,
    device_id: stationId,
    status: "ONLINE",
    last_heartbeat_at: now,
    firmware_mode: b.firmware_mode === "GATEWAY_READY" ? "GATEWAY_READY" : previous.firmware_mode
  };
  store.alerts = store.alerts.map(
    (a) => a.source === "DEVICE_HEARTBEAT" && a.station_id === stationId && !a.acknowledged ? { ...a, acknowledged: true, verification_status: "Resolved" } : a
  );
  store.lastSyncedAt = now;
  return { ok: true, deviceStatus: store.deviceStatus };
}
function markDeviceOffline(store, actorRole, reason = "Missed scheduled Raspberry Pi 5 gateway heartbeat", stationId = store.deviceStatus.device_id) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const previous = store.stationDevices[stationId] ?? { ...store.deviceStatus, device_id: stationId };
  const deviceStatus = { ...previous, status: "OFFLINE" };
  if (store.stationDevices[stationId]) store.stationDevices[stationId] = deviceStatus;
  if (stationId === store.deviceStatus.device_id) store.deviceStatus = deviceStatus;
  let alert;
  if (!shouldDebounceAlert(
    store.alerts,
    { station_id: stationId, source: "DEVICE_HEARTBEAT", title: "Station Offline \u2014 Missed Gateway Heartbeat" },
    now,
    10
  )) {
    alert = {
      id: `alt-offline-${stationId}-${Date.now()}`,
      station_id: stationId,
      timestamp: now,
      source: "DEVICE_HEARTBEAT",
      severity: "critical",
      title: "Station Offline \u2014 Missed Gateway Heartbeat",
      description: `${reason}. Raspberry Pi 5 offline SQLite buffer will replay queued ESP32 readings when connectivity returns.`,
      acknowledged: false,
      verification_status: "Unverified",
      notifications: []
    };
    store.alerts = [alert, ...store.alerts.slice(0, 99)];
  }
  appendAuditLog(store, actorRole, "DEVICE_OFFLINE_DETECTED", stationId, reason);
  store.lastSyncedAt = now;
  return { ok: true, deviceStatus, alert };
}
function updateThresholdsWithAudit(store, actorRole, rawThresholds) {
  if (!rawThresholds || typeof rawThresholds !== "object") {
    return { ok: false, error: "Invalid thresholds payload." };
  }
  const t = rawThresholds;
  const keys = ["ph", "salinity_ppt", "water_temp_c", "water_level_cm"];
  for (const key of keys) {
    const item = t[key];
    if (!item || !Number.isFinite(item.min) || !Number.isFinite(item.max) || item.min >= item.max || typeof item.source !== "string" || item.source.trim().length < 3) {
      return {
        ok: false,
        error: `Threshold ${key} requires min < max and a non-empty literature/expert source reference.`
      };
    }
  }
  store.thresholds = {
    ph: { ...t.ph, updated_by: actorRole },
    salinity_ppt: { ...t.salinity_ppt, updated_by: actorRole },
    water_temp_c: { ...t.water_temp_c, updated_by: actorRole },
    water_level_cm: { ...t.water_level_cm, updated_by: actorRole }
  };
  appendAuditLog(
    store,
    actorRole,
    "UPDATE_THRESHOLDS",
    STATION_ID,
    `Updated mangrove telemetry thresholds with literature references.`
  );
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return { ok: true, thresholds: store.thresholds };
}
function handleMcpJsonRpc(rawBody, store) {
  if (!rawBody || typeof rawBody !== "object") {
    return {
      status: 400,
      body: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request body." }
      }
    };
  }
  const req = rawBody;
  const id = req.id ?? null;
  const method = typeof req.method === "string" ? req.method : "";
  const params = req.params && typeof req.params === "object" ? req.params : {};
  if (req.jsonrpc !== "2.0" || !method) {
    return {
      status: 400,
      body: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: 'Expected jsonrpc "2.0" and method.' }
      }
    };
  }
  if (method === "initialize") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: {
            name: "rhizoguard-mcp",
            version: "1.0.0"
          }
        }
      }
    };
  }
  if (method === "notifications/initialized") {
    return { status: 200, body: { jsonrpc: "2.0", id, result: {} } };
  }
  if (method === "tools/list") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: RHIZOGUARD_AGENT_TOOLS
        }
      }
    };
  }
  if (method === "resources/list") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: "rhizoguard://telemetry/latest",
              name: "Latest Mangrove Telemetry & Water Quality",
              mimeType: "application/json"
            },
            {
              uri: "rhizoguard://vision/captures",
              name: "Recent AI Vision Sightings",
              mimeType: "application/json"
            },
            {
              uri: "rhizoguard://alerts/active",
              name: "Active Sanctuary Alerts",
              mimeType: "application/json"
            }
          ]
        }
      }
    };
  }
  if (method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    const ctx = buildAgentContextPayload(store);
    let payload;
    if (uri === "rhizoguard://telemetry/latest") {
      payload = ctx.latest_hydrology;
    } else if (uri === "rhizoguard://vision/captures") {
      payload = ctx.recent_captures;
    } else if (uri === "rhizoguard://alerts/active") {
      payload = ctx.active_alerts;
    } else {
      return {
        status: 404,
        body: {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` }
        }
      };
    }
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(payload, null, 2)
            }
          ]
        }
      }
    };
  }
  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    if (toolName === "get_sanctuary_status") {
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(buildAgentContextPayload(store), null, 2)
              }
            ]
          }
        }
      };
    }
    if (toolName === "list_vision_sightings") {
      const limit = Math.min(20, Math.max(1, Number(args.limit ?? 5) || 5));
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(store.captures.slice(0, limit), null, 2)
              }
            ]
          }
        }
      };
    }
    if (toolName === "list_incident_alerts") {
      const onlyUnack = Boolean(args.only_unacknowledged);
      const list = onlyUnack ? store.alerts.filter((a) => !a.acknowledged) : store.alerts;
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(list.slice(0, 20), null, 2) }]
          }
        }
      };
    }
    if (toolName === "verify_vision_sighting") {
      const captureId = typeof args.capture_id === "string" ? args.capture_id : "";
      const status = args.verification_status;
      const validStatuses = [
        "Unverified",
        "Confirmed Threat",
        "False Positive",
        "Resolved"
      ];
      if (!captureId || !validStatuses.includes(status)) {
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: "Invalid capture_id or verification_status." }]
            }
          }
        };
      }
      const target = store.captures.find((c) => c.id === captureId);
      if (!target) {
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: `Capture ${captureId} not found.` }]
            }
          }
        };
      }
      target.verification_status = status;
      if (typeof args.notes === "string") {
        target.verification_notes = args.notes.slice(0, 400);
      }
      store.alerts = store.alerts.map(
        (a) => a.capture_id === captureId ? {
          ...a,
          verification_status: status,
          acknowledged: status !== "Unverified" ? true : a.acknowledged
        } : a
      );
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(target, null, 2) }]
          }
        }
      };
    }
    if (toolName === "acknowledge_incident_alert") {
      const alertId = typeof args.alert_id === "string" ? args.alert_id : "";
      const target = store.alerts.find((a) => a.id === alertId);
      if (!target) {
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: `Alert ${alertId} not found.` }]
            }
          }
        };
      }
      target.acknowledged = true;
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(target, null, 2) }]
          }
        }
      };
    }
    if (toolName === "ingest_telemetry_packet") {
      const ph = Number(args.ph);
      const salinityPpt = Number(args.salinity_ppt);
      const waterTempC = Number(args.water_temp_c);
      const waterLevelCm = Number(args.water_level_cm);
      const ecMsCm = typeof args.ec_ms_cm === "number" ? args.ec_ms_cm : Number((salinityPpt / 0.645 * (1 + 0.02 * (waterTempC - 25))).toFixed(2));
      const result = ingestServerPacket(store, {
        station_id: typeof args.station_id === "string" && args.station_id ? args.station_id : STATION_ID,
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        connection_type: "4G_LTE_SIM7600",
        power: { battery_voltage: 12.6, battery_percent: 88, solar_charging: true },
        esp32_sensors: {
          ph,
          ec_ms_cm: ecMsCm,
          salinity_ppt: salinityPpt,
          water_temp_c: waterTempC,
          water_level_cm: waterLevelCm
        }
      });
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            isError: !result.ok,
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
          }
        }
      };
    }
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` }
      }
    };
  }
  return {
    status: 200,
    body: {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    }
  };
}
var ALLOWED_ASSET_IMAGES = /* @__PURE__ */ new Set([
  "/src/assets/images/mangrove_healthy_canopy_1796843616248.jpg",
  "/src/assets/images/mangrove_leaf_discoloration_1796843616295.jpg",
  "/src/assets/images/mangrove_human_intrusion_1796843617460.jpg",
  "/src/assets/images/mangrove_physical_damage_1796843616204.jpg",
  "/src/assets/images/mangrove_leaf_loss_1796843617040.jpg"
]);
function sanitizeUploadedImageSource(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { valid: false, error: "Please attach or select a Rhizophora apiculata photo." };
  }
  const trimmed = rawUrl.trim();
  if (ALLOWED_ASSET_IMAGES.has(trimmed)) {
    return { valid: true, imageUrl: trimmed };
  }
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length > 19e5) {
      return {
        valid: false,
        error: "Uploaded image is too large (max ~1.4 MB after compression). Please upload a smaller image."
      };
    }
    return { valid: true, imageUrl: trimmed };
  }
  return {
    valid: false,
    error: "Only JPEG, PNG, or WebP photos are supported."
  };
}
function buildRehabilitationCareTips(status, notes, ph, salinity, tempC, tideCm) {
  const tips = [];
  if (status === "LEAF_DISCOLORATION") {
    tips.push(
      "Flush localized tidal pools around the seedling root zone if freshwater drainage appears blocked to prevent salt buildup on foliage."
    );
    tips.push(
      "Remove heavily necrotic leaves cleanly above the node and inspect undersides for scale insects or fungal spots; avoid chemical sprays in the estuary."
    );
    tips.push(
      "Check sediment aeration around lenticels on prop roots\u2014gently clear compacted plastic litter or algal mats trapping stagnant water."
    );
  } else if (status === "LEAF_LOSS") {
    tips.push(
      "Check tidal elevation and wave exposure: install a biodegradable bamboo wave-break stake if strong currents are stripping young shoots."
    );
    tips.push(
      "Inspect stilt roots and mud substrate for buried rope, drifting debris, or burrowing crab grazing around the bark collar."
    );
    tips.push(
      "If >40% defoliation persists over 7 days, stake a healthy replacement propagule nearby from the Tawsan nursery."
    );
  } else if (status === "PHYSICAL_DAMAGE") {
    tips.push(
      "Cleanly trim splintered branch tips below the tear using sanitized pruners so rot does not spread down into the main stem."
    );
    tips.push(
      "Brace tilted saplings with soft natural twine tied loosely in a figure-8 to a bamboo support pole set deep in firm mud."
    );
    tips.push(
      "Install temporary perimeter markers or rope fencing to keep boats and foot traffic clear of regenerating prop roots."
    );
  } else {
    tips.push(
      "Monitor canopy recovery weekly at low tide and clear trapped flotsam around root pneumatophores and lenticels."
    );
    tips.push(
      "Compare new leaf flush in 5\u20137 days while checking nearby brackish water inflow remains clear."
    );
  }
  if (ph === void 0 || salinity === void 0 || tempC === void 0 || tideCm === void 0) {
    tips.push("Collect station water readings to check for environmental stress.");
  } else if (salinity > 35 || salinity < 12) {
    tips.push(
      `Salinity is currently ${salinity.toFixed(1)} ppt (outside ideal 15\u201335 ppt brackish zone): check tidal creek culverts to restore balanced saltwater/freshwater exchange.`
    );
  } else if (ph < 6.5 || ph > 8.5) {
    tips.push(
      `Water pH is ${ph.toFixed(2)} (outside 6.5\u20138.5 normal zone): check nearby upland runoff channels for acidic or turbid discharge.`
    );
  } else {
    tips.push(
      `Live water parameters are favorable (pH ${ph.toFixed(2)}, ${salinity.toFixed(1)} ppt salinity, ${tempC.toFixed(1)} \xB0C, ${tideCm.toFixed(1)} cm tide)\u2014focus physical root & canopy care while tidal hydrology aids recovery.`
    );
  }
  if (notes.trim()) {
    tips.push(`Field observation logged ("${notes.trim().slice(0, 120)}"): re-photograph this tree in 7 days to track new shoot recovery.`);
  }
  return tips;
}
function resolveImageBase64ForVision(imageUrl) {
  const trimmed = imageUrl.trim();
  const dataMatch = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (dataMatch) {
    const rawMime = dataMatch[1].toLowerCase();
    const mimeType = rawMime === "image/png" ? "image/png" : rawMime === "image/webp" ? "image/webp" : "image/jpeg";
    const base64Data = dataMatch[2];
    return {
      mimeType,
      base64Data,
      dataUrl: `data:${mimeType};base64,${base64Data}`
    };
  }
  if (ALLOWED_ASSET_IMAGES.has(trimmed)) {
    try {
      const diskPath = path.resolve(process.cwd(), trimmed.slice(1));
      const buf = fs.readFileSync(diskPath);
      const base64Data = buf.toString("base64");
      return {
        mimeType: "image/jpeg",
        base64Data,
        dataUrl: `data:image/jpeg;base64,${base64Data}`
      };
    } catch {
      return null;
    }
  }
  return null;
}
function normalizePixelMetrics(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = raw;
  const greenRatio = Number(r.greenRatio);
  const yellowBrownRatio = Number(r.yellowBrownRatio);
  const darkShadowRatio = Number(r.darkShadowRatio);
  const meanBrightness = Number(r.meanBrightness);
  if (!Number.isFinite(greenRatio) || !Number.isFinite(yellowBrownRatio) || !Number.isFinite(darkShadowRatio) || !Number.isFinite(meanBrightness)) {
    return null;
  }
  return {
    greenRatio: Math.max(0, Math.min(1, greenRatio)),
    yellowBrownRatio: Math.max(0, Math.min(1, yellowBrownRatio)),
    darkShadowRatio: Math.max(0, Math.min(1, darkShadowRatio)),
    meanBrightness: Math.max(0, Math.min(1, meanBrightness))
  };
}
function sanitizeDetectionCategory(raw, fallbackStatus) {
  const val = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (val === "HUMAN_PRESENCE" || val === "BRANCH_DAMAGE" || val === "TRUNK_ROOT_DAMAGE" || val === "LEAF_DISCOLORATION" || val === "LEAF_LOSS" || val === "CANOPY_CHANGE" || val === "HEALTHY_CANOPY") {
    return val;
  }
  if (fallbackStatus === "HUMAN_PRESENCE") return "HUMAN_PRESENCE";
  if (fallbackStatus === "PHYSICAL_DAMAGE") return "TRUNK_ROOT_DAMAGE";
  if (fallbackStatus === "LEAF_DISCOLORATION") return "LEAF_DISCOLORATION";
  if (fallbackStatus === "LEAF_LOSS") return "LEAF_LOSS";
  if (fallbackStatus === "CANOPY_CHANGE") return "CANOPY_CHANGE";
  return "HEALTHY_CANOPY";
}
function normalizeVisionPredictionJson(rawText, modelVersion, provider, latencyMs, snapshot, thresholds, captureId) {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  const rawCond = typeof parsed.predicted_condition === "string" ? parsed.predicted_condition.trim().toUpperCase() : "";
  const rawStatus = typeof parsed.mangrove_status === "string" ? parsed.mangrove_status.trim().toUpperCase() : "";
  const validStatuses = [
    "HEALTHY",
    "LEAF_DISCOLORATION",
    "LEAF_LOSS",
    "CANOPY_CHANGE",
    "HUMAN_PRESENCE",
    "PHYSICAL_DAMAGE"
  ];
  let mangroveStatus = validStatuses.includes(rawStatus) ? rawStatus : rawCond === "UNHEALTHY" ? "LEAF_DISCOLORATION" : "HEALTHY";
  const predictedCondition = rawCond === "UNHEALTHY" || mangroveStatus !== "HEALTHY" && rawCond !== "HEALTHY" ? "UNHEALTHY" : "HEALTHY";
  if (predictedCondition === "HEALTHY") {
    mangroveStatus = "HEALTHY";
  }
  const clamp01 = (v, def) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Number(Math.max(0, Math.min(1, n)).toFixed(2));
  };
  const confidence = clamp01(parsed.confidence, 0.89);
  const discolorationScore = clamp01(
    parsed.discoloration_score,
    predictedCondition === "HEALTHY" ? 0.08 : 0.56
  );
  const leafCount = Math.max(
    0,
    Math.min(1e3, Math.round(Number(parsed.leaf_count ?? (predictedCondition === "HEALTHY" ? 160 : 82)) || 82))
  );
  const canopyCoveragePct = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.canopy_coverage_pct ?? (predictedCondition === "HEALTHY" ? 88 : 54)) || 54))
  );
  const humanDetected = Boolean(parsed.human_detected) || mangroveStatus === "HUMAN_PRESENCE";
  const physicalDamageDetected = Boolean(parsed.physical_damage_detected) || mangroveStatus === "PHYSICAL_DAMAGE";
  const rawDets = Array.isArray(parsed.detections) ? parsed.detections : [];
  const detections = rawDets.slice(0, 6).map((d) => {
    if (!d || typeof d !== "object") return null;
    const row = d;
    const category = sanitizeDetectionCategory(row.category, mangroveStatus);
    const label = typeof row.label === "string" && row.label.trim() ? row.label.trim().slice(0, 48) : category.toLowerCase();
    const bboxRaw = Array.isArray(row.bbox) ? row.bbox : [75, 60, 565, 420];
    const bbox = [
      Math.max(0, Math.min(640, Math.round(Number(bboxRaw[0] ?? 75) || 75))),
      Math.max(0, Math.min(480, Math.round(Number(bboxRaw[1] ?? 60) || 60))),
      Math.max(0, Math.min(640, Math.round(Number(bboxRaw[2] ?? 565) || 565))),
      Math.max(0, Math.min(480, Math.round(Number(bboxRaw[3] ?? 420) || 420)))
    ];
    return {
      label,
      category,
      confidence: clamp01(row.confidence, confidence),
      bbox
    };
  }).filter((d) => d !== null);
  if (detections.length === 0) {
    detections.push({
      label: predictedCondition === "HEALTHY" ? "healthy_rhizophora_canopy" : mangroveStatus.toLowerCase(),
      category: sanitizeDetectionCategory(void 0, mangroveStatus),
      confidence,
      bbox: [75, 60, 565, 420]
    });
  }
  const visualIndicators = Array.isArray(parsed.visual_indicators) ? parsed.visual_indicators.filter((x) => typeof x === "string" && x.trim().length > 0).slice(0, 5) : [
    `${formatHealthStatusLabel(mangroveStatus)} visual indicator (${Math.round(confidence * 100)}% model confidence)`
  ];
  const summary = typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : `AI visual inspection predicts ${predictedCondition} (${formatHealthStatusLabel(mangroveStatus)}, ${Math.round(confidence * 100)}% confidence).`;
  const recommendedActions = Array.isArray(parsed.recommended_actions) ? parsed.recommended_actions.filter((x) => typeof x === "string" && x.trim().length > 0).slice(0, 5) : predictedCondition === "UNHEALTHY" ? buildRehabilitationCareTips(
    mangroveStatus,
    "",
    snapshot?.ph,
    snapshot?.salinity_ppt,
    snapshot?.water_temp_c,
    snapshot?.water_level_cm
  ) : [
    "Continue scheduled photo and ESP32 water telemetry monitoring for this Rhizophora plot.",
    "Keep prop roots clear of floating plastics and tidal debris during routine patrols."
  ];
  const urgencyLevel = parsed.urgency_level === "urgent" || parsed.urgency_level === "attention" || parsed.urgency_level === "normal" ? parsed.urgency_level : physicalDamageDetected ? "urgent" : predictedCondition === "UNHEALTHY" ? "attention" : "normal";
  const hydrologyCorrelation = typeof parsed.hydrology_correlation === "string" && parsed.hydrology_correlation.trim() ? parsed.hydrology_correlation.trim() : !snapshot ? "No water snapshot was available for this station." : `Water reading at inspection: pH ${snapshot.ph.toFixed(2)} (safe ${thresholds.ph.min}\u2013${thresholds.ph.max}), salinity ${snapshot.salinity_ppt.toFixed(1)} ppt (${thresholds.salinity_ppt.min}\u2013${thresholds.salinity_ppt.max} ppt), ${snapshot.water_temp_c.toFixed(1)} \xB0C, tide ${snapshot.water_level_cm.toFixed(1)} cm.`;
  const assessment = {
    capture_id: captureId,
    model_version: modelVersion,
    predicted_condition: predictedCondition,
    mangrove_status: mangroveStatus,
    discoloration_score: discolorationScore,
    leaf_count: leafCount,
    canopy_coverage: canopyCoveragePct,
    confidence,
    visual_indicators: visualIndicators,
    raw_output: parsed
  };
  const aiAnalysis = {
    ok: true,
    mode: "live_ai",
    provider,
    model: modelVersion,
    latency_ms: latencyMs,
    integration_status: "connected",
    summary,
    visual_indicator_summary: visualIndicators.join(" \xB7 "),
    hydrology_correlation: hydrologyCorrelation,
    urgency_level: urgencyLevel,
    recommended_actions: recommendedActions,
    lgu_dispatch_note: typeof parsed.lgu_dispatch_note === "string" && parsed.lgu_dispatch_note.trim() ? parsed.lgu_dispatch_note.trim() : `[RhizoGuard ${STATION_ID}] ${predictedCondition}: ${formatHealthStatusLabel(mangroveStatus)} (${Math.round(confidence * 100)}%)`,
    generated_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  return {
    predictedCondition,
    mangroveStatus,
    confidence,
    discolorationScore,
    leafCount,
    canopyCoveragePct,
    humanDetected,
    physicalDamageDetected,
    detections,
    assessment,
    aiAnalysis
  };
}
async function predictMangrovePhotoWithAi(store, rawBody, env, captureIdHint = `pred-${Date.now()}`, stationId = STATION_ID) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Photo prediction payload must be JSON." };
  }
  const b = rawBody;
  const imgCheck = sanitizeUploadedImageSource(b.imageDataUrl ?? b.image_url);
  if (!imgCheck.valid || !imgCheck.imageUrl) {
    return { ok: false, status: 400, error: imgCheck.error };
  }
  const notes = typeof b.notes === "string" ? b.notes.trim().slice(0, 400) : "";
  const requestedProvider = b.provider === "local" || b.provider === "gemini-4-hydrogen" || b.provider === "gpt-astra" || b.provider === "claude-opus-5.5" ? b.provider : "auto";
  const latestReading = latestWaterReading(store.readings, stationId);
  const snapshot = latestReading ? { ...latestReading.calibrated } : void 0;
  const capabilities = getAiCapabilities(env);
  const provider = resolveEffectiveProvider(requestedProvider, capabilities);
  const providerMeta = capabilities.providers.find((p) => p.id === provider);
  const imageBinary = providerMeta?.configured ? resolveImageBase64ForVision(imgCheck.imageUrl) : null;
  const pixelMetrics = normalizePixelMetrics(b.pixelMetrics);
  const visionPrompt = [
    "You are an estuarine mangrove computer-vision conservation assistant assessing a Rhizophora apiculata photo from Tawsan Mangrove Forest Ecopark.",
    "STRICT RULES:",
    "- Predict whether the uploaded mangrove plant image shows HEALTHY or UNHEALTHY indicators.",
    '- NEVER claim a biological or disease "diagnosis"; strictly describe "visible indicators" with confidence scores.',
    "- Human presence is strictly an observation event (HUMAN_PRESENCE), never facial recognition or an automatic threat.",
    "- Follow the exact JSON structure below:",
    "{",
    '  "predicted_condition": "HEALTHY" | "UNHEALTHY",',
    '  "mangrove_status": "HEALTHY" | "LEAF_DISCOLORATION" | "LEAF_LOSS" | "CANOPY_CHANGE" | "HUMAN_PRESENCE" | "PHYSICAL_DAMAGE",',
    '  "discoloration_score": number between 0.0 and 1.0,',
    '  "leaf_count": estimated visible leaf count integer,',
    '  "canopy_coverage_pct": integer 0 to 100,',
    '  "confidence": number between 0.0 and 1.0,',
    '  "human_detected": boolean,',
    '  "physical_damage_detected": boolean,',
    '  "detections": [{ "category": "HEALTHY_CANOPY" | "LEAF_DISCOLORATION" | "LEAF_LOSS" | "CANOPY_CHANGE" | "HUMAN_PRESENCE" | "BRANCH_DAMAGE" | "TRUNK_ROOT_DAMAGE", "label": string, "confidence": number, "bbox": [x1, y1, x2, y2] in 640x480 space }],',
    '  "visual_indicators": ["short indicator observation 1", "observation 2"],',
    '  "summary": "1-2 clear sentences describing the prediction and visible indicators",',
    '  "hydrology_correlation": "brief correlation with the live ESP32 water telemetry below",',
    '  "urgency_level": "normal" | "attention" | "urgent",',
    '  "recommended_actions": ["practical conservation/rehabilitation step 1", "step 2", "step 3"],',
    '  "lgu_dispatch_note": "short radio/SMS summary"',
    "}",
    notes ? `Ranger field observation note: "${notes}"` : "",
    `Live ESP32 water telemetry snapshot: ${JSON.stringify(snapshot)} | Thresholds: ${JSON.stringify(store.thresholds)}`
  ].filter(Boolean).join("\n");
  let transientCapacityNote = null;
  if (provider !== "local" && providerMeta?.configured && imageBinary) {
    const startedAt = Date.now();
    try {
      let rawModelText = "";
      if (provider === "gemini-4-hydrogen") {
        const ai = new GoogleGenAI({
          apiKey: env.GEMINI_API_KEY,
          httpOptions: { headers: { "User-Agent": "aistudio-build" } }
        });
        const response = await ai.models.generateContent({
          model: providerMeta.model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: imageBinary.mimeType,
                  data: imageBinary.base64Data
                }
              },
              { text: visionPrompt }
            ]
          },
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                predicted_condition: { type: Type.STRING },
                mangrove_status: { type: Type.STRING },
                discoloration_score: { type: Type.NUMBER },
                leaf_count: { type: Type.INTEGER },
                canopy_coverage_pct: { type: Type.INTEGER },
                confidence: { type: Type.NUMBER },
                human_detected: { type: Type.BOOLEAN },
                physical_damage_detected: { type: Type.BOOLEAN },
                visual_indicators: { type: Type.ARRAY, items: { type: Type.STRING } },
                summary: { type: Type.STRING },
                hydrology_correlation: { type: Type.STRING },
                urgency_level: { type: Type.STRING },
                recommended_actions: { type: Type.ARRAY, items: { type: Type.STRING } },
                lgu_dispatch_note: { type: Type.STRING }
              },
              required: [
                "predicted_condition",
                "mangrove_status",
                "discoloration_score",
                "leaf_count",
                "canopy_coverage_pct",
                "confidence",
                "summary"
              ]
            }
          }
        });
        rawModelText = response.text ?? "";
      } else if (provider === "gpt-astra") {
        const { status, text } = await requestOpenAiJson(
          env,
          providerMeta.model,
          "You classify Rhizophora apiculata mangrove photos for visible health indicators. Return strictly valid JSON.",
          visionPrompt,
          imageBinary.dataUrl
        );
        if (text === null) {
          if (requestedProvider === "auto" && (status === 429 || status === 503)) {
            transientCapacityNote = `OpenAI returned HTTP ${status}. Classified using the local photo analyzer.`;
          } else {
            return {
              ok: false,
              status: 502,
              error: `OpenAI photo analysis returned HTTP ${status}. Check the API project key, model access, and usage limits.`
            };
          }
        } else {
          rawModelText = text;
        }
      } else {
        const baseUrl = validateExternalBaseUrl(
          env.ANTHROPIC_BASE_URL,
          "https://api.anthropic.com/v1"
        );
        const res = await fetch(`${baseUrl}/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": env.ANTHROPIC_API_KEY ?? "",
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: providerMeta.model,
            max_tokens: 900,
            temperature: 0.15,
            system: "You classify Rhizophora apiculata mangrove photos for visible health indicators. Return strictly valid JSON.",
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: imageBinary.mimeType,
                      data: imageBinary.base64Data
                    }
                  },
                  { type: "text", text: visionPrompt }
                ]
              }
            ]
          })
        });
        if (!res.ok) {
          if (requestedProvider === "auto" && (res.status === 429 || res.status === 503)) {
            transientCapacityNote = `${providerMeta.label} temporarily busy (HTTP ${res.status}) \u2014 classified via on-device RGB edge indicator analyzer.`;
          } else {
            return {
              ok: false,
              status: 502,
              error: `Claude Opus 5.5 vision API returned HTTP ${res.status}. Check your ANTHROPIC_API_KEY configuration.`
            };
          }
        } else {
          const json = await res.json();
          rawModelText = json.content?.find((c) => c.type === "text" && typeof c.text === "string")?.text ?? "";
        }
      }
      if (!transientCapacityNote) {
        const latencyMs = Math.max(1, Date.now() - startedAt);
        const normalized = normalizeVisionPredictionJson(
          rawModelText,
          providerMeta.model,
          provider,
          latencyMs,
          snapshot,
          store.thresholds,
          captureIdHint
        );
        if (!normalized) {
          return {
            ok: false,
            status: 502,
            error: `${providerMeta.label} returned an unreadable response format. Please retry photo analysis.`
          };
        }
        return {
          ok: true,
          status: 200,
          imageUrl: imgCheck.imageUrl,
          predictedCondition: normalized.predictedCondition,
          mangroveStatus: normalized.mangroveStatus,
          confidence: normalized.confidence,
          modelVersion: providerMeta.model,
          discolorationScore: normalized.discolorationScore,
          leafCount: normalized.leafCount,
          canopyCoveragePct: normalized.canopyCoveragePct,
          humanDetected: normalized.humanDetected,
          physicalDamageDetected: normalized.physicalDamageDetected,
          detections: normalized.detections,
          assessment: normalized.assessment,
          aiAnalysis: normalized.aiAnalysis
        };
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "Unable to reach AI vision service.";
      let cleanMsg = rawMsg;
      if (rawMsg.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(rawMsg);
          if (parsed?.error?.message) {
            cleanMsg = parsed.error.code ? `HTTP ${parsed.error.code}: ${parsed.error.message}` : parsed.error.message;
          }
        } catch {
          cleanMsg = rawMsg;
        }
      }
      const isTransientCapacity = /\b(503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand)\b/i.test(rawMsg);
      if (requestedProvider === "auto" && isTransientCapacity) {
        transientCapacityNote = `${providerMeta.label} temporarily busy (${cleanMsg.slice(0, 120)}) \u2014 classified via on-device RGB edge indicator analyzer.`;
      } else {
        return {
          ok: false,
          status: 502,
          error: `${providerMeta.label} error: ${cleanMsg}`
        };
      }
    }
  }
  const edge = classifyMangroveFromPixels(pixelMetrics, {
    imageUrl: imgCheck.imageUrl,
    notes
  });
  const modelVersion = "rhizoguard-edge-rgb-v1";
  const detections = [
    {
      label: edge.detection_category.toLowerCase(),
      category: edge.detection_category,
      confidence: edge.confidence,
      bbox: [75, 60, 565, 420]
    }
  ];
  const assessment = {
    capture_id: captureIdHint,
    model_version: modelVersion,
    predicted_condition: edge.predicted_condition,
    mangrove_status: edge.mangrove_status,
    discoloration_score: edge.discoloration_score,
    leaf_count: edge.leaf_count,
    canopy_coverage: edge.canopy_coverage_pct,
    confidence: edge.confidence,
    visual_indicators: edge.visual_indicators,
    raw_output: {
      classifier: modelVersion,
      pixel_metrics: pixelMetrics ?? null,
      predicted_condition: edge.predicted_condition,
      mangrove_status: edge.mangrove_status,
      discoloration_score: edge.discoloration_score,
      leaf_count: edge.leaf_count,
      canopy_coverage_pct: edge.canopy_coverage_pct,
      confidence: edge.confidence
    }
  };
  const recommendedActions = edge.predicted_condition === "UNHEALTHY" ? buildRehabilitationCareTips(
    edge.mangrove_status,
    notes,
    snapshot?.ph,
    snapshot?.salinity_ppt,
    snapshot?.water_temp_c,
    snapshot?.water_level_cm
  ) : [
    "Maintain routine monitoring and keep prop roots free of entangled debris.",
    "Continue periodic water quality checks (pH and salinity) along this plot."
  ];
  const aiAnalysis = {
    ok: true,
    mode: "preview_synthesis",
    provider,
    model: modelVersion,
    latency_ms: 18,
    integration_status: transientCapacityNote ? "upstream_error" : provider === "local" ? "local" : "server_key_required",
    status_note: transientCapacityNote ?? "Photo indicators were estimated by the built-in color and canopy classifier.",
    summary: edge.summary,
    visual_indicator_summary: edge.visual_indicators.join(" \xB7 "),
    hydrology_correlation: !snapshot ? "No water snapshot was available for this station." : `Live water telemetry: pH ${snapshot.ph.toFixed(2)}, salinity ${snapshot.salinity_ppt.toFixed(1)} ppt, temp ${snapshot.water_temp_c.toFixed(1)} \xB0C, tide ${snapshot.water_level_cm.toFixed(1)} cm.`,
    urgency_level: edge.physical_damage_detected ? "urgent" : edge.predicted_condition === "UNHEALTHY" ? "attention" : "normal",
    recommended_actions: recommendedActions,
    lgu_dispatch_note: `[RhizoGuard ${STATION_ID}] ${edge.predicted_condition}: ${formatHealthStatusLabel(edge.mangrove_status)} (${Math.round(edge.confidence * 100)}%)`,
    generated_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  return {
    ok: true,
    status: 200,
    imageUrl: imgCheck.imageUrl,
    predictedCondition: edge.predicted_condition,
    mangroveStatus: edge.mangrove_status,
    confidence: edge.confidence,
    modelVersion,
    discolorationScore: edge.discoloration_score,
    leafCount: edge.leaf_count,
    canopyCoveragePct: edge.canopy_coverage_pct,
    humanDetected: edge.human_detected,
    physicalDamageDetected: edge.physical_damage_detected,
    detections,
    assessment,
    aiAnalysis
  };
}
async function registerUploadedPlantCapture(store, rawBody, actorRole, actorName, env, stationId = STATION_ID) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Upload payload must be JSON." };
  }
  const b = rawBody;
  const imgCheck = sanitizeUploadedImageSource(b.imageDataUrl ?? b.image_url);
  if (!imgCheck.valid || !imgCheck.imageUrl) {
    return { ok: false, status: 400, error: imgCheck.error };
  }
  const notes = typeof b.notes === "string" ? b.notes.trim().slice(0, 400) : "";
  const provider = b.provider === "local" || b.provider === "gemini-4-hydrogen" || b.provider === "claude-opus-5.5" || b.provider === "gpt-astra" ? b.provider : "auto";
  const latestReading = latestWaterReading(store.readings, stationId);
  const snapshot = latestReading ? { ...latestReading.calibrated } : void 0;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const captureId = `upl-${Date.now()}-${Math.floor(Math.random() * 1e3)}`;
  const hasExplicitOverride = b.plantCondition === "HEALTHY" || b.plantCondition === "UNHEALTHY";
  let predictedCondition = "HEALTHY";
  let mangroveStatus = "HEALTHY";
  let confidence = 0.92;
  let modelVersion = "field-caretaker-upload";
  let discolorationScore = 0.08;
  let leafCount = 160;
  let canopyCoveragePct = 88;
  let humanDetected = false;
  let physicalDamageDetected = false;
  let detections = [];
  let aiAssessment;
  let aiAnalysis;
  if (!hasExplicitOverride) {
    const prediction = await predictMangrovePhotoWithAi(store, b, env, captureId, stationId);
    if (!prediction.ok || !prediction.predictedCondition || !prediction.mangroveStatus) {
      return {
        ok: false,
        status: prediction.status,
        error: prediction.error ?? "AI vision classification failed."
      };
    }
    predictedCondition = prediction.predictedCondition;
    mangroveStatus = prediction.mangroveStatus;
    confidence = prediction.confidence ?? 0.9;
    modelVersion = prediction.modelVersion ?? "rhizoguard-edge-rgb-v1";
    discolorationScore = prediction.discolorationScore ?? 0.1;
    leafCount = prediction.leafCount ?? 120;
    canopyCoveragePct = prediction.canopyCoveragePct ?? 70;
    humanDetected = Boolean(prediction.humanDetected);
    physicalDamageDetected = Boolean(prediction.physicalDamageDetected);
    detections = prediction.detections ?? [];
    aiAssessment = prediction.assessment;
    aiAnalysis = prediction.aiAnalysis;
  } else {
    predictedCondition = b.plantCondition === "UNHEALTHY" ? "UNHEALTHY" : "HEALTHY";
    const rawStatus = typeof b.mangroveStatus === "string" ? b.mangroveStatus.trim().toUpperCase() : "";
    mangroveStatus = predictedCondition === "HEALTHY" ? "HEALTHY" : rawStatus === "LEAF_LOSS" || rawStatus === "PHYSICAL_DAMAGE" || rawStatus === "CANOPY_CHANGE" ? rawStatus : "LEAF_DISCOLORATION";
    physicalDamageDetected = mangroveStatus === "PHYSICAL_DAMAGE";
    discolorationScore = mangroveStatus === "LEAF_DISCOLORATION" ? 0.56 : predictedCondition === "HEALTHY" ? 0.06 : 0.28;
    leafCount = predictedCondition === "HEALTHY" ? 164 : 88;
    canopyCoveragePct = predictedCondition === "HEALTHY" ? 89 : 54;
    confidence = 1;
    modelVersion = predictedCondition === "HEALTHY" ? "field-caretaker-upload" : "field-upload+ai-care-advisor";
    detections = [
      {
        label: predictedCondition === "HEALTHY" ? "healthy_rhizophora_upload" : mangroveStatus.toLowerCase(),
        category: sanitizeDetectionCategory(void 0, mangroveStatus),
        confidence: 1,
        bbox: [70, 55, 570, 425]
      }
    ];
    if (predictedCondition === "UNHEALTHY") {
      const question = [
        `A ${actorRole === "ADMIN" ? "Site Admin" : "Bantay Dagat Ranger"} (${actorName}) uploaded a photo of an UNHEALTHY Rhizophora apiculata mangrove (${formatHealthStatusLabel(mangroveStatus)}).`,
        notes ? `Field observation note: "${notes}".` : "",
        "Give clear, practical, step-by-step ecological care tips and rehabilitation actions to save this mangrove plant and restore healthy foliage, using visual indicator language (not medical disease diagnosis)."
      ].filter(Boolean).join(" ");
      aiAnalysis = await dispatchProviderInference(
        store,
        {
          provider,
          captureId,
          question
        },
        env
      );
      if (aiAnalysis.mode === "preview_synthesis") {
        aiAnalysis = {
          ...aiAnalysis,
          summary: `Recovery Care Plan for Unhealthy Rhizophora apiculata (${formatHealthStatusLabel(mangroveStatus)}): immediate gentle root-zone clearing, stress pruning, and 7-day tidal monitoring can help stabilize and save this mangrove.`,
          recommended_actions: buildRehabilitationCareTips(
            mangroveStatus,
            notes,
            snapshot?.ph,
            snapshot?.salinity_ppt,
            snapshot?.water_temp_c,
            snapshot?.water_level_cm
          )
        };
      }
    }
    aiAssessment = {
      capture_id: captureId,
      model_version: modelVersion,
      predicted_condition: predictedCondition,
      mangrove_status: mangroveStatus,
      discoloration_score: discolorationScore,
      leaf_count: leafCount,
      canopy_coverage: canopyCoveragePct,
      confidence,
      visual_indicators: [
        `${formatHealthStatusLabel(mangroveStatus)} (${Math.round(confidence * 100)}% confidence)`
      ],
      raw_output: {
        predicted_condition: predictedCondition,
        mangrove_status: mangroveStatus,
        discoloration_score: discolorationScore,
        leaf_count: leafCount,
        canopy_coverage_pct: canopyCoveragePct,
        confidence
      }
    };
  }
  const capture = applyPersonScan({
    id: captureId,
    station_id: stationId,
    timestamp: nowIso,
    event_type: hasExplicitOverride ? predictedCondition === "HEALTHY" ? "FIELD_UPLOAD_HEALTHY" : `FIELD_UPLOAD_${mangroveStatus}` : `AI_AUTO_UPLOAD_${mangroveStatus}`,
    mangrove_status: mangroveStatus,
    confidence,
    model_version: modelVersion,
    discoloration_score: discolorationScore,
    leaf_count: leafCount,
    canopy_coverage_pct: canopyCoveragePct,
    human_detected: humanDetected,
    physical_damage_detected: physicalDamageDetected,
    detections,
    image_url: imgCheck.imageUrl,
    verification_status: hasExplicitOverride && predictedCondition === "HEALTHY" ? "Resolved" : "Unverified",
    verification_notes: notes || void 0,
    sensor_snapshot: snapshot,
    uploaded_by_role: actorRole,
    uploaded_by_name: actorName,
    plant_condition: predictedCondition,
    upload_notes: notes || void 0,
    ai_care_tips: aiAnalysis,
    ai_assessment: aiAssessment
  }, parsePersonScan(b.personScan));
  store.captures = [capture, ...store.captures.slice(0, 59)];
  let newAlert;
  const plantAlert = evaluateVisionThreat({ ...capture, human_detected: false });
  const personConfidence = Math.max(0, ...capture.detections.filter(isPersonBox).map((box) => box.confidence));
  const threatEval = plantAlert.shouldAlert ? plantAlert : evaluateVisionThreat({ ...capture, confidence: personConfidence || capture.confidence });
  if (threatEval.shouldAlert && !shouldDebounceAlert(
    store.alerts,
    { station_id: capture.station_id, source: "RPI5_VISION", title: threatEval.title },
    capture.timestamp,
    10
  )) {
    newAlert = {
      id: `vis-upl-${Date.now()}`,
      station_id: stationId,
      timestamp: capture.timestamp,
      source: "RPI5_VISION",
      severity: threatEval.severity,
      title: threatEval.title,
      description: threatEval.description,
      capture_id: capture.id,
      acknowledged: false,
      verification_status: "Unverified",
      notifications: []
    };
    store.alerts = [newAlert, ...store.alerts.slice(0, 99)];
  }
  appendAuditLog(
    store,
    actorRole,
    "UPLOAD_PLANT_PHOTO",
    captureId,
    `${actorRole === "ADMIN" ? "Admin" : "Ranger"} (${actorName}) uploaded mangrove photo -> AI (${modelVersion}) predicted ${predictedCondition} (${formatHealthStatusLabel(mangroveStatus)}, ${Math.round(confidence * 100)}% conf).`,
    actorName
  );
  store.lastSyncedAt = nowIso;
  return {
    ok: true,
    status: 201,
    capture,
    aiAnalysis: predictedCondition === "UNHEALTHY" ? aiAnalysis : void 0,
    aiAssessment,
    newAlert
  };
}
async function updateUploadedPlantCapture(store, captureId, rawBody, actorRole, actorName, env) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Update payload must be JSON." };
  }
  const target = store.captures.find((c) => c.id === captureId);
  if (!target) {
    return { ok: false, status: 404, error: `Photo record ${captureId} not found.` };
  }
  const b = rawBody;
  const notes = typeof b.notes === "string" ? b.notes.trim().slice(0, 400) : target.upload_notes ?? target.verification_notes ?? "";
  let aiAnalysis;
  function finish(capture) {
    appendAuditLog(
      store,
      actorRole,
      "EDIT_PLANT_PHOTO",
      capture.id,
      `${actorRole === "ADMIN" ? "Admin" : "Ranger"} (${actorName}) updated photo ${capture.id} (${capture.plant_condition ?? "Recorded"}, ${formatHealthStatusLabel(capture.mangrove_status)}).`,
      actorName
    );
    store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
    return { ok: true, status: 200, capture, aiAnalysis };
  }
  if (b.imageDataUrl !== void 0 || b.image_url !== void 0) {
    const previousImage = target.image_url;
    const prediction = await predictMangrovePhotoWithAi(store, { ...b, notes }, env, target.id, getStationId(target.station_id));
    if (!prediction.ok || !prediction.imageUrl || !prediction.predictedCondition || !prediction.mangroveStatus) {
      return { ok: false, status: prediction.status, error: prediction.error ?? "Unable to analyze the replacement photo." };
    }
    const currentIndex = store.captures.indexOf(target);
    if (currentIndex < 0 || target.image_url !== previousImage) {
      return { ok: false, status: 409, error: "This photo changed while it was being analyzed. Reopen it and try again." };
    }
    aiAnalysis = prediction.aiAnalysis;
    const replacement = applyPersonScan({
      ...target,
      person_scan_model: void 0,
      image_url: prediction.imageUrl,
      plant_condition: prediction.predictedCondition,
      mangrove_status: prediction.mangroveStatus,
      confidence: prediction.confidence ?? target.confidence,
      model_version: prediction.modelVersion,
      discoloration_score: prediction.discolorationScore,
      leaf_count: prediction.leafCount,
      canopy_coverage_pct: prediction.canopyCoveragePct,
      human_detected: Boolean(prediction.humanDetected),
      physical_damage_detected: Boolean(prediction.physicalDamageDetected),
      detections: prediction.detections ?? [],
      upload_notes: notes || void 0,
      verification_notes: notes || void 0,
      verification_status: "Unverified",
      ai_assessment: prediction.assessment,
      ai_care_tips: aiAnalysis
    }, parsePersonScan(b.personScan));
    store.captures[currentIndex] = replacement;
    return finish(replacement);
  }
  if (b.imageFingerprint !== void 0) {
    const scan = parsePersonScan(b.personScan);
    if (!scan) return { ok: false, status: 400, error: "A completed person scan is required." };
    const fingerprint = crypto.createHash("sha256").update(target.image_url).digest("hex");
    if (b.imageFingerprint !== fingerprint) {
      return { ok: false, status: 409, error: "The photo changed during the scan. Reopen it and try again." };
    }
    const assessed = applyPersonScan(target, scan);
    store.captures[store.captures.indexOf(target)] = assessed;
    aiAnalysis = assessed.ai_care_tips;
    return finish(assessed);
  }
  if (b.plantCondition !== "HEALTHY" && b.plantCondition !== "UNHEALTHY" && b.mangroveStatus === void 0) {
    if (typeof b.notes === "string") {
      target.upload_notes = notes || void 0;
      target.verification_notes = notes || void 0;
    }
    aiAnalysis = target.ai_care_tips;
    return finish(target);
  }
  const nextCondition = b.plantCondition === "UNHEALTHY" ? "UNHEALTHY" : b.plantCondition === "HEALTHY" ? "HEALTHY" : target.plant_condition ?? (target.mangrove_status === "HEALTHY" ? "HEALTHY" : "UNHEALTHY");
  const rawStatus = typeof b.mangroveStatus === "string" ? b.mangroveStatus.trim().toUpperCase() : "";
  let nextStatus = target.mangrove_status;
  if (nextCondition === "HEALTHY") {
    nextStatus = "HEALTHY";
  } else if (rawStatus === "LEAF_DISCOLORATION" || rawStatus === "LEAF_LOSS" || rawStatus === "PHYSICAL_DAMAGE" || rawStatus === "CANOPY_CHANGE") {
    nextStatus = rawStatus;
  } else if (nextStatus === "HEALTHY") {
    nextStatus = "LEAF_DISCOLORATION";
  }
  target.plant_condition = nextCondition;
  target.mangrove_status = nextStatus;
  target.physical_damage_detected = nextStatus === "PHYSICAL_DAMAGE";
  target.upload_notes = notes || void 0;
  target.verification_notes = notes || target.verification_notes;
  target.detections = [
    {
      label: nextCondition === "HEALTHY" ? "healthy_rhizophora_baseline" : nextStatus.toLowerCase(),
      confidence: target.confidence ?? 1,
      bbox: target.detections.find((box) => !isPersonBox(box))?.bbox ?? [70, 55, 570, 425]
    },
    ...target.detections.filter(isPersonBox)
  ];
  if (nextCondition === "HEALTHY") {
    target.verification_status = "Resolved";
    target.ai_care_tips = void 0;
  } else if (target.verification_status === "Resolved") {
    target.verification_status = "Unverified";
  }
  if (nextCondition === "UNHEALTHY") {
    const provider = b.provider === "local" || b.provider === "gemini-4-hydrogen" || b.provider === "claude-opus-5.5" || b.provider === "gpt-astra" ? b.provider : "auto";
    const snapshot = target.sensor_snapshot;
    const question = [
      `A ${actorRole === "ADMIN" ? "Site Admin" : "Bantay Dagat Ranger"} (${actorName}) updated an UNHEALTHY Rhizophora apiculata observation (${formatHealthStatusLabel(nextStatus)}).`,
      notes ? `Updated field observation: "${notes}".` : "",
      "Give practical conservation and rehabilitation care tips to save this mangrove and prevent destruction, using visual indicator language (never medical diagnosis)."
    ].filter(Boolean).join(" ");
    aiAnalysis = await dispatchProviderInference(
      store,
      {
        provider,
        captureId: target.id,
        question
      },
      env
    );
    if (aiAnalysis.mode === "preview_synthesis") {
      aiAnalysis = {
        ...aiAnalysis,
        summary: `Updated Care Plan for ${formatHealthStatusLabel(nextStatus)}: immediate protection, root-zone maintenance, and follow-up monitoring recommended.`,
        recommended_actions: buildRehabilitationCareTips(
          nextStatus,
          notes,
          snapshot?.ph,
          snapshot?.salinity_ppt,
          snapshot?.water_temp_c,
          snapshot?.water_level_cm
        )
      };
    }
    target.ai_care_tips = aiAnalysis;
  }
  return finish(target);
}
function deleteUploadedPlantCapture(store, captureId, actorRole, actorName) {
  const index = store.captures.findIndex((c) => c.id === captureId);
  if (index < 0) {
    if (store.deletedCaptureIds.has(captureId)) {
      return { ok: true, status: 200, deletedId: captureId };
    }
    return { ok: false, status: 404, error: `Photo record ${captureId} not found.` };
  }
  const [removed] = store.captures.splice(index, 1);
  store.deletedCaptureIds.add(captureId);
  store.alerts = store.alerts.filter((a) => a.capture_id !== captureId);
  appendAuditLog(
    store,
    actorRole,
    "DELETE_PLANT_PHOTO",
    captureId,
    `${actorRole === "ADMIN" ? "Admin" : "Ranger"} (${actorName}) removed photo record ${captureId} (${formatHealthStatusLabel(removed.mangrove_status)}).`,
    actorName
  );
  store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
  return {
    ok: true,
    status: 200,
    deletedId: captureId
  };
}

// src/utils/recordDates.ts
function stationDayStart(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const at = Date.parse(date + "T00:00:00+08:00");
  return Number.isFinite(at) && new Date(at + 8 * 60 * 60 * 1e3).toISOString().slice(0, 10) === date ? at : NaN;
}
var DAY_MS = 864e5;

// src/server/createApp.ts
var SERVERLESS_STORE_PATH = path2.join(os.tmpdir(), "rhizoguard-store.json");
function hydrateServerlessStore(store) {
  try {
    if (!fs2.existsSync(SERVERLESS_STORE_PATH)) return;
    const raw = fs2.readFileSync(SERVERLESS_STORE_PATH, "utf8");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.readings) && parsed.readings.length > 0) {
      store.readings = parsed.readings;
      store.seenReadingIds = new Set(parsed.readings.map((r) => r.id));
    }
    if (Array.isArray(parsed.captures)) {
      store.captures = parsed.captures;
    }
    if (Array.isArray(parsed.deletedCaptureIds)) {
      store.deletedCaptureIds = new Set(parsed.deletedCaptureIds.filter((id) => typeof id === "string"));
    }
    if (Array.isArray(parsed.alerts)) {
      store.alerts = parsed.alerts;
    }
    if (parsed.calibration && typeof parsed.calibration === "object") {
      store.calibration = parsed.calibration;
    }
    if (parsed.thresholds && typeof parsed.thresholds === "object") {
      store.thresholds = parsed.thresholds;
    }
    if (Array.isArray(parsed.auditLogs)) {
      store.auditLogs = parsed.auditLogs;
      for (const entry of parsed.auditLogs) {
        if (entry.action === "DELETE_PLANT_PHOTO" && typeof entry.target === "string") {
          store.deletedCaptureIds.add(entry.target);
        }
      }
    }
    if (parsed.deviceStatus && typeof parsed.deviceStatus === "object") {
      store.deviceStatus = parsed.deviceStatus;
    }
    if (parsed.stationDevices) store.stationDevices = parsed.stationDevices;
    if (parsed.auth && typeof parsed.auth === "object") {
      const envSecret = (process.env.RHIZOGUARD_SESSION_SECRET ?? "").trim();
      store.auth = {
        users: Array.isArray(parsed.auth.users) ? parsed.auth.users : [],
        stationContacts: parsed.auth.stationContacts,
        adminPasscodeHash: parsed.auth.adminPasscodeHash,
        rangerPasscodeHash: parsed.auth.rangerPasscodeHash,
        sessionSecret: envSecret || parsed.auth.sessionSecret || store.auth.sessionSecret
      };
    }
    if (typeof parsed.lastSyncedAt === "string") {
      store.lastSyncedAt = parsed.lastSyncedAt;
    }
  } catch {
  }
}
function persistServerlessStore(store) {
  try {
    const payload = {
      readings: store.readings,
      captures: store.captures,
      deletedCaptureIds: [...store.deletedCaptureIds],
      alerts: store.alerts,
      calibration: store.calibration,
      thresholds: store.thresholds,
      auditLogs: store.auditLogs,
      deviceStatus: store.deviceStatus,
      stationDevices: store.stationDevices,
      auth: store.auth,
      lastSyncedAt: store.lastSyncedAt
    };
    const tmpWrite = `${SERVERLESS_STORE_PATH}.${process.pid}.tmp`;
    fs2.writeFileSync(tmpWrite, JSON.stringify(payload), "utf8");
    fs2.renameSync(tmpWrite, SERVERLESS_STORE_PATH);
  } catch {
  }
}
function parseConfiguredCorsOrigins() {
  const allowed = /* @__PURE__ */ new Set();
  const rawList = [process.env.CORS_ALLOWED_ORIGINS, process.env.APP_URL].filter((v) => typeof v === "string" && v.trim().length > 0).join(",");
  for (const candidate of rawList.split(",")) {
    const trimmed = candidate.trim().replace(/\/+$/, "");
    if (!trimmed || trimmed.includes("MY_APP_URL")) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        allowed.add(parsed.origin);
      }
    } catch {
    }
  }
  return allowed;
}
function createRhizoGuardApp(options = {}) {
  const isServerless = Boolean(options.isServerless);
  const appEnv = options.env ?? process.env;
  const fieldMode = appEnv.RHIZOGUARD_FIELD_MODE === "true";
  const { authDatabase, captureDeletions, researchArchive } = options;
  const port = options.port ?? (Number(appEnv.PORT) || 3e3);
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.use((req, _res, next) => {
    const reqWithBodyFlag = req;
    if (req.body !== void 0 && !reqWithBodyFlag._body) {
      reqWithBodyFlag._body = true;
    }
    next();
  });
  app2.use(express.json({ limit: "2mb" }));
  app2.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (origin) {
      const allowedOrigins = parseConfiguredCorsOrigins();
      const hostHeader = req.get("host");
      const requestOrigin = hostHeader ? `${req.protocol || "https"}://${hostHeader}` : "";
      if (origin === requestOrigin || allowedOrigins.has(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-device-api-key");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
      }
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  const store = createInitialServerStore(void 0, appEnv);
  if (isServerless) {
    hydrateServerlessStore(store);
  }
  researchArchive?.restore(store);
  store.hasArchivedReading = researchArchive?.hasReading;
  for (const id of captureDeletions?.list() ?? []) store.deletedCaptureIds.add(id);
  store.captures = store.captures.filter((capture) => !store.deletedCaptureIds.has(capture.id));
  store.alerts = store.alerts.filter((alert) => !alert.capture_id || !store.deletedCaptureIds.has(alert.capture_id));
  const configuredSessionSecret = appEnv.RHIZOGUARD_SESSION_SECRET?.trim();
  if (authDatabase) {
    authDatabase.initialize(store.auth);
    store.auth = authDatabase.read();
    if (configuredSessionSecret) store.auth.sessionSecret = configuredSessionSecret;
  }
  const saveMonitoringState = (extra) => {
    researchArchive?.save(store, extra);
    if (isServerless) {
      persistServerlessStore(store);
    }
  };
  const sseClients = /* @__PURE__ */ new Map();
  function broadcastSseEvent(eventType, _payload) {
    if (isServerless) return;
    const data = `event: ${eventType}
data: {}

`;
    for (const [client, request] of sseClients) {
      if (!verifyCurrentSession(request).valid) {
        client.end();
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(data);
      } catch {
        sseClients.delete(client);
      }
    }
  }
  function requireAgentAuth(req, res, next) {
    const configuredToken = appEnv.RHIZOGUARD_AGENT_TOKEN;
    if (!verifyAgentBearerToken(req.headers.authorization, configuredToken)) {
      res.status(401).json({
        ok: false,
        error: "Unauthorized: valid Bearer RHIZOGUARD_AGENT_TOKEN required."
      });
      return;
    }
    next();
  }
  function requireDeviceKey(req, res, next) {
    const configuredKey = appEnv.RHIZOGUARD_DEVICE_API_KEY;
    const provided = typeof req.headers["x-device-api-key"] === "string" ? req.headers["x-device-api-key"] : void 0;
    if (!verifyDeviceApiKey(provided, configuredKey)) {
      res.status(401).json({
        ok: false,
        error: "Unauthorized: valid x-device-api-key header required for hardware ingestion."
      });
      return;
    }
    next();
  }
  const readRoles = ["ADMIN", "PERSONNEL", "VIEWER"];
  function verifyCurrentSession(req) {
    const session = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
    if (session.username && !store.auth.users.some((user) => user.username === session.username && user.role === session.role)) {
      return { ...session, valid: false };
    }
    return session;
  }
  function requireSessionRole(allowedRoles) {
    return (req, res, next) => {
      const verified = verifyCurrentSession(req);
      if (!verified.valid || !verified.role) {
        res.status(401).json({
          ok: false,
          error: "Authentication required. Sign in to access this operation."
        });
        return;
      }
      if (!allowedRoles.includes(verified.role)) {
        res.status(403).json({
          ok: false,
          role: verified.role,
          error: `Forbidden: role ${verified.role} cannot access this resource (requires ${allowedRoles.join(" or ")}).`
        });
        return;
      }
      if (req.method === "GET") res.setHeader("Cache-Control", "private, no-store");
      res.locals.actorRole = verified.role;
      res.locals.actorUsername = verified.username;
      res.locals.displayName = verified.displayName;
      next();
    };
  }
  function requireSessionOrAgent(allowedRoles) {
    return (req, res, next) => {
      const verified = verifyCurrentSession(req);
      if (verified.valid && verified.role) {
        if (!allowedRoles.includes(verified.role)) {
          res.status(403).json({
            ok: false,
            role: verified.role,
            error: `Forbidden: role ${verified.role} cannot perform this action.`
          });
          return;
        }
        res.locals.actorRole = verified.role;
        next();
        return;
      }
      const configuredAgentToken = (appEnv.RHIZOGUARD_AGENT_TOKEN ?? "").trim();
      if (configuredAgentToken && verifyAgentBearerToken(req.headers.authorization, configuredAgentToken)) {
        res.locals.actorRole = "ADMIN";
        next();
        return;
      }
      res.status(401).json({
        ok: false,
        error: "Unauthorized: sign in as Ranger or Admin (or supply RHIZOGUARD_AGENT_TOKEN)."
      });
    };
  }
  function resolveRequestOrigin(req) {
    const appUrl = (process.env.APP_URL ?? "").trim();
    if (appUrl && appUrl.startsWith("http") && !appUrl.includes("MY_APP_URL")) {
      return appUrl.replace(/\/+$/, "");
    }
    const proto = req.protocol || "http";
    const host = req.get("host") || `localhost:${port}`;
    return `${proto}://${host}`;
  }
  app2.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "rhizoguard",
      runtime: isServerless ? "serverless" : "node",
      site: "Tawsan Mangrove Forest Ecopark",
      station_id: store.deviceStatus.device_id,
      device_status: store.deviceStatus,
      last_synced_at: store.lastSyncedAt
    });
  });
  app2.get("/api/events/stream", requireSessionRole(readRoles), (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "private, no-store, no-transform");
    if (!isServerless) {
      res.setHeader("Connection", "keep-alive");
    }
    res.flushHeaders?.();
    res.write(
      `event: connected
data: ${JSON.stringify({
        station_id: store.deviceStatus.device_id,
        status: store.deviceStatus.status,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      })}

`
    );
    if (isServerless) {
      res.end();
      return;
    }
    sseClients.set(res, req);
    const keepAlive = setInterval(() => {
      if (!verifyCurrentSession(req).valid) {
        res.end();
        return;
      }
      try {
        res.write(": keepalive\n\n");
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25e3);
    req.on("close", () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });
  app2.get("/api/ai/capabilities", (_req, res) => {
    res.json(getAiCapabilities(appEnv));
  });
  app2.get("/api/openapi.json", (req, res) => {
    const origin = resolveRequestOrigin(req);
    res.json(buildOpenApiSpec(origin));
  });
  app2.get("/api/ai/tools", (req, res) => {
    const origin = resolveRequestOrigin(req);
    const capabilities = getAiCapabilities(appEnv);
    res.json({
      models: {
        gemini_4_hydrogen: capabilities.providers.find((p) => p.id === "gemini-4-hydrogen")?.model ?? "gemini-4-hydrogen",
        gpt_astra: capabilities.providers.find((p) => p.id === "gpt-astra")?.model,
        claude_opus_5_5: capabilities.providers.find((p) => p.id === "claude-opus-5.5")?.model ?? "claude-opus-5-5"
      },
      openai_tools: buildOpenAiToolsSchema(),
      anthropic_tools: buildAnthropicToolsSchema(),
      mcp: {
        protocol_version: "2024-11-05",
        endpoint: `${origin}/api/ai/mcp`,
        transport: "http-json-rpc",
        claude_config_example: {
          mcpServers: {
            rhizoguard: {
              url: `${origin}/api/ai/mcp`
            }
          }
        }
      }
    });
  });
  app2.get("/api/ai/context", requireSessionOrAgent(readRoles), (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.json(buildAgentContextPayload(store));
  });
  app2.post("/api/ai/analyze", requireSessionOrAgent(["ADMIN", "PERSONNEL"]), async (req, res) => {
    const parsed = validateAnalyzeInput(req.body);
    if (!parsed.ok || !parsed.data) {
      res.status(400).json({ ok: false, error: parsed.error ?? "Invalid analysis request." });
      return;
    }
    const result = await dispatchProviderInference(store, parsed.data, appEnv);
    res.json(result);
  });
  app2.post("/api/ai/mcp", requireAgentAuth, (req, res) => {
    const { status, body } = handleMcpJsonRpc(req.body, store);
    saveMonitoringState();
    res.status(status).json(body);
  });
  function accountStorageError(res, error) {
    console.error("RhizoGuard account database error:", error);
    res.status(503).json({ ok: false, error: "Account storage is unavailable. Please try again." });
  }
  app2.use("/api/auth", (_req, res, next) => {
    try {
      if (authDatabase) {
        store.auth = authDatabase.read();
        if (configuredSessionSecret) store.auth.sessionSecret = configuredSessionSecret;
      }
    } catch (error) {
      accountStorageError(res, error);
      return;
    }
    next();
  });
  function sendAuthChange(res, change) {
    const previousAuth = store.auth;
    const previousAuditLogs = store.auditLogs;
    try {
      const result = authDatabase ? authDatabase.write((state) => {
        store.auth = state;
        if (configuredSessionSecret) store.auth.sessionSecret = configuredSessionSecret;
        return change();
      }) : change();
      if (result.ok) saveMonitoringState();
      res.status(result.status).json(result);
    } catch (error) {
      store.auth = previousAuth;
      store.auditLogs = previousAuditLogs;
      accountStorageError(res, error);
    }
  }
  function loadNotificationAccount(_req, res, next) {
    try {
      const { actorUsername } = res.locals;
      const auth = authDatabase?.read() ?? store.auth;
      store.auth.stationContacts = auth.stationContacts;
      res.locals.notificationAccount = auth.users.find((account) => account.username === actorUsername);
      next();
    } catch (error) {
      accountStorageError(res, error);
    }
  }
  app2.get("/api/auth/notification-profile", requireSessionRole(["ADMIN", "PERSONNEL"]), loadNotificationAccount, (_req, res) => {
    const account = res.locals.notificationAccount;
    if (!account) {
      res.status(403).json({ ok: false, error: "Sign in with an individual staff account to manage notification contacts." });
      return;
    }
    res.json({ ok: true, contacts: account.contacts ?? null });
  });
  app2.patch("/api/auth/notification-profile", requireSessionRole(["ADMIN", "PERSONNEL"]), (req, res) => {
    const contacts = validateAccountContacts(req.body ?? {});
    if (!contacts.ok) {
      res.status(400).json(contacts);
      return;
    }
    sendAuthChange(res, () => {
      const account = store.auth.users.find((user) => user.username === res.locals.actorUsername);
      if (!account) return { ok: false, status: 403, error: "Sign in with an individual staff account." };
      const assigned = getStationId(account.contacts?.stationId);
      if (assigned && assigned !== contacts.contacts.stationId) {
        return { ok: false, status: 403, error: "Ask an Admin to change your assigned station." };
      }
      account.contacts = contacts.contacts;
      return { ok: true, status: 200, contacts: account.contacts };
    });
  });
  app2.get("/api/auth/status", (_req, res) => {
    res.json({
      ok: true,
      ...getAuthStatus(store, appEnv)
    });
  });
  app2.post("/api/auth/register", (req, res) => {
    sendAuthChange(res, () => {
      const verified = verifyCurrentSession(req);
      const actorRole = verified.valid && verified.role === "ADMIN" ? "ADMIN" : void 0;
      return registerUserAccount(store, req.body, appEnv, actorRole);
    });
  });
  app2.post("/api/auth/setup", (req, res) => {
    sendAuthChange(res, () => claimInitialPasscode(store, req.body, appEnv));
  });
  app2.post("/api/auth/login", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (typeof body.username === "string" && body.username.trim().length > 0) {
      const result2 = authenticateAccountLogin(store, body);
      if (result2.ok) saveMonitoringState();
      res.status(result2.status).json(result2);
      return;
    }
    const result = authenticateRoleLogin(store, body, appEnv);
    if (result.ok) saveMonitoringState();
    res.status(result.status).json(result);
  });
  app2.post("/api/auth/logout", (req, res) => {
    const result = recordLogoutAudit(store, req.headers.authorization);
    if (result.logged) {
      saveMonitoringState();
      broadcastSseEvent("audit_updated", { entry: result.entry });
    }
    res.json({ ok: true, logged: result.logged, auditLogs: store.auditLogs });
  });
  app2.get("/api/auth/accounts", requireSessionRole(["ADMIN"]), (_req, res) => {
    res.json({ ok: true, accounts: listRegisteredAccounts(store) });
  });
  function canManageStaffContacts(username) {
    return username === void 0 || store.auth.users.some((user) => user.username === username && user.role === "ADMIN");
  }
  function readStationContacts(stationId) {
    return store.auth.stationContacts?.[stationId] ?? [];
  }
  app2.get("/api/auth/stations/:stationId/contacts", requireSessionRole(["ADMIN"]), (req, res) => {
    if (!canManageStaffContacts(res.locals.actorUsername)) {
      res.status(403).json({ ok: false, error: "Admin access is required to manage station contacts." });
      return;
    }
    const stationId = getStationId(req.params.stationId);
    if (!stationId) {
      res.status(404).json({ ok: false, error: "Station not found." });
      return;
    }
    const contacts = readStationContacts(stationId);
    res.json({ ok: true, contacts, revision: stationContactRevision(contacts) });
  });
  app2.patch("/api/auth/stations/:stationId/contacts", requireSessionRole(["ADMIN"]), (req, res) => {
    const stationId = getStationId(req.params.stationId);
    if (!stationId) {
      res.status(404).json({ ok: false, error: "Station not found." });
      return;
    }
    const parsed = validateStationContacts(req.body?.contacts);
    if (!parsed.ok) {
      res.status(400).json(parsed);
      return;
    }
    sendAuthChange(res, () => {
      if (!canManageStaffContacts(res.locals.actorUsername)) {
        return { ok: false, status: 403, error: "Admin access is required to manage station contacts." };
      }
      if (req.body?.revision !== stationContactRevision(readStationContacts(stationId))) {
        return { ok: false, status: 409, error: "The station contacts changed. Reload the list before saving." };
      }
      store.auth.stationContacts = { ...store.auth.stationContacts, [stationId]: parsed.contacts };
      appendAuditLog(
        store,
        "ADMIN",
        "UPDATE_STATION_CONTACTS",
        stationId,
        "Updated the station alert contact list.",
        res.locals.displayName,
        res.locals.actorUsername
      );
      return { ok: true, status: 200, contacts: parsed.contacts, revision: stationContactRevision(parsed.contacts) };
    });
  });
  app2.get("/api/auth/accounts/:accountId/notification-profile", requireSessionRole(["ADMIN"]), (req, res) => {
    if (!canManageStaffContacts(res.locals.actorUsername)) {
      res.status(403).json({ ok: false, error: "Admin access is required to view staff contacts." });
      return;
    }
    const account = store.auth.users.find((user) => user.id === req.params.accountId);
    if (!account) {
      res.status(404).json({ ok: false, error: "Staff account not found." });
      return;
    }
    res.json({ ok: true, contacts: account.contacts ?? null });
  });
  app2.patch("/api/auth/accounts/:accountId/notification-profile", requireSessionRole(["ADMIN"]), (req, res) => {
    const contacts = validateAccountContacts(req.body ?? {});
    if (!contacts.ok) {
      res.status(400).json(contacts);
      return;
    }
    sendAuthChange(res, () => {
      if (!canManageStaffContacts(res.locals.actorUsername)) {
        return { ok: false, status: 403, error: "Admin access is required to edit staff contacts." };
      }
      const account = store.auth.users.find((user) => user.id === req.params.accountId);
      if (!account) return { ok: false, status: 404, error: "Staff account not found." };
      account.contacts = contacts.contacts;
      appendAuditLog(
        store,
        "ADMIN",
        "AUTH_UPDATE_CONTACTS",
        account.id,
        "Updated notification contacts for " + account.displayName + ".",
        res.locals.displayName,
        res.locals.actorUsername
      );
      return { ok: true, status: 200, contacts: account.contacts };
    });
  });
  app2.patch("/api/auth/accounts/:accountId/role", requireSessionRole(["ADMIN"]), (req, res) => {
    const accountId = String(req.params.accountId ?? "");
    sendAuthChange(res, () => updateAccountRoleByAdmin(store, accountId, req.body));
  });
  app2.get("/api/auth/me", (req, res) => {
    const verified = verifyCurrentSession(req);
    if (!verified.valid || !verified.role) {
      res.status(401).json({ ok: false, error: "Session expired or invalid." });
      return;
    }
    res.json({
      ok: true,
      role: verified.role,
      displayName: verified.displayName,
      landingTab: verified.landingTab,
      expiresAt: verified.expiresAt
    });
  });
  app2.post("/api/auth/ranger-passcode", requireSessionRole(["ADMIN"]), (req, res) => {
    sendAuthChange(res, () => updateRangerPasscodeByAdmin(store, req.body, appEnv));
  });
  app2.get("/api/telemetry/state", requireSessionRole(readRoles), (_req, res) => {
    res.json({
      ok: true,
      readings: store.readings,
      captures: store.captures,
      deletedCaptureIds: [...store.deletedCaptureIds],
      alerts: store.alerts,
      calibration: store.calibration,
      thresholds: store.thresholds,
      auditLogs: res.locals.actorRole === "ADMIN" ? store.auditLogs : [],
      deviceStatus: store.deviceStatus,
      stationDevices: store.stationDevices,
      fieldMode,
      lastSyncedAt: store.lastSyncedAt
    });
  });
  app2.get("/api/telemetry/archive/:kind", requireSessionRole(readRoles), (req, res) => {
    if (!researchArchive) {
      res.status(503).json({ ok: false, error: "The research archive requires a Node deployment with persistent storage." });
      return;
    }
    const { kind } = req.params;
    const { from, through, station, offset } = req.query;
    const at = from === void 0 ? 0 : stationDayStart(String(from));
    const until = through === void 0 ? 864e13 : stationDayStart(String(through)) + DAY_MS;
    const stationId = station === void 0 ? "" : getStationId(station);
    const start = offset === void 0 ? 0 : Number(offset);
    if (!["readings", "captures", "alerts"].includes(kind) || !Number.isFinite(at) || !Number.isFinite(until) || at >= until || stationId === void 0 || !Number.isSafeInteger(start) || start < 0) {
      res.status(400).json({ ok: false, error: "Choose a valid record type, station and date range." });
      return;
    }
    const limit = kind === "captures" ? 8 : 40;
    const result = researchArchive.list(kind, at, until, stationId, start, limit);
    res.json({ ok: true, records: result.records, nextOffset: result.hasMore ? start + limit : null });
  });
  app2.get("/api/telemetry/evidence/:captureId/:detail?", requireSessionRole(readRoles), (req, res) => {
    const id = req.params.captureId;
    const capture = store.deletedCaptureIds.has(id) ? void 0 : store.captures.find((item) => item.id === id) ?? researchArchive?.find("captures", id);
    if (!capture) {
      res.status(404).json({ ok: false, error: "This sighting is unavailable." });
      return;
    }
    if (req.params.detail === "water") {
      const end = Date.parse(capture.timestamp);
      const start = end - 3 * 60 * 60 * 1e3;
      const archived = researchArchive?.list("readings", start, end + 1, capture.station_id, 0, 720).records ?? [];
      const recent = store.readings.filter((reading) => {
        const at = Date.parse(reading.timestamp);
        return reading.station_id === capture.station_id && at >= start && at <= end;
      });
      const readings = [...new Map([...archived, ...recent].map((reading) => [reading.id, reading])).values()];
      res.json({ ok: true, readings });
      return;
    }
    res.json({ ok: true, capture });
  });
  const recentDispatches = /* @__PURE__ */ new Map();
  const inFlightAlerts = /* @__PURE__ */ new Set();
  const acceptedContacts = /* @__PURE__ */ new Map();
  function deliveryKey(alert, channel, address) {
    return createHash2("sha256").update(JSON.stringify([alert.station_id, alert.id, channel, address])).digest("hex");
  }
  async function dispatchNewGatewayAlerts(alerts) {
    if (appEnv.RHIZOGUARD_AUTO_NOTIFY !== "true" || !researchArchive) return;
    for (const alert of alerts) {
      const station = getStationId(alert.station_id);
      const age = Date.now() - Date.parse(alert.timestamp);
      const eligible = alert.severity === "critical" || appEnv.RHIZOGUARD_AUTO_NOTIFY_WARNINGS === "true" && alert.severity === "warning";
      if (!station || !eligible || !(age >= -6e4 && age <= 6e5)) continue;
      const alertKey = station + ":" + alert.id;
      if (inFlightAlerts.has(alertKey)) continue;
      inFlightAlerts.add(alertKey);
      try {
        const contacts = readStationContacts(station);
        const records = await Promise.all(contacts.flatMap((contact, index) => {
          const providers = createAlertDelivery(appEnv, alert, contact);
          return ALERT_CHANNELS.flatMap((channel) => {
            const request = providers[channel];
            const address = channel === "Email" ? contact.gmail : contact.phone;
            const key = deliveryKey(alert, channel, address);
            if (!request || !researchArchive.claimDelivery(key)) return [];
            return [sendAlertChannel(alert.id, channel, request, "Station contact " + (index + 1)).then((record) => {
              researchArchive.completeDelivery(key, JSON.stringify(record));
              return record;
            })];
          });
        }));
        if (!records.length) continue;
        const currentAlert = store.alerts.find((item) => item.id === alert.id) ?? alert;
        currentAlert.notifications = [...records, ...currentAlert.notifications];
        appendAuditLog(
          store,
          "ADMIN",
          "AUTO_DISPATCH_LGU_CONTACTS",
          alert.id,
          records.map((record) => record.channel + ": " + record.status).join(", "),
          "Station gateway"
        );
        saveMonitoringState({ alerts: [currentAlert] });
        broadcastSseEvent("alert_notification", { alertId: alert.id });
      } finally {
        inFlightAlerts.delete(alertKey);
      }
    }
  }
  function queueGatewayAlerts(alerts) {
    void dispatchNewGatewayAlerts(alerts).catch((error) => {
      console.error("RhizoGuard automatic notification could not finish:", error instanceof Error ? error.message : "Unknown error");
    });
  }
  app2.post("/api/telemetry/alerts/:alertId/notify", requireSessionRole(["ADMIN", "PERSONNEL"]), loadNotificationAccount, async (req, res) => {
    const account = res.locals.notificationAccount;
    if (!account) {
      res.status(403).json({ ok: false, error: "Sign in with an individual staff account to send alerts." });
      return;
    }
    const alert = store.alerts.find((item) => item.id === req.params.alertId);
    if (!alert) {
      res.status(404).json({ ok: false, error: "This alert is unavailable on the server. Refresh Alerts and try again." });
      return;
    }
    const stationId = getStationId(alert.station_id);
    if (!stationId) {
      res.status(409).json({ ok: false, error: "This alert has no fixed source station. Station alerts must come from Station 01 or Station 02." });
      return;
    }
    const contacts = readStationContacts(stationId);
    if (!contacts.length) {
      res.status(409).json({
        ok: false,
        missingStationContacts: stationId,
        error: "Add a contact for " + stationId + " in Devices & setup \u2192 Station contacts before sending this alert."
      });
      return;
    }
    const requestedChannel = req.body?.channel;
    const channels = ALERT_CHANNELS.filter((channel) => requestedChannel === void 0 || channel === requestedChannel);
    if (!channels.length) {
      res.status(400).json({ ok: false, error: "Choose Email or SMS." });
      return;
    }
    const targets = contacts.flatMap((contact, index) => {
      const delivery = createAlertDelivery(appEnv, alert, contact, getStationId(account.contacts?.stationId));
      return channels.map((channel) => {
        const address = channel === "Email" ? contact.gmail : contact.phone;
        return {
          key: channel + ":" + address,
          channel,
          address,
          name: contact.name,
          label: "Station contact " + (index + 1),
          request: delivery[channel]
        };
      });
    });
    const now = Date.now();
    for (const [key, expiresAt] of recentDispatches) {
      if (expiresAt <= now) recentDispatches.delete(key);
    }
    for (const [key, entry] of acceptedContacts) {
      if (entry.expiresAt <= now && !inFlightAlerts.has(key)) acceptedContacts.delete(key);
    }
    const alertKey = stationId + ":" + alert.id;
    const prior = acceptedContacts.get(alertKey)?.records ?? /* @__PURE__ */ new Map();
    for (const target of targets) {
      const saved = researchArchive?.deliveryOutcome(deliveryKey(alert, target.channel, target.address));
      if (typeof saved === "string") {
        const record = JSON.parse(saved);
        if (record.status === "Sent") prior.set(target.key, record);
      }
    }
    const pending = targets.flatMap((target) => target.request && !prior.has(target.key) ? [{ ...target, request: target.request }] : []);
    if (inFlightAlerts.has(alertKey) || pending.length && recentDispatches.has(account.id)) {
      res.status(429).json({ ok: false, error: "A notification was just requested. Wait 30 seconds and try again." });
      return;
    }
    inFlightAlerts.add(alertKey);
    if (pending.length) recentDispatches.set(account.id, now + 3e4);
    try {
      const attempts = await Promise.all(pending.map(async (target) => ({
        key: target.key,
        record: await sendAlertChannel(alert.id, target.channel, target.request, target.label)
      })));
      const records = attempts.map((attempt) => attempt.record);
      for (const { key, record } of attempts) {
        if (record.status === "Sent") prior.set(key, record);
      }
      if (records.length) {
        acceptedContacts.set(alertKey, { expiresAt: now + 10 * 6e4, records: prior });
        const currentAlert = store.alerts.find((item) => item.id === alert.id);
        if (currentAlert) currentAlert.notifications = [...records, ...currentAlert.notifications];
        appendAuditLog(
          store,
          account.role,
          "DISPATCH_LGU_CONTACTS",
          alert.id,
          records.map((record) => record.channel + ": " + record.status).join(", "),
          account.displayName,
          account.username
        );
        store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
        saveMonitoringState();
        broadcastSseEvent("alert_notification", { alertId: alert.id });
      }
      const drafts = targets.filter((target) => !prior.has(target.key)).map(({ channel, address, name }) => ({ channel, address, name }));
      const accepted = targets.flatMap((target) => {
        const record = prior.get(target.key);
        return record ? [record] : [];
      });
      res.json({ ok: true, records: [...records.filter((record) => record.status === "Failed"), ...accepted], drafts });
    } finally {
      inFlightAlerts.delete(alertKey);
    }
  });
  app2.get("/api/telemetry/audit", requireSessionRole(["ADMIN"]), (_req, res) => {
    res.json({ ok: true, auditLogs: store.auditLogs });
  });
  app2.post("/api/telemetry/sync", requireSessionRole(["ADMIN"]), (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object") {
      res.status(400).json({ ok: false, error: "Invalid telemetry sync payload." });
      return;
    }
    const hasLiveGateway = fieldMode || Object.values(store.stationDevices).some((device) => device.firmware_mode === "GATEWAY_READY");
    if (!hasLiveGateway && Array.isArray(body.readings) && body.readings.length > 0) {
      store.readings = body.readings.slice(-96);
    }
    if (!hasLiveGateway && Array.isArray(body.captures) && body.captures.length > 0) {
      const incoming = body.captures.filter((capture) => !store.deletedCaptureIds.has(capture.id));
      if (incoming.length > 0) {
        const seen = new Set(incoming.map((capture) => capture.id));
        const serverOnlyUploads = store.captures.filter(
          (capture) => !seen.has(capture.id) && Boolean(capture.uploaded_by_role)
        );
        store.captures = [...serverOnlyUploads, ...incoming].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 60);
      }
    }
    if (!hasLiveGateway && Array.isArray(body.alerts)) {
      const byId = new Map(store.alerts.map((alert) => [alert.id, alert]));
      store.alerts = body.alerts.filter((alert) => !alert.capture_id || !store.deletedCaptureIds.has(alert.capture_id)).slice(0, 100).map((alert) => {
        const incoming = Array.isArray(alert.notifications) ? alert.notifications : [];
        const serverRecords = byId.get(alert.id)?.notifications ?? [];
        const acknowledged = new Set(incoming.filter((record) => record.status === "Acknowledged").map((record) => record.id));
        const contacts = serverRecords.filter((record) => record.channel === "Email" || record.channel === "SMS").map((record) => record.status === "Sent" && acknowledged.has(record.id) ? { ...record, status: "Acknowledged" } : record);
        const other = incoming.filter((record) => record.channel !== "Email" && record.channel !== "SMS");
        return { ...alert, notifications: [...contacts, ...other] };
      });
    }
    if (body.calibration && typeof body.calibration === "object") {
      store.calibration = body.calibration;
    }
    if (body.thresholds && typeof body.thresholds === "object") {
      store.thresholds = body.thresholds;
    }
    if (Array.isArray(body.auditLogs)) {
      const existingIds = new Set(store.auditLogs.map((a) => a.id));
      const incomingLogs = body.auditLogs.filter(
        (a) => a && typeof a.id === "string" && !existingIds.has(a.id)
      );
      store.auditLogs = [...store.auditLogs, ...incomingLogs].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 120);
    }
    if (!hasLiveGateway && body.deviceStatus && typeof body.deviceStatus === "object") {
      store.deviceStatus = body.deviceStatus;
    }
    store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
    saveMonitoringState();
    res.json({ ok: true, lastSyncedAt: store.lastSyncedAt });
  });
  app2.post(
    "/api/captures/analyze-photo",
    requireSessionRole(["ADMIN", "PERSONNEL"]),
    loadNotificationAccount,
    async (req, res) => {
      const account = res.locals.notificationAccount;
      const result = await predictMangrovePhotoWithAi(store, req.body, appEnv, void 0, getStationId(account?.contacts?.stationId));
      res.status(result.status).json(result);
    }
  );
  app2.post(
    "/api/captures/upload",
    requireSessionRole(["ADMIN", "PERSONNEL"]),
    loadNotificationAccount,
    async (req, res) => {
      const actorRole = res.locals.actorRole ?? "PERSONNEL";
      const actorName = typeof res.locals.displayName === "string" && res.locals.displayName.trim() ? res.locals.displayName.trim() : actorRole === "ADMIN" ? "Site Admin" : "Field Ranger";
      const account = res.locals.notificationAccount;
      const requestedStation = req.body?.stationId;
      const selectedStation = getStationId(requestedStation);
      if (requestedStation !== void 0 && !selectedStation) {
        res.status(400).json({ ok: false, error: "Choose Station 01 or Station 02 for this photo." });
        return;
      }
      const stationId = selectedStation ?? getStationId(account?.contacts?.stationId);
      if (account && !stationId) {
        res.status(409).json({ ok: false, error: "Choose the station where the photo was taken before saving the sighting." });
        return;
      }
      const result = await registerUploadedPlantCapture(store, req.body, actorRole, actorName, appEnv, stationId);
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveMonitoringState();
      broadcastSseEvent("capture_uploaded", { capture: result.capture });
      if (result.newAlert) {
        broadcastSseEvent("alert_created", { alert: result.newAlert });
      }
      broadcastSseEvent("audit_updated", {});
      res.status(result.status).json({
        ok: true,
        capture: result.capture,
        aiAnalysis: result.aiAnalysis,
        aiAssessment: result.aiAssessment,
        newAlert: result.newAlert,
        auditLogs: store.auditLogs
      });
    }
  );
  app2.patch(
    "/api/captures/:captureId",
    requireSessionRole(["ADMIN", "PERSONNEL"]),
    async (req, res) => {
      const captureId = String(req.params.captureId ?? "");
      const actorRole = res.locals.actorRole ?? "PERSONNEL";
      const actorName = typeof res.locals.displayName === "string" && res.locals.displayName.trim() ? res.locals.displayName.trim() : actorRole === "ADMIN" ? "Site Admin" : "Field Ranger";
      const result = await updateUploadedPlantCapture(
        store,
        captureId,
        req.body,
        actorRole,
        actorName,
        appEnv
      );
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveMonitoringState();
      broadcastSseEvent("capture_updated", { capture: result.capture });
      broadcastSseEvent("audit_updated", {});
      res.status(result.status).json({
        ok: true,
        capture: result.capture,
        aiAnalysis: result.aiAnalysis,
        auditLogs: store.auditLogs
      });
    }
  );
  app2.delete(
    "/api/captures/:captureId",
    requireSessionRole(["ADMIN", "PERSONNEL"]),
    (req, res) => {
      const captureId = String(req.params.captureId ?? "");
      if (store.deletedCaptureIds.has(captureId)) {
        res.json({ ok: true, deletedId: captureId, auditLogs: store.auditLogs });
        return;
      }
      const actorRole = res.locals.actorRole ?? "PERSONNEL";
      const actorName = typeof res.locals.displayName === "string" && res.locals.displayName.trim() ? res.locals.displayName.trim() : actorRole === "ADMIN" ? "Site Admin" : "Field Ranger";
      if (captureDeletions && store.captures.some((capture) => capture.id === captureId)) {
        try {
          captureDeletions.record(captureId);
        } catch (error) {
          console.error("RhizoGuard could not save capture deletion:", error);
          res.status(503).json({ ok: false, error: "The removal could not be saved. Please try again." });
          return;
        }
      }
      const result = deleteUploadedPlantCapture(store, captureId, actorRole, actorName);
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveMonitoringState();
      broadcastSseEvent("capture_deleted", { captureId: result.deletedId });
      broadcastSseEvent("audit_updated", {});
      res.status(result.status).json({
        ok: true,
        deletedId: result.deletedId,
        auditLogs: store.auditLogs
      });
    }
  );
  app2.post("/api/telemetry/thresholds", requireSessionRole(["ADMIN"]), (req, res) => {
    const actorRole = res.locals.actorRole ?? "ADMIN";
    const result = updateThresholdsWithAudit(store, actorRole, req.body);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    saveMonitoringState();
    broadcastSseEvent("thresholds_updated", { thresholds: result.thresholds });
    res.json({ ok: true, thresholds: result.thresholds, auditLogs: store.auditLogs });
  });
  app2.post("/api/ingest/readings", requireDeviceKey, (req, res) => {
    if (!getStationId(req.body?.station_id)) {
      res.status(400).json({ ok: false, error: "Choose Station 01 or Station 02." });
      return;
    }
    const result = ingestBatchReadings(store, req.body);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    saveMonitoringState({ readings: result.readings, alerts: result.newAlerts });
    queueGatewayAlerts(result.newAlerts);
    broadcastSseEvent("readings_ingested", {
      ingestedCount: result.ingestedCount,
      deviceStatus: store.deviceStatus,
      newAlertsCount: result.newAlerts.length
    });
    res.json(result);
  });
  app2.post("/api/ingest/captures", requireDeviceKey, (req, res) => {
    const stationId = getStationId(req.body?.station_id);
    const image = sanitizeUploadedImageSource(req.body?.image_url);
    if (!stationId || !image.valid) {
      res.status(400).json({ ok: false, error: "A fixed station and a valid capture image are required." });
      return;
    }
    if (typeof req.body.id === "string" && store.deletedCaptureIds.has(req.body.id)) {
      res.status(410).json({ ok: false, error: "This capture was already removed." });
      return;
    }
    const existing = typeof req.body.id === "string" ? researchArchive?.find("captures", req.body.id) : void 0;
    if (existing) {
      if (existing.station_id !== stationId) {
        res.status(409).json({ ok: false, error: "This capture ID belongs to another station." });
        return;
      }
      res.json({ ok: true, capture: existing });
      return;
    }
    const result = registerCaptureStub(store, { ...req.body, station_id: stationId, image_url: image.imageUrl });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    saveMonitoringState();
    broadcastSseEvent("capture_registered", { capture: result.capture });
    res.json(result);
  });
  app2.post("/api/ingest/assessments", requireDeviceKey, (req, res) => {
    const result = recordAiAssessment(store, req.body);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    saveMonitoringState();
    broadcastSseEvent("assessment_recorded", { capture: result.capture });
    res.json(result);
  });
  app2.post("/api/ingest/detections", requireDeviceKey, (req, res) => {
    const result = recordDetections(store, req.body);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    saveMonitoringState();
    queueGatewayAlerts(result.alerts ?? []);
    broadcastSseEvent("detection_recorded", { capture: result.capture, alert: result.alert });
    res.json(result);
  });
  app2.post("/api/devices/heartbeat", requireDeviceKey, (req, res) => {
    const result = processHeartbeat(store, req.body);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: "Choose Station 01 or Station 02." });
      return;
    }
    saveMonitoringState();
    broadcastSseEvent("device_heartbeat", result.deviceStatus);
    res.json(result);
  });
  app2.post("/api/devices/offline", requireSessionRole(["ADMIN"]), (req, res) => {
    const actorRole = res.locals.actorRole ?? "ADMIN";
    const reason = typeof req.body?.reason === "string" && req.body.reason.trim() ? req.body.reason.trim().slice(0, 200) : "Simulated missed Raspberry Pi 5 gateway heartbeat";
    const result = markDeviceOffline(store, actorRole, reason);
    saveMonitoringState();
    broadcastSseEvent("device_offline", result);
    res.json(result);
  });
  app2.post("/api/telemetry/ingest", requireAgentAuth, (req, res) => {
    const result = ingestServerPacket(store, req.body);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    saveMonitoringState();
    if (getStationId(result.reading?.station_id)) queueGatewayAlerts(result.newAlerts ?? []);
    broadcastSseEvent("telemetry_ingested", {
      readingId: result.reading?.id,
      captureId: result.capture?.id,
      alertsCount: result.newAlerts?.length ?? 0
    });
    res.json(result);
  });
  app2.post(
    "/api/telemetry/alerts/:alertId/acknowledge",
    requireSessionOrAgent(["ADMIN", "PERSONNEL"]),
    (req, res) => {
      const actorRole = res.locals.actorRole ?? "PERSONNEL";
      const alertId = String(req.params.alertId ?? "");
      const target = store.alerts.find((a) => a.id === alertId);
      if (!target) {
        res.status(404).json({ ok: false, error: `Alert ${alertId} not found.` });
        return;
      }
      target.acknowledged = true;
      appendAuditLog(store, actorRole, "ACKNOWLEDGE_ALERT", alertId, `Acknowledged "${target.title}".`);
      store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
      saveMonitoringState();
      broadcastSseEvent("alert_acknowledged", { alertId });
      res.json({ ok: true, alert: target });
    }
  );
  app2.post(
    "/api/telemetry/captures/:captureId/verify",
    requireSessionOrAgent(["ADMIN", "PERSONNEL"]),
    (req, res) => {
      const actorRole = res.locals.actorRole ?? "PERSONNEL";
      const captureId = String(req.params.captureId ?? "");
      const body = req.body ?? {};
      const status = body.verification_status;
      const validStatuses = [
        "Unverified",
        "Confirmed Threat",
        "False Positive",
        "Resolved"
      ];
      if (!validStatuses.includes(status)) {
        res.status(400).json({ ok: false, error: "Invalid verification_status value." });
        return;
      }
      const target = store.captures.find((c) => c.id === captureId);
      if (!target) {
        res.status(404).json({ ok: false, error: `Capture ${captureId} not found.` });
        return;
      }
      target.verification_status = status;
      if (typeof body.notes === "string") {
        target.verification_notes = body.notes.slice(0, 400);
      }
      store.alerts = store.alerts.map(
        (a) => a.capture_id === captureId ? {
          ...a,
          verification_status: status,
          acknowledged: status !== "Unverified" ? true : a.acknowledged
        } : a
      );
      appendAuditLog(
        store,
        actorRole,
        "VERIFY_CAPTURE",
        captureId,
        `Marked capture ${captureId} as ${status}.`
      );
      store.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
      saveMonitoringState();
      broadcastSseEvent("capture_verified", { captureId, status });
      res.json({ ok: true, capture: target });
    }
  );
  return { app: app2, store, broadcastSseEvent, saveMonitoringState };
}

// src/server/vercelHandler.ts
var { app } = createRhizoGuardApp({ isServerless: true });
function normalizeVercelRequestUrl(rawUrl) {
  const urlStr = typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : "/api/health";
  try {
    const parsed = new URL(urlStr, "http://localhost");
    const decodedPath = decodeURIComponent(parsed.pathname);
    if (decodedPath === "/api/[...path]" || decodedPath === "/api/[...path]/") {
      const catchAllSegments = [
        ...parsed.searchParams.getAll("...path"),
        ...parsed.searchParams.getAll("path")
      ].filter((seg) => seg.length > 0);
      parsed.searchParams.delete("...path");
      parsed.searchParams.delete("path");
      const joined = catchAllSegments.join("/");
      const qs = parsed.searchParams.toString();
      return `/api/${joined}${qs ? `?${qs}` : ""}`;
    }
    if (!decodedPath.startsWith("/api")) {
      const qs = parsed.searchParams.toString();
      return `/api${decodedPath.startsWith("/") ? "" : "/"}${decodedPath}${qs ? `?${qs}` : ""}`;
    }
    return urlStr;
  } catch {
    return urlStr.startsWith("/api") ? urlStr : `/api${urlStr.startsWith("/") ? "" : "/"}${urlStr}`;
  }
}
function handler(req, res) {
  req.url = normalizeVercelRequestUrl(req.url);
  app(req, res);
}
export {
  handler as default,
  normalizeVercelRequestUrl
};
