"""Scheduled camera and ESP32 MQTT uplink for one RhizoGuard station."""
import argparse
import base64
import io
import json
import logging
import math
import os
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

STATIONS = ("RHIZO-STN-01", "RHIZO-STN-02")
SENSORS = ("ph", "ec_ms_cm", "salinity_ppt", "water_temp_c", "water_level_cm")
LOG = logging.getLogger("rhizoguard")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args):
        return None


HTTP = build_opener(NoRedirect())


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Spool:
    def __init__(self, filename):
        self.lock = threading.Lock()
        path = Path(filename).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("PRAGMA journal_mode = WAL")
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS queue (
                number INTEGER PRIMARY KEY, endpoint TEXT NOT NULL, payload TEXT NOT NULL,
                capture_id TEXT, failure TEXT
            )
        """)

    def append(self, entries, capture_id=None):
        with self.lock, self.db:
            self.db.executemany("INSERT INTO queue(endpoint,payload,capture_id) VALUES(?,?,?)", [
                (endpoint, json.dumps(payload, allow_nan=False), capture_id)
                for endpoint, payload in entries
            ])

    def flush(self, send, limit=10):
        for _ in range(limit):
            with self.lock:
                row = self.db.execute("""
                    SELECT number,endpoint,payload,capture_id FROM queue
                    WHERE failure IS NULL ORDER BY number LIMIT 1
                """).fetchone()
            if row is None:
                return
            number, endpoint, payload, capture_id = row
            try:
                send(endpoint, payload)
            except HTTPError as error:
                if error.code not in (400, 404, 409, 410, 413, 422):
                    raise
                with self.lock, self.db:
                    self.db.execute("UPDATE queue SET failure=? WHERE number=? OR capture_id=?",
                                    (f"HTTP {error.code}", number, capture_id))
                LOG.error("Queued record %d quarantined (HTTP %d)", number, error.code)
            else:
                with self.lock, self.db:
                    self.db.execute("DELETE FROM queue WHERE number=?", (number,))


def read_mqtt_packet(payload, station):
    item = json.loads(payload)
    if not isinstance(item, dict) or item.get("station_id") != station or not isinstance(item.get("id"), str) or not item["id"]:
        raise ValueError("Message needs this station ID and a stable packet ID")
    timestamp = datetime.fromisoformat(item["timestamp"].replace("Z", "+00:00"))
    if timestamp.tzinfo is None:
        raise ValueError("Measurement timestamp needs a UTC offset")
    values = item["esp32_sensors"]
    if any(isinstance(values[key], bool) or not isinstance(values[key], (int, float)) or
           not math.isfinite(values[key]) for key in SENSORS):
        raise ValueError("All five sensor values must be finite numbers")
    item["connection_type"] = "WIFI"
    return {"station_id": station, "readings": [item]}


def start_mqtt(args, spool):
    import paho.mqtt.client as mqtt

    topic = f"rhizoguard/{args.station}/readings"
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=args.station + "-gateway",
                         clean_session=False, manual_ack=True)
    if os.environ.get("RHIZOGUARD_MQTT_USER"):
        client.username_pw_set(os.environ["RHIZOGUARD_MQTT_USER"], os.environ.get("RHIZOGUARD_MQTT_PASSWORD"))

    def connected(_client, _userdata, _flags, reason, _properties):
        if reason == 0:
            client.subscribe(topic, qos=1)
        else:
            LOG.error("Broker rejected connection: %s", reason)

    def received(_client, _userdata, message):
        try:
            payload = read_mqtt_packet(message.payload, args.station)
            spool.append([("/api/ingest/readings", payload)])
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            LOG.warning("Discarded invalid MQTT message: %s", error)
        except sqlite3.Error:
            LOG.exception("Could not store MQTT message. Disconnecting before acknowledgement.")
            client.disconnect()
            return
        if message.qos:
            client.ack(message.mid, message.qos)

    client.on_connect = connected
    client.on_message = received
    client.connect_async(args.mqtt_host, args.mqtt_port)
    client.loop_start()
    return client


def capture_frame(camera, vision, spool, station):
    from PIL import Image

    captured_at = utc_now()
    buffer = io.BytesIO()
    camera.capture_file(buffer, format="jpeg")
    jpeg = buffer.getvalue()
    if len(jpeg) > 1_400_000:
        raise ValueError("Station JPEG exceeds the server capture limit")
    capture_id = f"{station}-{uuid.uuid4()}"
    capture = {
        "id": capture_id, "station_id": station, "timestamp": captured_at,
        "image_url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii"),
    }
    entries = [("/api/ingest/captures", capture)]
    if vision:
        try:
            with Image.open(io.BytesIO(jpeg)) as image:
                assessment, detections = vision.run(image)
            entries.extend([
                ("/api/ingest/assessments", {"capture_id": capture_id, **assessment}),
                ("/api/ingest/detections", {"capture_id": capture_id, **detections}),
            ])
        except Exception:
            LOG.exception("Vision failed. Queuing the original frame for human review.")
    spool.append(entries, capture_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--station", required=True, choices=STATIONS)
    parser.add_argument("--url", required=True, help="Node dashboard URL (HTTPS)")
    parser.add_argument("--spool", default="~/.local/share/rhizoguard/queue.sqlite")
    parser.add_argument("--mqtt-host", default="127.0.0.1")
    parser.add_argument("--mqtt-port", type=int, default=1883)
    parser.add_argument("--capture-seconds", type=int, default=300)
    parser.add_argument("--plant-weights")
    parser.add_argument("--no-camera", action="store_true")
    parser.add_argument("--no-person-model", action="store_true")
    parser.add_argument("--zone", type=float, nargs=4, default=[0, 0, 1, 1], metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"))
    args = parser.parse_args()
    api_key = os.environ.get("RHIZOGUARD_DEVICE_API_KEY")
    if not api_key:
        parser.error("Set RHIZOGUARD_DEVICE_API_KEY in the gateway environment")
    url = urlsplit(args.url)
    if url.username or url.password or url.query or url.fragment or not url.hostname or (url.scheme != "https" and
            not (url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1"))):
        parser.error("Provide an HTTPS server URL (HTTP is allowed only for loopback tests)")
    left, top, right, bottom = args.zone
    if not (0 <= left < right <= 1 and 0 <= top < bottom <= 1) or args.capture_seconds < 5:
        parser.error("Use normalized zone bounds and a capture interval of at least five seconds")

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    spool = Spool(args.spool)
    client = start_mqtt(args, spool)
    camera = None
    vision = None

    def send(endpoint, json_payload):
        request = Request(args.url.rstrip("/") + endpoint, data=json_payload.encode("utf-8"),
                          headers={"Content-Type": "application/json", "x-device-api-key": api_key})
        with HTTP.open(request, timeout=8) as response:
            result = json.load(response)
            if not result.get("ok"):
                raise ValueError("RhizoGuard did not confirm the gateway packet")

    try:
        if not args.no_camera:
            from picamera2 import Picamera2
            from vision import StationVision

            camera = Picamera2()
            camera.configure(camera.create_still_configuration(main={"size": (960, 720)}))
            camera.start()
            time.sleep(2)
            if args.plant_weights or not args.no_person_model:
                vision = StationVision(args.plant_weights, zone=args.zone, detect_people=not args.no_person_model)

        next_capture = next_heartbeat = next_flush = time.monotonic()
        while True:
            now = time.monotonic()
            if now >= next_heartbeat:
                next_heartbeat = now + 20
                try:
                    send("/api/devices/heartbeat", json.dumps({"device_id": args.station, "firmware_mode": "GATEWAY_READY"}))
                except (URLError, TimeoutError, OSError, ValueError) as error:
                    LOG.warning("Heartbeat unavailable: %s", error)
            if camera and now >= next_capture:
                next_capture = now + args.capture_seconds
                try:
                    capture_frame(camera, vision, spool, args.station)
                except (OSError, RuntimeError, ValueError, sqlite3.Error):
                    LOG.exception("Scheduled capture failed")
            if now >= next_flush:
                next_flush = now + 5
                try:
                    spool.flush(send, limit=3)
                except (URLError, TimeoutError, OSError, ValueError) as error:
                    LOG.warning("Uplink unavailable. Keeping queued records: %s", error)
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        client.loop_stop()
        client.disconnect()
        if camera:
            camera.close()


if __name__ == "__main__":
    os.umask(0o077)
    main()
