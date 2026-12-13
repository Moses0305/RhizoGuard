# RhizoGuard at Tawsan Mangrove Forest Ecopark

## Run the two stations

1. Run the Node server with Node 22 or later and a durable volume for `RHIZOGUARD_DATA_DIR` (default `.rhizoguard`). Set `RHIZOGUARD_FIELD_MODE=true` when initializing a new field data directory so it starts without seeded demo observations. Use its HTTPS frontend URL for `APP_URL`. Keep the account, deletion and research databases together. The static frontend and ephemeral hosting tier can run the demo, while the persistent research archive needs the Node deployment.
2. Assign ESP32 and Pi configurations to `RHIZO-STN-01` or `RHIZO-STN-02`. In **Devices & setup**, check that both send their own heartbeat. In **Station contacts**, configure each station’s recipient roster. In **Staff accounts**, Admins can create a Viewer account or reassign an enrolled account. A Viewer can read the dashboard, archive and sighting evidence. Set a private `RHIZOGUARD_RANGER_INVITE_CODE` and `RHIZOGUARD_ADMIN_PASSCODE` before exposing a field deployment to the Internet.
3. Copy [station_config.example.h](../hardware/esp32/include/station_config.example.h) to `station_config.h` in the same directory. Supply pins, calibration coefficients, echo limits and the surveyed water-level datum for the actual build. Configure the Pi’s station-local MQTT broker, credentials and access to the station topic. Build with `pio run -d hardware/esp32`. Select the actual board and serial port before uploading.
4. On Raspberry Pi OS, use the system Picamera2 package and a Python environment that can import it. Install the [gateway dependencies](../hardware/gateway/requirements.txt) for the Pi’s architecture. The first COCO detector startup downloads pretrained weights unless they are already in the Torch cache. Use `--no-camera` for an ESP32-only bench test or `--no-person-model` to temporarily skip COCO inference. [Raspberry Pi camera setup](https://www.raspberrypi.com/documentation/accessories/camera-software.html)
5. Run the [station gateway](../hardware/gateway/gateway.py) with its private `RHIZOGUARD_DEVICE_API_KEY` environment variable set to the same value as the Node server. Use a distinct spool path per station if both workers run on the same Pi during bench tests.

```sh
python hardware/gateway/gateway.py --station RHIZO-STN-01 \
  --url https://your-dashboard.example.org --capture-seconds 300 \
  --zone 0.1 0.15 0.9 0.95
```

The gateway stores incoming ESP32 packets and captured frames in a local SQLite queue before upload, then resends them when the network recovers. The frame posts capture, assessment and detections in order. Invalid permanent responses remain in the queue with a failure reason for inspection. The ESP32 retains its current packet in RAM during a broker outage. The people detector checks the center of each person box against the configured rectangle and reports presence as a separate observation. Use zone bounds from a bench or site image to focus on the area approved for monitoring.

The camera packages use Wi-Fi/MQTT on the local station network and HTTPS to the dashboard. If a cellular modem is the uplink, the Pi still needs a configured Internet connection. The sample firmware reports water readings after clock synchronization and valid probe measurements. Battery and solar are shown as unavailable unless supplied by the station. The sample linear EC-to-salinity conversion needs range-specific field calibration and review before use.

## Storage and notifications

- The **Research archive** holds time-stamped sightings, water readings and alerts beyond the recent dashboard windows. Filter by station and Philippine date. Compare two photos taken at the same station, ideally from the same fixed viewpoint. The archive keeps image bytes as content-addressed objects separate from sighting metadata.
- Back up the entire data directory with the Node process stopped, then test restoring it to an isolated data directory. Copying only one database can lose accounts, archived evidence or deletion records. Treat backups as private field records. Apply the study’s approved retention schedule to the server and backups. The app does not perform automatic retention expiry.
- Start with `RHIZOGUARD_AUTO_NOTIFY=false`. After checking plant-event review rules, both contact lists and provider setup, enabling it sends newly ingested, recent **critical** gateway or agent alerts through configured Gmail, Resend or Twilio channels. Optionally enable warnings with `RHIZOGUARD_AUTO_NOTIFY_WARNINGS=true`. Person presence by itself remains an observation. Automatic attempts are recorded once per alert, contact and channel. An unsuccessful provider attempt can be retried from **Notify LGU**.
- A sighting alert includes a sign-in-protected photo link when `APP_URL` is the accessible dashboard URL. **Sent** records provider acceptance. Record actual receipt and end-to-end delay independently during field tests.
- The archive can include demonstration records from the seeded baseline. Exclude simulation data from thesis field measurements. When comparing captured water conditions with thresholds, score one-hour forecasts against real subsequent readings from the same station and verify the thresholds locally.

## Prepare and evaluate the plant model

Use reference material for the annotation rubric. Jarapan et al. found variation in *R. apiculata* leaf morphology across canopy and estuarine conditions in Cebu. Use it to guide stratified sampling and review of natural variation. The visual examples already linked in the README can guide annotation. Verify reuse rights and obtain expert-reviewed labels before adding any referenced image to training. [Jarapan et al., 2025](https://smujo.id/biodiv/article/view/21130)

Keep reviewed pictures and data outside Git. Use JSON Lines with one row per image. Required fields are `image` (relative to manifest), `species` (exactly `Rhizophora apiculata`), `group` (tree/plot group, shared across repeats), `split` (`train`, `validation`, `test`), `source`, `usage_rights`, `reviewed_by`, and `objects` (array of `label` and `bbox`, normalized `[x1,y1,x2,y2]`). Optional `station` tags the score by station for leaf-count errors. Label classes are `healthy_leaf`, `discolored_leaf`, `canopy_thinning`, `broken_branch` and `trunk_root_damage`. Annotate all visible instances according to the agreed rubric and include negative frames. Use visibly supported and naturally occurring conditions. Keep each tree or plot group in one split, and reserve the held-out set for final evaluation.

```sh
python research/train_plant_detector.py research/datasets/reviewed.jsonl --output research/weights/tawsan-v1.pth
python research/score_detector.py research/datasets/reviewed.jsonl research/weights/tawsan-v1.pth
```

On the Pi, pass the resulting checkpoint with `--plant-weights`. Without it, camera frames remain plant-unassessed and the separately enabled person model can still report observations. The review page can display plant boxes, detected leaf count and the fraction of detected leaves showing discoloration. Canopy coverage needs a validated coverage measurement. The station detector does not infer canopy area from bounding boxes. Manually uploaded photos retain the existing browser photo estimates.

Use [evaluate.py](../research/evaluate.py) to summarize controlled test CSVs. Include successes and failures, and retain raw condition and trial metadata alongside these inputs.

| File argument | Required columns | Output |
| --- | --- | --- |
| `--classification` | `task,expected,predicted` | Accuracy, confusion matrix, per-class precision, recall and F1 |
| `--paired` | `station,metric,unit,measured,reference` | Bias, MAE and RMSE for probe, leaf-count or forecast comparisons |
| `--reliability` | `station,workflow,success,latency_ms` | Success rate, median and p95 for timed successes |

Keep the test cases for angle, distance, light, occlusion and monitored zones. Where possible, stratify the reported results by condition and include independent negative scenes. Log range and response time for person detection, missing or late gateway batches, persistence after disconnect, each provider’s actual receipt delay, and station availability and power runtime.

## Mechanical concept and field sign-off

- [Two-station bill of materials](../hardware/bill-of-materials.csv). Quantities cover layout and parts categories. Confirm component ratings, physical dimensions and actual field measurements before procurement.
- [Tawsan Fusion script](../hardware/cad/TawsanStation/TawsanStation.py). Add its folder as a local script in Fusion and run it to generate separate editable envelopes for the mast, enclosure, supports, panel, camera, wet probes and conduit. Update the envelopes with selected parts and the authorized mounting arrangement, review clearance/load and waterproofing, then save the design as a Fusion project. The script is a concept layout with nominal dimensions.
- Obtain documented access and monitoring authorization at **Tawsan Mangrove Forest Ecopark** before field deployment. Retain the approved capture zone, site visits and permissions, expert label review, calibration/reference results, and the controlled trials for both stations in the thesis records.
